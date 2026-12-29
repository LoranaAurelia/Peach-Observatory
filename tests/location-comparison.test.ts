import { guessCopy } from '../packages/story/guess-feedback';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { newId, type Observation, type ObservationMap } from '../packages/contracts';
import {
  haversineKm,
  locationComparison,
  LOCATION_COMPARISON_MAX_AGE_MS,
} from '../packages/story/location-comparison';
import { permissionAnalysis } from '../packages/story/permission-analysis';

const at = '2026-11-06T01:00:00.000Z';
const row = (probeId: string, value: unknown, fields: Partial<Observation> = {}): Observation => ({
  id: newId(),
  probeId,
  status: 'ok',
  value,
  scope: probeId === 'geolocation' ? 'permission.geolocation' : 'network_observation',
  source: 'fixture',
  observedAt: at,
  snapshotId: newId(),
  durationMs: 1,
  sensitivity: 'sensitive',
  semantics: 'reported',
  ...fields,
});
function fixture(accuracy: unknown = 15, radius: unknown = 50): ObservationMap {
  return {
    geolocation: row('geolocation', { latitude: 31.23456789, longitude: 121.98765432, accuracy }),
    network: row('network', {
      ip: '8.8.8.8',
      family: 4,
      geo: {
        status: 'ok',
        source: 'local MMDB',
        queriedAt: at,
        latitude: -27.4748,
        longitude: 153.01,
        accuracyRadiusKm: radius,
        country: 'AU',
      },
    }),
  };
}
const net = (o: ObservationMap) => o.network.value as any;

test('local distance computation handles dateline wrapping, poles, coincident and antipodal points', () => {
  assert.equal(haversineKm(31, 121, 31, 121), 0);
  assert.ok(Math.abs(haversineKm(0, 179.5, 0, -179.5)! - 111.195) < 0.01);
  assert.ok(haversineKm(90, 0, 90, 180)! < 0.000001);
  assert.ok(Math.abs(haversineKm(0, 0, 0, 180)! - 20015.114) < 0.01);
  assert.equal(haversineKm(-27, 153, 31, 121), haversineKm(31, 121, -27, 153));
  for (const values of [
    [NaN, 0, 0, 0],
    [91, 0, 0, 0],
    [0, 181, 0, 0],
    [0, 0, -91, 0],
    [0, 0, 0, Infinity],
  ])
    assert.equal(haversineKm(...(values as [number, number, number, number])), undefined);
});

test('a distant device fix and IP location support a conditional regional separation, after subtracting reported radii', () => {
  const o = fixture(),
    result = locationComparison(o)!;
  assert.equal(result.confidence.level, 'conditional');
  assert.ok(result.distanceKm! > 6000);
  assert.ok(Math.abs(result.minSeparationKm! - (result.distanceKm! - 50 - 0.015)) < 0.000001);
  assert.deepEqual(result.confidence.evidenceIds, [o.geolocation.id, o.network.id]);
  assert.ok(result.confidence.conditions.some((text) => text.includes('没有被模拟')));
  assert.ok(result.confidence.conditions.some((text) => text.includes('没有把网络出口误标')));
  assert.match(result.lines.join('\n'), /大概率不在同一片地区/);
  assert.doesNotMatch(
    result.lines.join('\n'),
    /31\.23456789|121\.98765432|你在中国|你住在|肯定用了代理|更怀疑是代理或分流/,
  );
  assert.ok(permissionAnalysis('geolocation', o).some((text) => text.includes('相距约')));
});

test('unknown device accuracy weakens a far-position conclusion and unknown IP accuracy never creates a fictitious lower bound', () => {
  for (const accuracy of [undefined, 0, -1, NaN, Infinity, '15']) {
    const o = fixture();
    (o.geolocation.value as any).accuracy = accuracy;
    const result = locationComparison(o)!;
    assert.equal(result.confidence.level, 'possible');
    assert.equal(result.minSeparationKm, undefined);
    assert.match(result.lines.join('\n'), /定位没有给出可用的误差半径/);
  }
  const o = fixture();
  delete net(o).geo;
  net(o).intelligence = [
    {
      provider: 'ipquery',
      status: 'ok',
      queriedAt: at,
      ip: '8.8.8.8',
      family: 4,
      latitude: -27.4748,
      longitude: 153.01,
      country: 'AU',
    },
  ];
  const result = locationComparison(o)!;
  assert.equal(result.confidence.level, 'conditional');
  assert.equal(result.minSeparationKm, undefined);
  assert.match(result.lines.join('\n'), /IP 数据库没有给出可用的误差半径/);
  assert.ok(result.confidence.conditions.some((text) => text.includes('IP 数据库缺少误差半径')));
});

