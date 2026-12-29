import { guessCopy } from '../packages/story/guess-feedback';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Observation, ObservationMap } from '../packages/contracts';
import {
  networkAnalysis,
  networkProfileAnalysis,
  regionalMetadataAnalysis,
} from '../packages/story/network-analysis';
import { locationComparison } from '../packages/story/location-comparison';
import { copyReviewFixtures } from './copy-review-fixtures';
import { permissionAnalysis } from '../packages/story/permission-analysis';

const observedAt = '2026-11-06T02:00:00.000Z';
function row(probeId: string, value: unknown, fields: Partial<Observation> = {}): Observation {
  return {
    id: `copy:${probeId}`,
    probeId,
    value,
    status: 'ok',
    scope: 'network_observation',
    source: 'copy regression fixture',
    observedAt,
    durationMs: 1,
    snapshotId: 'copy',
    sensitivity: 'sensitive',
    semantics: 'reported',
    ...fields,
  };
}

test('missing, rejected and restored network records never claim a database or STUN operation ran', () => {
  for (const observations of [
    {},
    { network: row('network', undefined, { status: 'error' }) },
    { webrtc: row('webrtc', undefined, { status: 'unsupported' }) },
    { webrtc: row('webrtc', undefined, { status: 'skipped' }) },
    {
      network: row('network', undefined, { reasonCode: 'omitted_on_restore' }),
      webrtc: row('webrtc', undefined, { reasonCode: 'omitted_on_restore' }),
    },
  ]) {
    const text = networkAnalysis(observations as ObservationMap).join('\n');
    assert.doesNotMatch(text, /来源：本地 IP 数据库|HTTP 地理归属仅使用|STUN|IPQuery 查询只使用/);
    assert.match(text, /没有可用结果|没有返回的资料/);
  }
});

test('different regional records remain individually readable paragraphs rather than one unbroken inventory', () => {
  const observations = {
    networkRoutes: row('networkRoutes', {
      results: [
        { providerId: 'route-de', address: '8.8.8.8', organization: 'Fixture A', asn: 15169 },
        { providerId: 'route-us', address: '1.1.1.1', organization: 'Fixture B', asn: 13335 },
        { providerId: 'route-sg', address: '9.9.9.9', organization: 'Fixture C', asn: 19281 },
      ].map(({ organization, asn, ...entry }) => ({
        ...entry,
        status: 'ok',
        family: 4,
        observedAt,
        durationMs: 1,
        metadata: { source: 'ipapi.is', organization, asn },
      })),
    }),
  };
  const lines = regionalMetadataAnalysis(observations);
  for (const marker of ['Fixture A', 'Fixture B', 'Fixture C'])
    assert.equal(lines.filter((line) => line.includes(marker)).length, 1);
  assert.ok(
    lines.every((line) => !['Fixture A', 'Fixture B', 'Fixture C'].every((m) => line.includes(m))),
  );
  assert.doesNotMatch(lines.join(''), /8\.8\.8\.8|1\.1\.1\.1|9\.9\.9\.9/);
});

test('overlapping mobile and hosting tags are both disclosed without inventing a residential classification', () => {
  const observations = {
    network: row('network', {
      ip: '8.8.8.8',
      family: 4,
      intelligence: [
        {
          provider: 'ipquery',
          status: 'ok',
          queriedAt: observedAt,
          ip: '8.8.8.8',
          family: 4,
          isMobile: true,
          isDatacenter: true,
        },
      ],
    }),
  };
  const text = networkAnalysis(observations).join('\n');
  assert.match(text, /托管网络/);
  assert.match(text, /移动网络(?:标签)?/);
  assert.doesNotMatch(text, /确认家宽|正在使用蜂窝|你在机房/);
});

test('even minimal negotiated camera dimensions stay a reported setting, not a promise of usable video quality', () => {
  const observations = {
    camera: row(
      'camera',
      {
        tracks: [{ kind: 'video', label: '', settings: { width: 1, height: 1 } }],
        tracksStopped: true,
      },
      { scope: 'permission.camera' },
    ),
  };
  const text = permissionAnalysis('camera', observations).join('\n');
  assert.match(text, /1 × 1/);
  assert.doesNotMatch(text, /足够|高清|清晰|看清|已经看到了你/);
  assert.match(text, /没有录制或识别画面/);
});

test('partial geography uses complete sentences rather than inserting missing-field labels as places', () => {
  for (const geo of [{ country: 'AU' }, { timezone: 'Australia/Brisbane' }]) {
    const text = networkAnalysis({
      network: row('network', {
        ip: '8.8.8.8',
        family: 4,
        geo: { status: 'ok', ...geo },
      }),
    }).join('\n');
    assert.doesNotMatch(text, /位于未提供|地区为未提供|时区为未提供/);
    if ('country' in geo) assert.match(text, /出口标在澳大利亚/);
    else assert.match(text, /只给了出口时区 Australia\/Brisbane/);
  }
});

