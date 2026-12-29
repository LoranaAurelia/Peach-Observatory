import { sessionLifetime } from './session-lifetime';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { get } from 'svelte/store';
import { IDBFactory } from 'fake-indexeddb';
import { SessionController } from '../apps/web/src/session';
import { content } from '../packages/story/content';
import { compose } from '../packages/story/composer';
import { newId, type Session } from '../packages/contracts';
import type { RecoveryCandidate } from '../apps/web/src/recovery/repository';
import { CheckpointRepository } from '../apps/web/src/recovery/repository';

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}
const fixture = (): Session => ({
  id: newId(),
  epoch: 1,
  ...sessionLifetime(),
  stage: 'local',
  localIndex: 0,
  mode: 'standard',
  history: [],
  observations: {},
  findings: [],
  checkpointEnabled: false,
  networkConsent: false,
  aiEverSent: false,
  cleanup: [],
  closed: false,
  seed: 1,
  viewport: { following: true },
});
const candidate = (session = fixture()): RecoveryCandidate => ({
  status: 'candidate',
  session,
  savedAt: Date.now(),
});
function make(session: Session | null = null) {
  const e = new SessionController();
  e.store.update((s) => ({ ...s, initialized: true, fast: true, session }));
  return e;
}

test('clear during runtime loading cannot resurrect a delayed AI start', async () => {
  const e = make(),
    runtime = deferred<void>();
  (e as any).runtimeReady = runtime.promise;
  let localCalls = 0;
  e.local = async () => {
    localCalls++;
  };
  try {
    const starting = e.start(false, 'ai');
    assert.equal(get(e.store).busy, 'starting');
    await e.clear();
    runtime.resolve();
    await starting;
    assert.equal(localCalls, 0);
    assert.equal(get(e.store).session, null);
    assert.equal(get(e.store).busy, null);
  } finally {
    e.destroy();
  }
});

test('a delayed failed startup lease cannot replace a newer in-memory investigation', async () => {
  const e = make(),
    lease = deferred<boolean>();
  (e as any).storageAvailable = true;
  e.repo.claim = () => lease.promise;
  e.repo.revoke = async () => true;
  e.repo.load = async () => candidate();
  let localCalls = 0;
  e.local = async () => {
    localCalls++;
  };
  try {
    const starting = e.start(true);
    const oldId = get(e.store).session!.id;
    await e.clear();
    await e.start(false);
    const nextId = get(e.store).session!.id;
    assert.notEqual(nextId, oldId);
    lease.resolve(false);
    await starting;
    assert.equal(get(e.store).session?.id, nextId);
    assert.equal(localCalls, 1);
    assert.equal(get(e.store).locked, false);
  } finally {
    e.destroy();
  }
});

test('clearing a pending recovery prevents its late database snapshot from resurrecting the session', async () => {
  const e = make(),
    read = deferred<RecoveryCandidate>(),
    saved = candidate();
  e.store.update((s) => ({ ...s, candidate: saved }));
  e.repo.load = () => read.promise;
  e.repo.claim = async () => true;
  try {
    const restoring = e.restore();
    await e.clear();
    read.resolve(saved);
    await restoring;
    assert.equal(get(e.store).session, null);
    assert.equal(get(e.store).candidate.status, 'none');
    assert.equal(get(e.store).busy, null);
  } finally {
    e.destroy();
  }
});

test('a checkpoint removed immediately after takeover is not resurrected from the dialog snapshot', async () => {
  const e = make(),
    saved = candidate();
  let loads = 0;
  e.store.update((s) => ({ ...s, candidate: saved }));
  e.repo.load = async () => (++loads === 1 ? saved : { status: 'none' });
  e.repo.claim = async () => true;
  try {
    await e.restore();
    assert.equal(get(e.store).session, null);
    assert.equal(get(e.store).candidate.status, 'none');
    assert.equal(get(e.store).busy, null);
  } finally {
    e.destroy();
  }
});

