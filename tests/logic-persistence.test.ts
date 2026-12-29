import test from 'node:test';
import assert from 'node:assert/strict';
import { IDBFactory, IDBObjectStore } from 'fake-indexeddb';
import { CheckpointRepository } from '../apps/web/src/recovery/repository';
import { newId, type Session } from '../packages/contracts';
import { checkpointSession, shareReport } from '../packages/story/privacy';
import { compose } from '../packages/story/composer';
import { content, type SceneId } from '../packages/story/content';
import { evaluate } from '../packages/rules';
import { copyMatrixCaseById } from './copy-matrix-catalog';

function session(): Session {
  const now = Date.now();
  return {
    id: newId(),
    epoch: 1,
    createdAt: now,
    expiresAt: now + 60000,
    stage: 'local',
    localIndex: 0,
    mode: 'standard',
    history: [],
    observations: {},
    findings: [],
    checkpointEnabled: true,
    networkConsent: false,
    aiEverSent: false,
    cleanup: [],
    closed: false,
    seed: 1,
    viewport: { following: true },
  };
}
async function environment() {
  const prior = Object.getOwnPropertyDescriptor(globalThis, 'indexedDB');
  const factory = new IDBFactory();
  Object.defineProperty(globalThis, 'indexedDB', { configurable: true, value: factory });
  const repository = new CheckpointRepository();
  await repository.open();
  return {
    repository,
    factory,
    close() {
      repository.close();
      if (prior) Object.defineProperty(globalThis, 'indexedDB', prior);
      else Reflect.deleteProperty(globalThis, 'indexedDB');
    },
  };
}
async function storedSession(repository: CheckpointRepository) {
  const loaded = await repository.load();
  assert.equal(loaded.status, 'candidate');
  if (loaded.status !== 'candidate') throw new Error('No recoverable session');
  return loaded.session;
}

for (const reason of ['longer-than-a-day', 'ends-before-creation'] as const)
  test(`claim rejects a ${reason} lifetime before replacing a valid checkpoint`, async () => {
    const env = await environment();
    try {
      const valid = session();
      assert.equal(await env.repository.claim(valid), true);
      const invalid = session();
      if (reason === 'longer-than-a-day') invalid.expiresAt = invalid.createdAt + 86400001;
      else invalid.createdAt = invalid.expiresAt + 1;
      assert.equal(await env.repository.claim(invalid, true), false);
      assert.equal((await storedSession(env.repository)).id, valid.id);
      assert.equal(await env.repository.owns(valid.id), true);
    } finally {
      env.close();
    }
  });

test('invalid lifetime updates cannot overwrite the recoverable checkpoint of its owner', async () => {
  const env = await environment();
  try {
    const valid = session();
    assert.equal(await env.repository.claim(valid), true);
    await assert.rejects(
      env.repository.write({ ...valid, createdAt: valid.expiresAt - 86400001 }),
      /invalid_checkpoint/,
    );
    const loaded = await storedSession(env.repository);
    assert.equal(loaded.createdAt, valid.createdAt);
    assert.equal(await env.repository.write({ ...valid, localIndex: 1 }), true);
    assert.equal((await storedSession(env.repository)).localIndex, 1);
  } finally {
    env.close();
  }
});

test('an aborted claim rolls back the in-memory lease epoch as well as the IndexedDB stores', async () => {
  const env = await environment();
  const put = IDBObjectStore.prototype.put;
  try {
    const valid = session();
    assert.equal(await env.repository.claim(valid), true);
    const epoch = env.repository.epoch;
    let aborted = false;
    IDBObjectStore.prototype.put = function (...args) {
      const request = Reflect.apply(put, this, args);
      if (this.name === 'data' && !aborted) {
        aborted = true;
        this.transaction.abort();
      }
      return request;
    };
    await assert.rejects(env.repository.claim(session(), true));
    IDBObjectStore.prototype.put = put;
    assert.equal(aborted, true, 'failure is injected after writes were queued');
    assert.equal(env.repository.epoch, epoch);
    assert.equal((await storedSession(env.repository)).id, valid.id);
    assert.equal(await env.repository.owns(valid.id), true);
    assert.equal(await env.repository.write({ ...valid, localIndex: 2 }), true);
    assert.equal((await storedSession(env.repository)).localIndex, 2);
  } finally {
    IDBObjectStore.prototype.put = put;
    env.close();
  }
});

test('takeover cannot silently downgrade a checkpoint envelope from a newer format', async () => {
  const env = await environment();
  let db: IDBDatabase | undefined;
  try {
    const valid = session();
    assert.equal(await env.repository.claim(valid), true);
    db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = env.factory.open('airisutek-checkpoint', 2);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    await new Promise<void>((resolve, reject) => {
      const tx = db!.transaction('data', 'readwrite');
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      const store = tx.objectStore('data'),
        request = store.get('current');
      request.onsuccess = () => store.put({ ...request.result, version: 2 }, 'current');
    });
    assert.equal((await env.repository.load()).status, 'incompatible');
    assert.equal(await env.repository.claim(valid, true), false);
    assert.equal((await env.repository.load()).status, 'incompatible');
  } finally {
    db?.close();
    env.close();
  }
});

test('repeated checkpointing and export keep redaction stable without rewriting the live evidence', () => {
  const cases = [
    'phone__zh-shanghai__domestic-split__geo-fine__live',
    'declaration-conflict__zh-shanghai__geo-conflict__camera-virtual__live',
    'unknown__missing__failed__denied__live',
    'desktop__en-newyork__provider-labels__microphone__live',
  ];
  for (const id of cases) {
    const item = copyMatrixCaseById(id);
    const live = session();
    live.observations = item.observations;
    live.findings = evaluate(live.observations);
    live.history = (Object.keys(content.scenes) as SceneId[]).map((scene) =>
      compose(scene, live.observations, live.findings),
    );
    const before = structuredClone(live);
    const once = checkpointSession(live),
      twice = checkpointSession(once);
    assert.deepEqual(twice, once, id);
    assert.deepEqual(shareReport(twice).history, shareReport(once).history, id);
    assert.deepEqual(live, before, 'saving/exporting must not rewrite live evidence');
    for (const key of [
      'network',
      'networkRoutes',
      'webrtc',
      'geolocation',
      'camera',
      'microphone',
    ]) {
      if (once.observations[key])
        assert.equal(once.observations[key].value, undefined, `${id}/${key}`);
    }
    assert.deepEqual(
      once.history.map((block) => block.id),
      live.history.map((block) => block.id),
    );
  }
});
