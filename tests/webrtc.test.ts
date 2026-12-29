import { test } from 'node:test';
import assert from 'node:assert/strict';
import { publicAddress, isPrivateOrLoopback } from '../packages/network/address';
import { readIceCandidate, webRtcProbe } from '../packages/probes/webrtc';
import { hasUsableValue } from '../packages/story/observations';
import { redactObservation } from '../packages/story/privacy';
import { preview } from '../apps/web/src/format';

const stun = ['stun:stun.example.org:3478'];
type Candidate = Partial<RTCIceCandidate>;
class FakePeer {
  static instances: FakePeer[] = [];
  static setup: (peer: FakePeer) => void = () => {};
  onicecandidate: ((event: { candidate: Candidate | null }) => void) | null = null;
  onicegatheringstatechange: (() => void) | null = null;
  iceGatheringState = 'new';
  closed = 0;
  channelClosed = 0;
  offers = 0;
  descriptions = 0;
  offer: () => Promise<RTCSessionDescriptionInit> = async () => ({
    type: 'offer',
    sdp: 'PRIVATE_SDP_NEVER_RETURNED',
  });
  afterDescription: () => void = () => this.end();
  constructor(readonly config: RTCConfiguration) {
    FakePeer.instances.push(this);
    FakePeer.setup(this);
  }
  createDataChannel() {
    return {
      close: () => {
        this.channelClosed++;
      },
    };
  }
  createOffer() {
    this.offers++;
    return this.offer();
  }
  async setLocalDescription() {
    this.descriptions++;
    this.afterDescription();
  }
  emit(candidate: Candidate) {
    this.onicecandidate?.({ candidate });
  }
  end() {
    this.iceGatheringState = 'complete';
    this.onicecandidate?.({ candidate: null });
  }
  close() {
    this.closed++;
  }
}
function mockPeer(setup: (peer: FakePeer) => void = () => {}) {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'RTCPeerConnection');
  FakePeer.instances = [];
  FakePeer.setup = setup;
  Object.defineProperty(globalThis, 'RTCPeerConnection', { configurable: true, value: FakePeer });
  return () =>
    original
      ? Object.defineProperty(globalThis, 'RTCPeerConnection', original)
      : Reflect.deleteProperty(globalThis, 'RTCPeerConnection');
}
const candidate = (address: string, type: 'host' | 'srflx' | 'relay' = 'srflx'): Candidate => ({
  address,
  type,
  protocol: 'udp',
});

test('public IP comparison canonicalizes literals and excludes private, reserved, transition and mDNS values', () => {
  assert.deepEqual(publicAddress('8.8.8.8'), { address: '8.8.8.8', family: 4 });
  assert.deepEqual(publicAddress('::ffff:8.8.8.8'), { address: '8.8.8.8', family: 4 });
  assert.deepEqual(publicAddress('2001:4860:4860:0:0:0:0:8888'), {
    address: '2001:4860:4860::8888',
    family: 6,
  });
  for (const value of [
    '10.0.0.1',
    '127.0.0.1',
    '169.254.1.2',
    '100.64.0.1',
    '172.31.1.1',
    '192.168.1.1',
    '192.0.2.1',
    '198.51.100.7',
    '203.0.113.1',
    '224.0.0.1',
    '0.0.0.0',
    '255.255.255.255',
    'fc00::1',
    'fe80::1',
    '::1',
    '2001:db8::1',
    '64:ff9b::808:808',
    '2002:0808:0808::1',
    'example.local',
    '134744072',
    '010.010.010.010',
    '::ffff:010.010.010.010',
    '8.8.8',
    ' 8.8.8.8',
    '8.8.8.8:3478',
    '8.8.8.8\n',
    {},
    null,
  ])
    assert.equal(publicAddress(value), undefined, String(value));
  assert.equal(isPrivateOrLoopback('127.0.0.1'), true);
  assert.equal(isPrivateOrLoopback('192.0.2.1'), false);
  assert.equal(isPrivateOrLoopback('invalid'), false);
});

