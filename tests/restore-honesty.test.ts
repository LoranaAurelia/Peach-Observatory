import { readPresentation } from './read-presentation';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { get } from 'svelte/store';
import { SessionController } from '../apps/web/src/session';
import { newId, type Session, type Observation, type Finding } from '../packages/contracts';
import { content } from '../packages/story/content';
import { compose } from '../packages/story/composer';
import { checkpointSession } from '../packages/story/privacy';
import { hasUsableValue } from '../packages/story/observations';
import { RULE_VERSION } from '../packages/rules';

function fixture(): Session {
  const now = Date.now();
  return {
    id: newId(),
    epoch: 1,
    createdAt: now,
    expiresAt: now + 60000,
    stage: 'permissions',
    localIndex: 4,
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
    contentVersion: content.boot.version,
    ruleVersion: RULE_VERSION,
  };
}
function live(session = fixture()) {
  const controller = new SessionController();
  controller.store.update((view) => ({ ...view, initialized: true, fast: true, session }));
  (controller as any).storageAvailable = true;
  let saved = checkpointSession(session);
  controller.repo.write = async (current) => {
    saved = checkpointSession(current);
    return true;
  };
  return { controller, checkpoint: () => structuredClone(saved) };
}
function recovering(session: Session) {
  const controller = new SessionController();
  const candidate = { status: 'candidate' as const, session, savedAt: Date.now() };
  controller.store.update((view) => ({ ...view, initialized: true, fast: true, candidate }));
  controller.repo.load = async () => candidate;
  controller.repo.claim = async () => true;
  return controller;
}
function browser(getUserMedia: () => Promise<unknown>) {
  const originals = ['navigator', 'isSecureContext'].map(
    (name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const,
  );
  Object.defineProperty(globalThis, 'isSecureContext', { configurable: true, value: true });
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: { mediaDevices: { getUserMedia } },
  });
  return () => {
    for (const [name, descriptor] of originals) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else Reflect.deleteProperty(globalThis, name);
    }
  };
}
function camera(): Observation {
  return {
    id: newId(),
    probeId: 'camera',
    scope: 'permission.camera',
    status: 'ok',
    source: 'MediaDevices.getUserMedia',
    observedAt: new Date().toISOString(),
    snapshotId: newId(),
    durationMs: 1,
    semantics: 'reported',
    sensitivity: 'sensitive',
    value: { tracks: [{ kind: 'video' }], tracksStopped: true },
  };
}

test('an accepted permission interrupted across recovery remains an attempt without reopening a device', async () => {
  const { controller, checkpoint } = live();
  let nativeCalls = 0;
  const restoreBrowser = browser(() => {
    nativeCalls++;
    return new Promise(() => {});
  });
  let restored: SessionController | undefined;
  try {
    await controller.preparePermission('camera');
    const pending = controller.permission('camera');
    await controller.persist(); // Models heartbeat or pagehide while the native request is pending.
    const saved = checkpoint();
    assert.equal(nativeCalls, 1);
    assert.equal(saved.consentReceipts?.at(-1)?.accepted, true);
    assert.equal(saved.permissionPending, 'camera');
    controller.destroy();
    await pending;

    restored = recovering(saved);
    await restored.restore();
    const observation = get(restored.store).session!.observations.camera;
    assert.equal(observation?.status, 'cancelled');
    assert.equal(observation?.reasonCode, 'interrupted');
    assert.equal(observation?.value, undefined);
    assert.ok(get(restored.store).session!.history.some((block) => block.scene === 'camera'));
    await restored.finish();
    const lines = get(restored.store).session!.history.at(-1)!.lines.join('\n');
    assert.match(lines, /(?:记录里有 1 项实验试过|试过的 1 项实验|记录里的 1 项实验)/);
    assert.match(lines, /另有 2 项没有尝试记录/);
    assert.equal(nativeCalls, 1, 'restoring or summarizing must not repeat the native request');
  } finally {
    restoreBrowser();
    controller.destroy();
    restored?.destroy();
  }
});

