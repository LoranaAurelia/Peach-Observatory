import { test } from 'node:test';
import assert from 'node:assert/strict';
import { get } from 'svelte/store';
import { IDBFactory } from 'fake-indexeddb';
import { SessionController } from '../apps/web/src/session';
import { CheckpointRepository } from '../apps/web/src/recovery/repository';
import { safeRuntime } from '../apps/web/src/api';
import { content } from '../packages/story/content';
import { RULE_VERSION } from '../packages/rules';
import { newId, type Session } from '../packages/contracts';

function fixture(): Session {
  const now = Date.now();
  return {
    id: newId(), epoch: 1, createdAt: now, expiresAt: now + 60000,
    stage: 'summary', localIndex: 4, mode: 'standard', history: [], observations: {},
    findings: [], checkpointEnabled: true, networkConsent: false, aiEverSent: true,
    // A prior AI session remains bound after switching to ordinary narration.
    aiSessionId: newId(), cleanup: [], closed: false, seed: 1,
    viewport: { following: true }, contentVersion: content.boot.version,
    ruleVersion: RULE_VERSION, policyVersion: safeRuntime.policyVersion,
  };
}

async function environment() {
  const originals = ['indexedDB', 'matchMedia'].map(name => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const);
  Object.defineProperty(globalThis, 'indexedDB', { configurable: true, value: new IDBFactory() });
  Object.defineProperty(globalThis, 'matchMedia', { configurable: true, value: () => ({ matches: true }) });
  const originalFetch = globalThis.fetch;
  const session = fixture();
  let serverDeletes = 0;
  globalThis.fetch = async (path, options) => {
    if (String(path) === '/api/config') return Response.json(safeRuntime);
    assert.equal(String(path), '/api/session');
    assert.equal(options?.method, 'DELETE');
    assert.equal(JSON.parse(String(options?.body)).expectedSessionId, session.aiSessionId);
    serverDeletes++;
    return Response.json({ resources: [{ resource: 'server', status: 'confirmed_deleted' }] });
  };
  const previous = new CheckpointRepository();
  const controller = new SessionController();
  await previous.open();
  assert.equal(await previous.claim(session), true);
  await controller.init();
  assert.equal(get(controller.store).candidate.status, 'candidate', 'init must observe the actual persisted checkpoint');
  return {
    session, previous, controller, serverDeletes: () => serverDeletes,
    cleanup: async () => {
      controller.destroy();
      await controller.repo.release().catch(() => {});
      controller.repo.close();
      previous.close();
      globalThis.fetch = originalFetch;
      for (const [name, descriptor] of originals) {
        if (descriptor) Object.defineProperty(globalThis, name, descriptor);
        else Reflect.deleteProperty(globalThis, name);
      }
    },
  };
}

for (const failingOperation of ['load', 'claim'] as const) {
  test(`recovery ${failingOperation} failure cannot claim an existing checkpoint was never created or delete another writer's AI session`, async () => {
    const env = await environment();
    const { controller, previous, session } = env;
    const load = controller.repo.load.bind(controller.repo);
    const claim = controller.repo.claim.bind(controller.repo);
    const revoke = controller.repo.revoke.bind(controller.repo);
    let revokeCalls = 0;
    controller.repo[failingOperation] = async () => { throw new Error('temporary IndexedDB failure'); };
    controller.repo.revoke = async (...args) => { revokeCalls++; return revoke(...args); };
    try {
      await controller.restore();
      assert.equal(get(controller.store).session?.checkpointEnabled, false);
      assert.equal(get(controller.store).storage, 'memory');
      controller.repo.load = load;
      controller.repo.claim = claim;

      await controller.end();
      const cleanup = get(controller.store).session!.cleanup;
      assert.equal(cleanup.find(item => item.resource === 'local')?.status, 'unconfirmed');
      assert.equal(cleanup.find(item => item.resource === 'server')?.status, 'unconfirmed');
      assert.equal(revokeCalls, 1, 'the known checkpoint must be checked even after memory fallback');
      assert.equal(env.serverDeletes(), 0, 'uncertain ownership cannot authorize deletion of the active writer\'s AI session');
      assert.equal(await previous.owns(session.id), true);
      const remaining = await previous.load();
      assert.equal(remaining.status, 'candidate');
      if (remaining.status === 'candidate') assert.equal(remaining.session.id, session.id);
    } finally {
      await env.cleanup();
    }
  });
}

