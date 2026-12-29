import { defaultBranding, type Branding } from '../../../../packages/config/branding';
import { Database } from '../sessions/database';
import { ServiceError, tokenHash } from '../admission/identity';
import {
  assemblePrompt,
  providerBody,
  validateNarration,
  type Provider,
  type PromptSnapshot,
} from './provider';
import { isPermissionAiStage, type AiInput } from '../../../../packages/contracts';
import type { ServerConfig, SecurityConfig } from '../../../../packages/config/server';
import { confirmedAiFailure, publicAiError } from './errors';
export class Jobs {
  private closed = false;
  // A failed local write must not turn a completed adapter into an unhandled
  // rejection. Keep only its bounded terminal state until SQLite is writable;
  // the database's running row continues to reserve the concurrency slot.
  private unwritten = new Map<
    string,
    { sid: string; status: 'failed' | 'uncertain'; errorCode: string | null }
  >();
  running = new Map<string, AbortController>();
  constructor(
    private db: Database,
    private config: ServerConfig,
    private security: SecurityConfig,
    private provider: Provider,
    private branding: Branding = defaultBranding,
  ) {}
  private terminal(
    row: { id: string; sid: string },
    status: 'failed' | 'uncertain',
    errorCode: string | null = null,
  ) {
    this.unwritten.set(row.id, { sid: row.sid, status, errorCode });
    this.flushFinished();
  }
  private flushFinished() {
    if (this.closed) return;
    for (const [id, pending] of this.unwritten) {
      try {
        this.db.run(
          "UPDATE jobs SET status=?,error_code=? WHERE id=? AND sid=? AND status='running'",
          pending.status,
          pending.errorCode,
          id,
          pending.sid,
        );
        // Zero changes also finishes reconciliation: the old row was removed
        // or was already made terminal. Never update a replacement session.
        this.unwritten.delete(id);
      } catch {
        // Do not retry a provider, refund a reservation, or release a DB slot.
        // A later read/create/cleanup can retry this local write only.
        return;
      }
    }
  }
  publicJob(row: any) {
    const pending = this.unwritten.get(row.id);
    if (pending && pending.sid === row.sid && row.status === 'running') {
      this.flushFinished();
      row = { ...row, status: pending.status, error_code: pending.errorCode, result: null };
    }
    return {
      id: row.id,
      stage: row.stage.split(':')[0],
      ...(row.stage.includes(':') ? { observationId: row.stage.split(':')[1] } : {}),
      status: row.status,
      expiresAt: row.expires,
      // Relative time avoids ending an otherwise healthy job early when the
      // visitor's clock differs from the server clock. Session expiry alone is
      // not a generation deadline (it can be 24 hours away).
      remainingMs:
        row.status === 'running' || row.status === 'queued'
          ? Math.max(
              0,
              Math.min(row.created + this.config.upstreamTimeoutMs, row.expires) - Date.now(),
            )
          : 0,
      promptHash: row.prompt_hash ?? undefined,
      model: row.model ?? undefined,
      policyVersion: row.policy_version ?? undefined,
      errorCode: ['failed', 'uncertain'].includes(row.status)
        ? publicAiError(row.error_code)
          ? confirmedAiFailure(row.error_code)
            ? 'AI_UPSTREAM'
            : 'AI_CONNECTION'
          : undefined
        : undefined,
      result: row.result ? JSON.parse(row.result) : undefined,
    };
  }
  create(session: any, input: AiInput) {
    this.flushFinished();
    const { operationId: _operationId, expectedSessionId: _sessionId, ...snapshot } = input;
    const hash = tokenHash(JSON.stringify(snapshot));
    const legacyHash = tokenHash(
      JSON.stringify({
        stage: input.stage,
        operationId: '',
        facts: input.facts,
        findingIds: input.findingIds,
        sceneIds: input.sceneIds,
        policyVersion: input.policyVersion,
      }),
    );
    const storageStage = isPermissionAiStage(input.stage)
      ? `${input.stage}:${input.observationId}`
      : input.stage;
    if (isPermissionAiStage(input.stage) && !input.observationId) throw new ServiceError('INPUT');
    let fresh = false;
    let prompt: PromptSnapshot | undefined;
    const row = this.db.atomic(() => {
      const now = Date.now();
      const s = this.db.get('SELECT * FROM sessions WHERE id=?', session.id);
      if (!s || s.expires <= now) throw new ServiceError('SESSION', 410);
      const previous = this.db.get(
        'SELECT * FROM jobs WHERE sid=? AND stage=?',
        s.id,
        storageStage,
      );
      if (previous) {
        if (
          previous.input_hash !== hash &&
          (input.locale === 'en' || previous.input_hash !== legacyHash)
        )
          throw new ServiceError('STALE', 409);
        return previous;
      }
      if (this.db.get('SELECT id FROM jobs WHERE id=?', input.operationId))
        throw new ServiceError('STALE', 409);
      if (s.admitted <= now) throw new ServiceError('ADMISSION_EXPIRED', 403);
      if (s.policy !== input.policyVersion || input.policyVersion !== this.config.policyVersion)
        throw new ServiceError('CONSENT', 409);
      if (!s.started && s.reservation <= now) throw new ServiceError('SESSION', 410);
      prompt = assemblePrompt(input, process.cwd(), this.branding);
      // UTF-8 bytes are a conservative upper bound for byte-based input tokens.
      // Include the actual structured-output schema and request envelope, with
      // room for provider framing, before admitting any billable request.
      const bytes =
        Buffer.byteLength(JSON.stringify(providerBody(this.config, input, prompt))) + 2048;
      const cost =
        (bytes * this.config.inputPricePerMillion) / 1e6 +
        (this.config.maxOutputTokens * this.config.outputPricePerMillion) / 1e6;
      const day = new Date(now).toISOString().slice(0, 10);
      const daily = this.db.get('SELECT reserved FROM daily WHERE day=?', day)?.reserved ?? 0;
      if (
        cost > this.config.maxStageUsd ||
        s.budget + cost > this.config.maxSessionUsd ||
        daily + cost > this.config.dailyBudgetUsd ||
        s.calls >= this.config.maxCalls ||
        this.db.get('SELECT count(*) AS n FROM jobs WHERE status=?', 'running').n >=
          this.config.maxConcurrent ||
        this.db.get('SELECT count(*) AS n FROM jobs WHERE sid=? AND status=?', s.id, 'running').n >
          0
      )
        throw new ServiceError('BUDGET', 429);
      if (!s.started) {
        for (const key of [s.subject, s.ipkey]) {
          const q = this.db.get('SELECT * FROM quota WHERE key=?', key);
          if (q && q.sid !== s.id && q.expires > now) throw new ServiceError('QUOTA', 429);
          this.db.run(
            'INSERT OR REPLACE INTO quota(key,sid,expires) VALUES(?,?,?)',
            key,
            s.id,
            Math.min(now + this.security.quotaWindowSeconds * 1000, s.created + 86400000),
          );
        }
      }
      this.db.run(
        'INSERT INTO daily(day,reserved) VALUES(?,?) ON CONFLICT(day) DO UPDATE SET reserved=reserved+excluded.reserved',
        day,
        cost,
      );
      this.db.run(
        'UPDATE sessions SET calls=calls+1,budget=budget+?,started=1 WHERE id=?',
        cost,
        s.id,
      );
      const id = input.operationId;
      this.db.run(
        'INSERT INTO jobs(id,sid,stage,status,input_hash,created,expires,reserved,prompt_hash,model,policy_version) VALUES(?,?,?,?,?,?,?,?,?,?,?)',
        id,
        s.id,
        storageStage,
        'running',
        hash,
        now,
        s.expires,
        cost,
        prompt.hash,
        this.config.model,
        this.config.policyVersion,
      );
      fresh = true;
      return this.db.get('SELECT * FROM jobs WHERE id=?', id);
    });
    if (fresh) this.launch(row, input, prompt!);
    return this.publicJob(row);
  }
  private launch(row: any, input: AiInput, prompt: PromptSnapshot) {
    const controller = new AbortController();
    this.running.set(row.id, controller);
    const deadline = Math.min(row.created + this.config.upstreamTimeoutMs, row.expires);
    const requireLive = () => {
      if (this.closed || controller.signal.aborted) throw new Error('UPSTREAM_UNCERTAIN');
      // Timers can run late after an event-loop stall. A resolved provider
      // promise may resume first, so the timer alone is not a deadline check.
      if (Date.now() >= deadline) {
        controller.abort(new Error('AI_TIMEOUT'));
        throw new Error('AI_TIMEOUT');
      }
    };
    let onAbort!: () => void;
    const cancelled = new Promise<never>((_, reject) => {
      onAbort = () =>
        reject(
          new Error(
            controller.signal.reason?.message === 'AI_TIMEOUT'
              ? 'AI_TIMEOUT'
              : 'UPSTREAM_UNCERTAIN',
          ),
        );
      controller.signal.addEventListener('abort', onAbort, { once: true });
    });
    const timer = setTimeout(
      () => controller.abort(new Error('AI_TIMEOUT')),
      Math.max(1, deadline - Date.now()),
    );
    // The task reaches a bounded terminal state even if an adapter ignores
    // AbortSignal. A late adapter result is consumed but can never update it.
    void Promise.race([
      Promise.resolve().then(() => {
        // Cancellation/expiry can happen between reserving a job and this
        // microtask. Do not invoke an adapter after its work was stopped.
        requireLive();
        return this.provider(input, controller.signal, prompt);
      }),
      cancelled,
    ])
      .then((result) => {
        requireLive();
        const valid = validateNarration(result, input);
        requireLive();
        let written;
        try {
          written = this.db.run(
            "UPDATE jobs SET status='accepted',result=? WHERE id=? AND sid=? AND status='running' AND expires>? AND sid IN (SELECT id FROM sessions WHERE expires>?)",
            JSON.stringify(valid),
            row.id,
            row.sid,
            Date.now(),
            Date.now(),
          );
        } catch {
          throw new Error('AI_STORAGE');
        }
        // A deleted/expired session must never leave an uncommitted response
        // marked as running after this task has discarded its timer.
        if (Number(written.changes) !== 1) throw new Error('UPSTREAM_UNCERTAIN');
      })
      .catch((e) => {
        if (this.closed) return;
        const errorCode =
          publicAiError(e?.message) ??
          (e?.name === 'ZodError'
            ? 'AI_INVALID'
            : controller.signal.aborted || e?.message === 'UPSTREAM_UNCERTAIN'
              ? null
              : 'AI_CONNECTION');
        const status = confirmedAiFailure(errorCode) ? 'failed' : 'uncertain';
        this.terminal(row, status, errorCode);
      })
      .finally(() => {
        clearTimeout(timer);
        controller.signal.removeEventListener('abort', onAbort);
        // Deleted sessions can release their operation ID before this promise
        // settles. An old callback must not detach another session's controller.
        if (this.running.get(row.id) === controller) this.running.delete(row.id);
      });
  }
  cancel(sid: string) {
    for (const row of this.db.all('SELECT id FROM jobs WHERE sid=? AND status=?', sid, 'running')) {
      this.running.get(row.id)?.abort();
      this.terminal({ id: row.id, sid }, 'uncertain');
    }
  }
  stopExpired() {
    this.flushFinished();
    for (const [id, c] of this.running)
      if (!this.db.get('SELECT id FROM jobs WHERE id=? AND expires>?', id, Date.now())) c.abort();
  }
  close() {
    this.closed = true;
    for (const c of this.running.values()) c.abort();
  }
}
