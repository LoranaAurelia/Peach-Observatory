import {
  newId,
  NarrationSchema,
  AI_FACTS_VERSION,
  AI_STAGES,
  isPermissionAiStage,
} from '../../../packages/contracts';
import { writable, get } from 'svelte/store';
import { content, interpolate, type SceneId } from '../../../packages/story/content';
import { compose, summarizeForAi } from '../../../packages/story/composer';
import { blockGuessTopics, normalizeRejected } from '../../../packages/story/guess-feedback';
import type { GuessTopic } from '../../../packages/contracts';
import { hasUsableValue } from '../../../packages/story/observations';
import { uiLocale, needsOriginalLanguage } from '../../../packages/config/locale';
import { restoreHistoryCopy } from './recovery/history-copy';
import {
  aiFailureCodes,
  aiJobError,
  awaitAiJob,
  findSubmittedAiJob,
  readAiState,
  transientAiRead,
} from './ai-jobs';
import { evaluate, RULE_VERSION } from '../../../packages/rules';
import { collectLocal } from '../../../packages/probes/local';
import { permissionProbe } from '../../../packages/probes/permissions';
import { locatePlace } from '../../../packages/probes/geolocation-place';
import { webRtcProbe } from '../../../packages/probes/webrtc';
import {
  routeEndpointProbe,
  type RouteEndpointResult,
} from '../../../packages/probes/route-endpoints';
import { networkProviders, type NetworkProviderId } from '../../../packages/network/providers';
import { publicConfig } from '../../../packages/config/public';
import type {
  Session,
  PublicRuntime,
  PermissionKind,
  Narration,
  AiInput,
  Observation,
  ConsentReceipt,
} from '../../../packages/contracts';
import {
  CheckpointRepository,
  MAX_HISTORY_BLOCKS,
  type RecoveryCandidate,
} from './recovery/repository';
import { Presenter } from './player/presentation';
import { api, ApiError, loadRuntime, safeRuntime } from './api';
import { mayHaveSubmittedAi, cleanupUnconfirmed } from './disclosure';
export interface ViewState {
  session: Session | null;
  candidate: RecoveryCandidate;
  initialized: boolean;
  runtime: PublicRuntime;
  runtimeStatus: 'loading' | 'ready' | 'error';
  busy: string | null;
  taskStarted: number;
  error: string;
  errorCode: string;
  notice: string;
  storage: 'saved' | 'saving' | 'memory' | 'ready';
  readOnly: boolean;
  locked: boolean;
  fast: boolean;
  permissionReady: boolean;
  permissionResultPending: boolean;
}
const initial: ViewState = {
  session: null,
  candidate: { status: 'none' },
  initialized: false,
  runtime: safeRuntime,
  runtimeStatus: 'loading',
  busy: null,
  taskStarted: 0,
  error: '',
  errorCode: '',
  notice: '',
  storage: 'ready',
  readOnly: false,
  locked: false,
  fast: false,
  permissionReady: true,
  permissionResultPending: false,
};
export function canRenewAi(view: ViewState) {
  const session = view.session;
  return !!(
    session?.mode === 'ai' &&
    session.aiSessionId &&
    !session.closed &&
    !view.readOnly &&
    session.expiresAt > Date.now() &&
    ['local', 'network_gate', 'network', 'permissions'].includes(session.stage) &&
    session.policyVersion === view.runtime.policyVersion &&
    ['ADMISSION_EXPIRED', 'PROOF', 'VERIFY_TIMEOUT'].includes(view.errorCode)
  );
}
export class SessionController {
  store = writable<ViewState>({ ...initial });
  presenter = new Presenter();
  repo = new CheckpointRepository();
  private generation = 0;
  private destroyed = false;
  private permissionRevision = 0;
  private networkWork?: {
    generation: number;
    rtcStarted: boolean;
    routeIds: NetworkProviderId[];
    routeResults: RouteEndpointResult[];
    http?: Observation;
    rtc?: Observation;
    routes?: Observation;
  };
  private aborter?: AbortController;
  private storageAvailable = false;
  private checkpointSessionId?: string;
  private heartbeat?: ReturnType<typeof setInterval>;
  private runtimeReady: Promise<void> = Promise.resolve();
  private runtimeAborter?: AbortController;
  private expiryTimer?: ReturnType<typeof setTimeout>;
  private viewportTimer?: ReturnType<typeof setTimeout>;
  private saveQueue: Promise<unknown> = Promise.resolve();
  private get state() {
    return get(this.store);
  }
  private patch(p: Partial<ViewState>) {
    if (this.destroyed) return;
    // A recovery action belongs to the current error, never a previous notice.
    if ('error' in p && !('errorCode' in p)) p = { ...p, errorCode: '' };
    this.store.update((s) => ({ ...s, ...p }));
  }
  private session(p: Partial<Session>) {
    const s = this.state.session;
    if (s) this.patch({ session: { ...s, ...p } });
  }
  private verificationNotice(notice: string) {
    const previous = this.state.notice;
    this.patch({
      notice: previous && !previous.includes(notice) ? `${previous} ${notice}` : previous || notice,
    });
  }
  async init() {
    if (this.destroyed) return;
    // Configuration and local recovery are independent. Start the network read
    // immediately so an IndexedDB delay cannot leave a configured AI entry hidden.
    void this.refreshRuntime();
    try {
      await this.repo.open();
      if (this.destroyed) {
        this.repo.close();
        return;
      }
      this.storageAvailable = true;
      const candidate = await this.repo.load();
      if (this.destroyed) {
        this.repo.close();
        return;
      }
      this.patch({
        candidate,
        notice:
          candidate.status === 'expired'
            ? content.recovery.expired
            : candidate.status === 'incompatible'
              ? content.recovery.incompatible
              : '',
      });
    } catch {
      if (this.destroyed) return;
      this.patch({ storage: 'memory', notice: content.recovery.noStorage });
    }
    this.patch({ initialized: true, fast: matchMedia('(prefers-reduced-motion:reduce)').matches });
    this.repo.onExternal = () => {
      const s = this.state.session;
      if (s?.checkpointEnabled && !s.closed)
        void this.repo
          .owns(s.id)
          .then((owns) => {
            if (!owns && this.state.session?.id === s.id) this.freeze(content.recovery.revoked);
          })
          .catch(() => {
            if (this.state.session?.id === s.id) {
              this.storageAvailable = false;
              this.freeze(content.recovery.noStorage);
            }
          });
    };
    this.heartbeat = setInterval(() => {
      const s = this.state.session;
      if (!s || s.closed || this.state.readOnly) return;
      if (s.expiresAt <= Date.now()) {
        this.expire();
        return;
      }
      if (s.checkpointEnabled) void this.persist();
    }, 5000);
  }
  refreshRuntime(): Promise<void> {
    if (this.destroyed) return Promise.resolve();
    this.runtimeAborter?.abort();
    const controller = new AbortController();
    this.runtimeAborter = controller;
    this.patch({
      runtimeStatus: 'loading',
      runtime: { ...this.state.runtime, aiEnabled: false, networkAvailable: false },
    });
    this.runtimeReady = loadRuntime({ signal: controller.signal }).then(({ runtime, status }) => {
      if (!controller.signal.aborted && this.runtimeAborter === controller)
        this.patch({ runtime, runtimeStatus: status });
    });
    return this.runtimeReady;
  }
  private freeze(notice: string) {
    this.generation++;
    this.aborter?.abort();
    this.presenter.skip(true);
    this.patch({ readOnly: true, busy: null, notice });
  }
  async persist() {
    const s = this.state.session;
    if (
      this.destroyed ||
      !s ||
      s.closed ||
      !s.checkpointEnabled ||
      !this.storageAvailable ||
      this.state.readOnly
    )
      return;
    const snapshot = structuredClone(s);
    const sameCheckpoint = () =>
      this.state.session?.id === snapshot.id &&
      !this.destroyed &&
      this.state.session.epoch === snapshot.epoch &&
      !this.state.session.closed &&
      !this.state.readOnly;
    this.patch({ storage: 'saving' });
    this.saveQueue = this.saveQueue.then(async () => {
      try {
        const okay = await this.repo.write(snapshot);
        if (!okay) {
          if (sameCheckpoint()) this.freeze(content.recovery.revoked);
        } else if (sameCheckpoint()) this.patch({ storage: 'saved' });
      } catch {
        if (sameCheckpoint()) {
          this.storageAvailable = false;
          this.session({ checkpointEnabled: false });
          this.patch({ storage: 'memory', notice: content.recovery.noStorage });
        }
      }
    });
    await this.saveQueue;
  }
  private newSession(checkpointEnabled: boolean, mode: 'standard' | 'ai'): Session {
    const now = Date.now();
    const id = newId();
    return {
      id,
      epoch: ++this.generation,
      createdAt: now,
      expiresAt: now + publicConfig.checkpointMaxAgeSeconds * 1000,
      stage: 'local',
      localIndex: 0,
      mode,
      history: [],
      observations: {},
      findings: [],
      checkpointEnabled: checkpointEnabled && this.storageAvailable,
      networkConsent: false,
      aiEverSent: false,
      ...(mode === 'ai' ? { aiDisclosureVersion: AI_FACTS_VERSION } : {}),
      cleanup: [],
      closed: false,
      seed: Math.floor(Math.random() * 1e6),
      viewport: { following: true },
      policyVersion: this.state.runtime.policyVersion,
      contentVersion: content.boot.version,
      ruleVersion: RULE_VERSION,
      locale: uiLocale,
      aiAdmissionOperationId: mode === 'ai' ? newId() : undefined,
      aiStages: {},
      consentReceipts: [
        { scope: 'client_local', accepted: true },
        { scope: 'local_checkpoint', accepted: checkpointEnabled },
        ...(mode === 'ai'
          ? [
              { scope: 'ai_narration', accepted: true },
              { scope: 'ai_session_recovery', accepted: true },
            ]
          : []),
      ].map((r) => ({
        ...r,
        scope: r.scope as ConsentReceipt['scope'],
        sessionId: id,
        policyVersion: this.state.runtime.policyVersion,
        recordedAt: now,
      })),
    };
  }
  private receipt(scope: ConsentReceipt['scope'], accepted: boolean) {
    const s = this.state.session;
    if (!s) return;
    this.session({
      consentReceipts: [
        ...(s.consentReceipts ?? []),
        {
          scope,
          accepted,
          sessionId: s.id,
          policyVersion: this.state.runtime.policyVersion,
          recordedAt: Date.now(),
        },
      ].slice(-100),
    });
  }
  private active(stage?: Session['stage']) {
    const s = this.state.session;
    if (this.destroyed || !s || s.closed || this.state.readOnly || (stage && s.stage !== stage))
      return false;
    if (s.expiresAt <= Date.now()) {
      this.expire();
      return false;
    }
    return true;
  }
  private expire() {
    const s = this.state.session;
    if (!s || s.closed) return;
    this.freeze(content.nav.expired);
    if (s.checkpointEnabled) void this.repo.revoke(s.id).catch(() => {});
    this.session({ checkpointEnabled: false });
    this.patch({ storage: 'memory' });
  }
  private scheduleExpiry() {
    clearTimeout(this.expiryTimer);
    const s = this.state.session;
    if (s && !s.closed)
      this.expiryTimer = setTimeout(() => this.expire(), Math.max(1, s.expiresAt - Date.now()));
  }
  async resume() {
    if (!this.active()) return;
    const s = this.state.session!;
    const generation = this.generation;
    if (s.checkpointEnabled && this.storageAvailable) {
      try {
        const owns = await this.repo.owns(s.id);
        if (this.valid(generation) && this.state.session?.id === s.id && !owns)
          this.freeze(content.recovery.revoked);
      } catch {
        if (this.valid(generation) && this.state.session?.id === s.id)
          this.patch({ notice: content.recovery.noStorage });
      }
    }
  }
  async start(checkpointEnabled: boolean, mode: 'standard' | 'ai' = 'standard') {
    if (this.destroyed || this.state.busy || this.state.session) return;
    const startingGeneration = ++this.generation;
    const currentStart = () =>
      this.generation === startingGeneration &&
      this.state.busy === 'starting' &&
      !this.state.session;
    this.patch({ busy: 'starting', taskStarted: performance.now() });
    const candidate = this.state.candidate;
    if (candidate.status === 'candidate') {
      if (!(await this.discardCandidate(currentStart))) {
        if (currentStart()) this.patch({ busy: null });
        return;
      }
    }
    if (mode === 'ai') await this.runtimeReady;
    if (!currentStart()) return;
    if (mode === 'ai' && !this.state.runtime.aiEnabled) mode = 'standard';
    const s = this.newSession(checkpointEnabled, mode);
    const generation = s.epoch;
    this.patch({
      session: s,
      candidate: { status: 'none' },
      readOnly: false,
      locked: false,
      error: '',
      notice: '',
      storage: s.checkpointEnabled ? 'saving' : 'memory',
    });
    if (s.checkpointEnabled) {
      try {
        const claimed = await this.repo.claim(s);
        const claimedEpoch = this.repo.epoch;
        if (!this.valid(generation)) {
          if (claimed) await this.repo.release(s.id, claimedEpoch).catch(() => {});
          return;
        }
        if (!claimed) {
          const current = await this.repo.load();
          if (!this.valid(generation)) return;
          this.patch({
            session: null,
            candidate: current,
            busy: null,
            locked: true,
            notice: content.recovery.locked,
          });
          return;
        }
        this.checkpointSessionId = s.id;
        this.patch({ storage: 'saved' });
      } catch {
        if (!this.valid(generation)) return;
        this.storageAvailable = false;
        this.session({ checkpointEnabled: false });
        this.patch({ storage: 'memory', notice: content.recovery.noStorage });
      }
    }
    this.scheduleExpiry();
    if (!this.valid(generation)) return;
    if (mode === 'ai') {
      const token = this.begin('verification');
      try {
        const { verify } = await import('./verification');
        const result = await verify(
          'create',
          this.state.runtime.policyVersion,
          token.signal,
          s.aiAdmissionOperationId,
          s.expiresAt,
        );
        if (!this.valid(token.generation)) return;
        this.session({
          aiSessionId: result.id,
          expiresAt: Math.min(s.expiresAt, result.expiresAt),
        });
        this.scheduleExpiry();
        await this.persist();
      } catch (e) {
        if (this.valid(token.generation)) {
          this.session({ mode: 'standard' });
          if (token.signal.aborted) {
            this.patch({ error: '' });
            this.verificationNotice(content.recovery.aiVerificationCancelled);
          } else {
            const code = e instanceof ApiError ? e.code : 'NETWORK';
            const reasons = content.recovery.aiVerificationReasons as Record<string, string>;
            this.report(e);
            // Local collection clears task errors when it starts. Keep the
            // reason for changing modes separately so it remains visible.
            this.verificationNotice(
              interpolate(content.recovery.aiVerificationFailed, {
                reason: reasons[code] ?? reasons.UNKNOWN,
              }),
            );
          }
        }
      } finally {
        if (this.valid(token.generation) && this.current(token.signal)) this.patch({ busy: null });
      }
    }
    if (this.valid(generation) && this.active('local')) await this.local();
  }
  private begin(busy: string) {
    this.aborter?.abort();
    this.aborter = new AbortController();
    this.patch({
      busy,
      taskStarted: performance.now(),
      error: '',
      ...(this.state.notice === content.task.localCancelled ? { notice: '' } : {}),
    });
    return { generation: this.generation, signal: this.aborter.signal };
  }
  private current(signal: AbortSignal) {
    return this.aborter?.signal === signal;
  }
  private valid(g: number) {
    return g === this.generation && this.active();
  }
  private report(e: unknown) {
    const code = e instanceof ApiError ? e.code : 'NETWORK';
    this.patch({ error: (content.errors as any)[code] ?? content.errors.UNKNOWN, errorCode: code });
  }
  async local() {
    if (
      !this.active('local') ||
      this.state.session!.history.length ||
      (this.state.busy && this.state.busy !== 'starting')
    )
      return;
    const t = this.begin('collecting');
    try {
      const observations = await collectLocal(t.signal);
      if (!this.valid(t.generation) || t.signal.aborted) return;
      const findings = evaluate(observations);
      this.session({ observations, findings, stage: 'local' });
      await this.persist();
      // Saving is asynchronous too: finish/cancel can supersede the collection
      // while storage is busy. Do not let that old continuation start paid work.
      if (!this.valid(t.generation) || t.signal.aborted || !this.active('local')) return;
      const narration = await this.narrate('local', [
        'identity',
        'display',
        'locale',
        'hardware',
        'privacy',
      ]);
      if (!this.valid(t.generation)) return;
      this.append('identity', narration);
    } catch {
      if (this.valid(t.generation) && !t.signal.aborted)
        this.patch({ error: content.errors.LOCAL });
    } finally {
      if (this.valid(t.generation) && this.current(t.signal)) this.patch({ busy: null });
    }
  }
  private append(scene: SceneId, ai = this.state.session?.aiNarration) {
    if (!this.active()) return;
    const s = this.state.session!;
    if (
      !['camera', 'microphone', 'geolocation'].includes(scene) &&
      s.history.some((b) => b.scene === scene)
    )
      return;
    const block = compose(scene, s.observations, s.findings, ai, {
      mode: s.mode,
      seed: s.seed,
      aiEverSent: mayHaveSubmittedAi(s),
      rejectedGuesses: s.rejectedGuesses,
    });
    this.presenter.play(
      block.id,
      (content.commands as any)[scene],
      Math.min(block.observations.length, scene === 'summary' ? 7 : scene === 'hardware' ? 6 : 5),
      block.lines.join('\n\n').length,
      this.state.fast,
      {
        paragraphs: block.lines,
        findings: 0, // Evidence cards are an explicit disclosure after the dialogue.
      },
    );
    this.patch({
      permissionResultPending: ['camera', 'microphone', 'geolocation'].includes(scene),
    });
    this.session({ history: [...s.history, block] });
    void this.persist();
  }
  async next(blockId: string) {
    const s = this.state.session;
    if (
      !s ||
      !this.active() ||
      this.state.readOnly ||
      this.state.busy ||
      get(this.presenter.store).phase !== 'ready' ||
      s.history.at(-1)?.id !== blockId
    )
      return;
    if (s.stage === 'local') {
      if (s.localIndex < 4) {
        const index = s.localIndex + 1;
        this.session({ localIndex: index });
        this.append(content.chapters[index].id as SceneId);
      } else {
        this.session({ stage: 'network_gate' });
        await this.persist();
      }
    } else if (s.stage === 'network') {
      this.session({ stage: 'permissions' });
      await this.persist();
    } else if (s.stage === 'permissions') {
      this.patch({ permissionResultPending: false });
      this.session({ permissionPending: undefined });
      await this.persist();
    } else if (s.stage === 'summary') {
      if (s.history.at(-1)?.scene === 'permissions_summary') await this.completeSummary();
      else await this.end();
    }
  }
  async network(allow: boolean) {
    if (!this.active('network_gate') || this.state.busy) return;
    this.receipt('network_observation', allow);
    if (!allow) {
      this.session({ stage: 'permissions' });
      await this.persist();
      return;
    }
    const s = this.state.session;
    if (!s) return;
    const t = this.begin('network');
    const stunUrls = [...(this.state.runtime.webrtcStunUrls ?? [])];
    const providerIds = [...(this.state.runtime.networkProviders ?? [])];
    const routeIds = providerIds.filter((id) => networkProviders[id].execution === 'browser');
    this.session({ networkConsent: true, stage: 'network' });
    await this.persist();
    if (!this.valid(t.generation)) return;
    const work: NonNullable<SessionController['networkWork']> = {
      generation: t.generation,
      rtcStarted: stunUrls.length > 0,
      routeIds,
      routeResults: [],
    };
    this.networkWork = work;
    const [result, webrtc, networkRoutes] = await Promise.all([
      this.observeHttpNetwork(t.signal, providerIds).then((result) => {
        work.http = result;
        return result;
      }),
      stunUrls.length
        ? webRtcProbe(stunUrls, t.signal).then((result) => {
            work.rtc = result;
            return result;
          })
        : Promise.resolve(undefined),
      routeIds.length
        ? routeEndpointProbe(routeIds, t.signal, 5500, (result) =>
            work.routeResults.push(result),
          ).then((result) => {
            work.routes = result;
            return result;
          })
        : Promise.resolve(undefined),
    ]);
    if (!this.valid(t.generation)) {
      if (this.networkWork === work) this.networkWork = undefined;
      return;
    }
    const observations = {
      ...this.state.session!.observations,
      network: result,
      ...(webrtc ? { webrtc } : {}),
      ...(networkRoutes ? { networkRoutes } : {}),
    };
    this.session({ observations, findings: evaluate(observations) });
    await this.persist();
    // Keep settled results visible to finish() until persistence completes.
    // Otherwise a completed request is overwritten with an interruption record.
    if (this.networkWork === work) this.networkWork = undefined;
    if (!this.valid(t.generation) || !this.active('network')) return;
    const narration =
      t.signal.aborted || result.status === 'cancelled'
        ? undefined
        : await this.narrate('network', ['network']);
    if (!this.valid(t.generation)) return;
    this.append('network', narration);
    this.patch({ busy: null });
  }
  private async observeHttpNetwork(
    signal: AbortSignal,
    providers: NetworkProviderId[],
  ): Promise<Observation> {
    const start = performance.now();
    let result: Observation = {
      id: newId(),
      probeId: 'network',
      scope: 'network_observation',
      status: 'error',
      source: 'Same-origin POST /api/observe/network',
      observedAt: new Date().toISOString(),
      snapshotId: newId(),
      durationMs: 0,
      semantics: 'reported',
      sensitivity: 'sensitive',
    };
    try {
      const value = await api<any>(
        '/api/observe/network',
        'POST',
        { consent: true, providers },
        signal,
        publicConfig.networkTimeoutMs,
      );
      if (signal.aborted) throw new DOMException('cancelled', 'AbortError');
      const candidate = { ...result, status: 'ok' as const, value };
      if (
        !hasUsableValue(candidate) ||
        typeof value?.observedAt !== 'string' ||
        !Number.isFinite(Date.parse(value.observedAt))
      )
        throw new ApiError('RESPONSE', 502);
      result = { ...candidate, observedAt: value.observedAt };
    } catch (e) {
      result = {
        ...result,
        status: signal.aborted
          ? 'cancelled'
          : e instanceof Error && e.name === 'TimeoutError'
            ? 'timeout'
            : 'error',
        reasonCode: e instanceof ApiError ? e.code : 'network_error',
      };
    }
    result.durationMs = performance.now() - start;
    return result;
  }
  async preparePermission(kind: PermissionKind) {
    if (!this.active('permissions') || this.state.busy || this.state.permissionResultPending)
      return;
    if (this.state.session!.history.length >= MAX_HISTORY_BLOCKS - 3) {
      this.patch({ notice: content.recovery.historyLimit, permissionReady: false });
      return;
    }
    const generation = this.generation;
    const revision = ++this.permissionRevision;
    this.session({ permissionPending: kind });
    this.patch({ permissionReady: false });
    await this.persist();
    if (
      this.valid(generation) &&
      revision === this.permissionRevision &&
      this.state.session?.permissionPending === kind
    )
      this.patch({ permissionReady: true });
  }
  async permission(kind: PermissionKind, resolvePlace = false) {
    if (
      this.state.busy ||
      !this.active('permissions') ||
      !this.state.permissionReady ||
      this.state.session!.history.length >= MAX_HISTORY_BLOCKS - 3 ||
      this.state.session?.permissionPending !== kind
    )
      return;
    this.receipt(`permission.${kind}`, true);
    if (kind === 'geolocation') this.receipt('geolocation_lookup', resolvePlace);
    const t = this.begin('permission');
    // Invoke immediately in the trusted click, without awaiting persistence first.
    const pending = permissionProbe(kind, t.signal);
    const position = await pending;
    const result =
      kind === 'geolocation' ? await locatePlace(position, resolvePlace, t.signal) : position;
    if (!this.valid(t.generation)) return;
    const s = this.state.session!;
    const observations = { ...s.observations, [kind]: result };
    this.session({
      observations,
      findings: evaluate(observations),
    });
    await this.persist();
    if (!this.valid(t.generation) || !this.active('permissions')) return;
    const narration =
      t.signal.aborted || result.status === 'cancelled'
        ? undefined
        : await this.narrate(kind, [kind]);
    if (!this.valid(t.generation) || !this.active('permissions')) return;
    this.session({ permissionPending: undefined });
    this.append(kind, narration);
    this.patch({ busy: null });
    await this.persist();
  }
  cancel() {
    const busy = this.state.busy;
    const s = this.state.session;
    if (busy === 'ai' && s?.aiJob) {
      const stage = s.aiJob.stage as AiInput['stage'];
      const ref = s.aiStages?.[stage];
      if (ref) this.markStage(stage, ref.operationId, 'fallback', ref.jobId);
      this.session({ aiJob: undefined });
      if (s.aiSessionId)
        void api('/api/ai/cancel', 'POST', { expectedSessionId: s.aiSessionId }).catch(() => {});
    }
    this.aborter?.abort();
    if (busy === 'verification') {
      this.session({ mode: 'standard' });
      this.patch({ error: '' });
      this.verificationNotice(content.recovery.aiVerificationCancelled);
    }
    if (busy === 'collecting') this.patch({ notice: content.task.localCancelled });
    // Network and permission operations settle their cancellation as a real result block.
    if (busy !== 'network' && busy !== 'permission') this.patch({ busy: null });
    void this.persist();
  }
  cancelPermission() {
    ++this.permissionRevision;
    if (!this.active('permissions')) return;
    const kind = this.state.session?.permissionPending;
    if (kind) this.receipt(`permission.${kind}`, false);
    this.session({ permissionPending: undefined });
    void this.persist();
  }
  async finish() {
    const s = this.state.session;
    if (!s || !this.active() || s.stage === 'summary') return;
    const interruptedKind =
      this.state.busy === 'network'
        ? 'network'
        : this.state.busy === 'permission'
          ? s.permissionPending
          : undefined;
    if (interruptedKind) {
      // A started request is still an attempt when its result has not arrived.
      // Record it before advancing the generation that rejects late callbacks.
      const interrupted: Observation = {
        id: newId(),
        probeId: interruptedKind,
        scope:
          interruptedKind === 'network' ? 'network_observation' : `permission.${interruptedKind}`,
        status: 'cancelled',
        reasonCode: 'interrupted',
        source:
          interruptedKind === 'network'
            ? 'Same-origin POST /api/observe/network'
            : interruptedKind === 'geolocation'
              ? 'Geolocation.getCurrentPosition'
              : 'MediaDevices.getUserMedia / MediaStreamTrack.getSettings',
        observedAt: new Date().toISOString(),
        snapshotId: newId(),
        durationMs: Math.max(0, performance.now() - this.state.taskStarted),
        semantics: 'reported',
        sensitivity: 'sensitive',
      };
      const work =
        interruptedKind === 'network' && this.networkWork?.generation === this.generation
          ? this.networkWork
          : undefined;
      const observations = {
        ...s.observations,
        [interruptedKind]: work?.http ?? interrupted,
        ...(work?.rtcStarted
          ? {
              webrtc: work.rtc ?? {
                ...interrupted,
                id: newId(),
                probeId: 'webrtc',
                source: 'RTCPeerConnection / ICE candidates',
              },
            }
          : {}),
        ...(work?.routeIds.length
          ? {
              networkRoutes: work.routes ?? {
                ...interrupted,
                id: newId(),
                probeId: 'networkRoutes',
                source: 'Browser fetch / configured fixed network echo endpoints',
                status: work.routeResults.some((result) => result.status === 'ok')
                  ? ('partial' as const)
                  : ('cancelled' as const),
                value: {
                  results: work.routeIds.map(
                    (providerId) =>
                      work.routeResults.find((result) => result.providerId === providerId) ?? {
                        providerId,
                        status: 'cancelled',
                        reasonCode: 'interrupted',
                        observedAt: interrupted.observedAt,
                        durationMs: interrupted.durationMs,
                      },
                  ),
                },
              },
            }
          : {}),
      };
      this.session({ observations, findings: evaluate(observations) });
      this.append(interruptedKind, { scenes: [] });
    }
    const abandonedAi = this.state.busy === 'ai' || this.state.busy === 'verification';
    if (s.aiJob) {
      const stage = s.aiJob.stage as AiInput['stage'];
      const ref = s.aiStages?.[stage];
      if (ref) this.markStage(stage, ref.operationId, 'fallback', ref.jobId);
    }
    this.generation++;
    this.aborter?.abort();
    this.presenter.skip(true);
    this.patch({ busy: abandonedAi && s.aiSessionId ? 'ai' : null });
    this.session({ aiJob: undefined, stage: 'summary', permissionPending: undefined });
    const generation = this.generation;
    await this.persist();
    if (!this.valid(generation)) return;
    if (abandonedAi) {
      if (s.aiSessionId) {
        try {
          await api('/api/ai/cancel', 'POST', { expectedSessionId: s.aiSessionId });
        } catch (e) {
          if (this.valid(generation)) this.report(e);
        }
      }
      if (!this.valid(generation)) return;
      this.append('summary', { scenes: [] });
      this.patch({ busy: null });
      return;
    }
    const permissions = ['geolocation', 'camera', 'microphone'].some(
      (k) => this.state.session?.observations[k],
    );
    if (
      permissions &&
      s.mode === 'ai' &&
      !s.history.some((b) => b.scene === 'permissions_summary')
    ) {
      const extra = await this.narrate('permissions', ['permissions_summary']);
      if (!this.valid(generation)) return;
      if (extra) {
        this.append('permissions_summary', extra);
        this.patch({ busy: null });
        return; // The final paid stage requires a new reply after this report is read.
      }
      this.append('summary', { scenes: [] });
      this.patch({ busy: null });
      return;
    }
    await this.completeSummary();
  }
  private async completeSummary() {
    if (
      !this.active('summary') ||
      this.state.busy ||
      this.state.session!.history.some((b) => b.scene === 'summary')
    )
      return;
    const generation = this.generation;
    this.patch({ busy: 'summarizing', taskStarted: performance.now() });
    const narration = await this.narrate('summary', ['summary', 'profile', 'recommendations']);
    if (!this.valid(generation)) return;
    this.append('summary', narration);
    this.patch({ busy: null });
  }
  private mergeNarration(narration: Narration, recoverUnavailable = false) {
    const s = this.state.session;
    if (!s) return;
    if (recoverUnavailable) {
      narration = {
        scenes: narration.scenes.filter((scene) => {
          if (
            ['geolocation', 'camera', 'microphone', 'profile', 'recommendations'].includes(
              scene.sceneId,
            )
          )
            return false;
          const chapter = content.chapters.find((c) => c.id === scene.sceneId);
          const keys =
            chapter?.keys ??
            (scene.sceneId === 'network'
              ? ['network', 'networkRoutes', 'webrtc']
              : Object.keys(s.observations));
          // A remote result must not restore prose derived from values deliberately omitted locally.
          return !keys.some((key) => s.observations[key]?.reasonCode === 'omitted_on_restore');
        }),
      };
    }
    const scenes = new Map((s.aiNarration?.scenes ?? []).map((x) => [x.sceneId, x]));
    for (const scene of narration.scenes) scenes.set(scene.sceneId, scene);
    const aiNarration = { scenes: [...scenes.values()] };
    const history = recoverUnavailable
      ? s.history.map((block) => {
          if (
            block.narrationSource !== 'template' ||
            block.narrationFallback !== 'unavailable' ||
            isPermissionAiStage(block.scene) ||
            !narration.scenes.some((scene) => scene.sceneId === block.scene)
          )
            return block;
          // A completed job can arrive after a lost read. Revalidate against this
          // chapter's retained evidence before replacing its temporary fallback;
          // keep its ID/anchor and never reintroduce omitted measurements.
          const observations = Object.fromEntries(
            block.observations.map((row) => [row.probeId, row]),
          );
          const fresh = compose(
            block.scene as SceneId,
            observations,
            evaluate(observations),
            aiNarration,
            {
              mode: 'ai',
              seed: s.seed,
              aiEverSent: mayHaveSubmittedAi(s),
              rejectedGuesses: s.rejectedGuesses,
            },
          );
          return fresh.narrationSource === 'ai'
            ? {
                ...block,
                lines: fresh.lines,
                reportRows: fresh.reportRows,
                guessTopics: fresh.guessTopics,
                profileNarration: fresh.profileNarration,
                narrationSource: 'ai' as const,
                narrationFallback: undefined,
              }
            : block;
        })
      : s.history;
    this.session({ aiNarration, history });
  }
  private markStage(
    stage: AiInput['stage'],
    operationId: string,
    status: 'prepared' | 'submitted' | 'accepted' | 'fallback' | 'uncertain',
    jobId?: string,
    observationId?: string,
  ) {
    const s = this.state.session;
    if (s)
      this.session({
        aiStages: {
          ...s.aiStages,
          [stage]: {
            operationId,
            status,
            jobId,
            ...((observationId ?? s.aiStages?.[stage]?.observationId)
              ? { observationId: observationId ?? s.aiStages?.[stage]?.observationId }
              : {}),
          },
        },
      });
  }
  private async narrate(
    stage: AiInput['stage'],
    sceneIds: AiInput['sceneIds'],
  ): Promise<Narration | undefined> {
    const s = this.state.session;
    if (!s || s.mode !== 'ai' || !s.aiSessionId || document.hidden || !this.active()) return;
    const observationId = isPermissionAiStage(stage) ? s.observations[stage]?.id : undefined;
    const saved = s.aiStages?.[stage];
    const prior =
      !isPermissionAiStage(stage) || saved?.observationId === observationId ? saved : undefined;
    if (prior?.status === 'accepted') return s.aiNarration;
    if (s.aiDisclosureVersion !== AI_FACTS_VERSION) {
      this.session({ mode: 'standard' });
      this.patch({ notice: content.recovery.aiDisclosureChanged });
      await this.persist();
      return;
    }
    // A prior uncertain or abandoned request is never blindly POSTed again.
    if (prior && prior.status !== 'prepared') return;
    const t = this.begin('ai');
    const operationId = prior?.operationId ?? newId();
    try {
      const input = summarizeForAi(
        s.observations,
        s.findings,
        stage,
        sceneIds,
        this.state.runtime.policyVersion,
      );
      input.operationId = operationId;
      input.expectedSessionId = s.aiSessionId;
      this.markStage(stage, operationId, 'prepared', undefined, observationId);
      this.session({ aiJob: { id: operationId, stage } });
      await this.persist();
      if (!this.valid(t.generation) || t.signal.aborted || document.hidden) return;
      this.markStage(stage, operationId, 'submitted');
      this.session({ aiEverSent: true });
      await this.persist();
      if (!this.valid(t.generation) || t.signal.aborted || document.hidden) return;
      let job: any;
      try {
        job = await api<any>('/api/ai/stages', 'POST', input, t.signal);
      } catch (error) {
        if (t.signal.aborted || !this.valid(t.generation) || !transientAiRead(error)) throw error;
        // The server uses operationId as the durable job ID. A lost submission
        // response can be recovered with a read, without another paid request.
        try {
          job = await findSubmittedAiJob<any>(operationId, t.signal);
        } catch (readError) {
          if (t.signal.aborted) throw readError;
          throw new ApiError('AI_STATUS', 0);
        }
      }
      if (!this.valid(t.generation) || t.signal.aborted) return;
      this.markStage(stage, operationId, 'submitted', job.id);
      this.session({ aiJob: { id: job.id, stage } });
      await this.persist();
      const narration = await this.poll(job, t.signal, t.generation);
      if (!this.valid(t.generation) || t.signal.aborted || !narration) return;
      this.mergeNarration(narration);
      this.markStage(stage, operationId, 'accepted', job.id);
      this.session({ aiJob: undefined });
      return narration;
    } catch (e) {
      if (this.valid(t.generation)) {
        // A terminal validation rejection is confirmed, unlike a transport timeout.
        const confirmedFallback =
          t.signal.aborted || (e instanceof ApiError && aiFailureCodes.has(e.code));
        this.markStage(
          stage,
          operationId,
          confirmedFallback ? 'fallback' : 'uncertain',
          this.state.session?.aiStages?.[stage]?.jobId,
        );
        if (confirmedFallback) this.session({ aiJob: undefined });
        if (!t.signal.aborted) this.report(e);
      }
      return undefined;
    } finally {
      if (this.valid(t.generation)) {
        if (this.current(t.signal)) this.patch({ busy: null });
        await this.persist();
      }
    }
  }
  private async poll(
    job: any,
    signal: AbortSignal,
    generation: number,
  ): Promise<Narration | undefined> {
    return awaitAiJob(job, signal, () => this.valid(generation));
  }
  async renew() {
    if (!this.active() || this.state.busy || this.state.session?.mode !== 'ai') return;
    const s = this.state.session;
    if (!s.aiSessionId) {
      this.patch({ notice: content.recovery.aiUnbound });
      return;
    }
    if (s.policyVersion !== this.state.runtime.policyVersion) {
      this.patch({ error: content.errors.CONSENT });
      return;
    }
    const t = this.begin('verification');
    try {
      const { verify } = await import('./verification');
      await verify(
        'renew',
        this.state.runtime.policyVersion,
        t.signal,
        undefined,
        undefined,
        s.aiSessionId,
      );
      if (this.valid(t.generation)) this.patch({ error: '', notice: content.task.renewed });
    } catch (e) {
      if (this.valid(t.generation) && !t.signal.aborted) this.report(e);
    } finally {
      if (this.valid(t.generation) && this.current(t.signal)) this.patch({ busy: null });
    }
  }
  async restore(force = false) {
    let c = this.state.candidate;
    if (c.status !== 'candidate' || this.state.busy || needsOriginalLanguage(c.session)) return;
    const restoringGeneration = ++this.generation;
    const currentRestore = () =>
      this.generation === restoringGeneration &&
      this.state.busy === 'restoring' &&
      !this.state.session;
    let storageFailed = false;
    // A failed read/claim does not prove that the known checkpoint vanished.
    // Retain its identity so cleanup must confirm ownership and deletion.
    this.checkpointSessionId = c.session.id;
    this.patch({ busy: 'restoring', taskStarted: performance.now() });
    try {
      const latest = await this.repo.load();
      if (!currentRestore()) return;
      if (latest.status !== 'candidate' || latest.session.id !== c.session.id) {
        this.patch({ candidate: latest, busy: null, notice: content.recovery.revoked });
        return;
      }
      if (needsOriginalLanguage(latest.session)) {
        this.patch({ candidate: latest, busy: null });
        return;
      }
      c = latest;
      const claimedLease = await this.repo.claim(c.session, force);
      const claimedEpoch = this.repo.epoch;
      if (!currentRestore()) {
        if (claimedLease) await this.repo.release(c.session.id, claimedEpoch).catch(() => {});
        return;
      }
      if (!claimedLease) {
        this.patch({ locked: true, busy: null });
        return;
      }
      this.checkpointSessionId = c.session.id;
      const claimed = await this.repo.load();
      if (!currentRestore()) {
        await this.repo.release(c.session.id, claimedEpoch).catch(() => {});
        return;
      }
      if (claimed.status !== 'candidate' || claimed.session.id !== c.session.id) {
        this.patch({ candidate: claimed, busy: null, notice: content.recovery.revoked });
        return;
      }
      c = claimed;
    } catch {
      if (!currentRestore()) return;
      this.storageAvailable = false;
      storageFailed = true;
      c = { ...c, session: { ...c.session, checkpointEnabled: false } };
    }
    // A saved checkpoint can predate a submitted request even when its last
    // write succeeded. Even admission/binding can have completed after this
    // snapshot, so a restored AI attempt cannot prove non-delivery.
    const possibleAi =
      mayHaveSubmittedAi(c.session) ||
      !!c.session.aiSessionId ||
      c.session.mode === 'ai' ||
      !!c.session.aiAdmissionOperationId;
    const disclosureChanged = possibleAi && !c.session.aiEverSent;
    const recovered = {
      ...c.session,
      aiEverSent: possibleAi,
      findings: evaluate(c.session.observations),
    };
    const copyContext =
      recovered.mode === 'ai' && !recovered.aiSessionId
        ? { ...recovered, mode: 'standard' as const }
        : recovered;
    const restoredCopy = restoreHistoryCopy(
      disclosureChanged ? { ...copyContext, contentVersion: undefined } : copyContext,
    );
    const s: Session = {
      ...recovered,
      // A previously downgraded standard run may still carry unplayed AI lines.
      // Retell those chapters locally when the reader chose another language.
      aiNarration: (recovered.locale ?? 'zh-CN') === uiLocale ? recovered.aiNarration : undefined,
      locale: uiLocale,
      epoch: restoringGeneration,
      contentVersion: content.boot.version,
      ruleVersion: RULE_VERSION,
      history: restoredCopy.history,
    };
    this.presenter.restore();
    this.patch({
      permissionResultPending: ['camera', 'microphone', 'geolocation'].includes(
        s.history.at(-1)?.scene ?? '',
      ),
      session: s,
      candidate: { status: 'none' },
      readOnly: false,
      locked: false,
      storage: s.checkpointEnabled ? 'saved' : 'memory',
      notice: storageFailed
        ? content.recovery.noStorage
        : disclosureChanged
          ? content.recovery.aiTransmissionUnknown
          : restoredCopy.updated
            ? content.recovery.copyUpdated
            : content.recovery.restoreOmitted,
    });
    this.scheduleExpiry();
    if (s.mode === 'ai' && !s.aiSessionId) {
      this.session({ mode: 'standard', aiJob: undefined });
      this.patch({
        busy: null,
        notice: `${content.recovery.aiUnbound} ${content.recovery.aiTransmissionUnknown}`,
      });
    } else if (s.mode === 'ai') {
      await this.runtimeReady;
      if (!this.valid(restoringGeneration)) return;
      const t = this.begin('ai');
      try {
        const remote = await readAiState<any>('/api/ai/session', t.signal);
        if (!this.valid(t.generation)) return;
        // A response can finish decoding after cancellation. The stopped AI
        // read must still reach the ordinary local recovery below, including
        // its reading gate; only an invalidated session should return early.
        if (t.signal.aborted) throw new DOMException('cancelled', 'AbortError');
        if (s.aiSessionId && remote.id !== s.aiSessionId) throw new ApiError('SESSION', 409);
        if (
          remote.policyVersion !== this.state.runtime.policyVersion ||
          remote.policyVersion !== s.policyVersion
        ) {
          this.session({ mode: 'standard' });
          this.patch({ notice: content.errors.CONSENT });
        } else {
          this.session({
            aiSessionId: remote.id,
            expiresAt: Math.min(s.expiresAt, remote.expiresAt),
          });
          this.scheduleExpiry();
          if (!this.active()) return;
          for (const job of remote.jobs ?? []) {
            const stage = job.stage as AiInput['stage'];
            if (!(AI_STAGES as readonly string[]).includes(stage)) continue;
            if (
              isPermissionAiStage(stage) &&
              (s.aiStages?.[stage]?.jobId !== job.id ||
                s.aiStages?.[stage]?.observationId !== job.observationId)
            )
              continue;
            if (s.aiStages?.[stage]?.status === 'fallback') continue;
            if (job.status === 'accepted') {
              this.mergeNarration(NarrationSchema.parse(job.result), true);
              this.markStage(stage, s.aiStages?.[stage]?.operationId ?? job.id, 'accepted', job.id);
            }
          }
          if (s.aiJob) {
            const job = (remote.jobs ?? []).find(
              (j: any) => j.id === s.aiJob?.id || j.stage === s.aiJob?.stage,
            );
            if (job && ['running', 'queued'].includes(job.status)) {
              const ai = await this.poll(job, t.signal, t.generation);
              if (!this.valid(t.generation)) return;
              if (t.signal.aborted) throw new DOMException('cancelled', 'AbortError');
              if (ai) {
                this.mergeNarration(ai, true);
                this.markStage(
                  job.stage,
                  s.aiStages?.[job.stage as AiInput['stage']]?.operationId ?? job.id,
                  'accepted',
                  job.id,
                );
              }
            } else if (job?.status === 'uncertain') this.report(aiJobError(job));
            else if (job?.status === 'failed') {
              this.markStage(
                job.stage,
                s.aiStages?.[job.stage as AiInput['stage']]?.operationId ?? job.id,
                'fallback',
                job.id,
              );
              this.report(aiJobError(job));
            }
            this.session({ aiJob: undefined });
          }
        }
      } catch (e) {
        if (this.valid(t.generation)) {
          this.session({ mode: 'standard', aiJob: undefined });
          if (t.signal.aborted) {
            this.patch({ error: '' });
            this.verificationNotice(content.task.cancelled);
          } else this.report(e);
        }
      } finally {
        if (this.valid(t.generation) && this.current(t.signal)) this.patch({ busy: null });
      }
    } else this.patch({ busy: null });
    if (!this.valid(restoringGeneration)) return;
    if (
      this.state.session?.mode === 'ai' &&
      this.state.session.aiDisclosureVersion !== AI_FACTS_VERSION
    ) {
      this.session({ mode: 'standard' });
      this.patch({ notice: content.recovery.aiDisclosureChanged });
    }
    const restored = this.state.session!;
    // Finish only already collected work. Recovery never starts a probe or paid stage.
    if (restored.stage === 'permissions' && restored.permissionPending) {
      const kind = restored.permissionPending;
      const receipt = restored.consentReceipts?.findLast((r) => r.scope === `permission.${kind}`);
      const previous = restored.observations[kind];
      // Opening the site's confirmation dialog is not an experiment. Only a
      // saved accepted click newer than its last result proves an unfinished one.
      const interrupted =
        receipt?.accepted && (!previous || receipt.recordedAt > Date.parse(previous.observedAt));
      if (interrupted) {
        this.session({ permissionPending: undefined });
        const observations = {
          ...restored.observations,
          [kind]: {
            id: newId(),
            probeId: kind,
            scope: `permission.${kind}` as const,
            status: 'cancelled' as const,
            reasonCode: 'interrupted',
            source:
              kind === 'geolocation'
                ? 'Geolocation.getCurrentPosition'
                : 'MediaDevices.getUserMedia / MediaStreamTrack.getSettings',
            observedAt: new Date(receipt.recordedAt).toISOString(),
            snapshotId: newId(),
            durationMs: 0,
            semantics: 'reported' as const,
            sensitivity: 'sensitive' as const,
          },
        };
        this.session({ observations, findings: evaluate(observations) });
        this.append(kind, { scenes: [] });
      } else if (
        previous &&
        !restored.history.some(
          (b) => b.scene === kind && b.observations.some((o) => o.id === previous.id),
        )
      ) {
        this.session({ permissionPending: undefined });
        this.append(kind, { scenes: [] });
      }
    }
    if (
      restored.stage === 'local' &&
      !restored.history.length &&
      Object.keys(restored.observations).length
    )
      this.append('identity');
    if (restored.stage === 'network' && !restored.history.some((b) => b.scene === 'network')) {
      if (!restored.observations.network)
        this.session({
          observations: {
            ...restored.observations,
            network: {
              id: newId(),
              probeId: 'network',
              scope: 'network_observation',
              status: 'cancelled',
              reasonCode: 'interrupted',
              source: 'Same-origin POST /api/observe/network',
              observedAt: new Date(restored.createdAt).toISOString(),
              snapshotId: newId(),
              durationMs: 0,
              semantics: 'reported',
              sensitivity: 'sensitive',
            },
          },
        });
      this.append('network');
    }
    if (restored.stage === 'summary') {
      const current = this.state.session!;
      const hasPermissionSummary =
        current.history.some((b) => b.scene === 'permissions_summary') ||
        current.aiNarration?.scenes.some((x) => x.sceneId === 'permissions_summary');
      if (hasPermissionSummary) this.append('permissions_summary');
      // An already displayed permission report remains at its reply gate. Restore may
      // finish the final report only if that stage had already been explicitly started.
      if (
        !hasPermissionSummary ||
        current.aiStages?.summary ||
        current.history.some((b) => b.scene === 'summary')
      )
        this.append('summary');
    }
    this.presenter.skip(true);
    await this.persist();
  }
  async discard() {
    if (this.state.session || (this.state.busy && this.state.busy !== 'restoring')) return false;
    const generation = ++this.generation;
    this.aborter?.abort();
    this.patch({ busy: 'cleanup', taskStarted: performance.now() });
    const current = () =>
      this.generation === generation && this.state.busy === 'cleanup' && !this.state.session;
    try {
      return await this.discardCandidate(current);
    } finally {
      if (current()) this.patch({ busy: null });
    }
  }
  private async discardCandidate(current: () => boolean) {
    const c = this.state.candidate;
    if (c.status === 'candidate') {
      if (c.session.aiSessionId) {
        try {
          await api('/api/session', 'DELETE', { expectedSessionId: c.session.aiSessionId });
        } catch {
          if (current()) this.patch({ notice: content.cleanup.unconfirmed });
        }
      }
    }
    if (!current()) return false;
    if (c.status === 'candidate' || c.status === 'incompatible') {
      try {
        const deleted = await this.repo.revoke(
          c.status === 'candidate' ? c.session.id : undefined,
          true,
        );
        if (!current()) return false;
        if (!deleted) {
          this.patch({ notice: content.recovery.revoked });
          return false;
        }
      } catch {
        if (current()) this.patch({ notice: content.cleanup.localUnconfirmed });
        return false;
      }
    }
    this.patch({ candidate: { status: 'none' }, locked: false });
    return true;
  }
  async end() {
    const s = this.state.session;
    if (!s || s.closed) return;
    this.generation++;
    this.aborter?.abort();
    this.presenter.skip(true);
    clearTimeout(this.expiryTimer);
    this.session({ closed: true, stage: 'review', aiJob: undefined });
    this.patch({ busy: 'cleanup', taskStarted: performance.now() });
    const resources: Session['cleanup'] = [];
    const previousLocal = s.cleanup.find((item) => item.resource === 'local');
    const previousServer = s.cleanup.find((item) => item.resource === 'server');
    let mayDeleteServer = true;
    try {
      if (previousLocal && ['confirmed_deleted', 'not_created'].includes(previousLocal.status)) {
        resources.push(previousLocal);
      } else if (s.checkpointEnabled || this.checkpointSessionId === s.id) {
        await this.saveQueue;
        const ok = await this.repo.revoke(s.id);
        mayDeleteServer = ok;
        if (ok && this.checkpointSessionId === s.id) this.checkpointSessionId = undefined;
        resources.push({ resource: 'local', status: ok ? 'confirmed_deleted' : 'unconfirmed' });
      } else resources.push({ resource: 'local', status: 'not_created' });
    } catch {
      mayDeleteServer = false;
      resources.push({ resource: 'local', status: 'failed' });
    }
    if (previousServer && ['confirmed_deleted', 'not_created'].includes(previousServer.status)) {
      resources.push(...s.cleanup.filter((item) => !['local', 'provider'].includes(item.resource)));
    } else if (s.aiSessionId && mayDeleteServer) {
      try {
        const r = await api<any>('/api/session', 'DELETE', { expectedSessionId: s.aiSessionId });
        resources.push(...r.resources);
      } catch {
        resources.push({ resource: 'server', status: 'unconfirmed', expiresAt: s.expiresAt });
      }
    } else if (s.aiSessionId || s.mode === 'ai' || s.aiAdmissionOperationId) {
      resources.push({ resource: 'server', status: 'unconfirmed', expiresAt: s.expiresAt });
    } else resources.push({ resource: 'server', status: 'not_created' });
    if (mayHaveSubmittedAi(s)) resources.push({ resource: 'provider', status: 'external_policy' });
    if (
      s.consentReceipts?.some(
        (receipt) => receipt.scope === 'geolocation_lookup' && receipt.accepted,
      )
    )
      resources.push({ resource: 'locationProvider', status: 'external_policy' });
    if (this.state.session?.id === s.id && this.state.session.closed) {
      this.session({ cleanup: resources });
      this.patch({ busy: null, notice: content.cleanup.ended, storage: 'memory' });
    }
  }
  async retryCleanup() {
    const s = this.state.session;
    if (!s?.closed || this.state.busy) return;
    this.session({ closed: false });
    await this.end();
  }
  async clear() {
    const sessionId = this.state.session?.id;
    clearTimeout(this.expiryTimer);
    clearTimeout(this.viewportTimer);
    if (this.state.session && !this.state.session.closed && !this.state.readOnly) await this.end();
    if (this.state.session?.id !== sessionId) return;
    const unconfirmed = !this.state.readOnly && cleanupUnconfirmed(this.state.session);
    this.generation++;
    this.aborter?.abort();
    this.presenter.restore();

    this.patch({
      session: null,
      candidate: { status: 'none' },
      busy: null,
      readOnly: false,
      notice: unconfirmed ? content.cleanup.clearedUnconfirmed : '',
      error: '',
    });
  }
  setFast(fast: boolean) {
    this.patch({ fast });
    if (fast) this.presenter.skip();
  }
  rejectGuess(blockId: string, topic: GuessTopic, rejected = true): boolean {
    if (!this.active() || this.state.busy || get(this.presenter.store).phase !== 'ready')
      return false;
    const s = this.state.session!;
    const block = s.history.find((item) => item.id === blockId);
    if (!block || !blockGuessTopics(block).includes(topic)) return false;
    const previous = normalizeRejected(s.rejectedGuesses);
    const next = normalizeRejected(
      rejected ? [...previous, topic] : previous.filter((item) => item !== topic),
    );
    if (JSON.stringify(previous) === JSON.stringify(next)) return true;
    const history = s.history.map((item) => {
      if (item.scene !== 'summary') return item;
      const observations = Object.fromEntries(item.observations.map((o) => [o.probeId, o]));
      const fresh = compose('summary', observations, evaluate(observations), s.aiNarration, {
        mode: s.mode,
        seed: s.seed,
        aiEverSent: mayHaveSubmittedAi(s),
        rejectedGuesses: next,
      });
      return {
        ...fresh,
        id: item.id,
        snapshotId: item.snapshotId,
        durationMs: item.durationMs,
        restored: item.restored,
      };
    });
    this.session({ rejectedGuesses: next, history });
    if (s.history.at(-1)?.scene === 'summary') this.presenter.restore();
    void this.persist();
    return true;
  }
  viewport(v: Session['viewport']) {
    this.session({ viewport: v });
    clearTimeout(this.viewportTimer);
    if (this.active())
      this.viewportTimer = setTimeout(() => {
        void this.persist();
      }, publicConfig.checkpointDebounceMs);
  }
  async suspend(release = true) {
    const sessionId = this.state.session?.id;
    const epoch = this.repo.epoch;
    clearTimeout(this.viewportTimer);
    await this.persist();
    if (release && this.storageAvailable) await this.repo.release(sessionId, epoch);
  }
  destroy() {
    if (this.destroyed) return;
    const sessionId = this.state.session?.id;
    const epoch = this.repo.epoch;
    this.destroyed = true;
    this.generation++;
    this.runtimeAborter?.abort();
    this.aborter?.abort();
    this.presenter.stop();
    clearInterval(this.heartbeat);
    clearTimeout(this.viewportTimer);
    clearTimeout(this.expiryTimer);
    // Already queued snapshots still need the writer lease. Release only after
    // they settle; callbacks and new work are stopped immediately above.
    void this.saveQueue
      .catch(() => {})
      .then(() => this.repo.release(sessionId, epoch))
      .catch(() => {})
      .finally(() => this.repo.close());
  }
}