for (const failurePoint of ['claim-committed', 'read-after-claim'] as const) {
  test(`recovery failure at ${failurePoint} still confirms cleanup when the real lease belongs to this controller`, async () => {
    const env = await environment();
    const { controller, previous, session } = env;
    await previous.release(session.id);
    const load = controller.repo.load.bind(controller.repo);
    const claim = controller.repo.claim.bind(controller.repo);
    if (failurePoint === 'claim-committed') {
      controller.repo.claim = async (...args) => {
        assert.equal(await claim(...args), true);
        throw new Error('claim completed but its result could not be consumed');
      };
    } else {
      let reads = 0;
      controller.repo.load = async () => {
        if (++reads === 2) throw new Error('snapshot read failed after successful claim');
        return load();
      };
    }
    try {
      await controller.restore();
      assert.equal(get(controller.store).session?.checkpointEnabled, false);
      assert.equal(await controller.repo.owns(session.id), true);
      controller.repo.load = load;
      controller.repo.claim = claim;

      await controller.end();
      const cleanup = get(controller.store).session!.cleanup;
      assert.equal(cleanup.find(item => item.resource === 'local')?.status, 'confirmed_deleted');
      assert.equal(cleanup.find(item => item.resource === 'server')?.status, 'confirmed_deleted');
      assert.equal(env.serverDeletes(), 1);
      assert.equal((await previous.load()).status, 'none');
      assert.equal(await controller.repo.owns(session.id), false);
    } finally {
      await env.cleanup();
    }
  });
}

test('discarding a checkpoint holds an action lock until deletion settles, preventing concurrent restore or start', async () => {
  const env = await environment();
  const { controller, previous, session } = env;
  await previous.release(session.id);
  let resolveDelete!: (response: Response) => void;
  const request = new Promise<Response>(resolve => { resolveDelete = resolve; });
  globalThis.fetch = async () => request;
  let localCalls = 0;
  controller.local = async () => { localCalls++; };
  const dropping = controller.discard();
  try {
    assert.ok(get(controller.store).busy, 'the destructive recovery choice must lock competing actions immediately');
    await controller.restore();
    await controller.start(false);
    assert.equal(get(controller.store).session, null);
    assert.equal(localCalls, 0);
    assert.equal((await previous.load()).status, 'candidate', 'the old checkpoint still exists while its deletion is in flight');

    resolveDelete(Response.json({ resources: [{ resource: 'server', status: 'confirmed_deleted' }] }));
    assert.equal(await dropping, true);
    assert.equal(get(controller.store).busy, null);
    assert.equal(get(controller.store).candidate.status, 'none');
    assert.equal((await previous.load()).status, 'none');
  } finally {
    resolveDelete(Response.json({ resources: [] }));
    await dropping;
    await env.cleanup();
  }
});

test('a superseded discard callback cannot alter a newly started session or revoke its real checkpoint', async () => {
  const env = await environment();
  const { controller, previous, session } = env;
  await previous.release(session.id);
  let resolveDelete!: (response: Response) => void;
  const request = new Promise<Response>(resolve => { resolveDelete = resolve; });
  globalThis.fetch = async () => request;
  controller.local = async () => {
    controller.store.update(view => ({ ...view, busy: 'collecting', notice: 'new-session-notice' }));
  };
  const dropping = controller.discard();
  try {
    // A reset makes the old callback obsolete even if its already-sent request returns later.
    await controller.clear();
    await controller.start(true);
    const fresh = get(controller.store).session!;
    assert.ok(fresh);
    assert.notEqual(fresh.id, session.id);
    assert.equal(await controller.repo.owns(fresh.id), true);

    resolveDelete(Response.json({ resources: [{ resource: 'server', status: 'confirmed_deleted' }] }));
    await dropping;
    const view = get(controller.store);
    assert.equal(view.session?.id, fresh.id);
    assert.equal(view.busy, 'collecting');
    assert.equal(view.notice, 'new-session-notice');
    assert.equal(view.readOnly, false);
    assert.equal(await controller.repo.owns(fresh.id), true);
    const stored = await previous.load();
    assert.equal(stored.status, 'candidate');
    if (stored.status === 'candidate') assert.equal(stored.session.id, fresh.id);
  } finally {
    resolveDelete(Response.json({ resources: [] }));
    await dropping;
    await env.cleanup();
  }
});
