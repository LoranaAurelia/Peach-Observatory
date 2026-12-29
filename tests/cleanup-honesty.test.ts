import { test } from 'node:test';
import assert from 'node:assert/strict';
import { get } from 'svelte/store';
import { SessionController } from '../apps/web/src/session';
import { clearConfirmation, cleanupStatus } from '../apps/web/src/disclosure';
import { newId, type Session } from '../packages/contracts';
import { content } from '../packages/story/content';

function engine(checkpointEnabled = true) {
  const controller = new SessionController();
  const now = Date.now();
  const session: Session = {
    id: newId(),
    epoch: 1,
    createdAt: now,
    expiresAt: now + 60000,
    stage: 'summary',
    localIndex: 4,
    mode: 'ai',
    history: [],
    observations: {},
    findings: [],
    checkpointEnabled,
    networkConsent: false,
    aiEverSent: true,
    aiSessionId: newId(),
    cleanup: [],
    closed: false,
    seed: 1,
    viewport: { following: true },
  };
  controller.store.update((view) => ({ ...view, initialized: true, fast: true, session }));
  return controller;
}

test('clearing after failed local cleanup warns before and after clearing without inventing another deletion', async () => {
  const controller = engine();
  const originalFetch = globalThis.fetch;
  let revocations = 0,
    requests = 0;
  controller.repo.revoke = async () => {
    revocations++;
    throw new Error('IndexedDB unavailable');
  };
  globalThis.fetch = async () => {
    requests++;
    throw new Error('must not delete the server after local uncertainty');
  };
  try {
    await controller.end();
    const closed = get(controller.store).session!;
    assert.equal(closed.cleanup.find((item) => item.resource === 'local')?.status, 'failed');
    assert.equal(closed.cleanup.find((item) => item.resource === 'server')?.status, 'unconfirmed');
    assert.equal(clearConfirmation(closed, false), content.recovery.clearUnconfirmedQuestion);
    assert.match(clearConfirmation(closed, false), /还没有确认删除/);
    assert.match(clearConfirmation(closed, false), /离开清理重试入口/);

    await controller.clear();
    assert.equal(get(controller.store).session, null);
    assert.equal(get(controller.store).notice, content.cleanup.clearedUnconfirmed);
    assert.match(get(controller.store).notice, /删除仍未确认/);
    assert.match(get(controller.store).notice, /仍可能出现恢复提示/);
    assert.equal(
      revocations,
      1,
      'clearing the page must not be represented as a second successful deletion',
    );
    assert.equal(requests, 0);
  } finally {
    globalThis.fetch = originalFetch;
    controller.destroy();
  }
});

test('retrying remote cleanup preserves confirmed local deletion after checkpoint storage was disabled', async () => {
  const controller = engine(false);
  const originalFetch = globalThis.fetch;
  const session = get(controller.store).session!;
  // An earlier write failure disabled future saves, but the previous checkpoint still existed.
  (controller as any).checkpointSessionId = session.id;
  let revocations = 0,
    requests = 0;
  controller.repo.revoke = async (id) => {
    assert.equal(id, session.id);
    revocations++;
    return true;
  };
  globalThis.fetch = async (path, options) => {
    assert.equal(String(path), '/api/session');
    assert.equal(options?.method, 'DELETE');
    assert.equal(JSON.parse(String(options?.body)).expectedSessionId, session.aiSessionId);
    requests++;
    if (requests === 1) throw new Error('network unavailable');
    return Response.json({ resources: [{ resource: 'server', status: 'confirmed_deleted' }] });
  };
  try {
    await controller.end();
    let cleanup = get(controller.store).session!.cleanup;
    assert.equal(cleanup.find((item) => item.resource === 'local')?.status, 'confirmed_deleted');
    assert.equal(cleanup.find((item) => item.resource === 'server')?.status, 'unconfirmed');
    assert.equal((controller as any).checkpointSessionId, undefined);

    await controller.retryCleanup();
    cleanup = get(controller.store).session!.cleanup;
    assert.equal(
      cleanup.find((item) => item.resource === 'local')?.status,
      'confirmed_deleted',
      'a confirmed deletion must not later be relabeled as a checkpoint that never existed',
    );
    assert.equal(cleanup.find((item) => item.resource === 'server')?.status, 'confirmed_deleted');
    assert.equal(cleanup.filter((item) => item.resource === 'local').length, 1);
    assert.equal(revocations, 1, 'already confirmed local deletion needs no second attempt');
    assert.equal(requests, 2);
    assert.equal(
      clearConfirmation(get(controller.store).session, false),
      content.recovery.clearQuestion,
    );
  } finally {
    globalThis.fetch = originalFetch;
    controller.destroy();
  }
});

test('unconfirmed local cleanup describes browser expiry rather than promising server-driven deletion', () => {
  const local = cleanupStatus({ resource: 'local', status: 'unconfirmed' });
  assert.equal(local, content.cleanup.localUnconfirmed);
  assert.match(local, /记录到期后不能恢复/);
  assert.match(local, /网页关闭期间无法保证准点删除/);
  assert.ok(!local.includes('服务运行或重启时清理'));
  assert.equal(
    cleanupStatus({ resource: 'server', status: 'unconfirmed' }),
    content.cleanup.unconfirmed,
  );
});
