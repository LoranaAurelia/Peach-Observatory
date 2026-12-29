import { sessionLifetime } from './session-lifetime';
import test from 'node:test';
import assert from 'node:assert/strict';
import { get } from 'svelte/store';
import { SessionController, canRenewAi } from '../apps/web/src/session';
import { ScrollController } from '../apps/web/src/viewport/controller';
import { AI_FACTS_VERSION, newId, type Session } from '../packages/contracts';

function session(): Session {
  return {
    id: newId(),
    epoch: 1,
    ...sessionLifetime(),
    stage: 'network_gate',
    localIndex: 4,
    mode: 'ai',
    history: [],
    observations: {},
    findings: [],
    checkpointEnabled: false,
    networkConsent: false,
    aiEverSent: false,
    aiDisclosureVersion: AI_FACTS_VERSION,
    aiSessionId: newId(),
    policyVersion: '2026-11-04',
    cleanup: [],
    closed: false,
    seed: 1,
    viewport: { following: true },
  };
}

test('actual AI failures offer renewal only when renewing admission can address the error', async () => {
  const fetch = globalThis.fetch;
  const document = Object.getOwnPropertyDescriptor(globalThis, 'document');
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    value: Object.assign(new EventTarget(), { hidden: false }),
  });
  try {
    for (const code of [
      'ADMISSION_EXPIRED',
      'PROOF',
      'VERIFY_TIMEOUT',
      'AI_INVALID',
      'AI_OUTPUT_LIMIT',
      'BUDGET',
      'QUOTA',
      'UNCERTAIN',
      'NETWORK',
    ]) {
      const engine = new SessionController();
      engine.store.update((view) => ({
        ...view,
        initialized: true,
        fast: true,
        session: session(),
      }));
      let calls = 0;
      globalThis.fetch = async (url) => {
        if (String(url) === '/api/observe/network')
          return Response.json({ ip: '1.1.1.1', family: 4, observedAt: new Date().toISOString() });
        calls++;
        return Response.json({ code }, { status: 403 });
      };
      try {
        await engine.network(true);
        const view = get(engine.store);
        assert.equal(view.errorCode, code);
        assert.equal(
          canRenewAi(view),
          ['ADMISSION_EXPIRED', 'PROOF', 'VERIFY_TIMEOUT'].includes(code),
          code,
        );
        assert.equal(view.session!.history.at(-1)!.narrationSource, 'template');
        assert.equal(calls, 1, 'offering a recovery action must not repeat the paid request');
        assert.equal(canRenewAi({ ...view, readOnly: true }), false);
        assert.equal(
          canRenewAi({ ...view, session: { ...view.session!, stage: 'summary' } }),
          false,
        );
        assert.equal(
          canRenewAi({ ...view, runtime: { ...view.runtime, policyVersion: 'updated-policy' } }),
          false,
        );
        assert.equal(canRenewAi({ ...view, session: { ...view.session!, closed: true } }), false);
        assert.equal(
          canRenewAi({ ...view, session: { ...view.session!, aiSessionId: undefined } }),
          false,
        );
      } finally {
        engine.destroy();
      }
    }
  } finally {
    globalThis.fetch = fetch;
    if (document) Object.defineProperty(globalThis, 'document', document);
    else Reflect.deleteProperty(globalThis, 'document');
  }
});

test('explicit reading navigation transfers focus once; later content resizing does not steal it', () => {
  const old = Object.fromEntries(
    ['requestAnimationFrame', 'cancelAnimationFrame', 'ResizeObserver'].map((key) => [
      key,
      Object.getOwnPropertyDescriptor(globalThis, key),
    ]),
  );
  const frames = new Map<number, FrameRequestCallback>();
  let next = 0,
    resize!: () => void,
    top = 0,
    focused = '';
  const calls: Array<{ id: string; options: FocusOptions | undefined }> = [];
  Object.assign(globalThis, {
    requestAnimationFrame(callback: FrameRequestCallback) {
      const id = ++next;
      frames.set(id, callback);
      return id;
    },
    cancelAnimationFrame(id: number) {
      frames.delete(id);
    },
    ResizeObserver: class {
      constructor(callback: () => void) {
        resize = callback;
      }
      observe() {}
      disconnect() {}
    },
  });
  const target = {
    dataset: { reading: 'analysis' },
    focus(options?: FocusOptions) {
      focused = 'analysis';
      calls.push({ id: focused, options });
    },
    getBoundingClientRect() {
      return { top: 800 - top, bottom: 1200 - top };
    },
  };
  const element = {
    get scrollTop() {
      return top;
    },
    set scrollTop(value: number) {
      top = value;
    },
    scrollHeight: 2000,
    clientHeight: 500,
    getBoundingClientRect() {
      return { top: 100, right: 600 };
    },
    querySelectorAll() {
      return [target];
    },
    addEventListener() {},
    removeEventListener() {},
  } as unknown as HTMLElement;
  const flush = () => {
    const pending = [...frames.values()];
    frames.clear();
    pending.forEach((callback) => callback(0));
  };
  const scroll = new ScrollController(element, {} as HTMLElement);
  try {
    scroll.read('analysis');
    assert.equal(focused, 'analysis');
    assert.deepEqual(calls, [{ id: 'analysis', options: { preventScroll: true } }]);
    assert.equal(top, 684);
    flush();
    focused = 'reader-selected-link';
    resize();
    flush();
    assert.equal(focused, 'reader-selected-link');
    assert.equal(calls.length, 1);
    assert.equal(top, 684);
  } finally {
    scroll.destroy();
    for (const [key, descriptor] of Object.entries(old)) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
});
