import test from 'node:test';
import assert from 'node:assert/strict';
import { get } from 'svelte/store';
import { SessionController } from '../apps/web/src/session';
import { content, interpolate } from '../packages/story/content';

function environment() {
  const originals = new Map(
    ['fetch', 'document', 'navigator', 'window', 'Worker', 'matchMedia', 'isSecureContext'].map(
      (key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)],
    ),
  );
  const document = Object.assign(new EventTarget(), {
    hidden: false,
    createElement(tag: string) {
      return tag === 'video' ? { canPlayType: () => '' } : { getContext: () => null };
    },
  });
  const values = {
    document,
    navigator: {
      userAgent: 'Fixture',
      platform: 'Fixture',
      languages: ['zh-CN'],
      maxTouchPoints: 0,
      cookieEnabled: true,
    },
    window: {},
    matchMedia: () => ({ matches: false }),
    isSecureContext: false,
    Worker: class {
      constructor() {
        throw new Error('Worker unavailable in this fixture');
      }
    },
  };
  for (const [key, value] of Object.entries(values))
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  return () => {
    for (const [key, descriptor] of originals) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  };
}
function controller() {
  const engine = new SessionController();
  engine.store.update((view) => ({
    ...view,
    initialized: true,
    fast: true,
    runtime: { ...view.runtime, aiEnabled: true },
  }));
  return engine;
}

for (const code of [
  'PROOF',
  'VERIFY_TIMEOUT',
  'QUOTA',
  'RATE',
  'CONSENT',
  'NETWORK',
  'UNRECOGNIZED',
])
  test(`AI startup ${code} keeps its fallback reason after ordinary collection starts`, async () => {
    const restore = environment(),
      engine = controller();
    const requests: string[] = [],
      collectingNotices: string[] = [];
    const unsubscribe = engine.store.subscribe((view) => {
      if (view.busy === 'collecting') collectingNotices.push(view.notice);
    });
    globalThis.fetch = async (url) => {
      requests.push(String(url));
      return Response.json({ code }, { status: 403 });
    };
    try {
      await engine.start(false, 'ai');
      const state = get(engine.store);
      const reasons = content.recovery.aiVerificationReasons as Record<string, string>;
      const expected = interpolate(content.recovery.aiVerificationFailed, {
        reason: reasons[code] ?? reasons.UNKNOWN,
      });
      assert.equal(state.session?.mode, 'standard');
      assert.equal(state.session?.history.at(-1)?.scene, 'identity');
      assert.equal(state.session?.history.at(-1)?.narrationSource, 'template');
      assert.equal(state.session?.aiEverSent, false);
      assert.equal(state.notice, expected);
      assert.ok(collectingNotices.length > 0);
      assert.ok(collectingNotices.every((notice) => notice === expected));
      assert.equal(
        state.error,
        '',
        'the new task may clear its error without erasing the mode-change notice',
      );
      assert.deepEqual(requests, ['/api/verification/challenge']);
      assert.doesNotMatch(state.notice, /请重新验证|AI.*生成成功|已向模型.*发送/);
    } finally {
      unsubscribe();
      engine.destroy();
      restore();
    }
  });

for (const at of ['challenge', 'admission'] as const)
  test(`cancelling AI startup at ${at} remains a cancellation when local collection continues`, async () => {
    const restore = environment(),
      engine = controller();
    const requests: string[] = [];
    let reached!: () => void;
    const waiting = new Promise<void>((resolve) => {
      reached = resolve;
    });
    if (at === 'admission') {
      class VerificationWorker {
        onmessage?: (event: { data: unknown }) => void;
        onerror?: () => void;
        constructor(url: URL) {
          if (url.pathname.includes('identity.worker')) throw new Error('No local worker fixture');
        }
        postMessage() {
          queueMicrotask(() => this.onmessage?.({ data: { solution: { counter: 1 } } }));
        }
        terminate() {}
      }
      Object.defineProperty(globalThis, 'Worker', {
        configurable: true,
        value: VerificationWorker,
      });
    }
    globalThis.fetch = async (url, init) => {
      requests.push(String(url));
      if (at === 'admission' && String(url) === '/api/verification/challenge')
        return Response.json({ id: 'fixture-challenge', challenge: {} });
      reached();
      return new Promise<Response>((_, reject) => {
        const cancel = () => reject(new DOMException('cancelled', 'AbortError'));
        init?.signal?.addEventListener('abort', cancel, { once: true });
        if (init?.signal?.aborted) cancel();
      });
    };
    try {
      const start = engine.start(false, 'ai');
      await waiting;
      engine.cancel();
      assert.equal(get(engine.store).notice, content.recovery.aiVerificationCancelled);
      await start;
      const state = get(engine.store);
      assert.equal(state.session?.mode, 'standard');
      assert.equal(state.session?.history.at(-1)?.scene, 'identity');
      assert.equal(state.session?.aiEverSent, false);
      assert.equal(state.notice, content.recovery.aiVerificationCancelled);
      assert.equal(state.error, '');
      assert.deepEqual(
        requests,
        at === 'challenge'
          ? ['/api/verification/challenge']
          : ['/api/verification/challenge', '/api/ai/sessions'],
      );
      assert.doesNotMatch(state.notice, /失效|失败|未通过|没有.*发送|删除/);
    } finally {
      engine.destroy();
      restore();
    }
  });

test('cancelling renewal keeps the explicit ordinary-mode notice instead of reporting an invalid proof', async () => {
  const restore = environment(),
    engine = controller();
  let reached!: () => void;
  const waiting = new Promise<void>((resolve) => {
    reached = resolve;
  });
  // First create an ordinary page session without running admission.
  await engine.start(false);
  engine.store.update((view) => ({
    ...view,
    session: { ...view.session!, mode: 'ai', aiSessionId: 'bound-session' },
  }));
  globalThis.fetch = async (_, init) => {
    reached();
    return new Promise<Response>((_, reject) => {
      const abort = () => reject(new DOMException('cancelled', 'AbortError'));
      init?.signal?.addEventListener('abort', abort, { once: true });
      if (init?.signal?.aborted) abort();
    });
  };
  try {
    const pending = engine.renew();
    await waiting;
    engine.cancel();
    await pending;
    const state = get(engine.store);
    assert.equal(state.session?.mode, 'standard');
    assert.equal(state.notice, content.recovery.aiVerificationCancelled);
    assert.equal(state.error, '');
    assert.equal(
      state.session?.aiSessionId,
      'bound-session',
      'cancelling validation must retain the binding needed for cleanup',
    );
  } finally {
    engine.destroy();
    restore();
  }
});

test('AI startup fallback retains an earlier warning that local progress could not be saved', async () => {
  const restore = environment(),
    engine = controller();
  (engine as any).storageAvailable = true;
  engine.repo.claim = async () => {
    throw new Error('storage unavailable');
  };
  globalThis.fetch = async () => Response.json({ code: 'QUOTA' }, { status: 403 });
  try {
    await engine.start(true, 'ai');
    const state = get(engine.store);
    assert.equal(state.session?.checkpointEnabled, false);
    assert.equal(state.session?.mode, 'standard');
    assert.ok(state.notice.includes(content.recovery.noStorage));
    assert.ok(state.notice.includes(content.recovery.aiVerificationReasons.QUOTA));
    assert.equal(state.session?.history.at(-1)?.scene, 'identity');
  } finally {
    engine.destroy();
    restore();
  }
});
