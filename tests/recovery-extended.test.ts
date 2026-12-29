import { sessionLifetime } from './session-lifetime';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { IDBFactory } from 'fake-indexeddb';
import { get } from 'svelte/store';
import { SessionController } from '../apps/web/src/session';
import { CheckpointRepository } from '../apps/web/src/recovery/repository';
import { permissionProbe } from '../packages/probes/permissions';
import { compose } from '../packages/story/composer';
import { newId, type Session } from '../packages/contracts';

const fixture = (): Session => ({
  id: newId(), epoch: 1, ...sessionLifetime(),
  stage: 'permissions', localIndex: 4, mode: 'standard', history: [], observations: {},
  findings: [], checkpointEnabled: false, networkConsent: false, aiEverSent: false,
  cleanup: [], closed: false, seed: 1, viewport: { following: true },
});
function engine() {
  const e = new SessionController();
  e.store.update(s => ({...s, initialized: true, fast: true, session: fixture()}));
  return e;
}
function globals(values: Record<string, unknown>) {
  const prior = new Map(Object.keys(values).map(k => [k, Object.getOwnPropertyDescriptor(globalThis, k)]));
  for (const [key, value] of Object.entries(values)) Object.defineProperty(globalThis, key, {configurable: true, value});
  return () => {
    for (const [key, descriptor] of prior) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  };
}

test('blocked IndexedDB upgrade rejects promptly and closes its eventual abandoned connection', async () => {
  const factory = new IDBFactory();
  const restore = globals({indexedDB: factory});
  const old = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = factory.open('airisutek-checkpoint', 1);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  const blocked = new CheckpointRepository();
  const next = new CheckpointRepository();
  try {
    await assert.rejects(blocked.open(), /blocked/);
    old.close();
    await next.open();
    assert.equal((await next.load()).status, 'none');
  } finally {old.close(); blocked.close(); next.close(); restore();}
});

test('IndexedDB version change closes the old handle and informs the active controller', async () => {
  const factory = new IDBFactory();
  const restore = globals({indexedDB: factory});
  const repo = new CheckpointRepository();
  let external = 0;
  try {
    await repo.open();
    repo.onExternal = () => external++;
    const upgraded = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = factory.open('airisutek-checkpoint', 3);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
      request.onblocked = () => reject(new Error('old handle stayed open'));
    });
    upgraded.close();
    assert.equal(external, 1);
    await assert.rejects(repo.load(), /storage_unavailable/);
  } finally {repo.close(); restore();}
});

test('failed checkpoint write falls back to memory and the ordinary report can still finish', async () => {
  const e = engine();
  (e as any).storageAvailable = true;
  e.store.update(s => ({...s, session: {...s.session!, checkpointEnabled: true}}));
  e.repo.write = async () => {throw new DOMException('quota', 'QuotaExceededError');};
  try {
    await e.persist();
    assert.equal(get(e.store).storage, 'memory');
    assert.equal(get(e.store).session?.checkpointEnabled, false);
    assert.equal(get(e.store).readOnly, false);
    await e.finish();
    assert.equal(get(e.store).session?.history.at(-1)?.scene, 'summary');
    await e.end();
    assert.equal(get(e.store).session?.closed, true);
    assert.deepEqual(get(e.store).session?.cleanup, [
      {resource: 'local', status: 'not_created'}, {resource: 'server', status: 'not_created'},
    ]);
  } finally {e.destroy();}
});

test('start is locked before its asynchronous lease claim and failed storage still permits ordinary start', async () => {
  const e = new SessionController();
  (e as any).storageAvailable = true;
  let release!: () => void;
  let calls = 0;
  e.repo.claim = () => new Promise((_, reject) => {release = () => reject(new Error('storage unavailable'));});
  e.local = async () => {calls++;};
  try {
    const pending = e.start(true);
    await e.start(true);
    assert.equal(get(e.store).busy, 'starting');
    release();
    await pending;
    assert.equal(calls, 1);
    assert.equal(get(e.store).session?.checkpointEnabled, false);
    assert.equal(get(e.store).storage, 'memory');
  } finally {e.destroy();}
});

test('failed recovery deletion remains retryable and cannot leave a replacement start permanently busy', async () => {
  const e = new SessionController();
  const saved = fixture();
  let localCalls = 0;
  e.local = async () => {localCalls++;};
  e.store.update(s => ({...s, initialized: true,
    candidate: {status: 'candidate', session: saved, savedAt: Date.now()}}));
  e.repo.revoke = async () => {throw new Error('temporary storage failure');};
  try {
    await e.start(false);
    assert.equal(get(e.store).busy, null);
    assert.equal(get(e.store).session, null);
    assert.equal(get(e.store).candidate.status, 'candidate');
    assert.ok(get(e.store).notice);
    assert.equal(localCalls, 0);
    e.repo.revoke = async () => true;
    await e.start(false);
    assert.equal(localCalls, 1);
    assert.equal(get(e.store).candidate.status, 'none');
    assert.ok(get(e.store).session);
  } finally {e.destroy();}
});

