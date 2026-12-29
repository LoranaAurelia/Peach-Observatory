import test from 'node:test';
import assert from 'node:assert/strict';
import type { Observation, ObservationMap } from '../packages/contracts';
import { evaluate } from '../packages/rules';
import { compose } from '../packages/story/composer';
import { coarseProfileFacts, profileAnalysis } from '../packages/story/profile-analysis';
import { networkAnalysis, networkSignals } from '../packages/story/network-analysis';

const at = '2026-11-06T01:00:00.000Z';
const row = (probeId: string, value: unknown, fields: Partial<Observation> = {}): Observation => ({
  id: `recheck:${probeId}`,
  probeId,
  value,
  status: 'ok',
  scope: 'client_local',
  source: 'fictional recheck fixture',
  observedAt: at,
  snapshotId: 'recheck',
  durationMs: 0,
  semantics: 'reported',
  sensitivity: 'ordinary',
  ...fields,
});
const windows = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/140.0.0.0';
const android = 'Mozilla/5.0 (Linux; Android 16; K) Chrome/140.0.0.0 Mobile Safari/537.36';
const device = (): ObservationMap => ({
  ua: row('ua', windows),
  canvas: row('canvas', { first: 'fictional-a', second: 'fictional-a' }),
});

for (const source of ['hints', 'worker'] as const)
  test(`${source} system disagreement cannot coexist with a no-conflict card`, () => {
    const o = device();
    if (source === 'hints') o.uaHints = row('uaHints', { platform: 'Android' });
    else o.worker = row('worker', { userAgent: android });
    assert.match(
      profileAnalysis(o).join(''),
      source === 'hints'
        ? /一处写 Windows.*补充信息却写 Android.*先不认定是哪一个/
        : /页面说是 Windows.*Worker 却说是 Android.*只改到了一边/,
    );
    assert.equal(coarseProfileFacts(o).systemFamily, undefined);
    const findings = evaluate(o);
    assert.ok(!findings.some((finding) => finding.id === 'noConflict'));
    assert.ok(findings.some((finding) => finding.id === 'canvasStable'));
    assert.ok(
      !compose('privacy', o, findings).findings.some((finding) => finding.id === 'noConflict'),
    );
    delete o.canvas;
    assert.ok(!evaluate(o).some((finding) => finding.id === 'insufficientEvidence'));
  });

test('stale, redacted or incompatible declarations do not erase supported agreement', () => {
  for (const fields of [
    { observedAt: '2026-11-06T01:00:06.000Z' },
    { snapshotId: 'other' },
    { status: 'error' as const },
    { reasonCode: 'omitted_on_restore' },
    { value: { platform: 'unknown system' } },
  ]) {
    const o = device();
    o.uaHints = row('uaHints', { platform: 'Android' }, fields);
    assert.ok(
      evaluate(o).some((finding) => finding.id === 'noConflict'),
      JSON.stringify(fields),
    );
    assert.equal(coarseProfileFacts(o).systemFamily, 'Windows');
  }
  const o = device();
  o.ua.value = android;
  o.uaHints = row('uaHints', { platform: 'Android' });
  o.platform = row('platform', 'Linux armv8l');
  o.worker = row('worker', { platform: 'Linux armv8l', userAgent: android });
  assert.ok(evaluate(o).some((finding) => finding.id === 'noConflict'));
  assert.equal(coarseProfileFacts(o).systemFamily, 'Android');
});

test('same-system Worker UA or CPU differences also prevent a global agreement card', () => {
  for (const value of [
    { userAgent: windows.replace('140.0.0.0', '139.0.0.0') },
    { hardwareConcurrency: 8 },
  ]) {
    const o = device();
    o.cpu = row('cpu', 16);
    o.worker = row('worker', value);
    assert.ok(!evaluate(o).some((finding) => finding.id === 'noConflict'));
  }
  const o = device();
  o.uaHints = row('uaHints', { platform: 'iOS' });
  assert.equal(coarseProfileFacts(o).systemFamily, undefined);
  assert.ok(!evaluate(o).some((finding) => finding.id === 'noConflict'));
});

const geography = (ip: unknown): ObservationMap => ({
  languages: row('languages', ['zh-CN']),
  timezone: row('timezone', 'Asia/Shanghai'),
  network: row(
    'network',
    {
      ip,
      family: 4,
      geo: {
        status: 'ok',
        source: 'local MMDB',
        queriedAt: at,
        country: 'AU',
        timezone: 'Australia/Sydney',
      },
    },
    { scope: 'network_observation' },
  ),
});

test('orphaned local geography cannot manufacture an observed HTTP exit or proxy inference', () => {
  for (const ip of [
    undefined,
    null,
    '',
    'not-an-address',
    '8.8.8.999',
    '8.8.8.8.example',
    '198.51.100.18',
    '224.0.0.1',
    '255.255.255.255',
  ]) {
    const o = geography(ip);
    assert.deepEqual(networkSignals(o).localGeo, {}, String(ip));
    assert.deepEqual(networkSignals(o).geo, {}, String(ip));
    assert.ok(
      !evaluate(o).some((finding) =>
        ['networkLocale', 'networkTimezone', 'networkGeoConflict'].includes(finding.id),
      ),
    );
    assert.doesNotMatch(networkAnalysis(o).join(''), /澳大利亚|出口被标|可能用了代理/);
  }
});

test('local geography remains readable for actual address literals and excludes private ingress', () => {
  for (const ip of ['8.8.8.8', '2606:4700:4700::1111']) {
    const o = geography(ip);
    assert.equal(networkSignals(o).geo.country, 'AU');
    assert.ok(evaluate(o).some((finding) => finding.id === 'networkLocale'));
    assert.match(networkAnalysis(o).join(''), /澳大利亚/);
  }
  const o = geography('127.0.0.1');
  assert.deepEqual(networkSignals(o).localGeo, {});
  assert.doesNotMatch(networkAnalysis(o).join(''), /澳大利亚|可能用了代理/);
});