test('country or timezone conflicts remain counterevidence when only one IP source has coordinates', () => {
  const base = copyReviewFixtures.routes.observations;
  for (const disagreement of [
    { country: 'CN', timezone: 'Australia/Sydney' },
    { country: 'AU', timezone: 'Asia/Shanghai' },
  ]) {
    const observations = structuredClone(base);
    const network = observations.network.value as any;
    Object.assign(network.intelligence[0], disagreement);
    assert.equal(network.intelligence[0].latitude, undefined);
    assert.equal(network.intelligence[0].longitude, undefined);
    const comparison = locationComparison(observations)!;
    assert.equal(comparison.confidence.level, 'conflict');
    assert.equal(comparison.distanceKm, undefined);
    assert.match(comparison.lines.join(''), /标在不同地方/);
    assert.ok(comparison.confidence.counterEvidence.length > 0);
    assert.doesNotMatch(
      permissionAnalysis('geolocation', observations).join(''),
      /大概率不在同一片地区/,
    );
  }
  // A stale second source is not accepted as contradictory evidence.
  const stale = structuredClone(base);
  const entry = (stale.network.value as any).intelligence[0];
  entry.country = 'CN';
  entry.queriedAt = '2026-11-05T00:00:00.000Z';
  assert.equal(locationComparison(stale)!.confidence.level, 'conditional');
});

test('CN/global differences and WebRTC divergence produce one route conclusion plus supporting evidence', () => {
  const observations = copyReviewFixtures.routes.observations;
  const lines = networkProfileAnalysis(observations);
  assert.equal(lines.filter((line) => /你(?:这边)?应该/.test(line)).length, 1);
  assert.ok(lines.some((line) => /WebRTC.*公网候选/.test(line)));
  assert.match(guessCopy.networkReplies.rtc.join(''), /候选.*未必最后真的用上/);
  const concise = networkProfileAnalysis(observations, { includeRouteInventory: false });
  assert.ok(concise.some((line) => /中国大陆和海外的观测点/.test(line)));
  assert.ok(concise.some((line) => /WebRTC.*公网候选/.test(line)));
  assert.ok(concise.every((line) => !line.includes('个外部观测点')));
  assert.ok(lines.some((line) => line.includes('个外部观测点')));
});

test('a timezone-only source never becomes an actual location and does not repeat provenance in the next paragraph', () => {
  const observations = {
    network: row('network', {
      ip: '8.8.8.8',
      family: 4,
      geo: { status: 'ok', timezone: 'Australia/Sydney' },
    }),
  };
  const lines = networkAnalysis(observations);
  const text = lines.join('');
  assert.match(text, /只给了出口时区 Australia\/Sydney/);
  assert.match(text, /只给了出口时区/);
  assert.doesNotMatch(text, /这个位置|出口位于|本地 IP 数据库 [的只]/);
  assert.equal(lines.filter((line) => line.includes('本地 IP 数据库')).length, 1);
});

test('Brisbane and Sydney clock differences remain weak and offer regional or daylight-saving explanations on correction', () => {
  const observations = {
    network: row('network', {
      ip: '8.8.8.8',
      family: 4,
      geo: { status: 'ok', country: 'AU', timezone: 'Australia/Sydney' },
    }),
    timezone: row('timezone', 'Australia/Brisbane', { scope: 'client_local' }),
  };
  const text = networkAnalysis(observations).join('');
  assert.match(guessCopy.networkReplies.locale.join(''), /运营商的出口跨了时区/);
  assert.match(guessCopy.networkReplies.locale.join(''), /旅行后没改时区/);
  assert.match(text, /可能用了代理.*时区偏移却没对上/);
  assert.doesNotMatch(text, /应该.*代理|大概率.*代理|按 本地 IP 数据库 的/);
});

test('strong location counterevidence can suppress weak locale inference without hiding outlet facts or route evidence', () => {
  for (const languages of [['zh-CN', 'zh'], ['en-AU']]) {
    const observations = {
      network: row('network', {
        ip: '8.8.8.8',
        family: 4,
        geo: { status: 'ok', country: 'AU', timezone: 'Australia/Sydney' },
      }),
      languages: row('languages', languages, { scope: 'client_local' }),
      timezone: row('timezone', 'Asia/Shanghai', { scope: 'client_local' }),
    };
    const defaultText = networkProfileAnalysis(observations).join('');
    assert.match(defaultText, /代理/);
    assert.match(networkAnalysis(observations).join(''), /代理/);
    assert.deepEqual(
      networkProfileAnalysis(observations, { suppressLocaleInference: false }),
      networkProfileAnalysis(observations),
    );
    const suppressed = networkProfileAnalysis(observations, {
      suppressLocaleInference: true,
    }).join('');
    assert.match(suppressed, /出口标在澳大利亚/);
    assert.match(suppressed, /本地 IP 数据库.*Australia\/Sydney/);
    assert.doesNotMatch(suppressed, /代理|浏览器首选中文|设备使用 Asia\/Shanghai/);
  }

  // A route difference is independent of locale; location overlap must not erase it.
  const routes = copyReviewFixtures.routes.observations;
  const defaultRoutes = networkProfileAnalysis(routes);
  const suppressedRoutes = networkProfileAnalysis(routes, { suppressLocaleInference: true });
  assert.ok(suppressedRoutes.every(line => defaultRoutes.includes(line)));
  assert.doesNotMatch(suppressedRoutes.join(''), /通往海外的代理|设备设的是/);
  assert.match(suppressedRoutes.join(''), /中国大陆和海外的观测点/);
  assert.match(suppressedRoutes.join(''), /WebRTC.*公网候选/);
});