test('a changed recovery checkpoint is not falsely reported as deleted', async () => {
  const e = new SessionController();
  e.store.update(s => ({...s,
    candidate: {status: 'candidate', session: fixture(), savedAt: Date.now()}}));
  e.repo.revoke = async () => false;
  try {
    assert.equal(await e.discard(), false);
    assert.equal(get(e.store).candidate.status, 'candidate');
    assert.ok(get(e.store).notice);
  } finally {e.destroy();}
});

test('switching or cancelling permission dialogs cannot reuse stale readiness after a delayed save', async () => {
  const e = engine();
  const completions: (() => void)[] = [];
  e.persist = () => new Promise<void>(resolve => completions.push(resolve));
  try {
    const camera = e.preparePermission('camera');
    const microphone = e.preparePermission('microphone');
    completions[0](); await camera;
    assert.equal(get(e.store).permissionReady, false);
    assert.equal(get(e.store).session?.permissionPending, 'microphone');
    e.cancelPermission();
    completions[1](); await microphone;
    assert.equal(get(e.store).session?.permissionPending, undefined);
    assert.equal(get(e.store).permissionReady, false);
    assert.equal(get(e.store).session?.consentReceipts?.at(-1)?.accepted, false);
    completions[2]();
  } finally {e.destroy();}
});

test('insecure and denied permission branches never claim success or expose media', async () => {
  let calls = 0;
  const restore = globals({isSecureContext: false, navigator: {mediaDevices: {getUserMedia: async () => {
    calls++; throw new DOMException('denied', 'NotAllowedError');
  }}}});
  try {
    const insecure = await permissionProbe('camera', new AbortController().signal);
    assert.equal(insecure.status, 'not_allowed');
    assert.equal(insecure.reasonCode, 'insecure_context');
    assert.equal(calls, 0);
    Object.defineProperty(globalThis, 'isSecureContext', {configurable: true, value: true});
    const denied = await permissionProbe('microphone', new AbortController().signal);
    assert.equal(denied.status, 'not_allowed');
    assert.equal(denied.value, undefined);
    assert.equal(calls, 1);
  } finally {restore();}
});

test('accepted microphone metadata is bounded and every track is stopped immediately', async () => {
  let stopped = 0;
  let constraints: unknown;
  const restore = globals({isSecureContext: true, navigator: {mediaDevices: {getUserMedia: async (input: unknown) => {
    constraints = input;
    return {getTracks: () => [{kind: 'audio', label: 'Test microphone', stop: () => stopped++,
      getSettings: () => ({sampleRate: 48000, channelCount: 2, deviceId: 'must-not-leak', groupId: 'must-not-leak'})}]};
  }}}});
  try {
    const result = await permissionProbe('microphone', new AbortController().signal);
    assert.deepEqual(constraints, {audio: true, video: false});
    assert.equal(result.status, 'ok');
    assert.equal(result.scope, 'permission.microphone');
    assert.equal(stopped, 1);
    assert.equal((result.value as any).tracksStopped, true);
    assert.equal((result.value as any).tracks[0].settings.sampleRate, 48000);
    assert.ok(!JSON.stringify(result.value).includes('must-not-leak'));
  } finally {restore();}
});

test('stalled media is reported as timeout and its eventual stream is stopped', async t => {
  let settle!: (stream: unknown) => void;
  let stopped = 0;
  const restore = globals({isSecureContext: true, navigator: {mediaDevices: {
    getUserMedia: () => new Promise(resolve => {settle = resolve;}),
  }}});
  t.mock.timers.enable({apis: ['setTimeout']});
  try {
    const pending = permissionProbe('camera', new AbortController().signal);
    await Promise.resolve();
    t.mock.timers.tick(22000);
    const result = await pending;
    assert.equal(result.status, 'timeout');
    assert.equal(result.value, undefined);
    settle({getTracks: () => [{stop: () => stopped++}]});
    await Promise.resolve(); await Promise.resolve();
    assert.equal(stopped, 1);
  } finally {t.mock.timers.reset(); restore();}
});

