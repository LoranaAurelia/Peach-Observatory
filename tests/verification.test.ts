import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { verify } from '../apps/web/src/verification';
import { ApiError } from '../apps/web/src/api';
import { content } from '../packages/story/content';

// These fixtures exercise worker ownership and request binding. Official proof
// calculation and verification are separately exercised by server tests.
function fixture(
  options: {
    throwOnConstruct?: boolean;
    throwOnPost?: boolean;
    autoSolve?: boolean;
    hidden?: boolean;
  } = {},
) {
  const original = new Map(
    ['Worker', 'document', 'fetch', 'setTimeout', 'clearTimeout'].map(
      (k) => [k, Object.getOwnPropertyDescriptor(globalThis, k)] as const,
    ),
  );
  const timers = new Map<number, () => void>();
  let nextTimer = 0;
  const listeners = new Set<EventListenerOrEventListenerObject>();
  class TestDocument extends EventTarget {
    hidden = options.hidden ?? false;
    override addEventListener(
      type: string,
      listener: EventListenerOrEventListenerObject | null,
      opt?: AddEventListenerOptions | boolean,
    ) {
      if (type === 'visibilitychange' && listener) listeners.add(listener);
      super.addEventListener(type, listener, opt);
    }
    override removeEventListener(
      type: string,
      listener: EventListenerOrEventListenerObject | null,
      opt?: EventListenerOptions | boolean,
    ) {
      if (type === 'visibilitychange' && listener) listeners.delete(listener);
      super.removeEventListener(type, listener, opt);
    }
  }
  const document = new TestDocument();
  let started!: (worker: FakeWorker) => void;
  const workerStarted = new Promise<FakeWorker>((resolve) => {
    started = resolve;
  });
  const workers: FakeWorker[] = [];
  class FakeWorker {
    terminated = 0;
    onmessage: ((event: { data: any }) => void) | null = null;
    onerror: (() => void) | null = null;
    constructor() {
      if (options.throwOnConstruct) throw new Error('worker unavailable');
      workers.push(this);
    }
    postMessage(_value: unknown) {
      started(this);
      if (options.throwOnPost) throw new Error('message serialization failed');
      if (options.autoSolve)
        queueMicrotask(() =>
          this.onmessage?.({ data: { solution: { counter: 1, derivedKey: 'a'.repeat(64) } } }),
        );
    }
    terminate() {
      this.terminated++;
    }
  }
  const requests: { path: string; body: any }[] = [];
  const sid = randomUUID(),
    challengeId = randomUUID();
  const fetcher: typeof fetch = async (path, init) => {
    requests.push({ path: String(path), body: JSON.parse(String(init?.body)) });
    return new Response(
      JSON.stringify(
        String(path).endsWith('/challenge')
          ? { id: challengeId, challenge: { test: 'worker-fixture' } }
          : { id: sid, expiresAt: Date.now() + 60000, admittedUntil: Date.now() + 30000 },
      ),
    );
  };
  for (const [key, value] of Object.entries({
    Worker: FakeWorker,
    document,
    fetch: fetcher,
    setTimeout: (callback: () => void) => {
      const id = ++nextTimer;
      timers.set(id, callback);
      return id;
    },
    clearTimeout: (id: number) => {
      timers.delete(id);
    },
  }))
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  return {
    document,
    requests,
    workers,
    workerStarted,
    timers,
    listeners,
    sid,
    clean: () => {
      for (const [key, descriptor] of original) {
        if (descriptor) Object.defineProperty(globalThis, key, descriptor);
        else Reflect.deleteProperty(globalThis, key);
      }
    },
  };
}
const proofError = (error: unknown) => {
  if (!(error instanceof ApiError) || error.code !== 'PROOF') return false;
  // Worker failure, interruption and rejected proof share this code. The visible
  // message must not claim that every failure was an expired or reused proof.
  assert.match(content.errors.PROOF, /未完成或未通过/);
  assert.doesNotMatch(content.errors.PROOF, /已失效|已过期|用过|已使用/);
  return true;
};

