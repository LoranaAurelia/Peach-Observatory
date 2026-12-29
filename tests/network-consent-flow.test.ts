import { sessionLifetime } from './session-lifetime';
import test from 'node:test';
import assert from 'node:assert/strict';
import { get } from 'svelte/store';
import { newId, type Session } from '../packages/contracts';
import { SessionController } from '../apps/web/src/session';
import { networkProviders, type NetworkProviderId } from '../packages/network/providers';
import type { RouteEndpointsValue } from '../packages/probes/route-endpoints';

function setup(
  urls: string[] = ['stun:stun.example.com:3478'],
  mode: 'success' | 'failure' | 'pending' = 'success',
  providers: NetworkProviderId[] = [],
) {
  const originals = ['RTCPeerConnection', 'navigator', 'fetch'].map(
    (key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const,
  );
  let peers = 0,
    closes = 0,
    media = 0,
    requests = 0;
  const configs: unknown[] = [];
  class Peer {
    onicecandidate: ((event: { candidate: unknown }) => void) | null = null;
    onicegatheringstatechange: (() => void) | null = null;
    iceGatheringState = 'new';
    constructor(config: unknown) {
      peers++;
      configs.push(config);
    }
    createDataChannel() {
      return { close() {} };
    }
    async createOffer() {
      if (mode === 'failure') throw new Error('fixture setup failed');
      return { type: 'offer', sdp: 'transient SDP fixture' };
    }
    async setLocalDescription() {
      if (mode === 'pending') return;
      this.onicecandidate?.({ candidate: { address: '1.1.1.1', type: 'srflx', protocol: 'udp' } });
      this.onicecandidate?.({ candidate: null });
    }
    close() {
      closes++;
    }
  }
  Object.defineProperty(globalThis, 'RTCPeerConnection', { configurable: true, value: Peer });
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: {
      mediaDevices: {
        getUserMedia() {
          media++;
          throw new Error('must never capture media');
        },
      },
    },
  });
  globalThis.fetch = async () => {
    requests++;
    return Response.json({ ip: '8.8.8.8', observedAt: new Date().toISOString() });
  };
  const session: Session = {
    id: newId(),
    epoch: 1,
    ...sessionLifetime(),
    stage: 'network_gate',
    localIndex: 4,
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
  const engine = new SessionController();
  engine.store.update((state) => ({
    ...state,
    initialized: true,
    fast: true,
    session,
    runtime: {
      ...state.runtime,
      networkAvailable: true,
      webrtcStunUrls: urls,
      networkProviders: providers,
    },
  }));
  return {
    engine,
    configs,
    counts: () => ({ peers, closes, media, requests }),
    cleanup() {
      engine.destroy();
      for (const [key, descriptor] of originals) {
        if (descriptor) Object.defineProperty(globalThis, key, descriptor);
        else Reflect.deleteProperty(globalThis, key);
      }
    },
  };
}

test('declining network observation creates no HTTP request or peer connection', async () => {
  const h = setup();
  try {
    await h.engine.network(false);
    assert.deepEqual(h.counts(), { peers: 0, closes: 0, media: 0, requests: 0 });
    assert.equal(get(h.engine.store).session!.stage, 'permissions');
    assert.equal(get(h.engine.store).session!.observations.webrtc, undefined);
  } finally {
    h.cleanup();
  }
});

test('empty STUN configuration observes HTTP only and never instantiates WebRTC', async () => {
  const h = setup([]);
  try {
    await h.engine.network(true);
    assert.deepEqual(h.counts(), { peers: 0, closes: 0, media: 0, requests: 1 });
    assert.equal(get(h.engine.store).session!.observations.network.status, 'ok');
    assert.equal(get(h.engine.store).session!.observations.webrtc, undefined);
  } finally {
    h.cleanup();
  }
});

test('explicit consent combines HTTP and ICE observations into one chapter with a reading gate', async () => {
  const h = setup();
  try {
    await h.engine.network(true);
    const s = get(h.engine.store).session!;
    assert.equal(s.observations.network.status, 'ok');
    assert.equal(s.observations.webrtc.status, 'ok');
    assert.equal(s.history.length, 1);
    assert.equal(s.history[0].scene, 'network');
    assert.deepEqual(
      s.history[0].observations.map((o) => o.probeId),
      ['network', 'webrtc'],
    );
    assert.equal(get(h.engine.presenter.store).phase, 'reading');
    assert.deepEqual(h.counts(), { peers: 1, closes: 1, media: 0, requests: 1 });
    assert.deepEqual(h.configs, [
      { iceServers: [{ urls: 'stun:stun.example.com:3478' }], iceCandidatePoolSize: 0 },
    ]);
  } finally {
    h.cleanup();
  }
});

