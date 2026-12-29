import { sessionLifetime } from './session-lifetime';
import test from 'node:test';
import assert from 'node:assert/strict';
import { get } from 'svelte/store';
import { newId, type Session } from '../packages/contracts';
import { SessionController } from '../apps/web/src/session';

test('fast-forward during a pending network task neither cancels nor repeats the request', async () => {
  const engine = new SessionController();
  const session: Session = {
    id: newId(), epoch: 1, ...sessionLifetime(),
    stage: 'network_gate', localIndex: 4, mode: 'standard', history: [], observations: {}, findings: [],
    checkpointEnabled: false, networkConsent: false, aiEverSent: false, cleanup: [], closed: false,
    seed: 1, viewport: { following: true },
  };
  engine.store.update((state) => ({ ...state, initialized: true, session, fast: true }));
  const original = globalThis.fetch;
  let finish!: (response: Response) => void;
  let started!: () => void;
  const requested = new Promise<void>((resolve) => { started = resolve; });
  let signal: AbortSignal | null | undefined;
  let calls = 0;
  globalThis.fetch = async (_, init) => {
    calls++;
    signal = init?.signal;
    started();
    return new Promise<Response>((resolve, reject) => {
      finish = resolve;
      signal?.addEventListener('abort', () => reject(new DOMException('cancelled', 'AbortError')), { once: true });
    });
  };
  let pending: Promise<void> | undefined;
  try {
    pending = engine.network(true);
    await requested;
    engine.presenter.skip();
    engine.setFast(true);
    assert.equal(get(engine.store).busy, 'network');
    assert.equal(signal?.aborted, false);
    assert.equal(get(engine.store).session?.observations.network, undefined);
    assert.equal(calls, 1);
    finish(new Response(JSON.stringify({ ip: '198.51.100.1', observedAt: new Date().toISOString() })));
    await pending;
    assert.equal(get(engine.store).busy, null);
    assert.equal(get(engine.store).session?.observations.network.status, 'ok');
    assert.equal(get(engine.store).session?.history.length, 1);
    assert.equal(calls, 1);
  } finally {
    engine.destroy();
    await pending;
    globalThis.fetch = original;
  }
});
