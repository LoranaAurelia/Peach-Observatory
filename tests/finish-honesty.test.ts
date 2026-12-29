import { test } from 'node:test';
import assert from 'node:assert/strict';
import { get } from 'svelte/store';
import { SessionController } from '../apps/web/src/session';
import { newId, type Session } from '../packages/contracts';
import { content } from '../packages/story/content';

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
function engine(stage: Session['stage']) {
  const controller = new SessionController();
  const now = Date.now();
  const session: Session = {
    id: newId(),
    epoch: 1,
    createdAt: now,
    expiresAt: now + 60000,
    stage,
    localIndex: stage === 'local' ? 0 : 4,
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
  };
  controller.store.update((view) => ({ ...view, initialized: true, fast: true, session }));
  return controller;
}

test('finishing while an authorized camera request is pending preserves its attempted/cancelled record and stops late media', async () => {
  const controller = engine('permissions');
  const originalNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const originalSecure = Object.getOwnPropertyDescriptor(globalThis, 'isSecureContext');
  const started = deferred<void>(),
    media = deferred<any>();
  let calls = 0,
    stops = 0;
  Object.defineProperty(globalThis, 'isSecureContext', { configurable: true, value: true });
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: {
      mediaDevices: {
        getUserMedia: () => {
          calls++;
          started.resolve();
          return media.promise;
        },
      },
    },
  });
  try {
    await controller.preparePermission('camera');
    const pending = controller.permission('camera');
    await started.promise;
    await controller.finish();
    await pending;
    media.resolve({
      getTracks: () => [
        {
          kind: 'video',
          label: 'late-device',
          getSettings: () => ({ width: 640 }),
          stop: () => {
            stops++;
          },
        },
      ],
    });
    await new Promise((resolve) => setTimeout(resolve, 0));

    const session = get(controller.store).session!;
    assert.equal(calls, 1);
    assert.equal(stops, 1, 'the abandoned request must still stop a stream that arrives later');
    assert.equal(session.observations.camera?.status, 'cancelled');
    assert.equal(session.observations.camera?.scope, 'permission.camera');
    assert.equal(session.observations.camera?.value, undefined);
    assert.ok(session.history.some((block) => block.scene === 'camera'));
    assert.equal(session.history.at(-1)?.scene, 'summary');
    const text = session.history.at(-1)!.lines.join('\n');
    assert.match(text, /(?:记录里有 1 项实验试过|试过的 1 项实验|记录里的 1 项实验)/);
    assert.match(text, /另有 2 项没有尝试记录/);
    assert.doesNotMatch(text, /本页尝试了 0 项权限实验|这次没有尝试记录/);
  } finally {
    if (originalNavigator) Object.defineProperty(globalThis, 'navigator', originalNavigator);
    else Reflect.deleteProperty(globalThis, 'navigator');
    if (originalSecure) Object.defineProperty(globalThis, 'isSecureContext', originalSecure);
    else Reflect.deleteProperty(globalThis, 'isSecureContext');
    controller.destroy();
  }
});

test('finishing after a network POST starts cannot relabel it as never executed or accept its late successful response', async () => {
  const controller = engine('network_gate');
  const originalFetch = globalThis.fetch;
  const started = deferred<void>(),
    response = deferred<Response>();
  let requests = 0;
  globalThis.fetch = async (path, options) => {
    assert.equal(String(path), '/api/observe/network');
    assert.equal(options?.method, 'POST');
    requests++;
    started.resolve();
    return response.promise; // Deliberately models an already-sent request that ignores local abort.
  };
  try {
    const pending = controller.network(true);
    await started.promise;
    await controller.finish();
    response.resolve(
      new Response(
        JSON.stringify({ family: 4, ip: '198.51.100.7', observedAt: new Date().toISOString() }),
        { status: 200 },
      ),
    );
    await pending;

    const session = get(controller.store).session!;
    assert.equal(requests, 1);
    assert.equal(session.networkConsent, true);
    assert.equal(session.observations.network?.status, 'cancelled');
    assert.equal(session.observations.network?.scope, 'network_observation');
    assert.equal(session.observations.network?.value, undefined);
    assert.ok(session.history.some((block) => block.scene === 'network'));
    assert.equal(session.history.at(-1)?.scene, 'summary');
    const text = session.history.at(-1)!.lines.join('\n');
    assert.ok(
      !text.includes(content.variants.summaryNetworkSkipped),
      'a POST was started; the report must not claim no server observation was executed',
    );
    assert.ok(
      !JSON.stringify(session).includes('198.51.100.7'),
      'late raw response must not enter report or history',
    );
  } finally {
    globalThis.fetch = originalFetch;
    controller.destroy();
  }
});

test('finishing before local observations exist produces a readable empty report without fabricated attempts', async () => {
  const controller = engine('local');
  try {
    await controller.finish();
    const session = get(controller.store).session!;
    assert.deepEqual(session.observations, {});
    assert.equal(session.history.length, 1);
    assert.equal(session.history[0].scene, 'summary');
    assert.ok(session.history[0].lines.every((line) => /\S/.test(line)));
    const text = session.history[0].lines.join('\n');
    assert.match(text, /这次记下了 0 项观察/);
    assert.match(text, /定位、摄像头和麦克风都没有尝试记录，也没有对应结果/);
    assert.doesNotMatch(text, /本页尝试了 \d+ 项权限实验|还有 0 项没有可显示的读数/);
    assert.ok(text.includes(content.variants.summaryNetworkSkipped));
    assert.equal(get(controller.store).busy, null);
    assert.equal(get(controller.presenter.store).phase, 'reading');
  } finally {
    controller.destroy();
  }
});
