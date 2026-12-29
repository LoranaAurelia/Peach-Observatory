import test from 'node:test';
import assert from 'node:assert/strict';
import type { Observation, ObservationMap } from '../packages/contracts';
import { evaluate } from '../packages/rules';
import { networkSignals, networkAnalysis } from '../packages/story/network-analysis';
import { locationComparison } from '../packages/story/location-comparison';
import { profileAnalysis } from '../packages/story/profile-analysis';
import { localInsightFacts } from '../packages/story/local-analysis';
import { copyMatrixCaseById } from './copy-matrix-catalog';

const at = '2026-11-06T01:00:00.000Z';
const row = (probeId: string, value: unknown, fields: Partial<Observation> = {}): Observation => ({
  id: `logic:${probeId}`,
  probeId,
  value,
  status: 'ok',
  scope: 'client_local',
  source: 'fictional logic test',
  observedAt: at,
  snapshotId: 'logic',
  durationMs: 0,
  semantics: 'reported',
  sensitivity: 'ordinary',
  ...fields,
});
const fixture = (): ObservationMap => ({
  languages: row('languages', ['zh-CN']),
  timezone: row('timezone', 'Asia/Shanghai'),
  geolocation: row(
    'geolocation',
    { latitude: 31.23, longitude: 121.47, accuracy: 20, timestamp: Date.parse(at) },
    { scope: 'permission.geolocation' },
  ),
  network: row(
    'network',
    {
      ip: '8.8.8.8',
      family: 4,
      geo: {
        status: 'ok',
        source: 'local MMDB',
        queriedAt: at,
        country: 'AU',
        timezone: 'Australia/Sydney',
        latitude: -33.86,
        longitude: 151.21,
        accuracyRadiusKm: 50,
      },
    },
    { scope: 'network_observation' },
  ),
});
const net = (o: ObservationMap) => o.network.value as Record<string, any>;

test('explicit local geolocation provenance is checked before weak route inference or source conflicts', () => {
  assert.ok(evaluate(fixture()).some((f) => f.id === 'networkLocale'));
  for (const change of [
    { source: 'third-party payload' },
    { source: null },
    { queriedAt: 'invalid' },
    { queriedAt: new Date(Date.parse(at) - 30001).toISOString() },
    { queriedAt: new Date(Date.parse(at) + 30001).toISOString() },
  ]) {
    const o = fixture();
    Object.assign(net(o).geo, change);
    assert.deepEqual(networkSignals(o).localGeo, {}, JSON.stringify(change));
    assert.ok(
      !evaluate(o).some((f) =>
        ['networkLocale', 'networkTimezone', 'networkGeoConflict'].includes(f.id),
      ),
      JSON.stringify(change),
    );
    assert.equal(locationComparison(o)?.distanceKm, undefined);
    assert.doesNotMatch(networkAnalysis(o).join(''), /澳大利亚|本地 IP 数据库|你可能用(?:了|了通往海外的)代理/);
  }
  for (const delta of [-30000, 30000]) {
    const o = fixture();
    net(o).geo.queriedAt = new Date(Date.parse(at) + delta).toISOString();
    assert.equal(networkSignals(o).localGeo.country, 'AU');
  }
});

test('stale local metadata cannot outweigh a fresh matching provider or manufacture a location conflict', () => {
  const o = fixture();
  net(o).geo.queriedAt = new Date(Date.parse(at) - 60000).toISOString();
  net(o).intelligence = [
    {
      provider: 'ipquery',
      status: 'ok',
      queriedAt: at,
      ip: '8.8.8.8',
      family: 4,
      country: 'CN',
      timezone: 'Asia/Shanghai',
      latitude: 31.23,
      longitude: 121.47,
    },
  ];
  const signals = networkSignals(o);
  assert.equal(signals.geoConflict, false);
  assert.deepEqual(signals.geo, { country: 'CN', timezone: 'Asia/Shanghai', source: 'IPQuery' });
  const location = locationComparison(o)!;
  assert.equal(location.distanceKm, 0);
  assert.equal(location.confidence.level, 'unknown');
  assert.doesNotMatch(profileAnalysis(o).join(''), /澳大利亚|两份地理资料先对不上/);
});