test('a failed old save cannot mark a later recovery epoch readonly', async () => {
  const s = { ...fixture(), checkpointEnabled: true },
    e = make(s),
    write = deferred<boolean>();
  (e as any).storageAvailable = true;
  e.repo.write = () => write.promise;
  try {
    const saving = e.persist();
    await Promise.resolve();
    e.store.update((v) => ({ ...v, session: { ...s, epoch: s.epoch + 1 } }));
    write.resolve(false);
    await saving;
    assert.equal(get(e.store).session?.epoch, s.epoch + 1);
    assert.equal(get(e.store).readOnly, false);
  } finally {
    e.destroy();
  }
});

test('storage failure during recovery visibly preserves memory-only status', async () => {
  const s = { ...fixture(), checkpointEnabled: true },
    e = make();
  e.store.update((v) => ({ ...v, candidate: candidate(s) }));
  e.repo.load = async () => {
    throw new Error('storage temporarily unavailable');
  };
  try {
    await e.restore();
    assert.equal(get(e.store).session?.checkpointEnabled, false);
    assert.equal(get(e.store).storage, 'memory');
    assert.match(get(e.store).notice, /没能保存进度/);
    assert.match(get(e.store).notice, /刷新或关闭页面后可能丢失/);
    assert.equal(get(e.store).busy, null);
  } finally {
    e.destroy();
  }
});

test('discarding while recovery is loading fences that pending recovery', async () => {
  const e = make(),
    read = deferred<RecoveryCandidate>(),
    saved = candidate();
  e.store.update((s) => ({ ...s, candidate: saved }));
  e.repo.load = () => read.promise;
  e.repo.claim = async () => true;
  e.repo.revoke = async () => true;
  try {
    const restoring = e.restore();
    await e.discard();
    read.resolve(saved);
    await restoring;
    assert.equal(get(e.store).session, null);
    assert.equal(get(e.store).candidate.status, 'none');
    assert.equal(get(e.store).busy, null);
  } finally {
    e.destroy();
  }
});

test('a stale pageshow lease result cannot freeze a new session', async () => {
  const e = make({ ...fixture(), checkpointEnabled: true }),
    owns = deferred<boolean>();
  (e as any).storageAvailable = true;
  e.repo.owns = () => owns.promise;
  e.repo.revoke = async () => true;
  e.local = async () => {};
  try {
    const checking = e.resume();
    await e.clear();
    await e.start(false);
    const nextId = get(e.store).session!.id;
    owns.resolve(false);
    await checking;
    assert.equal(get(e.store).session?.id, nextId);
    assert.equal(get(e.store).readOnly, false);
  } finally {
    e.destroy();
  }
});

test("clearing a readonly displaced tab never cleans the other tab's server or checkpoint", async () => {
  const e = make({ ...fixture(), mode: 'ai', aiSessionId: newId(), checkpointEnabled: true });
  e.store.update((s) => ({ ...s, readOnly: true }));
  let writes = 0;
  const original = globalThis.fetch;
  e.repo.revoke = async () => {
    writes++;
    return true;
  };
  globalThis.fetch = async () => {
    writes++;
    throw new Error('must not call');
  };
  try {
    await e.clear();
    assert.equal(writes, 0);
    assert.equal(get(e.store).session, null);
  } finally {
    globalThis.fetch = original;
    e.destroy();
  }
});

test('late network completion after explicit cancel remains a cancelled result', async () => {
  const e = make({ ...fixture(), stage: 'network_gate' }),
    response = deferred<Response>();
  const original = globalThis.fetch;
  globalThis.fetch = () => response.promise;
  try {
    const request = e.network(true);
    await Promise.resolve();
    e.cancel();
    response.resolve(
      new Response(JSON.stringify({ ip: '198.51.100.22', observedAt: new Date().toISOString() })),
    );
    await request;
    assert.equal(get(e.store).session?.observations.network.status, 'cancelled');
    assert.equal(get(e.store).session?.observations.network.value, undefined);
    assert.equal(get(e.store).session?.history.at(-1)?.scene, 'network');
  } finally {
    globalThis.fetch = original;
    e.destroy();
  }
});