test('wide reported uncertainty and nearby points never prove separated regions or the absence of a proxy', () => {
  const overlap = locationComparison(fixture(15, 10000))!;
  assert.equal(overlap.confidence.level, 'unknown');
  assert.equal(overlap.minSeparationKm, 0);
  assert.match(overlap.lines.join('\n'), /误差范围重叠/);
  assert.match(overlap.lines.join('\n'), /误差范围重叠.*分不开设备和出口的位置/);
  assert.doesNotMatch(overlap.lines.join('\n'), /距离本身还分不清原因|可能经过代理/);
  const o = fixture();
  net(o).geo.latitude = 31.24;
  net(o).geo.longitude = 121.99;
  net(o).geo.accuracyRadiusKm = 0.01;
  const near = locationComparison(o)!;
  assert.equal(near.confidence.level, 'unknown');
  assert.match(near.lines.join('\n'), /看不出明显的跨地区转发/);
  assert.doesNotMatch(near.lines.join('\n'), /距离本身还分不清原因|可能经过代理/);
});

test('coincident reported positions do not inherit a distant-route explanation, even with separate route evidence', () => {
  const o = fixture();
  net(o).geo.latitude = 31.23456789;
  net(o).geo.longitude = 121.98765432;
  o.webrtc = row('webrtc', {
    publicCandidates: [{ address: '1.1.1.1', family: 4, type: 'srflx', protocol: 'udp' }],
    hiddenCandidates: { private: 0, mdns: 0 },
    gathering: 'complete',
    stunConfigured: true,
  });
  const result = locationComparison(o)!;
  assert.equal(result.confidence.level, 'unknown');
  assert.equal(result.distanceKm, 0);
  assert.equal(result.minSeparationKm, 0);
  assert.match(result.lines.join('\n'), /误差范围重叠.*分不开设备和出口的位置/);
  assert.doesNotMatch(
    result.lines.join('\n'),
    /距离本身还分不清原因|可能经过代理|解释就更像|大概率不在/,
  );
  assert.deepEqual(result.confidence.evidenceIds, [o.geolocation.id, o.network.id]);
});

test('stale samples, stale device timestamps and unmatched database addresses cannot support a location comparison', () => {
  const stale = fixture();
  stale.network.observedAt = new Date(
    Date.parse(at) - LOCATION_COMPARISON_MAX_AGE_MS - 1,
  ).toISOString();
  assert.equal(locationComparison(stale)!.confidence.level, 'unknown');
  assert.equal(locationComparison(stale)!.distanceKm, undefined);
  const staleDevice = fixture();
  (staleDevice.geolocation.value as any).timestamp = Date.parse(at) - 120000;
  assert.equal(locationComparison(staleDevice)!.distanceKm, undefined);
  const different = fixture();
  delete net(different).geo;
  net(different).intelligence = [
    {
      provider: 'ipquery',
      status: 'ok',
      queriedAt: at,
      ip: '1.1.1.1',
      family: 4,
      latitude: -27.4748,
      longitude: 153.01,
    },
  ];
  assert.equal(locationComparison(different)!.confidence.level, 'unknown');
  assert.equal(locationComparison(different)!.distanceKm, undefined);
  const redacted = fixture();
  redacted.geolocation.reasonCode = 'omitted_on_restore';
  assert.equal(locationComparison(redacted), undefined);
});

test('conflicting database sources remain a conflict rather than cherry-picking the most dramatic position', () => {
  const o = fixture();
  net(o).intelligence = [
    {
      provider: 'ipquery',
      status: 'ok',
      queriedAt: at,
      ip: '8.8.8.8',
      family: 4,
      latitude: 31.23,
      longitude: 121.98,
      country: 'CN',
    },
  ];
  const result = locationComparison(o)!;
  assert.equal(result.confidence.level, 'conflict');
  assert.equal(result.distanceKm, undefined);
  assert.ok(result.confidence.counterEvidence.some((text) => text.includes('互相冲突')));
});

test('duplicate provider rows cannot bypass the shared network evidence validation', () => {
  const o = fixture();
  delete net(o).geo;
  const duplicate = {
    provider: 'ipquery',
    status: 'ok',
    queriedAt: at,
    ip: '8.8.8.8',
    family: 4,
    latitude: -33.86,
    longitude: 151.21,
    country: 'AU',
  };
  net(o).intelligence = [duplicate, { ...duplicate }];
  const result = locationComparison(o)!;
  assert.equal(result.confidence.level, 'unknown');
  assert.equal(result.distanceKm, undefined);
});

