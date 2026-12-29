import { evaluate } from '../packages/rules';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { advertisingProfile, advertisingCopy } from '../packages/story/advertising-profile';
import type { Observation, ObservationMap } from '../packages/contracts';
import { copyMatrixCaseById } from './copy-matrix-catalog';
const row = (probeId: string, value: unknown, fields: Partial<Observation> = {}): Observation => ({
  id: `s:${probeId}`,
  probeId,
  value,
  status: 'ok',
  scope: 'client_local',
  source: probeId,
  observedAt: '2026-11-05T00:00:00Z',
  durationMs: 0,
  snapshotId: 's',
  semantics: 'reported',
  sensitivity: 'ordinary',
  ...fields,
});
function fixture(): ObservationMap {
  return {
    webgl: row('webgl', { renderer: 'ANGLE (NVIDIA, NVIDIA GeForce RTX 5080)' }),
    cpu: row('cpu', 24),
    memory: row('memory', 8),
    languages: row('languages', ['zh-CN']),
    timezone: row('timezone', 'Asia/Shanghai'),
    network: row(
      'network',
      {
        ip: '8.8.8.8',
        family: 4,
        geo: { status: 'ok', country: 'AU', timezone: 'Australia/Sydney' },
      },
      { scope: 'network_observation', snapshotId: 'n' },
    ),
  };
}

test('high-performance graphics becomes a labelled marketing hypothesis, never a wealth finding or a price claim', () => {
  const result = advertisingProfile(fixture());
  const tag = result.tags.find((t) => t.id === 'premium')!;
  assert.match(tag.title, /硬件升级广告/);
  assert.match(tag.evidence, /RTX 5080.*24 个逻辑处理器.*8 GiB/);
  assert.match(tag.caveat, /借的.*二手.*工作配的/);
  assert.match(tag.caveat, /不等于现在还想买/);
  assert.ok(result.recommendations.some((r) => r.id === 'premiumHardware'));
  assert.doesNotMatch(JSON.stringify(result), /你很富裕|你是富人|你月收入|\$\d|人民币\d/);
});

test('counterfactual groups change the feed independently and all-off returns generic content', () => {
  const o = fixture();
  const before = structuredClone(o),
    all = advertisingProfile(o);
  assert.ok(all.tags.some((t) => t.id === 'premium'));
  assert.ok(all.tags.some((t) => t.id === 'chinese'));
  assert.ok(all.tags.some((t) => t.id === 'regional'));
  const noHardware = advertisingProfile(o, { hardware: false, locale: true, network: true });
  assert.ok(!noHardware.tags.some((t) => t.id === 'premium'));
  assert.ok(!noHardware.recommendations.some((r) => r.id === 'premiumHardware'));
  assert.ok(noHardware.tags.some((t) => t.id === 'chinese'));
  const noLocale = advertisingProfile(o, { hardware: true, locale: false, network: true });
  assert.ok(!noLocale.tags.some((t) => t.id === 'chinese'));
  assert.ok(noLocale.tags.some((t) => t.id === 'premium'));
  const off = advertisingProfile(o, { hardware: false, locale: false, network: false });
  assert.deepEqual(off.tags, []);
  assert.deepEqual(
    off.recommendations.map((r) => r.id),
    ['generic', 'explore'],
  );
  assert.deepEqual(o, before);
});

test('software rendering overrides incidental high-end vendor strings and drops the budget stereotype', () => {
  const o = fixture();
  o.webgl.value = { renderer: 'Google SwiftShader software fallback from NVIDIA GeForce RTX 5080' };
  const result = advertisingProfile(o);
  assert.ok(result.tags.some((t) => t.id === 'software'));
  assert.ok(!result.tags.some((t) => t.id === 'premium'));
  assert.ok(!result.recommendations.some((r) => r.id === 'premiumHardware'));
  assert.match(result.tags[0].caveat, /不代表你在用云电脑/);
});

test('redacted, failed and malformed GPU observations never reconstruct an expensive device hypothesis', () => {
  for (const fields of [
    { status: 'error' as const },
    { value: undefined },
    { reasonCode: 'omitted_on_restore' },
    { observedAt: 'bad' },
  ]) {
    const o = fixture();
    o.webgl = { ...o.webgl, ...fields };
    assert.ok(!advertisingProfile(o).tags.some((t) => t.id === 'premium'));
  }
  const o = fixture();
  o.cpu.snapshotId = 'other';
  const text = advertisingProfile(o).tags.find((t) => t.id === 'premium')!.evidence;
  assert.doesNotMatch(text, /逻辑处理器|GiB/);
});

