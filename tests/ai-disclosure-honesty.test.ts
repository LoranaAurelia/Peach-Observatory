import { sessionLifetime } from './session-lifetime';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { get } from 'svelte/store';
import { SessionController } from '../apps/web/src/session';
import { compose } from '../packages/story/composer';
import { content } from '../packages/story/content';
import { newId, AI_FACTS_VERSION, type Session } from '../packages/contracts';

const fixture = (): Session => ({
  id: newId(),
  epoch: 1,
  ...sessionLifetime(),
  stage: 'summary',
  localIndex: 4,
  mode: 'ai',
  history: [compose('privacy', {}, [], undefined, { mode: 'standard', aiEverSent: false })],
  observations: {},
  findings: [],
  checkpointEnabled: true,
  networkConsent: false,
  aiEverSent: false,
  aiDisclosureVersion: AI_FACTS_VERSION,
  aiSessionId: newId(),
  cleanup: [],
  closed: false,
  seed: 1,
  viewport: { following: true },
  policyVersion: '2026-11-04',
  contentVersion: content.boot.version,
  aiStages: {},
});
const acceptedJob = (id = newId()) => ({
  id,
  stage: 'summary',
  status: 'accepted',
  result: {
    scenes: [
      {
        sceneId: 'summary',
        intro: '这次观察先到这里。',
        outro: '谢谢你陪咱来。',
        factRefs: [],
        findingRefs: [],
      },
    ],
  },
});
function restoreEngine(session: Session) {
  const engine = new SessionController();
  const candidate = { status: 'candidate' as const, session, savedAt: Date.now() };
  engine.store.update((view) => ({ ...view, initialized: true, fast: true, candidate }));
  engine.repo.load = async () => candidate;
  engine.repo.claim = async () => true;
  engine.repo.revoke = async () => true;
  return engine;
}
function browserEnvironment() {
  const oldFetch = globalThis.fetch;
  const oldDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    value: Object.assign(new EventTarget(), { hidden: false }),
  });
  return () => {
    globalThis.fetch = oldFetch;
    if (oldDocument) Object.defineProperty(globalThis, 'document', oldDocument);
    else Reflect.deleteProperty(globalThis, 'document');
  };
}
function assertDisclosed(engine: SessionController) {
  const state = get(engine.store).session!;
  assert.equal(
    state.aiEverSent,
    true,
    'A possible or evidenced model request must suppress the no-model-transfer claim',
  );
  assert.ok(state.history.some((block) => block.scene === 'privacy'));
  assert.ok(
    state.history
      .filter((block) => block.scene === 'privacy')
      .every((block) => !block.lines.join('\n').includes(content.variants.localBoundary)),
    'Restored privacy prose must not retain an unconditional local-only claim',
  );
}
async function assertProviderRetention(engine: SessionController) {
  await engine.end();
  assert.ok(
    get(engine.store).session!.cleanup.some(
      (item) => item.resource === 'provider' && item.status === 'external_policy',
    ),
    'Cleanup must retain the provider-policy boundary when submission is possible',
  );
}

test('failed second checkpoint write cannot hide a submitted and later recovered AI request', async () => {
  const reset = browserEnvironment();
  const before = new SessionController();
  let after: SessionController | undefined;
  const session = fixture();
  let saved: Session | undefined,
    writes = 0,
    submissions = 0;
  let remote = acceptedJob();
  before.store.update((view) => ({ ...view, initialized: true, fast: true, session }));
  (before as any).storageAvailable = true;
  before.repo.write = async (snapshot) => {
    if (++writes === 1) {
      saved = structuredClone(snapshot);
      return true;
    }
    throw new Error('quota_exceeded');
  };
  globalThis.fetch = async (_path, init) => {
    submissions++;
    remote = acceptedJob(JSON.parse(String(init?.body)).operationId);
    return Response.json(remote);
  };
  try {
    await (before as any).narrate('summary', ['summary']);
    assert.equal(submissions, 1);
    assert.equal(saved?.aiEverSent, false);
    assert.equal(saved?.aiStages?.summary?.status, 'prepared');
    assert.equal(get(before.store).session?.checkpointEnabled, false);
    after = restoreEngine(saved!);
    globalThis.fetch = async (_path, init) =>
      init?.method === 'DELETE'
        ? Response.json({ resources: [{ resource: 'server', status: 'confirmed_deleted' }] })
        : Response.json({
            id: session.aiSessionId,
            expiresAt: session.expiresAt,
            policyVersion: session.policyVersion,
            jobs: [remote],
          });
    await after.restore();
    assertDisclosed(after);
    assert.equal(get(after.store).session?.aiStages?.summary?.status, 'accepted');
    await assertProviderRetention(after);
  } finally {
    before.destroy();
    after?.destroy();
    reset();
  }
});