test('a permission explanation opened without confirmation is not counted as an attempt after recovery', async () => {
  const { controller, checkpoint } = live();
  let nativeCalls = 0;
  const restoreBrowser = browser(async () => {
    nativeCalls++;
    throw new Error('unexpected device access');
  });
  let restored: SessionController | undefined;
  try {
    await controller.preparePermission('camera');
    const saved = checkpoint();
    assert.equal(saved.permissionPending, 'camera');
    assert.equal(
      saved.consentReceipts?.some(
        (receipt) => receipt.scope === 'permission.camera' && receipt.accepted,
      ) ?? false,
      false,
    );
    restored = recovering(saved);
    await restored.restore();
    await restored.finish();
    const session = get(restored.store).session!;
    assert.equal(session.observations.camera, undefined);
    assert.equal(
      session.history.some((block) => block.scene === 'camera'),
      false,
    );
    assert.match(
      session.history.at(-1)!.lines.join('\n'),
      /定位、摄像头和麦克风都没有尝试记录，也没有对应结果/,
    );
    assert.equal(nativeCalls, 0);
  } finally {
    restoreBrowser();
    controller.destroy();
    restored?.destroy();
  }
});

test('a crash after native access but before its next checkpoint does not turn missing records into proof of non-execution', async () => {
  const { controller, checkpoint } = live();
  let nativeCalls = 0;
  let markStarted!: () => void;
  const started = new Promise<void>((resolve) => {
    markStarted = resolve;
  });
  const restoreBrowser = browser(() => {
    nativeCalls++;
    markStarted();
    return new Promise(() => {});
  });
  let restored: SessionController | undefined;
  try {
    await controller.preparePermission('camera');
    const beforeRequest = checkpoint();
    const pending = controller.permission('camera');
    await started;
    assert.equal(nativeCalls, 1);
    assert.equal(get(controller.store).session!.consentReceipts?.at(-1)?.accepted, true);
    assert.deepEqual(
      checkpoint(),
      beforeRequest,
      'the native call has happened but its receipt is not durable yet',
    );
    controller.destroy(); // A crash cannot flush an additional checkpoint.
    await pending;

    restored = recovering(beforeRequest);
    await restored.restore();
    await restored.finish();
    const session = get(restored.store).session!;
    const lines = session.history.at(-1)!.lines.join('\n');
    assert.equal(session.observations.camera, undefined);
    assert.match(lines, /定位、摄像头和麦克风都没有尝试记录，也没有对应结果/);
    assert.doesNotMatch(lines, /没尝试过|从未执行|从未读取|本页尝试了 \d+ 项权限实验/);
    assert.doesNotMatch(lines, /已尝试 0 项|另有 3 项未执行/);
    assert.equal(
      nativeCalls,
      1,
      'recovery must neither fabricate a saved attempt nor repeat device access',
    );
  } finally {
    restoreBrowser();
    controller.destroy();
    restored?.destroy();
  }
});

test('opening a new confirmation after a completed experiment does not overwrite its saved observation', async () => {
  const { controller, checkpoint } = live();
  let nativeCalls = 0,
    stops = 0;
  const restoreBrowser = browser(async () => {
    nativeCalls++;
    return {
      getTracks: () => [
        {
          kind: 'video',
          label: 'camera',
          getSettings: () => ({ width: 640 }),
          stop: () => {
            stops++;
          },
        },
      ],
    };
  });
  let restored: SessionController | undefined;
  try {
    await controller.preparePermission('camera');
    await controller.permission('camera');
    controller.presenter.skip();
    readPresentation(controller.presenter);
    await controller.next(get(controller.store).session!.history.at(-1)!.id);
    await controller.preparePermission('camera');
    const saved = checkpoint();
    assert.equal(saved.observations.camera.status, 'ok');
    assert.equal(saved.observations.camera.reasonCode, 'omitted_on_restore');
    assert.equal(saved.permissionPending, 'camera');

    restored = recovering(saved);
    await restored.restore();
    const session = get(restored.store).session!;
    assert.deepEqual(session.observations.camera, saved.observations.camera);
    assert.equal(session.history.filter((block) => block.scene === 'camera').length, 1);
    assert.equal(nativeCalls, 1);
    assert.equal(stops, 1);
  } finally {
    restoreBrowser();
    controller.destroy();
    restored?.destroy();
  }
});