test('proxy interpretation needs additional fresh same-family route evidence beyond GPS distance', () => {
  const o = fixture();
  o.webrtc = row('webrtc', {
    publicCandidates: [{ address: '1.1.1.1', family: 4, type: 'srflx', protocol: 'udp' }],
    hiddenCandidates: { private: 0, mdns: 0 },
    gathering: 'complete',
    stunConfigured: true,
  });
  const result = locationComparison(o)!;
  assert.match(result.lines.join('\n'), /更怀疑是代理或分流/);
  o.webrtc.observedAt = '2026-11-05T01:00:00.000Z';
  assert.doesNotMatch(locationComparison(o)!.lines.join('\n'), /更怀疑是代理或分流/);
});

test('a coarse 150 km fix still supports cross-continent separation after subtracting both known radii', () => {
  const o = fixture(150000, 50);
  const result = locationComparison(o)!;
  assert.equal(result.confidence.level, 'conditional');
  assert.ok(result.minSeparationKm! > 6000);
  assert.match(result.lines.join('\n'), /扣除两边报告的误差半径/);
  assert.match(result.lines.join('\n'), /大概率不在同一片地区/);
  assert.ok(result.confidence.conditions.some((line) => line.includes('模拟')));
  assert.match(guessCopy.topics.location.lines.join(''), /模拟定位.*IP 数据库/);
  assert.doesNotMatch(result.lines.join('\n'), /误差信息不足|缺少.*误差半径|暂时不作更强/);
  const text = permissionAnalysis('geolocation', o).join('\n');
  assert.match(text, /误差半径约 150 公里/);
  assert.match(text, /一大片地方/);
  assert.doesNotMatch(text, /150000 米|比.*出口.*具体得多|一栋建筑周边/);
});

test('coarse or overlapping GPS estimates do not gain strong separation when the IP radius is missing', () => {
  const coarse = fixture(150000, 50);
  delete net(coarse).geo.accuracyRadiusKm;
  const result = locationComparison(coarse)!;
  assert.equal(result.confidence.level, 'possible');
  assert.equal(result.minSeparationKm, undefined);
  assert.match(result.lines.join('\n'), /IP 数据库没有给出可用的误差半径/);
  assert.doesNotMatch(result.lines.join('\n'), /大概率不在/);

  const overlapping = fixture(10_000_000, 50);
  delete net(overlapping).geo.accuracyRadiusKm;
  const covered = locationComparison(overlapping)!;
  assert.equal(covered.confidence.level, 'unknown');
  assert.ok(covered.distanceKm! < 10000);
  assert.match(covered.lines.join('\n'), /误差范围重叠/);
  assert.doesNotMatch(covered.lines.join('\n'), /大概率不在/);
});

test('known coarse radii use the remaining separation threshold and never ignore overlapping ranges', () => {
  const base = fixture(150000, 50);
  const distance = locationComparison(base)!.distanceKm!;
  for (const [remaining, expected] of [
    [502, 'conditional'],
    [498, 'possible'],
    [-2, 'unknown'],
  ] as const) {
    const o = fixture(150000, distance - 150 - remaining);
    const result = locationComparison(o)!;
    assert.equal(result.confidence.level, expected);
    assert.ok(Math.abs(result.minSeparationKm! - Math.max(0, remaining)) < 0.00001);
  }
});

test('possible location separation distinguishes missing radii from a known small remaining gap', () => {
  const unknown = fixture();
  delete (unknown.geolocation.value as Record<string, unknown>).accuracy;
  const unknownResult = locationComparison(unknown)!;
  assert.equal(unknownResult.confidence.level, 'possible');
  assert.match(unknownResult.lines.join('\n'), /定位没有给出可用的误差半径/);
  assert.equal(unknownResult.minSeparationKm, undefined);
  const nearby = fixture(15, 5);
  net(nearby).geo.latitude = 33;
  net(nearby).geo.longitude = 121.98765432;
  const result = locationComparison(nearby)!;
  assert.equal(result.confidence.level, 'possible');
  assert.ok(result.minSeparationKm! > 0 && result.minSeparationKm! < 500);
  assert.match(result.lines.join('\n'), /估计范围仍未重叠.*可能不在一处/);
  assert.doesNotMatch(result.lines.join('\n'), /缺少.*误差半径|设备定位本身覆盖的范围很大/);
});