test('candidate parsing does not promote relay, private, mDNS or related addresses to a public route', () => {
  assert.deepEqual(readIceCandidate(candidate('8.8.8.8')), {
    kind: 'public',
    candidate: { address: '8.8.8.8', family: 4, type: 'srflx', protocol: 'udp' },
  });
  assert.deepEqual(readIceCandidate(candidate('192.168.7.8', 'host')), { kind: 'private' });
  assert.deepEqual(readIceCandidate(candidate('private-name.local', 'host')), { kind: 'mdns' });
  assert.equal(readIceCandidate(candidate('1.1.1.1', 'relay')), undefined);
  assert.equal(
    readIceCandidate({ address: 'broken:ipv6', type: 'host', protocol: 'udp' }),
    undefined,
  );
  assert.deepEqual(
    readIceCandidate({
      candidate:
        'candidate:1 1 UDP 12345 8.8.8.8 9876 typ srflx raddr 192.168.5.6 rport 54321 ufrag PRIVATE_FRAGMENT',
    }),
    {
      kind: 'public',
      candidate: { address: '8.8.8.8', family: 4, type: 'srflx', protocol: 'udp' },
    },
  );
});

test('complete collection returns bounded useful candidates and closes the data channel and connection', async () => {
  const restore = mockPeer((peer) => {
    peer.afterDescription = () => {
      peer.emit(candidate('8.8.8.8'));
      peer.emit(candidate('8.8.8.8'));
      peer.emit(candidate('192.168.1.2', 'host'));
      peer.emit(candidate('private-device.local', 'host'));
      peer.emit(candidate('1.1.1.1', 'relay'));
      peer.end();
    };
  });
  try {
    const result = await webRtcProbe(stun, new AbortController().signal);
    const peer = FakePeer.instances[0];
    assert.equal(result.status, 'ok');
    assert.equal(result.scope, 'network_observation');
    assert.equal(result.sensitivity, 'sensitive');
    assert.deepEqual(result.value, {
      publicCandidates: [{ address: '8.8.8.8', family: 4, type: 'srflx', protocol: 'udp' }],
      hiddenCandidates: { private: 1, mdns: 1 },
      gathering: 'complete',
      stunConfigured: true,
    });
    assert.deepEqual(peer.config, { iceServers: [{ urls: stun[0] }], iceCandidatePoolSize: 0 });
    assert.equal(peer.closed, 1);
    assert.equal(peer.channelClosed, 1);
    assert.equal(peer.onicecandidate, null);
    assert.ok(hasUsableValue(result));
    const serialized = JSON.stringify(result);
    assert.doesNotMatch(
      serialized,
      /PRIVATE_SDP|192\.168\.1\.2|private-device|1\.1\.1\.1|raddr|ufrag/,
    );
    assert.match(preview(result), /8\.8\.\*\.\*/);
    assert.doesNotMatch(preview(result), /8\.8\.8\.8/);
    assert.equal(redactObservation(result).value, undefined);
  } finally {
    restore();
  }
});

test('completed collection without a public candidate is an empty result, never evidence of no proxy', async () => {
  const restore = mockPeer();
  try {
    const result = await webRtcProbe(stun, new AbortController().signal);
    assert.equal(result.status, 'ok');
    assert.ok(hasUsableValue(result));
    assert.match(preview(result), /未取得可比较的公网地址/);
    assert.doesNotMatch(preview(result), /没有代理|出口一致/);
  } finally {
    restore();
  }
});

test('empty STUN configuration, pre-cancellation and invalid TURN configuration create no peer connection', async () => {
  const restore = mockPeer();
  try {
    assert.equal((await webRtcProbe([], new AbortController().signal)).status, 'skipped');
    assert.equal(
      (await webRtcProbe(['turn:relay.example.org:3478'], new AbortController().signal)).reasonCode,
      'invalid_stun_configuration',
    );
    const cancelled = new AbortController();
    cancelled.abort();
    assert.equal((await webRtcProbe(stun, cancelled.signal)).status, 'cancelled');
    assert.equal(FakePeer.instances.length, 0);
  } finally {
    restore();
  }
});

test('timeouts close resources and distinguish a partial public result from no usable result', async () => {
  for (const hasCandidate of [false, true]) {
    const restore = mockPeer((peer) => {
      peer.afterDescription = () => {
        if (hasCandidate) peer.emit(candidate('8.8.8.8'));
      };
    });
    try {
      const result = await webRtcProbe(stun, new AbortController().signal, 5);
      assert.equal(result.status, hasCandidate ? 'partial' : 'timeout');
      assert.equal(result.reasonCode, 'ice_gathering_timeout');
      assert.equal(FakePeer.instances[0].closed, 1);
      assert.equal(FakePeer.instances[0].channelClosed, 1);
      if (!hasCandidate) assert.equal(result.value, undefined);
      else assert.equal((result.value as { gathering: string }).gathering, 'timeout');
    } finally {
      restore();
    }
  }
});

