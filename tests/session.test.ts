import { readPresentation } from './read-presentation';
import { sessionLifetime } from './session-lifetime';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { get } from 'svelte/store';
import { SessionController } from '../apps/web/src/session';
import { content } from '../packages/story/content';
import { compose } from '../packages/story/composer';
import { newId, AI_FACTS_VERSION, type Session } from '../packages/contracts';
const fixture = (): Session => ({
  id: newId(),
  epoch: 1,
  ...sessionLifetime(),
  stage: 'network_gate',
  localIndex: 4,
  mode: 'standard',
  history: [],
  observations: {},
  findings: [],
  checkpointEnabled: false,
  networkConsent: false,
  aiEverSent: false,
  aiDisclosureVersion: AI_FACTS_VERSION,
  cleanup: [],
  closed: false,
  seed: 1,
  viewport: { following: true },
});
const engine = () => {
  const e = new SessionController();
  e.store.update((s) => ({ ...s, initialized: true, session: fixture(), fast: true }));
  return e;
};
test('repeated finish action produces exactly one summary', async () => {
  const e = engine();
  try {
    await Promise.all([e.finish(), e.finish()]);
    assert.equal(get(e.store).session?.history.length, 1);
    assert.equal(get(e.store).session?.history[0].scene, 'summary');
  } finally {
    e.presenter.stop();
    e.repo.close();
  }
});
test('ending while a network response is pending rejects the late result', async () => {
  const e = engine();
  const original = globalThis.fetch;
  let done!: (r: Response) => void;
  globalThis.fetch = () => new Promise((r) => (done = r));
  try {
    const network = e.network(true);
    await new Promise((r) => setTimeout(r, 0));
    assert.equal(get(e.store).busy, 'network');
    await e.end();
    done(
      new Response(JSON.stringify({ ip: '198.51.100.1', observedAt: new Date().toISOString() }), {
        status: 200,
      }),
    );
    await network;
    assert.equal(get(e.store).session?.closed, true);
    assert.equal(get(e.store).session?.observations.network, undefined);
    assert.equal(get(e.store).session?.history.length, 0);
  } finally {
    globalThis.fetch = original;
    e.presenter.stop();
    e.repo.close();
  }
});
test('network authorization immediately locks actions before storage resolves', async () => {
  const e = engine();
  const original = globalThis.fetch;
  globalThis.fetch = async () => new Response('{}');
  try {
    const pending = e.network(true);
    assert.equal(get(e.store).busy, 'network');
    await e.network(true);
    await pending;
    assert.equal(get(e.store).session?.history.length, 1);
  } finally {
    globalThis.fetch = original;
    e.presenter.stop();
    e.repo.close();
  }
});

