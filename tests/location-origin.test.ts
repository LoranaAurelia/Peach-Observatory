import { evaluate } from '../packages/rules';
import { content } from '../packages/story/content';
import test from 'node:test';
import assert from 'node:assert/strict';
import type { Observation, ObservationMap } from '../packages/contracts';
import { locationOrigin } from '../packages/story/location-origin';
import { locationComparison } from '../packages/story/location-comparison';
import { permissionAnalysis } from '../packages/story/permission-analysis';

const stamp = '2026-11-07T16:00:00.000Z';
const row = (probeId: string, value: unknown): Observation => ({
  id: probeId,
  probeId,
  value,
  observedAt: stamp,
  snapshotId: probeId,
  status: 'ok',
  source: 'fixture',
  scope: probeId === 'geolocation' ? 'permission.geolocation' : 'network_observation',
  durationMs: 1,
  semantics: 'reported',
  sensitivity: 'sensitive',
});
function fixture(): ObservationMap {
  return {
    geolocation: row('geolocation', {
      latitude: 1.301251,
      longitude: 103.798132,
      accuracy: 19192.36,
      timestamp: Date.parse(stamp),
      place: {
        status: 'ok',
        provider: 'BigDataCloud',
        latitude: 1.301251,
        longitude: 103.798132,
        country: '新加坡',
        city: '中区',
        locality: '女皇镇',
        administrative: [{ name: '女皇镇', level: 8 }],
      },
    }),
    network: row('network', {
      ip: '8.8.8.8',
      family: 4,
      intelligence: [
        {
          provider: 'ipquery',
          status: 'ok',
          queriedAt: stamp,
          ip: '8.8.8.8',
          family: 4,
          country: 'CN',
          latitude: 31.2,
          longitude: 121.5,
        },
      ],
    }),
    networkRoutes: row('networkRoutes', {
      results: [
        {
          providerId: 'route-de',
          status: 'ok',
          address: '1.1.1.1',
          family: 4,
          observedAt: stamp,
          durationMs: 1,
          metadata: { source: 'ipapi.is', countryName: 'Singapore', city: 'Singapore' },
        },
      ],
    }),
  };
}
test('coarse Singapore position matches another observed exit rather than the main HTTP exit', () => {
  const o = fixture(),
    before = structuredClone(o);
  const origin = locationOrigin(o)!;
  assert.equal(origin.kind, 'ip-region');
  assert.match(origin.lines.join(''), /IP|出口/);
  assert.match(origin.lines.join(''), /新加坡/);
  assert.ok(origin.evidenceIds.includes('networkRoutes'));
  const comparison = locationComparison(o)!;
  assert.equal(comparison.sourceHint, 'ip-region');
  const finding = evaluate(o).find((f) => f.id === 'locationComparison')!;
  assert.equal(finding.claimKey, 'locationComparisonOrigin');
  assert.ok(finding.evidenceIds.includes('networkRoutes'));
  assert.doesNotMatch(
    content.findings[finding.claimKey as keyof typeof content.findings].title,
    /设备和出口.*不在/,
  );
  assert.ok(comparison.distanceKm! > 3000);
  const lines = permissionAnalysis('geolocation', o).join('');
  assert.match(lines, /很像定位请求跟着那条出口/);
  assert.doesNotMatch(lines, /女皇镇|设备和网络出口大概率不在|你应该就在/);
  assert.deepEqual(o, before);
});
test('a close database coordinate supports the IP hypothesis even without reverse-geocoded names', () => {
  const o = fixture();
  delete (o.geolocation.value as any).place;
  Object.assign((o.network.value as any).intelligence[0], {
    country: 'SG',
    latitude: 1.3,
    longitude: 103.8,
  });
  assert.equal(locationOrigin(o)?.kind, 'ip-coordinate');
});
test('accurate results and extremely broad uncertainty do not become an IP-location diagnosis', () => {
  for (const accuracy of [25, 1000, 200000]) {
    const o = fixture();
    (o.geolocation.value as any).accuracy = accuracy;
    assert.equal(locationOrigin(o)?.kind, accuracy < 5000 ? undefined : 'coarse');
    assert.equal(locationComparison(o)?.sourceHint, undefined);
  }
});
test('an endpoint in Singapore is not evidence that its observed exit is in Singapore', () => {
  const o = fixture(),
    route = (o.networkRoutes.value as any).results[0];
  route.providerId = 'route-sg';
  route.metadata.countryName = 'Germany';
  route.metadata.city = 'Berlin';
  assert.equal(locationOrigin(o)?.kind, 'coarse');
});
test('stale, failed and conflicting route records cannot support the location-source guess', () => {
  for (const kind of ['stale', 'failed', 'conflict', 'stale-position']) {
    const o = fixture(),
      routes = (o.networkRoutes.value as any).results;
    if (kind === 'stale') routes[0].observedAt = '2026-11-07T15:00:00.000Z';
    if (kind === 'failed') {
      routes[0].status = 'timeout';
      delete routes[0].address;
      delete routes[0].family;
      delete routes[0].metadata;
    }
    if (kind === 'conflict')
      routes.push({
        ...structuredClone(routes[0]),
        providerId: 'route-us',
        metadata: { source: 'ipapi.is', countryName: 'Germany' },
      });
    if (kind === 'stale-position') (o.geolocation.value as any).timestamp -= 600_000;
    assert.equal(locationOrigin(o)?.kind, 'coarse', kind);
  }
});
test('large countries only produce a country-level possibility, not a city match', () => {
  const o = fixture();
  (o.geolocation.value as any).place.country = '澳大利亚';
  (o.networkRoutes.value as any).results[0].metadata.countryName = 'Australia';
  const origin = locationOrigin(o)!;
  assert.equal(origin.kind, 'ip-region');
  assert.match(origin.lines[0], /还没对上更具体的城市或坐标/);
});

test('a fresh independent route still explains coarse position when main HTTP geography is stale or conflicting', () => {
  for (const kind of ['stale', 'conflict', 'private']) {
    const o = fixture();
    const n = o.network.value as any;
    if (kind === 'stale') o.network.observedAt = '2026-11-07T14:00:00Z';
    if (kind === 'conflict')
      n.geo = {
        status: 'ok',
        source: 'local MMDB',
        queriedAt: stamp,
        country: 'AU',
        latitude: -27.5,
        longitude: 153,
      };
    if (kind === 'private') {
      n.ip = '127.0.0.1';
      n.intelligence = [];
    }
    assert.equal(locationComparison(o)?.sourceHint, 'ip-region', kind);
    assert.match(permissionAnalysis('geolocation', o).join(''), /定位请求跟着那条出口/);
  }
});

test('disagreeing coordinates for one IP are not cherry-picked as a positioning match', () => {
  const o = fixture();
  delete o.networkRoutes;
  delete (o.geolocation.value as any).place;
  const n = o.network.value as any;
  Object.assign(n.intelligence[0], { country: 'SG', latitude: 1.301, longitude: 103.798 });
  n.geo = {
    status: 'ok',
    source: 'local MMDB',
    queriedAt: stamp,
    country: 'SG',
    latitude: 31.2,
    longitude: 121.5,
  };
  assert.equal(locationOrigin(o)?.kind, 'coarse');
  assert.equal(locationComparison(o)?.sourceHint, undefined);
});