test('cancelling a pending offer closes resources and a late resolution cannot restart ICE', async () => {
  let complete!: (value: RTCSessionDescriptionInit) => void;
  const restore = mockPeer((peer) => {
    peer.offer = () =>
      new Promise((resolve) => {
        complete = resolve;
      });
  });
  try {
    const controller = new AbortController();
    const pending = webRtcProbe(stun, controller.signal);
    const peer = FakePeer.instances[0];
    peer.emit(candidate('8.8.8.8'));
    controller.abort();
    const result = await pending;
    complete({ type: 'offer', sdp: 'PRIVATE_LATE_SDP' });
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(result.status, 'cancelled');
    assert.equal(result.value, undefined);
    assert.equal(peer.closed, 1);
    assert.equal(peer.channelClosed, 1);
    assert.equal(peer.descriptions, 0);
  } finally {
    restore();
  }
});

test('offer failure closes the peer and never propagates provider data as an error', async () => {
  const restore = mockPeer((peer) => {
    peer.offer = async () => {
      throw new Error('PRIVATE_OFFER_DATA');
    };
  });
  try {
    const result = await webRtcProbe(stun, new AbortController().signal);
    assert.equal(result.status, 'error');
    assert.equal(result.reasonCode, 'webrtc_gathering_failed');
    assert.doesNotMatch(JSON.stringify(result), /PRIVATE_OFFER_DATA/);
    assert.equal(FakePeer.instances[0].closed, 1);
  } finally {
    restore();
  }
});

test('data-channel setup and local-description failures both close their already-created peer', async () => {
  for (const step of ['channel', 'description']) {
    const restore = mockPeer((peer) => {
      if (step === 'channel')
        peer.createDataChannel = () => {
          throw new Error('PRIVATE_SETUP_FAILURE');
        };
      else
        peer.setLocalDescription = async () => {
          throw new Error('PRIVATE_DESCRIPTION_FAILURE');
        };
    });
    try {
      const result = await webRtcProbe(stun, new AbortController().signal);
      assert.equal(result.status, 'error');
      assert.equal(FakePeer.instances[0].closed, 1);
      assert.doesNotMatch(JSON.stringify(result), /PRIVATE_/);
    } finally {
      restore();
    }
  }
});

test('gathering-state completion and candidate caps work without a final null candidate', async () => {
  const restore = mockPeer((peer) => {
    peer.afterDescription = () => {
      for (let n = 1; n <= 30; n++) peer.emit(candidate(`8.8.4.${n}`));
      for (let n = 0; n < 100; n++) peer.emit(candidate('hidden-device.local', 'host'));
      peer.iceGatheringState = 'complete';
      peer.onicegatheringstatechange?.();
    };
  });
  try {
    const result = await webRtcProbe(stun, new AbortController().signal);
    const value = result.value as {
      publicCandidates: unknown[];
      hiddenCandidates: { mdns: number };
    };
    assert.equal(result.status, 'ok');
    assert.equal(value.publicCandidates.length, 16);
    assert.equal(value.hiddenCandidates.mdns, 64);
    assert.equal(FakePeer.instances[0].closed, 1);
  } finally {
    restore();
  }
});

test('malformed or nonpublic candidate values cannot be promoted through the observation availability check', () => {
  const base = {
    publicCandidates: [{ address: '8.8.8.8', family: 4, type: 'srflx', protocol: 'udp' }],
    hiddenCandidates: { private: 0, mdns: 0 },
    gathering: 'complete',
    stunConfigured: true,
  };
  const observation = {
    id: 'rtc',
    probeId: 'webrtc',
    scope: 'network_observation' as const,
    status: 'ok' as const,
    source: 'fixture',
    observedAt: new Date().toISOString(),
    snapshotId: 'sample',
    durationMs: 1,
    semantics: 'reported' as const,
    sensitivity: 'sensitive' as const,
  };
  for (const bad of [
    { ...base, publicCandidates: [{ ...base.publicCandidates[0], address: '192.168.1.1' }] },
    { ...base, publicCandidates: [{ ...base.publicCandidates[0], family: 6 }] },
    { ...base, publicCandidates: [{ ...base.publicCandidates[0], type: 'relay' }] },
    { ...base, hiddenCandidates: { private: NaN, mdns: 0 } },
    { ...base, gathering: 'new' },
    { ...base, stunConfigured: false },
  ])
    assert.equal(hasUsableValue({ ...observation, value: bad }), false);
});