test('stale network and permission actions cannot cross a session gate', async () => {
  const e = engine();
  let calls = 0;
  const original = globalThis.fetch;
  globalThis.fetch = async () => {
    calls++;
    return new Response('{}');
  };
  try {
    e.store.update((v) => ({ ...v, session: { ...v.session!, stage: 'local' } }));
    await e.network(true);
    await e.preparePermission('camera');
    await e.permission('camera');
    assert.equal(calls, 0);
    assert.equal(get(e.store).session?.permissionPending, undefined);
    assert.equal(get(e.store).session?.networkConsent, false);
  } finally {
    globalThis.fetch = original;
    e.destroy();
  }
});
test('absolute expiry is enforced before starting new actions, without waiting for heartbeat', async () => {
  const e = engine();
  e.store.update((v) => ({ ...v, session: { ...v.session!, expiresAt: Date.now() - 1 } }));
  await e.network(true);
  assert.equal(get(e.store).readOnly, true);
  assert.equal(get(e.store).session?.observations.network, undefined);
  e.destroy();
});
test('network cancellation remains a cancelled evidence block', async () => {
  const e = engine();
  const original = globalThis.fetch;
  globalThis.fetch = async (_, init) =>
    new Promise((_, reject) => {
      init?.signal?.addEventListener(
        'abort',
        () => reject(new DOMException('cancelled', 'AbortError')),
        { once: true },
      );
    });
  try {
    const task = e.network(true);
    await new Promise((r) => setTimeout(r, 0));
    e.cancel();
    await task;
    assert.equal(get(e.store).session?.observations.network.status, 'cancelled');
    assert.equal(get(e.store).session?.history.length, 1);
    assert.equal(get(e.store).busy, null);
  } finally {
    globalThis.fetch = original;
    e.destroy();
  }
});
test('restoring interrupted network work never makes a second request', async () => {
  const e = engine();
  const s = { ...fixture(), stage: 'network' as const, networkConsent: true };
  e.store.update((v) => ({
    ...v,
    session: null,
    candidate: { status: 'candidate', session: s, savedAt: Date.now() },
  }));
  e.repo.load = async () => ({ status: 'candidate', session: s, savedAt: Date.now() });
  e.repo.claim = async () => true;
  let calls = 0;
  const original = globalThis.fetch;
  globalThis.fetch = async () => {
    calls++;
    return new Response('{}');
  };
  try {
    await e.restore();
    assert.equal(calls, 0);
    assert.equal(get(e.store).session?.stage, 'network');
    assert.equal(get(e.store).session?.observations.network.status, 'cancelled');
    assert.equal(get(e.store).session?.history.at(-1)?.scene, 'network');
  } finally {
    globalThis.fetch = original;
    e.destroy();
  }
});
test('accepted local narration survives recovery for unplayed chapters without rewriting history', async () => {
  const e = engine();
  const first = compose('identity', {}, []);
  const s: Session = {
    ...fixture(),
    stage: 'local',
    localIndex: 0,
    mode: 'ai',
    aiSessionId: newId(),
    policyVersion: '2026-11-04',
    history: [first],
    contentVersion: content.boot.version,
    observations: {
      viewport: {
        id: newId(),
        probeId: 'viewport',
        scope: 'client_local',
        status: 'ok',
        value: { width: 390, height: 844 },
        source: 'recovery fixture',
        observedAt: new Date().toISOString(),
        snapshotId: newId(),
        durationMs: 0,
        semantics: 'measured',
        sensitivity: 'ordinary',
      },
    },
    aiNarration: {
      scenes: [
        {
          sceneId: 'display',
          intro: '咱继续看看这扇窗口。',
          outro: '接着再看看其他线索。',
          factRefs: ['viewport'],
          findingRefs: [],
          analysis: [
            {
              text: '这扇视口只有390像素宽，界面可用的横向空间比较紧。',
              factRefs: ['viewport'],
              findingRefs: [],
            },
          ],
        },
      ],
    },
  };
  e.store.update((v) => ({
    ...v,
    session: null,
    candidate: { status: 'candidate', session: s, savedAt: Date.now() },
  }));
  e.repo.load = async () => ({ status: 'candidate', session: s, savedAt: Date.now() });
  e.repo.claim = async () => true;
  const original = globalThis.fetch;
  const requests: string[] = [];
  globalThis.fetch = async (path, init) => {
    requests.push(`${init?.method} ${path}`);
    return new Response(
      JSON.stringify({
        id: s.aiSessionId,
        expiresAt: s.expiresAt,
        policyVersion: s.policyVersion,
        jobs: [],
      }),
    );
  };
  try {
    await e.restore();
    await e.next(first.id);
    const restored = get(e.store).session!;
    assert.deepEqual(restored.history[0].lines, first.lines);
    assert.equal(restored.history[1].narrationSource, 'ai');
    assert.equal(restored.history[1].lines[0], '咱继续看看这扇窗口。');
    assert.deepEqual(requests, ['GET /api/ai/session']);
  } finally {
    globalThis.fetch = original;
    e.destroy();
  }
});
test('uncertain AI submission keeps its original reference and reads status without generating twice', async () => {
  const e = engine();
  const original = globalThis.fetch;
  const originalDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    value: Object.assign(new EventTarget(), { hidden: false }),
  });
  e.store.update((v) => ({
    ...v,
    session: { ...v.session!, mode: 'ai', aiSessionId: newId(), policyVersion: '2026-11-04' },
  }));
  const requests: { path: string; method: string }[] = [];
  globalThis.fetch = async (path, options) => {
    requests.push({ path: String(path), method: options?.method ?? 'GET' });
    throw new TypeError('lost response');
  };
  try {
    await e.finish();
    const s = get(e.store).session!;
    assert.equal(requests.filter((request) => request.method === 'POST').length, 1);
    assert.ok(requests.some((request) => request.method === 'GET'));
    assert.ok(
      requests
        .filter((request) => request.method === 'GET')
        .every((request) => request.path === `/api/ai/stages/${s.aiStages?.summary?.operationId}`),
    );
    assert.equal(s.aiStages?.summary?.status, 'uncertain');
    assert.equal(s.aiJob?.id, s.aiStages?.summary?.operationId);
    assert.equal(s.history.at(-1)?.narrationSource, 'template');
    const settledRequestCount = requests.length;
    await e.finish();
    assert.equal(requests.length, settledRequestCount);
  } finally {
    globalThis.fetch = original;
    if (originalDocument) Object.defineProperty(globalThis, 'document', originalDocument);
    else Reflect.deleteProperty(globalThis, 'document');
    e.destroy();
  }
});
test('page suspension flushes a pending checkpoint before releasing the writer lease', async () => {
  const e = engine();
  let released = false;
  let flush!: () => void;
  (e as any).storageAvailable = true;
  e.persist = () =>
    new Promise<void>((resolve) => {
      flush = resolve;
    });
  e.repo.release = async () => {
    released = true;
  };
  const task = e.suspend();
  assert.equal(released, false);
  flush();
  await task;
  assert.equal(released, true);
  e.destroy();
});