test('prepared AI checkpoint with unreachable server cannot claim no model transmission', async () => {
  const reset = browserEnvironment();
  const session = fixture();
  const operationId = newId();
  session.aiStages = { summary: { operationId, status: 'prepared' } };
  session.aiJob = { id: operationId, stage: 'summary' };
  const engine = restoreEngine(session);
  let postCount = 0;
  globalThis.fetch = async (_path, init) => {
    if (init?.method === 'POST') postCount++;
    throw new TypeError('fixture disconnected');
  };
  try {
    await engine.restore();
    assert.equal(get(engine.store).session?.mode, 'standard');
    assertDisclosed(engine);
    await assertProviderRetention(engine);
    assert.equal(postCount, 0, 'Restoration must not resubmit the uncertain stage');
  } finally {
    engine.destroy();
    reset();
  }
});

test('accepted remote work corrects a stale checkpoint with no local AI stage or job reference', async () => {
  const reset = browserEnvironment();
  const session = fixture();
  delete session.aiStages;
  delete session.aiJob;
  const engine = restoreEngine(session);
  const remote = acceptedJob();
  globalThis.fetch = async (_path, init) =>
    init?.method === 'DELETE'
      ? Response.json({ resources: [{ resource: 'server', status: 'confirmed_deleted' }] })
      : Response.json({
          id: session.aiSessionId,
          expiresAt: session.expiresAt,
          policyVersion: session.policyVersion,
          jobs: [remote],
        });
  try {
    await engine.restore();
    assertDisclosed(engine);
    assert.equal(get(engine.store).session?.aiStages?.summary?.jobId, remote.id);
    await assertProviderRetention(engine);
  } finally {
    engine.destroy();
    reset();
  }
});

test('a purely local restored session keeps its genuine no-model boundary', async () => {
  const reset = browserEnvironment();
  const session = {
    ...fixture(),
    mode: 'standard' as const,
    aiSessionId: undefined,
    aiStages: undefined,
  };
  const engine = restoreEngine(session);
  let networkCalls = 0;
  globalThis.fetch = async () => {
    networkCalls++;
    throw new Error('No request expected');
  };
  try {
    await engine.restore();
    await engine.end();
    assert.equal(get(engine.store).session?.aiEverSent, false);
    assert.equal(
      get(engine.store).session?.cleanup.some((item) => item.resource === 'provider'),
      false,
    );
    assert.equal(networkCalls, 0);
  } finally {
    engine.destroy();
    reset();
  }
});

test('an early unbound AI checkpoint retains possible transmission without adopting or resubmitting a server session', async () => {
  const reset = browserEnvironment();
  const session = fixture();
  session.stage = 'local';
  session.localIndex = 0;
  session.history = [];
  session.aiAdmissionOperationId = newId();
  delete session.aiSessionId;
  delete session.aiStages;
  delete session.aiJob;
  delete session.aiNarration;
  // This can be the last successful write: binding and stage writes may fail
  // after admission succeeds and before a later request reaches the provider.
  const engine = restoreEngine(session);
  let networkCalls = 0;
  globalThis.fetch = async () => {
    networkCalls++;
    throw new Error('Unbound recovery must not adopt an arbitrary cookie session');
  };
  try {
    await engine.restore();
    assert.equal(get(engine.store).session?.mode, 'standard');
    assert.equal(get(engine.store).session?.aiSessionId, undefined);
    assert.equal(
      get(engine.store).session?.aiEverSent,
      true,
      'An early checkpoint cannot prove that later admission and submission never happened',
    );
    await engine.finish();
    const summary = get(engine.store).session!.history.at(-1)!;
    assert.equal(summary.scene, 'summary');
    assert.equal(summary.narrationSource, 'template');
    assert.ok(!summary.lines.join('\n').includes(content.variants.localBoundary));
    await assertProviderRetention(engine);
    assert.equal(
      get(engine.store).session?.cleanup.find((item) => item.resource === 'server')?.status,
      'unconfirmed',
    );
    assert.equal(
      networkCalls,
      0,
      'No recovery lookup, new admission, paid stage, or cookie-only deletion is allowed',
    );
  } finally {
    engine.destroy();
    reset();
  }
});