for (const scene of ['summary', 'permissions_summary'] as const) {
  test(`same-version recovery of ${scene} recalculates currently readable values after redaction`, async () => {
    const session = fixture();
    session.stage = 'summary';
    session.observations = { camera: camera() };
    const block = compose(scene, session.observations, [], undefined, { seed: session.seed });
    session.history = [block];
    session.viewport = { following: false, anchorId: block.id, offsetPx: 27 };
    const saved = checkpointSession(session);
    assert.equal(saved.contentVersion, content.boot.version);
    assert.equal(hasUsableValue(saved.observations.camera), false);
    const restored = recovering(saved);
    const originalFetch = globalThis.fetch;
    let requests = 0;
    globalThis.fetch = async () => {
      requests++;
      throw new Error('recovery must remain local');
    };
    try {
      await restored.restore();
      const result = get(restored.store).session!;
      const historical = result.history.find((item) => item.id === block.id)!;
      const lines = historical.lines.join('\n');
      if (scene === 'summary') {
        assert.match(lines, /当前能看到读数的有 0 项/);
        assert.match(lines, /这次记下了 1 项观察/);
        assert.doesNotMatch(lines, /所以，咱猜你/);
      } else {
        assert.match(lines, /目前没有可用读数。/);
        assert.doesNotMatch(lines, /其中 1 项保留了可用结果/);
      }
      assert.equal(historical.snapshotId, block.snapshotId);
      assert.deepEqual(historical.observations, saved.history[0].observations);
      assert.deepEqual(result.viewport, saved.viewport);
      assert.equal(requests, 0);
    } finally {
      globalThis.fetch = originalFetch;
      restored.destroy();
    }
  });
}

test('recovery does not reuse an obsolete noConflict conclusion when current rules have no comparable evidence', async () => {
  const session = fixture();
  session.stage = 'summary';
  session.ruleVersion = '1';
  const stale: Finding = {
    id: 'noConflict',
    assessment: 'consistent',
    strength: 'weak',
    evidenceIds: [],
    ruleVersion: '1',
    claimKey: 'noConflict',
  };
  session.findings = [stale];
  const block = compose('summary', {}, [stale]);
  session.history = [block];
  const saved = checkpointSession(session),
    restored = recovering(saved);
  const originalFetch = globalThis.fetch;
  let requests = 0;
  globalThis.fetch = async () => {
    requests++;
    throw new Error('rule migration must remain local');
  };
  try {
    await restored.restore();
    const result = get(restored.store).session!;
    const historical = result.history.find((item) => item.id === block.id)!;
    assert.equal(result.ruleVersion, RULE_VERSION);
    assert.equal(
      result.findings.some((finding) => finding.id === 'noConflict'),
      false,
    );
    assert.equal(
      historical.findings.some((finding) => finding.id === 'noConflict'),
      false,
    );
    assert.ok(result.findings.some((finding) => finding.id === 'insufficientEvidence'));
    assert.ok(historical.findings.some((finding) => finding.id === 'insufficientEvidence'));
    assert.ok(!historical.lines.join('\n').includes(content.findings.noConflict.body));
    assert.equal(historical.snapshotId, block.snapshotId);
    assert.equal(requests, 0);
  } finally {
    globalThis.fetch = originalFetch;
    restored.destroy();
  }
});