test('a failed WebRTC attempt still settles and retains the successful HTTP observation', async () => {
  const h = setup(undefined, 'failure');
  try {
    await h.engine.network(true);
    const s = get(h.engine.store).session!;
    assert.equal(s.observations.network.status, 'ok');
    assert.equal(s.observations.webrtc.status, 'error');
    assert.equal(get(h.engine.store).busy, null);
    assert.equal(s.history.length, 1);
    assert.equal(h.counts().closes, 1);
  } finally {
    h.cleanup();
  }
});

test('an HTTP error does not discard a completed WebRTC observation', async () => {
  const h = setup();
  globalThis.fetch = async () => {
    throw new TypeError('offline HTTP fixture');
  };
  try {
    await h.engine.network(true);
    const s = get(h.engine.store).session!;
    assert.equal(s.observations.network.status, 'error');
    assert.equal(s.observations.webrtc.status, 'ok');
    assert.equal(get(h.engine.store).busy, null);
    assert.equal(s.history.length, 1);
  } finally {
    h.cleanup();
  }
});

test('cancelling the network task settles both operations and closes ICE without media access', async () => {
  const h = setup(undefined, 'pending');
  globalThis.fetch = async (_input, init) =>
    new Promise((_resolve, reject) => {
      init?.signal?.addEventListener(
        'abort',
        () => reject(new DOMException('cancelled', 'AbortError')),
        { once: true },
      );
    });
  try {
    const task = h.engine.network(true);
    await new Promise((resolve) => setTimeout(resolve, 0));
    h.engine.cancel();
    await task;
    const s = get(h.engine.store).session!;
    assert.equal(s.observations.network.status, 'cancelled');
    assert.equal(s.observations.webrtc.status, 'cancelled');
    assert.equal(s.observations.webrtc.value, undefined);
    assert.equal(get(h.engine.store).busy, null);
    assert.equal(s.history.length, 1);
    assert.equal(h.counts().closes, 1);
    assert.equal(h.counts().media, 0);
  } finally {
    h.cleanup();
  }
});

test('finishing while ICE waits preserves completed HTTP evidence and records only ICE as interrupted', async () => {
  const h = setup(undefined, 'pending');
  try {
    const task = h.engine.network(true);
    await new Promise((resolve) => setTimeout(resolve, 0));
    await h.engine.finish();
    await task;
    const s = get(h.engine.store).session!;
    assert.equal(s.observations.network.status, 'ok');
    assert.equal(s.observations.webrtc.status, 'cancelled');
    assert.equal(s.observations.webrtc.reasonCode, 'interrupted');
    assert.equal(s.history.filter((block) => block.scene === 'network').length, 1);
    assert.equal(s.history.at(-1)?.scene, 'summary');
    assert.equal(h.counts().closes, 1);
  } finally {
    h.cleanup();
  }
});

test('cancelling ICE after HTTP completed never starts a fresh AI request', async () => {
  const h = setup(undefined, 'pending');
  h.engine.store.update((state) => ({
    ...state,
    session: { ...state.session!, mode: 'ai', aiSessionId: newId() },
  }));
  try {
    const task = h.engine.network(true);
    await new Promise((resolve) => setTimeout(resolve, 0));
    h.engine.cancel();
    await task;
    const s = get(h.engine.store).session!;
    assert.equal(s.observations.network.status, 'ok');
    assert.equal(s.observations.webrtc.status, 'cancelled');
    assert.equal(s.aiEverSent, false);
    assert.equal(s.aiStages?.network, undefined);
    assert.equal(h.counts().requests, 1);
    assert.equal(get(h.engine.store).busy, null);
  } finally {
    h.cleanup();
  }
});

test('finishing while HTTP waits preserves completed ICE and records only HTTP as interrupted', async () => {
  const h = setup();
  globalThis.fetch = async (_input, init) =>
    new Promise((_resolve, reject) => {
      init?.signal?.addEventListener(
        'abort',
        () => reject(new DOMException('cancelled', 'AbortError')),
        { once: true },
      );
    });
  try {
    const task = h.engine.network(true);
    await new Promise((resolve) => setTimeout(resolve, 0));
    await h.engine.finish();
    await task;
    const s = get(h.engine.store).session!;
    assert.equal(s.observations.network.status, 'cancelled');
    assert.equal(s.observations.network.reasonCode, 'interrupted');
    assert.equal(s.observations.webrtc.status, 'ok');
    assert.equal(s.history.filter((block) => block.scene === 'network').length, 1);
    assert.equal(h.counts().closes, 1);
  } finally {
    h.cleanup();
  }
});

test('declining expanded provider consent performs no HTTP, echo or STUN requests', async () => {
  const h = setup(undefined, 'success', [
    'ipquery',
    'route-de',
    'route-us',
    'route-sg',
    'echo-v4',
    'echo-v6',
  ]);
  try {
    await h.engine.network(false);
    assert.deepEqual(h.counts(), { peers: 0, closes: 0, media: 0, requests: 0 });
    assert.equal(get(h.engine.store).session!.observations.networkRoutes, undefined);
  } finally {
    h.cleanup();
  }
});

