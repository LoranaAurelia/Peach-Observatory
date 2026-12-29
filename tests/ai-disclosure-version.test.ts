import { sessionLifetime } from './session-lifetime';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { get } from 'svelte/store';
import { SessionController } from '../apps/web/src/session';
import { AI_FACTS_VERSION, newId, type Session } from '../packages/contracts';
import { checkpointSession } from '../packages/story/privacy';
import { content } from '../packages/story/content';

function environment() {
  const beforeFetch = globalThis.fetch,
    beforeDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    value: Object.assign(new EventTarget(), { hidden: false }),
  });
  return () => {
    globalThis.fetch = beforeFetch;
    if (beforeDocument) Object.defineProperty(globalThis, 'document', beforeDocument);
    else Reflect.deleteProperty(globalThis, 'document');
  };
}
function fixture(engine: SessionController, version?: string): Session {
  return {
    id: newId(),
    epoch: 1,
    ...sessionLifetime(),
    stage: 'summary',
    localIndex: 4,
    mode: 'ai',
    history: [],
    observations: {},
    findings: [],
    checkpointEnabled: false,
    networkConsent: false,
    aiEverSent: true,
    aiSessionId: newId(),
    aiDisclosureVersion: version,
    cleanup: [],
    closed: false,
    seed: 1,
    viewport: { following: true },
    policyVersion: get(engine.store).runtime.policyVersion,
    contentVersion: content.boot.version,
  };
}

test('only an explicitly selected AI start stamps the current model-data disclosure', async () => {
  const reset = environment();
  for (const mode of ['standard', 'ai'] as const) {
    const engine = new SessionController();
    engine.local = async () => {};
    engine.store.update((v) => ({
      ...v,
      initialized: true,
      runtime: { ...v.runtime, aiEnabled: true },
      fast: true,
    }));
    globalThis.fetch = async () => {
      throw new Error('admission fixture: no external service');
    };
    try {
      await engine.start(false, mode);
      assert.equal(
        get(engine.store).session?.aiDisclosureVersion,
        mode === 'ai' ? AI_FACTS_VERSION : undefined,
      );
    } finally {
      engine.destroy();
    }
  }
  reset();
});

for (const version of [undefined, 'previous-scope'])
  test(`old disclosure ${String(version)} never sends an expanded stage`, async () => {
    const reset = environment(),
      engine = new SessionController();
    const session = fixture(engine, version);
    engine.store.update((v) => ({ ...v, initialized: true, fast: true, session }));
    let calls = 0;
    globalThis.fetch = async () => {
      calls++;
      throw new Error('must not submit');
    };
    try {
      await (engine as any).narrate('summary', ['summary']);
      const result = get(engine.store);
      assert.equal(calls, 0);
      assert.equal(result.session?.mode, 'standard');
      assert.equal(result.session?.aiDisclosureVersion, version, 'no automatic opt-in migration');
      assert.equal(result.notice, content.recovery.aiDisclosureChanged);
      assert.equal(
        result.session?.aiSessionId,
        session.aiSessionId,
        'cleanup ownership remains intact',
      );
      assert.equal(result.session?.aiEverSent, true);
    } finally {
      engine.destroy();
      reset();
    }
  });

test('old restoration may read accepted work but remains standard for all new stages', async () => {
  const reset = environment(),
    engine = new SessionController();
  const session = fixture(engine);
  const candidate = { status: 'candidate' as const, session, savedAt: Date.now() };
  engine.repo.load = async () => candidate;
  engine.repo.claim = async () => true;
  engine.store.update((v) => ({ ...v, initialized: true, fast: true, candidate }));
  const requests: string[] = [];
  globalThis.fetch = async (_path, init) => {
    requests.push(init?.method ?? 'GET');
    return Response.json({
      id: session.aiSessionId,
      expiresAt: session.expiresAt,
      policyVersion: session.policyVersion,
      jobs: [],
    });
  };
  try {
    await engine.restore();
    await (engine as any).narrate('summary', ['summary']);
    assert.deepEqual(requests, ['GET']);
    assert.equal(get(engine.store).session?.mode, 'standard');
    assert.equal(get(engine.store).session?.aiDisclosureVersion, undefined);
    assert.equal(get(engine.store).notice, content.recovery.aiDisclosureChanged);
  } finally {
    engine.destroy();
    reset();
  }
});

test('current explicit disclosure survives checkpoint and restoration without losing AI eligibility', async () => {
  const reset = environment(),
    engine = new SessionController();
  const session = fixture(engine, AI_FACTS_VERSION);
  const saved = checkpointSession(session);
  assert.equal(saved.aiDisclosureVersion, AI_FACTS_VERSION);
  const candidate = { status: 'candidate' as const, session: saved, savedAt: Date.now() };
  engine.repo.load = async () => candidate;
  engine.repo.claim = async () => true;
  engine.store.update((v) => ({ ...v, initialized: true, fast: true, candidate }));
  let posts = 0;
  globalThis.fetch = async (_path, init) =>
    init?.method === 'POST'
      ? (posts++,
        Response.json({
          id: newId(),
          status: 'accepted',
          result: {
            scenes: [
              {
                sceneId: 'summary',
                intro: '这次观察先收到这里。',
                outro: '已有线索还可以继续回看。',
                factRefs: [],
                findingRefs: [],
                analysis: [],
              },
            ],
          },
        }))
      : Response.json({
          id: session.aiSessionId,
          expiresAt: session.expiresAt,
          policyVersion: session.policyVersion,
          jobs: [],
        });
  try {
    await engine.restore();
    assert.equal(get(engine.store).session?.mode, 'ai');
    await (engine as any).narrate('summary', ['summary']);
    assert.equal(posts, 1);
    assert.equal(get(engine.store).session?.aiDisclosureVersion, AI_FACTS_VERSION);
  } finally {
    engine.destroy();
    reset();
  }
});