test('an interrupted empty local checkpoint stays idle until an explicit retry', async () => {
  const e = make(),
    saved = candidate();
  let requests = 0,
    localCalls = 0;
  const original = globalThis.fetch;
  globalThis.fetch = async () => {
    requests++;
    throw new Error('must not call');
  };
  e.local = async () => {
    localCalls++;
  };
  e.store.update((s) => ({ ...s, candidate: saved }));
  e.repo.load = async () => saved;
  e.repo.claim = async () => true;
  try {
    await e.restore();
    assert.equal(requests, 0);
    assert.equal(localCalls, 0);
    assert.equal(get(e.store).busy, null);
    assert.equal(get(e.store).session?.stage, 'local');
    assert.equal(get(e.store).session?.history.length, 0);
    await e.local();
    assert.equal(localCalls, 1);
  } finally {
    globalThis.fetch = original;
    e.destroy();
  }
});

test('AI fallback after sending facts cannot describe the later privacy chapter as never uploaded', async () => {
  const e = make({
    ...fixture(),
    mode: 'standard',
    aiEverSent: true,
    localIndex: 3,
    history: [compose('hardware', {}, [])],
  });
  try {
    await e.next(get(e.store).session!.history[0].id);
    const block = get(e.store).session!.history.at(-1)!;
    assert.equal(block.scene, 'privacy');
    assert.ok(!block.lines.join(' ').includes('没有主动上传给本站后端'));
    assert.match(block.lines.join(' '), /AI|模型/);
  } finally {
    e.destroy();
  }
});

test("an interrupted unbound AI admission never adopts another tab's cookie session", async () => {
  const e = make(),
    saved = candidate({ ...fixture(), mode: 'ai', aiAdmissionOperationId: newId() });
  let calls = 0;
  const original = globalThis.fetch;
  globalThis.fetch = async () => {
    calls++;
    throw new Error('unbound recovery must remain local');
  };
  e.store.update((s) => ({ ...s, candidate: saved }));
  e.repo.load = async () => saved;
  e.repo.claim = async () => true;
  try {
    await e.restore();
    assert.equal(calls, 0);
    assert.equal(get(e.store).session?.mode, 'standard');
    assert.equal(get(e.store).session?.aiSessionId, undefined);
    assert.ok(get(e.store).notice.includes(content.recovery.aiUnbound));
    assert.ok(get(e.store).notice.includes(content.recovery.aiTransmissionUnknown));
  } finally {
    globalThis.fetch = original;
    e.destroy();
  }
});

test('ending or discarding unbound AI admission never sends a cookie-only cleanup request', async () => {
  const e = make({ ...fixture(), mode: 'ai', aiAdmissionOperationId: newId() });
  const other = make();
  other.store.update((s) => ({ ...s, candidate: candidate({ ...fixture(), mode: 'ai' }) }));
  other.repo.revoke = async () => true;
  let calls = 0;
  const original = globalThis.fetch;
  globalThis.fetch = async () => {
    calls++;
    throw new Error('cannot mutate an unbound server session');
  };
  try {
    await e.end();
    await other.discard();
    assert.equal(calls, 0);
    assert.equal(
      get(e.store).session?.cleanup.find((x) => x.resource === 'server')?.status,
      'unconfirmed',
    );
  } finally {
    globalThis.fetch = original;
    e.destroy();
    other.destroy();
  }
});