test('expanded network consent sends provider IDs to the server and runs browser echo endpoints directly', async () => {
  const providers: NetworkProviderId[] = ['ipquery', 'route-de', 'echo-v4', 'echo-v6'];
  const h = setup([], 'success', providers);
  const requests: { url: string; options?: RequestInit }[] = [];
  globalThis.fetch = async (url, options) => {
    requests.push({ url: String(url), options });
    if (String(url) === '/api/observe/network')
      return Response.json({
        ip: '8.8.8.8',
        observedAt: new Date().toISOString(),
        intelligence: [],
      });
    return Response.json({
      ip: String(url) === networkProviders['echo-v6'].endpoint ? '2606:4700:4700::1111' : '1.1.1.1',
    });
  };
  try {
    await h.engine.network(true);
    const session = get(h.engine.store).session!;
    assert.equal(requests.length, 4);
    const post = requests.find((request) => request.url === '/api/observe/network')!;
    assert.deepEqual(JSON.parse(String(post.options?.body)), { consent: true, providers });
    assert.ok(!String(post.options?.body).includes('1.1.1.1'));
    assert.deepEqual(
      requests
        .filter((request) => request.url !== '/api/observe/network')
        .map((request) => request.url),
      [
        networkProviders['route-de'].endpoint,
        networkProviders['echo-v4'].endpoint,
        networkProviders['echo-v6'].endpoint,
      ],
    );
    assert.equal(session.history.length, 1);
    assert.equal(session.history[0].scene, 'network');
    assert.ok(
      session.history[0].observations.some(
        (observation) => observation.probeId === 'networkRoutes',
      ),
    );
    assert.equal(
      (session.observations.networkRoutes.value as RouteEndpointsValue).results.length,
      3,
    );
    assert.equal(get(h.engine.presenter.store).phase, 'reading');
  } finally {
    h.cleanup();
  }
});

test('finishing expanded network work preserves completed route echoes and marks only pending routes interrupted', async () => {
  const h = setup([], 'success', ['route-de', 'route-us']);
  globalThis.fetch = async (url, options) => {
    if (String(url) === '/api/observe/network')
      return Response.json({ ip: '8.8.8.8', observedAt: new Date().toISOString() });
    if (String(url) === networkProviders['route-de'].endpoint)
      return Response.json({ ip: '1.1.1.1' });
    return new Promise((_resolve, reject) =>
      options?.signal?.addEventListener(
        'abort',
        () => reject(new DOMException('cancelled', 'AbortError')),
        { once: true },
      ),
    );
  };
  try {
    const task = h.engine.network(true);
    await new Promise((resolve) => setTimeout(resolve, 0));
    await h.engine.finish();
    await task;
    const session = get(h.engine.store).session!;
    assert.equal(session.observations.network.status, 'ok');
    assert.equal(session.observations.networkRoutes.status, 'partial');
    const results = (session.observations.networkRoutes.value as RouteEndpointsValue).results;
    assert.deepEqual(
      results.map((result) => [result.providerId, result.status]),
      [
        ['route-de', 'ok'],
        ['route-us', 'cancelled'],
      ],
    );
    assert.equal(results[0].address, '1.1.1.1');
    assert.equal(results[1].address, undefined);
    assert.equal(results[1].reasonCode, 'interrupted');
    assert.equal(session.history.filter((block) => block.scene === 'network').length, 1);
    assert.equal(session.history.at(-1)?.scene, 'summary');
  } finally {
    h.cleanup();
  }
});

test('cancelling browser echoes after HTTP succeeds never starts AI or retries a provider', async () => {
  const h = setup([], 'success', ['route-de', 'route-us']);
  h.engine.store.update((state) => ({
    ...state,
    session: { ...state.session!, mode: 'ai', aiSessionId: newId() },
  }));
  let requests = 0;
  globalThis.fetch = async (url, options) => {
    requests++;
    if (String(url) === '/api/observe/network')
      return Response.json({ ip: '8.8.8.8', observedAt: new Date().toISOString() });
    return new Promise((_resolve, reject) =>
      options?.signal?.addEventListener(
        'abort',
        () => reject(new DOMException('cancelled', 'AbortError')),
        { once: true },
      ),
    );
  };
  try {
    const task = h.engine.network(true);
    await new Promise((resolve) => setTimeout(resolve, 0));
    h.engine.cancel();
    await task;
    const session = get(h.engine.store).session!;
    assert.equal(requests, 3);
    assert.equal(session.aiEverSent, false);
    assert.equal(session.aiStages?.network, undefined);
    assert.equal(session.observations.networkRoutes.status, 'cancelled');
    assert.ok(
      (session.observations.networkRoutes.value as RouteEndpointsValue).results.every(
        (result) => result.status === 'cancelled',
      ),
    );
    assert.equal(get(h.engine.store).busy, null);
  } finally {
    h.cleanup();
  }
});