test('session expiry fences a pending permission and stops late media without appending history', async () => {
  const e = engine();
  let settle!: (stream: unknown) => void;
  let stopped = 0;
  const restore = globals({isSecureContext: true, navigator: {mediaDevices: {
    getUserMedia: () => new Promise(resolve => {settle = resolve;}),
  }}});
  try {
    await e.preparePermission('camera');
    const pending = e.permission('camera');
    await Promise.resolve();
    e.store.update(s => ({...s, session: {...s.session!, expiresAt: Date.now() - 1}}));
    await e.resume();
    await pending;
    settle({getTracks: () => [{stop: () => stopped++}]});
    await Promise.resolve(); await Promise.resolve();
    assert.equal(stopped, 1);
    assert.equal(get(e.store).readOnly, true);
    assert.equal(get(e.store).busy, null);
    assert.equal(get(e.store).session?.history.length, 0);
    assert.equal(get(e.store).session?.observations.camera, undefined);
  } finally {e.destroy(); restore();}
});

test('restoring an interrupted device gate requires a new explicit action and invokes no device API', async () => {
  const e = engine();
  const saved = {...fixture(), permissionPending: 'camera' as const};
  let calls = 0;
  const restore = globals({isSecureContext: true, navigator: {mediaDevices: {getUserMedia: async () => {calls++; throw new Error('unexpected');}}}});
  e.store.update(s => ({...s, session: null, candidate: {status: 'candidate', session: saved, savedAt: Date.now()}}));
  e.repo.load = async () => ({status: 'candidate', session: saved, savedAt: Date.now()});
  e.repo.claim = async () => true;
  try {
    await e.restore();
    assert.equal(calls, 0);
    assert.equal(get(e.store).session?.permissionPending, 'camera');
    assert.equal(get(e.store).session?.history.length, 0);
  } finally {e.destroy(); restore();}
});

test('policy change on AI recovery preserves history and never submits a paid stage', async () => {
  const e = engine();
  const first = compose('identity', {}, []);
  const saved: Session = {...fixture(), stage: 'local', localIndex: 0, mode: 'ai',
    history: [first], aiSessionId: newId(), policyVersion: 'previous-policy'};
  e.store.update(s => ({...s, session: null, candidate: {status: 'candidate', session: saved, savedAt: Date.now()}}));
  e.repo.load = async () => ({status: 'candidate', session: saved, savedAt: Date.now()});
  e.repo.claim = async () => true;
  const calls: string[] = [];
  const restore = globals({fetch: async (path: string, init: RequestInit) => {
    calls.push(`${init.method} ${path}`);
    return new Response(JSON.stringify({id: saved.aiSessionId, policyVersion: 'new-policy', expiresAt: saved.expiresAt, jobs: []}));
  }});
  try {
    await e.restore();
    assert.equal(get(e.store).session?.mode, 'standard');
    assert.deepEqual(get(e.store).session?.history[0].lines, first.lines);
    assert.ok(get(e.store).notice);
    await e.next(first.id);
    assert.equal(get(e.store).session?.history.at(-1)?.scene, 'display');
    assert.deepEqual(calls, ['GET /api/ai/session']);
  } finally {e.destroy(); restore();}
});

test('cleanup failure remains visible and retry clears local and server resources without charging', async () => {
  const e = engine();
  const sid = newId();
  let attempts = 0;
  e.store.update(s => ({...s, session: {...s.session!, mode: 'ai', aiSessionId: sid,
    aiEverSent: true, checkpointEnabled: true}}));
  e.repo.revoke = async () => {attempts++; if (attempts === 1) throw new Error('storage temporarily unavailable'); return true;};
  const calls: unknown[] = [];
  const restore = globals({fetch: async (path: string, init: RequestInit) => {
    calls.push({path, method: init.method, body: JSON.parse(String(init.body))});
    if (calls.length === 1) throw new TypeError('offline');
    return new Response(JSON.stringify({resources: [{resource: 'server', status: 'confirmed_deleted'}]}));
  }});
  try {
    await e.end();
    assert.equal(get(e.store).session?.cleanup[0].status, 'failed');
    assert.equal(get(e.store).session?.cleanup[1].status, 'unconfirmed');
    assert.equal(get(e.store).session?.cleanup.at(-1)?.status, 'external_policy');
    assert.equal(calls.length, 0); // Unknown local ownership cannot delete another tab's server report.
    await e.retryCleanup();
    assert.equal(get(e.store).session?.cleanup[0].status, 'confirmed_deleted');
    assert.equal(get(e.store).session?.cleanup[1].status, 'unconfirmed');
    await e.retryCleanup();
    assert.deepEqual(get(e.store).session?.cleanup, [
      {resource: 'local', status: 'confirmed_deleted'}, {resource: 'server', status: 'confirmed_deleted'},
      {resource: 'provider', status: 'external_policy'},
    ]);
    assert.deepEqual(calls, Array(2).fill({path: '/api/session', method: 'DELETE', body: {expectedSessionId: sid}}));
    assert.equal(get(e.store).session?.closed, true);
  } finally {e.destroy(); restore();}
});
