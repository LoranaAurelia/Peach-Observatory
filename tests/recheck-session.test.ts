import test from 'node:test';
import assert from 'node:assert/strict';
import { get } from 'svelte/store';
import { SessionController } from '../apps/web/src/session';
import { AI_FACTS_VERSION, newId, type Session } from '../packages/contracts';
import { content } from '../packages/story/content';
import { RULE_VERSION } from '../packages/rules';
import { compose } from '../packages/story/composer';

function recovery(stage: 'local' | 'network' | 'summary') {
  const now = Date.now();
  const session: Session = {
    id: newId(),
    epoch: 1,
    createdAt: now,
    expiresAt: now + 60000,
    stage,
    localIndex: stage === 'local' ? 0 : 4,
    mode: 'ai',
    history: [],
    observations:
      stage === 'local'
        ? {
            memory: {
              id: newId(),
              probeId: 'memory',
              scope: 'client_local',
              status: 'ok',
              value: 8,
              source: 'fictional fixture',
              observedAt: new Date(now).toISOString(),
              snapshotId: newId(),
              durationMs: 0,
              semantics: 'reported',
              sensitivity: 'ordinary',
            },
          }
        : {},
    findings: [],
    checkpointEnabled: false,
    networkConsent: stage === 'network',
    aiEverSent: true,
    aiSessionId: newId(),
    aiDisclosureVersion: AI_FACTS_VERSION,
    policyVersion: '2026-11-04',
    cleanup: [],
    closed: false,
    seed: 1,
    viewport: { following: true },
    contentVersion: content.boot.version,
    ruleVersion: RULE_VERSION,
  };
  const candidate = { status: 'candidate' as const, session, savedAt: now };
  const engine = new SessionController();
  engine.store.update((view) => ({ ...view, initialized: true, fast: true, candidate }));
  engine.repo.load = async () => candidate;
  engine.repo.claim = async () => true;
  return { engine, session };
}

for (const stage of ['local', 'network', 'summary'] as const)
  test(`cancelling a late AI recovery response still completes the ${stage} reading state`, async () => {
    const { engine, session } = recovery(stage);
    const originalFetch = globalThis.fetch;
    const requests: string[] = [];
    globalThis.fetch = async (path, options) => {
      requests.push(`${options?.method} ${path}`);
      assert.equal(path, '/api/ai/session');
      // Model a response whose bytes are already available when cancellation
      // wins, so the transport's promise can still settle successfully.
      const response = Response.json({
        id: session.aiSessionId,
        expiresAt: session.expiresAt,
        policyVersion: session.policyVersion,
        jobs: [],
      });
      engine.cancel();
      return response;
    };
    try {
      await engine.restore();
      const view = get(engine.store);
      assert.equal(view.session?.mode, 'standard');
      assert.equal(view.session?.history.at(-1)?.scene, stage === 'local' ? 'identity' : stage);
      assert.equal(view.busy, null);
      assert.equal(view.error, '', 'visitor cancellation is not a network failure');
      assert.match(view.notice, new RegExp(content.task.cancelled));
      assert.equal(get(engine.presenter.store).phase, 'ready');
      assert.deepEqual(requests, ['GET /api/ai/session'], 'recovery never starts a paid stage');
    } finally {
      engine.destroy();
      globalThis.fetch = originalFetch;
    }
  });

test('an abort-rejected recovery read has the same completed ordinary-mode outcome', async () => {
  const { engine } = recovery('summary');
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => {
    engine.cancel();
    throw new DOMException('aborted', 'AbortError');
  };
  try {
    await engine.restore();
    const view = get(engine.store);
    assert.equal(view.session?.mode, 'standard');
    assert.equal(view.session?.history.at(-1)?.scene, 'summary');
    assert.equal(view.busy, null);
    assert.equal(view.error, '');
    assert.match(view.notice, new RegExp(content.task.cancelled));
  } finally {
    engine.destroy();
    globalThis.fetch = originalFetch;
  }
});

test('cancelling AI recovery retains the unread permission-summary gate before the final report', async () => {
  const { engine, session } = recovery('summary');
  const block = compose('permissions_summary', {}, []);
  session.history = [block];
  const originalFetch = globalThis.fetch;
  const requests: string[] = [];
  globalThis.fetch = async (path, options) => {
    requests.push(`${options?.method} ${path}`);
    engine.cancel();
    return Response.json({
      id: session.aiSessionId,
      expiresAt: session.expiresAt,
      policyVersion: session.policyVersion,
      jobs: [],
    });
  };
  try {
    await engine.restore();
    assert.deepEqual(
      get(engine.store).session?.history.map((item) => item.scene),
      ['permissions_summary'],
    );
    assert.equal(get(engine.store).session?.mode, 'standard');
    await engine.next(block.id);
    assert.deepEqual(
      get(engine.store).session?.history.map((item) => item.scene),
      ['permissions_summary', 'summary'],
    );
    assert.deepEqual(requests, ['GET /api/ai/session']);
  } finally {
    engine.destroy();
    globalThis.fetch = originalFetch;
  }
});

test('cancelling a recovered running AI job stops polling and completes the existing report without a paid retry', async () => {
  const { engine, session } = recovery('summary');
  const jobId = newId();
  session.aiJob = { id: jobId, stage: 'summary' };
  session.aiStages = { summary: { operationId: jobId, jobId, status: 'submitted' } };
  const originalFetch = globalThis.fetch;
  const requests: string[] = [];
  globalThis.fetch = async (path, options) => {
    requests.push(`${options?.method} ${path}`);
    if (path === '/api/ai/cancel') return Response.json({});
    assert.equal(path, '/api/ai/session');
    return Response.json({
      id: session.aiSessionId,
      expiresAt: session.expiresAt,
      policyVersion: session.policyVersion,
      jobs: [{ id: jobId, stage: 'summary', status: 'running' }],
    });
  };
  try {
    const restoring = engine.restore();
    // Let the actual poll loop enter its abortable delay, without waiting for
    // the wall-clock polling interval or replacing the polling implementation.
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(get(engine.store).busy, 'ai');
    engine.cancel();
    await restoring;
    const view = get(engine.store);
    assert.equal(view.session?.mode, 'standard');
    assert.equal(view.session?.history.at(-1)?.scene, 'summary');
    assert.equal(view.session?.aiStages?.summary?.status, 'fallback');
    assert.equal(view.session?.aiJob, undefined);
    assert.equal(view.busy, null);
    assert.equal(view.error, '');
    assert.match(view.notice, new RegExp(content.task.cancelled));
    assert.deepEqual(requests, ['GET /api/ai/session', 'POST /api/ai/cancel']);
  } finally {
    engine.destroy();
    globalThis.fetch = originalFetch;
  }
});