test('regional marketing uses source-attributed exit geography and never reports user residence', () => {
  const result = advertisingProfile(fixture());
  const tag = result.tags.find((t) => t.id === 'regional')!;
  assert.match(tag.title, /先推澳大利亚的话题/);
  assert.match(tag.evidence, /HTTP 出口被标在澳大利亚.*来源：本地 IP 数据库/);
  assert.match(tag.caveat, /连接走了代理.*出口那边/);
  assert.doesNotMatch(JSON.stringify(result), /8\.8\.8\.8|你住在澳大利亚|你是中国人/);
});

test('simulation is a pure local computation and never contacts providers even when all groups are enabled', () => {
  const original = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => {
    calls++;
    throw new Error('unexpected network');
  };
  try {
    for (const mask of [0, 1, 2, 3, 4, 5, 6, 7])
      advertisingProfile(fixture(), {
        hardware: !!(mask & 1),
        locale: !!(mask & 2),
        network: !!(mask & 4),
      });
    assert.equal(calls, 0);
  } finally {
    globalThis.fetch = original;
  }
});

test('no matching ad tag distinguishes disabled inputs, unmatched readable data and unavailable selected data', () => {
  const readable: ObservationMap = {
    languages: row('languages', ['en-US']),
    timezone: row('timezone', 'America/New_York'),
    geolocation: row(
      'geolocation',
      { latitude: 30, longitude: 120, accuracy: 10 },
      { scope: 'permission.geolocation', sensitivity: 'sensitive' },
    ),
  };
  const before = structuredClone(readable);
  const unmatched = advertisingProfile(readable);
  assert.deepEqual(unmatched.tags, []);
  assert.equal(unmatched.summary, advertisingCopy.summaries.generic);
  assert.match(unmatched.summary, /有些读数.*拼不出/);
  const disabled = advertisingProfile(readable, { hardware: false, locale: false, network: false });
  assert.equal(disabled.summary, advertisingCopy.summaries.disabled);
  assert.match(disabled.summary, /线索都关掉了/);
  const unavailable = advertisingProfile({}, { hardware: true, locale: true, network: true });
  assert.equal(unavailable.summary, advertisingCopy.summaries.unavailable);
  assert.notEqual(unavailable.summary, unmatched.summary);
  // Having a location result does not fabricate an input to these three groups.
  assert.equal(
    advertisingProfile({ geolocation: readable.geolocation }).summary,
    unavailable.summary,
  );
  // Disabling a readable group does not count its data as a still-selected input.
  assert.equal(
    advertisingProfile(readable, { hardware: true, locale: false, network: false }).summary,
    unavailable.summary,
  );
  for (const options of [undefined, { hardware: false, locale: true, network: false }]) {
    const failed = {
      ...readable,
      languages: { ...readable.languages, status: 'error' as const },
      timezone: { ...readable.timezone, reasonCode: 'omitted_on_restore' },
    };
    assert.equal(advertisingProfile(failed, options).summary, unavailable.summary);
  }
  const genericText = [
    unmatched.summary,
    advertisingCopy.empty,
    ...unmatched.recommendations.map((rec) => rec.body),
  ].join(' ');
  assert.doesNotMatch(genericText, /没有这些信息|关闭这几类|缺少启用|刚才推出来的标签/);
  assert.deepEqual(readable, before);
});

test('marketing summary counts generated tags rather than claiming one distinct signal group per tag', () => {
  const o = fixture();
  o.webgl.value = { renderer: 'Intel UHD Graphics' };
  o.webrtc = row(
    'webrtc',
    {
      publicCandidates: [{ address: '1.1.1.1', family: 4, type: 'srflx', protocol: 'udp' }],
      hiddenCandidates: { private: 0, mdns: 0 },
      gathering: 'complete',
      stunConfigured: true,
    },
    { scope: 'network_observation', sensitivity: 'sensitive', snapshotId: 'rtc' },
  );
  const result = advertisingProfile(o);
  assert.deepEqual(
    result.tags.map((tag) => tag.id),
    ['pc', 'chinese', 'network', 'regional', 'crossRegion'],
  );
  assert.match(result.summary, /5 个标签/);
  assert.doesNotMatch(result.summary, /5 类信息/);
  assert.doesNotMatch(JSON.stringify(result), /local MMDB/);
});

test('editorial English and conflicting-geography cases do not turn an unmatched ad profile into missing browser data', () => {
  for (const id of [
    'desktop-mobile__en-newyork__geo-conflict__geo-fine__live',
    'unknown__en-newyork__geo-conflict__geo-fine__live',
  ]) {
    const item = copyMatrixCaseById(id);
    const result = advertisingProfile(item.observations);
    assert.deepEqual(item.observations.languages.value, ['en-US', 'en']);
    assert.ok(item.observations.geolocation.value);
    assert.deepEqual(result.tags, []);
    assert.equal(result.summary, advertisingCopy.summaries.generic);
    assert.doesNotMatch(result.summary, /没有这些信息|没有可用于模拟的读数|线索都关掉/);
  }
});

