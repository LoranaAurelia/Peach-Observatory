import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isStunUrl, validateStunUrls } from '../packages/network/stun';
import { PublicRuntimeSchema } from '../packages/contracts';
import { serverSchema } from '../packages/config/server';
import { safeRuntime } from '../apps/web/src/api';
import serverRaw from '../config/server.json';

test('STUN configuration accepts bounded host/port endpoints without resolving or contacting them', () => {
  for (const value of [
    'stun:stun.example.net',
    'stun:stun.example.net:3478',
    'stuns:stun.example.net:5349',
    'stun:8.8.8.8:3478',
    'stun:[2001:4860:4860::8888]:3478',
  ])
    assert.equal(isStunUrl(value), true, value);
  const urls = ['stun:stun.example.net:3478'];
  assert.deepEqual(validateStunUrls(urls), urls);
  assert.notEqual(validateStunUrls(urls), urls);
});

test('STUN configuration rejects relays, credentials, malformed hosts/ports and hidden destination syntax', () => {
  for (const value of [
    'turn:stun.example.net',
    'turns:stun.example.net',
    'https://stun.example.net',
    'stun://stun.example.net',
    'stun:user@stun.example.net',
    'stun:user:pass@stun.example.net',
    'stun:stun.example.net/path',
    'stun:stun.example.net?transport=udp',
    'stun:stun.example.net#fragment',
    'stun:stun.example.net:0',
    'stun:stun.example.net:65536',
    'stun:stun.example.net:abc',
    'stun:[not-an-ip]',
    'stun:[2001:::1]',
    'stun:-example.net',
    'stun:example..net',
    'stun:stun.example.net\n',
    'stun:stun.example.net\\evil',
    'stun:stun.example.net%2f',
    `stun:${'a'.repeat(64)}.example.net`,
    'stun:localhost',
    'stun:router',
    'stun:device.local',
    'stun:DEVICE.LOCALHOST',
    'stun:router.home.arpa',
    'stun:127.0.0.1',
    'stun:192.168.1.1',
    'stun:10.0.0.1',
    'stun:169.254.169.254',
    'stun:100.64.0.1',
    'stun:192.0.2.1',
    'stun:[::1]',
    'stun:[fd00::1]',
    'stun:[2001:db8::1]',
    'stun:127.1',
    'stun:0x0808.0x0808',
    '',
  ])
    assert.equal(isStunUrl(value), false, value);
  assert.equal(
    validateStunUrls([
      'stun:stun.example.net',
      'stun:stun.example.net',
      'stun:stun.example.net',
      'stun:stun.example.net',
    ]),
    undefined,
  );
  assert.equal(validateStunUrls(['stun:stun.example.net', null]), undefined);
});

test('server advertises a default STUN capability but old public payloads do not imply it, and explicit empty configuration disables it', () => {
  const { webrtcStunUrls: _stun, ...legacyServer } = serverRaw;
  const { webrtcStunUrls: _runtimeStun, ...legacyRuntime } = safeRuntime;
  assert.deepEqual(serverSchema.parse(legacyServer).webrtcStunUrls, [
    'stun:stun.l.google.com:19302',
  ]);
  assert.deepEqual(serverSchema.parse({ ...serverRaw, webrtcStunUrls: [] }).webrtcStunUrls, []);
  assert.deepEqual(PublicRuntimeSchema.parse(legacyRuntime).webrtcStunUrls, []);
  const urls = ['stun:stun.example.net:3478'];
  assert.deepEqual(serverSchema.parse({ ...serverRaw, webrtcStunUrls: urls }).webrtcStunUrls, urls);
  assert.deepEqual(
    PublicRuntimeSchema.parse({ ...safeRuntime, webrtcStunUrls: urls }).webrtcStunUrls,
    urls,
  );
  assert.throws(() =>
    PublicRuntimeSchema.parse({ ...safeRuntime, webrtcStunUrls: ['turn:relay.example.net'] }),
  );
});
