import { test } from 'node:test';
import assert from 'node:assert/strict';
import { get } from 'svelte/store';
import { loadRuntime, safeRuntime } from '../apps/web/src/api';
import { SessionController } from '../apps/web/src/session';

const enabled = { ...safeRuntime, aiEnabled: true, networkAvailable: true };

test('a transient first configuration failure automatically recovers without a second user action', async () => {
  const original = globalThis.fetch;
  let calls = 0;
  try {
    globalThis.fetch = async (_url, options) => {
      calls++;
      assert.equal(options?.cache, 'no-store');
      assert.equal(options?.credentials, 'same-origin');
      if (calls === 1) throw new TypeError('temporary connection reset');
      return Response.json(enabled);
    };
    const result = await loadRuntime({ retryDelayMs: 0 });
    assert.equal(calls, 2);
    assert.equal(result.status, 'ready');
    assert.equal(result.runtime.aiEnabled, true);
  } finally {
    globalThis.fetch = original;
  }
});

test('cold upstream failures retry only a bounded number of GET requests and distinguish unread from disabled', async () => {
  const original = globalThis.fetch;
  let calls = 0;
  try {
    globalThis.fetch = async () => {
      calls++;
      return Response.json({ code: 'UNKNOWN' }, { status: 503 });
    };
    const failed = await loadRuntime({ retryDelayMs: 0 });
    assert.equal(calls, 3);
    assert.equal(failed.status, 'error');
    assert.equal(failed.runtime.aiEnabled, false);
    globalThis.fetch = async () => Response.json(safeRuntime);
    const disabled = await loadRuntime();
    assert.equal(disabled.status, 'ready');
    assert.equal(disabled.runtime.aiEnabled, false);
  } finally {
    globalThis.fetch = original;
  }
});

test('invalid or forbidden configuration cannot enable AI and is not repeatedly requested', async () => {
  const original = globalThis.fetch;
  try {
    for (const response of [
      () => Response.json({ ...enabled, policyUrl: 'javascript:invalid' }),
      () => Response.json({ code: 'ORIGIN_AUTH' }, { status: 403 }),
      () => new Response('<html>missing API</html>', { status: 404 }),
    ]) {
      let calls = 0;
      globalThis.fetch = async () => {
        calls++;
        return response();
      };
      const result = await loadRuntime({ retryDelayMs: 0 });
      assert.equal(result.status, 'error');
      assert.equal(result.runtime.aiEnabled, false);
      assert.equal(calls, 1);
    }
  } finally {
    globalThis.fetch = original;
  }
});

test('aborting the retry backoff stops additional configuration requests', async () => {
  const original = globalThis.fetch,
    controller = new AbortController();
  let calls = 0;
  try {
    globalThis.fetch = async () => {
      calls++;
      throw new TypeError('offline');
    };
    const pending = loadRuntime({ signal: controller.signal, retryDelayMs: 60_000 });
    await Promise.resolve();
    controller.abort();
    assert.equal((await pending).status, 'error');
    assert.equal(calls, 1);
  } finally {
    globalThis.fetch = original;
  }
});

test('configuration starts before slow checkpoint recovery and a later refresh cannot be overwritten by an old response', async () => {
  const original = globalThis.fetch,
    originalMatchMedia = globalThis.matchMedia;
  const engine = new SessionController();
  let finishStorage!: () => void, finishFirst!: (response: Response) => void;
  let calls = 0;
  try {
    globalThis.matchMedia = (() => ({ matches: false })) as unknown as typeof matchMedia;
    engine.repo.open = () =>
      new Promise<void>((resolve) => {
        finishStorage = resolve;
      });
    engine.repo.load = async () => ({ status: 'none' });
    globalThis.fetch = async () => {
      calls++;
      if (calls === 1)
        return new Promise<Response>((resolve) => {
          finishFirst = resolve;
        });
      return Response.json(enabled);
    };
    const initialized = engine.init();
    assert.equal(
      calls,
      1,
      'configuration should already be in flight while local storage is pending',
    );
    assert.equal(get(engine.store).runtimeStatus, 'loading');
    await engine.refreshRuntime();
    assert.equal(get(engine.store).runtimeStatus, 'ready');
    assert.equal(get(engine.store).runtime.aiEnabled, true);
    finishFirst(Response.json(safeRuntime));
    await Promise.resolve();
    finishStorage();
    await initialized;
    assert.equal(get(engine.store).runtime.aiEnabled, true);
  } finally {
    engine.destroy();
    globalThis.fetch = original;
    globalThis.matchMedia = originalMatchMedia;
  }
});

test('destroyed controllers ignore delayed configuration responses', async () => {
  const original = globalThis.fetch;
  const engine = new SessionController();
  let finish!: (response: Response) => void;
  try {
    globalThis.fetch = () =>
      new Promise<Response>((resolve) => {
        finish = resolve;
      });
    const loading = engine.refreshRuntime();
    engine.destroy();
    finish(Response.json(enabled));
    await loading;
    assert.equal(get(engine.store).runtime.aiEnabled, false);
  } finally {
    globalThis.fetch = original;
  }
});