test('specific GPU models and matching Chinese preference change the actual feed, and toggles remove each input', () => {
  const o = fixture();
  o.webgl.value = { renderer: 'ANGLE (NVIDIA GeForce RTX 5070)' };
  const all = advertisingProfile(o);
  assert.match(all.tags.find((t) => t.id === 'pc')!.evidence, /RTX 5070/);
  assert.match(
    all.recommendations.find((r) => r.id === 'pc')!.title,
    /中文.*RTX 5070|RTX 5070.*中文/,
  );
  assert.doesNotMatch(
    advertisingProfile(o, { hardware: true, locale: false, network: true }).recommendations.find(
      (r) => r.id === 'pc',
    )!.title,
    /中文/,
  );
  assert.doesNotMatch(
    JSON.stringify(advertisingProfile(o, { hardware: false, locale: true, network: true })),
    /RTX 5070/,
  );
  o.languages.snapshotId = 'older';
  assert.doesNotMatch(
    advertisingProfile(o).recommendations.find((r) => r.id === 'pc')!.title,
    /中文/,
  );
});

test('a desktop-mode Android tablet produces tablet recommendations without becoming a Linux PC or phone', () => {
  const o = fixture();
  o.ua = row(
    'ua',
    'Mozilla/5.0 (X11; Linux aarch64) AppleWebKit/537.36 Chrome/140.0.0.0 Safari/537.36',
  );
  o.input = row('input', { touchPoints: 5, coarse: true, fine: false, hover: false });
  o.viewport = row('viewport', { width: 1280, height: 800 });
  o.webgl.value = { renderer: 'Adreno (TM) 740' };
  const result = advertisingProfile(o);
  assert.ok(result.tags.some((t) => t.id === 'tablet'));
  assert.match(
    result.tags.find((t) => t.id === 'tablet')!.evidence,
    /Linux.*移动图形|Android 平板/,
  );
  assert.ok(result.recommendations.some((r) => r.id === 'tablet'));
  assert.ok(!result.tags.some((t) => ['mobile', 'pc'].includes(t.id)));
  o.input.snapshotId = 'older';
  assert.ok(!advertisingProfile(o).tags.some((t) => t.id === 'tablet'));
});

test('Chinese, Australian clock and China exit join in the profile even without different route addresses', () => {
  const o = fixture();
  o.timezone.value = 'Australia/Brisbane';
  (o.network.value as any).geo = { status: 'ok', country: 'CN', timezone: 'Asia/Shanghai' };
  const result = advertisingProfile(o);
  assert.match(
    result.tags.find((t) => t.id === 'crossRegion')!.evidence,
    /回国线路.*中文.*澳大利亚.*中国/,
  );
  assert.ok(result.recommendations.some((r) => r.id === 'crossRegion'));
  assert.ok(
    !result.tags.some((t) => t.id === 'network'),
    'timezone alone does not assert actual differing paths',
  );
  for (const enabled of [
    { hardware: true, locale: false, network: true },
    { hardware: true, locale: true, network: false },
  ]) {
    assert.ok(!advertisingProfile(o, enabled).tags.some((t) => t.id === 'crossRegion'));
  }
  o.timezone.observedAt = '2026-11-04T00:00:00Z';
  assert.ok(!advertisingProfile(o).tags.some((t) => t.id === 'crossRegion'));
});

test('explicit tablet form factor wins over a Mobile UA marker even in a narrow window', () => {
  const o = fixture();
  o.ua = row('ua', 'Mozilla/5.0 (Linux; Android 16; K) Chrome/140.0.0.0 Mobile Safari/537.36');
  o.uaHints = row('uaHints', { platform: 'Android', mobile: true, formFactors: ['Tablet'] });
  o.input = row('input', { touchPoints: 5, coarse: true, fine: false, hover: false });
  o.viewport = row('viewport', { width: 400, height: 700 });
  o.webgl.value = { renderer: 'Mali-G715' };
  const result = advertisingProfile(o);
  assert.ok(result.tags.some((t) => t.id === 'tablet'));
  assert.ok(!result.tags.some((t) => t.id === 'mobile'));
  assert.ok(evaluate(o).some((f) => f.id === 'likelyTablet'));
  assert.ok(!evaluate(o).some((f) => f.id === 'likelyPhone'));
});