test('a family-only network value does not claim that an address was observed', () => {
  for (const value of [{ family: 4 }, { family: 6 }, { family: 4, ip: 'not-an-ip' }]) {
    const o = { network: row('network', value, { scope: 'network_observation' }) };
    assert.doesNotMatch(networkAnalysis(o).join(''), /出口地址已经读到|HTTP 出口被标在/);
    assert.ok(
      !evaluate(o).some((f) =>
        ['networkLocale', 'publicRouteMismatch', 'providerProxySignal'].includes(f.id),
      ),
    );
  }
});

test('invalid observation timestamps do not produce direct-observation confidence', () => {
  const o = {
    privacy: row('privacy', { gpc: true }),
    memory: row('memory', 8),
    connection: row('connection', { effectiveType: '4g' }),
  };
  const ids = ['privacySignal', 'memoryRounded', 'networkClass'];
  assert.ok(ids.every((id) => evaluate(o).some((f) => f.id === id)));
  for (const stamp of ['', 'not-a-date']) {
    const invalid = Object.fromEntries(
      Object.entries(o).map(([key, value]) => [key, { ...value, observedAt: stamp }]),
    );
    assert.ok(!evaluate(invalid).some((f) => ids.includes(f.id)));
  }
});

test('out-of-contract touch counts cannot strengthen a mobile device inference', () => {
  const base = copyMatrixCaseById('phone__zh-shanghai__no-consent__none__live').observations;
  for (const count of [1, 100, 101, Number.MAX_SAFE_INTEGER, Infinity, -1, 1.5]) {
    const o = structuredClone(base);
    (o.input.value as any).touchPoints = count;
    const inferred = evaluate(o).some((f) => f.id === 'likelyPhone');
    assert.equal(inferred, [1, 100].includes(count), String(count));
    o.ua.value = 'Mozilla/5.0 (X11; Linux x86_64) Chrome/140.0';
    assert.equal(
      evaluate(o).some((f) => f.id === 'desktopMobile'),
      [1, 100].includes(count),
      String(count),
    );
  }
});

test('map and route-row reordering cannot change the evidence or strength of a route decision', () => {
  for (const id of [
    'phone__zh-shanghai__domestic-split__geo-fine__live',
    'phone__zh-shanghai__rtc-difference__geo-fine__live',
    'edge__rtc-fork',
  ]) {
    const source = copyMatrixCaseById(id).observations;
    const reordered = Object.fromEntries(Object.entries(structuredClone(source)).reverse());
    if (reordered.networkRoutes) (reordered.networkRoutes.value as any).results.reverse();
    if (reordered.webrtc) (reordered.webrtc.value as any).publicCandidates.reverse();
    assert.deepEqual(evaluate(reordered), evaluate(source), id);
    assert.deepEqual(locationComparison(reordered), locationComparison(source), id);
  }
});

test('invalidating one required local or route clue cannot keep its original combined claim', () => {
  const examples = [
    {
      id: 'phone__zh-shanghai__no-consent__none__live',
      claim: 'likelyPhone',
      keys: ['ua', 'input', 'viewport'],
    },
    {
      id: 'phone__zh-shanghai__rtc-difference__none__live',
      claim: 'publicRouteMismatch',
      keys: ['network', 'webrtc'],
    },
  ];
  for (const item of examples)
    for (const key of item.keys)
      for (const mutation of [
        { status: 'error' },
        { value: undefined },
        { reasonCode: 'omitted_on_restore' },
        { observedAt: 'invalid' },
      ]) {
        const o = copyMatrixCaseById(item.id).observations;
        assert.ok(evaluate(o).some((f) => f.id === item.claim));
        Object.assign(o[key], mutation);
        assert.ok(
          !evaluate(o).some((f) => f.id === item.claim),
          `${item.claim}/${key}/${JSON.stringify(mutation)}`,
        );
      }
});

test('all evidence interpreters are read-only even for richly nested observations', () => {
  const o = copyMatrixCaseById('phone__zh-shanghai__domestic-split__geo-fine__live').observations;
  const before = JSON.stringify(o);
  const freeze = (value: unknown) => {
    if (value && typeof value === 'object') {
      Object.values(value).forEach(freeze);
      Object.freeze(value);
    }
  };
  freeze(o);
  evaluate(o);
  networkSignals(o);
  locationComparison(o);
  profileAnalysis(o);
  localInsightFacts(o);
  assert.equal(JSON.stringify(o), before);
});