test('finishing an in-flight AI report cancels the existing job and does not start another paid stage', async () => {
  const e = engine(),
    original = globalThis.fetch,
    operationId = newId(),
    sid = newId();
  e.store.update((v) => ({
    ...v,
    busy: 'ai',
    session: {
      ...v.session!,
      mode: 'ai',
      aiSessionId: sid,
      aiJob: { id: operationId, stage: 'local' },
      aiStages: { local: { operationId, status: 'submitted' } },
    },
  }));
  const calls: { path: string; body: any }[] = [];
  globalThis.fetch = async (path, init) => {
    calls.push({ path: String(path), body: JSON.parse(String(init?.body)) });
    return new Response('{}');
  };
  try {
    await e.finish();
    assert.deepEqual(calls, [{ path: '/api/ai/cancel', body: { expectedSessionId: sid } }]);
    assert.equal(get(e.store).session?.history.at(-1)?.scene, 'summary');
    assert.equal(get(e.store).session?.history.at(-1)?.narrationSource, 'template');
    assert.equal(get(e.store).session?.aiStages?.local?.status, 'fallback');
  } finally {
    globalThis.fetch = original;
    e.destroy();
  }
});
test('permission history capacity is enforced before requesting a new device', async () => {
  const e = engine(),
    block = compose('camera', {}, []);
  e.store.update((v) => ({
    ...v,
    session: {
      ...v.session!,
      stage: 'permissions',
      history: Array.from({ length: 157 }, () => ({ ...block, id: newId() })),
    },
  }));
  try {
    await e.preparePermission('camera');
    assert.equal(get(e.store).permissionReady, false);
    assert.equal(get(e.store).session?.permissionPending, undefined);
    assert.ok(get(e.store).notice);
  } finally {
    e.destroy();
  }
});
test('permissions narration waits for a fresh reply before submitting the final AI stage', async () => {
  const e = engine(),
    original = globalThis.fetch;
  const originalDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    value: Object.assign(new EventTarget(), { hidden: false }),
  });
  const camera = {
    id: newId(),
    probeId: 'camera',
    scope: 'permission.camera' as const,
    status: 'unavailable' as const,
    source: 'fixture',
    observedAt: new Date().toISOString(),
    snapshotId: newId(),
    durationMs: 0,
    semantics: 'reported' as const,
    sensitivity: 'sensitive' as const,
  };
  e.store.update((v) => ({
    ...v,
    session: {
      ...v.session!,
      stage: 'permissions',
      mode: 'ai',
      aiSessionId: newId(),
      policyVersion: '2026-11-04',
      observations: { camera },
    },
  }));
  const stages: string[] = [];
  globalThis.fetch = async (_, init) => {
    const input = JSON.parse(String(init?.body));
    stages.push(input.stage);
    return new Response(
      JSON.stringify({
        id: input.operationId,
        stage: input.stage,
        status: 'accepted',
        result: {
          scenes: input.sceneIds.map((sceneId: string) => ({
            sceneId,
            intro: 'An accepted introduction',
            outro: 'An accepted ending',
            factRefs: [],
            findingRefs: [],
          })),
        },
      }),
    );
  };
  try {
    await e.finish();
    assert.deepEqual(stages, ['permissions']);
    const block = get(e.store).session!.history.at(-1)!;
    assert.equal(block.scene, 'permissions_summary');
    assert.equal(
      get(e.store).session?.history.some((b) => b.scene === 'summary'),
      false,
    );
    await e.next(block.id);
    assert.deepEqual(stages, ['permissions']); // Results still require a reading acknowledgment.
    readPresentation(e.presenter);
    await e.next(block.id);
    assert.deepEqual(stages, ['permissions', 'summary']);
    assert.equal(get(e.store).session?.history.at(-1)?.scene, 'summary');
  } finally {
    globalThis.fetch = original;
    if (originalDocument) Object.defineProperty(globalThis, 'document', originalDocument);
    else Reflect.deleteProperty(globalThis, 'document');
    e.destroy();
  }
});
test('restoring a permission-summary reply gate does not silently start or append the final report', async () => {
  const e = engine(),
    block = compose('permissions_summary', {}, []);
  const s = { ...fixture(), stage: 'summary' as const, history: [block] };
  e.store.update((v) => ({
    ...v,
    session: null,
    candidate: { status: 'candidate', session: s, savedAt: Date.now() },
  }));
  e.repo.load = async () => ({ status: 'candidate', session: s, savedAt: Date.now() });
  e.repo.claim = async () => true;
  try {
    await e.restore();
    assert.equal(get(e.store).session?.history.length, 1);
    assert.equal(get(e.store).session?.history.at(-1)?.scene, 'permissions_summary');
    await e.next(block.id);
    assert.equal(get(e.store).session?.history.at(-1)?.scene, 'summary');
  } finally {
    e.destroy();
  }
});