test("a displaced tab ending before its broadcast arrives cannot delete the new owner's AI session", async () => {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'indexedDB');
  Object.defineProperty(globalThis, 'indexedDB', { configurable: true, value: new IDBFactory() });
  const s = { ...fixture(), checkpointEnabled: true, mode: 'ai' as const, aiSessionId: newId() };
  const e = make(s),
    other = new CheckpointRepository();
  let serverDeletes = 0;
  const original = globalThis.fetch;
  globalThis.fetch = async () => {
    serverDeletes++;
    return new Response('{"resources":[]}');
  };
  try {
    await e.repo.open();
    await other.open();
    assert.ok(await e.repo.claim(s));
    assert.ok(await other.claim(s, true));
    assert.equal(get(e.store).readOnly, false); // The notification has deliberately not been delivered.
    await e.end();
    assert.equal(serverDeletes, 0);
    assert.equal(await other.owns(s.id), true);
    assert.equal(
      get(e.store).session?.cleanup.find((x) => x.resource === 'local')?.status,
      'unconfirmed',
    );
    assert.equal(
      get(e.store).session?.cleanup.find((x) => x.resource === 'server')?.status,
      'unconfirmed',
    );
  } finally {
    globalThis.fetch = original;
    e.destroy();
    other.close();
    if (descriptor) Object.defineProperty(globalThis, 'indexedDB', descriptor);
    else Reflect.deleteProperty(globalThis, 'indexedDB');
  }
});

test('memory fallback remembers an existing checkpoint and still respects a later takeover during cleanup', async () => {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'indexedDB');
  Object.defineProperty(globalThis, 'indexedDB', { configurable: true, value: new IDBFactory() });
  const e = make(),
    other = new CheckpointRepository();
  (e as any).storageAvailable = true;
  e.local = async () => {};
  let serverDeletes = 0;
  const original = globalThis.fetch;
  globalThis.fetch = async () => {
    serverDeletes++;
    return new Response('{"resources":[]}');
  };
  try {
    await e.repo.open();
    await other.open();
    await e.start(true);
    e.store.update((v) => ({
      ...v,
      busy: null,
      session: { ...v.session!, mode: 'ai', aiSessionId: newId() },
    }));
    e.repo.write = async () => {
      throw new Error('storage write unavailable');
    };
    await e.persist();
    const s = get(e.store).session!;
    assert.equal(s.checkpointEnabled, false);
    assert.ok(await other.claim(s, true));
    await e.end();
    assert.equal(serverDeletes, 0);
    assert.equal(await other.owns(s.id), true);
    assert.equal(
      get(e.store).session?.cleanup.find((x) => x.resource === 'local')?.status,
      'unconfirmed',
    );
  } finally {
    globalThis.fetch = original;
    e.destroy();
    other.close();
    if (descriptor) Object.defineProperty(globalThis, 'indexedDB', descriptor);
    else Reflect.deleteProperty(globalThis, 'indexedDB');
  }
});

test('late lease release is bound to its original session and epoch', async () => {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'indexedDB');
  Object.defineProperty(globalThis, 'indexedDB', { configurable: true, value: new IDBFactory() });
  const repo = new CheckpointRepository(),
    old = { ...fixture(), checkpointEnabled: true },
    current = { ...fixture(), checkpointEnabled: true };
  try {
    await repo.open();
    assert.ok(await repo.claim(old));
    const oldEpoch = repo.epoch;
    assert.ok(await repo.claim(current, true));
    await repo.release(old.id, oldEpoch);
    await repo.release(current.id, oldEpoch);
    assert.equal(await repo.owns(current.id), true);
    await repo.release(current.id, repo.epoch);
    assert.equal(await repo.owns(current.id), false);
  } finally {
    repo.close();
    if (descriptor) Object.defineProperty(globalThis, 'indexedDB', descriptor);
    else Reflect.deleteProperty(globalThis, 'indexedDB');
  }
});

test('late completion of a previous clear cannot erase a newly started session', async () => {
  const e = make({ ...fixture(), mode: 'ai', aiSessionId: newId() }),
    response = deferred<Response>();
  const original = globalThis.fetch;
  globalThis.fetch = () => response.promise;
  e.local = async () => {};
  try {
    const firstClear = e.clear();
    await e.clear();
    await e.start(false);
    const nextId = get(e.store).session!.id;
    response.resolve(new Response('{"resources":[]}'));
    await firstClear;
    assert.equal(get(e.store).session?.id, nextId);
  } finally {
    globalThis.fetch = original;
    e.destroy();
  }
});