test('renew verification without a page-session binding fails before any request or worker', async () => {
  const x = fixture();
  try {
    await assert.rejects(
      verify('renew', 'policy', new AbortController().signal),
      (e) => e instanceof ApiError && e.code === 'SESSION',
    );
    assert.equal(x.requests.length, 0);
    assert.equal(x.workers.length, 0);
  } finally {
    x.clean();
  }
});
test('renew verification carries one captured session binding through challenge and solution requests', async () => {
  const x = fixture({ autoSolve: true }),
    operationId = randomUUID();
  try {
    await verify('renew', 'policy', new AbortController().signal, operationId, undefined, x.sid);
    assert.deepEqual(
      x.requests.map((r) => r.path),
      ['/api/verification/challenge', '/api/verification/renew'],
    );
    assert.deepEqual(x.requests[0].body, { action: 'renew', expectedSessionId: x.sid });
    assert.equal(x.requests[1].body.expectedSessionId, x.sid);
    assert.equal(x.requests[1].body.operationId, operationId);
    assert.equal(x.workers[0].terminated, 1);
    assert.equal(x.timers.size, 0);
    assert.equal(x.listeners.size, 0);
  } finally {
    x.clean();
  }
});
test('create verification keeps creation identity separate from renewal binding', async () => {
  const x = fixture({ autoSolve: true }),
    operationId = randomUUID(),
    expiry = Date.now() + 60000;
  try {
    await verify('create', 'policy', new AbortController().signal, operationId, expiry);
    assert.deepEqual(x.requests[0].body, { action: 'create' });
    assert.equal(x.requests[1].path, '/api/ai/sessions');
    assert.equal(x.requests[1].body.localExpiresAt, expiry);
    assert.equal(x.requests[1].body.expectedSessionId, undefined);
  } finally {
    x.clean();
  }
});
for (const cause of [
  'postMessage throw',
  'worker error',
  'abort',
  'page hidden',
  'timeout',
] as const) {
  test(`verification ${cause} terminates the worker and never submits a proof`, async () => {
    const x = fixture({ throwOnPost: cause === 'postMessage throw' }),
      controller = new AbortController();
    try {
      const pending = verify('create', 'policy', controller.signal);
      const checked = assert.rejects(
        pending,
        cause === 'timeout'
          ? (e: unknown) => e instanceof ApiError && e.code === 'VERIFY_TIMEOUT'
          : proofError,
      );
      const worker = await x.workerStarted;
      if (cause === 'worker error') worker.onerror?.();
      if (cause === 'abort') controller.abort();
      if (cause === 'page hidden') {
        x.document.hidden = true;
        x.document.dispatchEvent(new Event('visibilitychange'));
      }
      if (cause === 'timeout') for (const callback of [...x.timers.values()]) callback();
      await checked;
      // A late fake message cannot revive an aborted proof or double-terminate.
      worker.onmessage?.({ data: { solution: { counter: 1, derivedKey: 'a'.repeat(64) } } });
      assert.equal(worker.terminated, 1);
      assert.equal(x.timers.size, 0);
      assert.equal(x.listeners.size, 0);
      assert.deepEqual(
        x.requests.map((r) => r.path),
        ['/api/verification/challenge'],
      );
    } finally {
      x.clean();
    }
  });
}
test('unavailable Worker and initially hidden page reject without installing timers or listeners', async () => {
  for (const options of [{ throwOnConstruct: true }, { hidden: true }]) {
    const x = fixture(options);
    try {
      await assert.rejects(verify('create', 'policy', new AbortController().signal), proofError);
      assert.equal(x.workers.length, 0);
      assert.equal(x.timers.size, 0);
      assert.equal(x.listeners.size, 0);
      assert.equal(x.requests.length, 1);
    } finally {
      x.clean();
    }
  }
});