for (const errorCode of ['AI_INVALID', 'AI_OUTPUT_LIMIT'] as const)
  test(`confirmed ${errorCode} becomes fallback, clears its completed job and is never retried`, async () => {
    const e = engine(),
      original = globalThis.fetch;
    const originalDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
    Object.defineProperty(globalThis, 'document', {
      configurable: true,
      value: Object.assign(new EventTarget(), { hidden: false }),
    });
    e.store.update((v) => ({
      ...v,
      session: { ...v.session!, mode: 'ai', aiSessionId: newId(), policyVersion: '2026-11-04' },
    }));
    let calls = 0;
    globalThis.fetch = async () => {
      calls++;
      return Response.json({ id: 'failed-job', status: 'failed', errorCode });
    };
    try {
      await e.finish();
      const s = get(e.store).session!;
      assert.equal(s.aiStages?.summary?.status, 'fallback');
      assert.equal(s.aiJob, undefined);
      assert.equal(get(e.store).error, content.errors[errorCode]);
      assert.equal(s.history.at(-1)?.narrationSource, 'template');
      await e.finish();
      assert.equal(calls, 1);
    } finally {
      globalThis.fetch = original;
      if (originalDocument) Object.defineProperty(globalThis, 'document', originalDocument);
      else Reflect.deleteProperty(globalThis, 'document');
      e.destroy();
    }
  });
