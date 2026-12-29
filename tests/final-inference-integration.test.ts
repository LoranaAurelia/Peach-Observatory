import { guessCopy } from '../packages/story/guess-feedback';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { evaluate, RULE_VERSION } from '../packages/rules';
import { compose, summarizeForAi } from '../packages/story/composer';
import { locationComparison } from '../packages/story/location-comparison';
import { content } from '../packages/story/content';
import { checkpointSession, shareReport } from '../packages/story/privacy';
import { restoreHistoryCopy } from '../apps/web/src/recovery/history-copy';
import { networkAnalysis, networkSignals } from '../packages/story/network-analysis';
import { NetworkRoutesSchema } from '../packages/network/route-evidence';
import {
  newId,
  AiStageInput,
  type Observation,
  type ObservationMap,
  type Session,
} from '../packages/contracts';
const at = '2026-11-06T01:00:00.000Z';
const row = (probeId: string, value: unknown, fields: Partial<Observation> = {}): Observation => ({
  id: `s:${probeId}`,
  probeId,
  value,
  status: 'ok',
  scope: probeId === 'geolocation' ? 'permission.geolocation' : 'network_observation',
  source: probeId,
  observedAt: at,
  durationMs: 0,
  snapshotId: 's',
  semantics: 'reported',
  sensitivity: 'sensitive',
  ...fields,
});
function fixture(): ObservationMap {
  return {
    geolocation: row('geolocation', {
      latitude: 31.23456789,
      longitude: 121.98765432,
      accuracy: 15,
    }),
    network: row('network', {
      ip: '8.8.8.8',
      family: 4,
      geo: {
        status: 'ok',
        source: 'local MMDB',
        queriedAt: at,
        latitude: -27.4748,
        longitude: 153.01,
        accuracyRadiusKm: 50,
        country: 'AU',
      },
    }),
  };
}
function session(o: ObservationMap): Session {
  return {
    id: newId(),
    epoch: 1,
    createdAt: Date.now(),
    expiresAt: Date.now() + 60000,
    stage: 'review',
    localIndex: 4,
    mode: 'standard',
    history: (['geolocation', 'permissions_summary', 'summary'] as const).map((scene) =>
      compose(scene, o, evaluate(o)),
    ),
    observations: o,
    findings: evaluate(o),
    checkpointEnabled: true,
    networkConsent: true,
    aiEverSent: false,
    cleanup: [],
    closed: false,
    seed: 0,
    viewport: { following: true },
    contentVersion: content.boot.version,
    ruleVersion: RULE_VERSION,
  };
}

test('location comparison card reuses exact helper confidence in geolocation, permission summary and final summary', () => {
  const o = fixture(),
    expected = locationComparison(o)!,
    finding = evaluate(o).find((f) => f.id === 'locationComparison')!;
  assert.deepEqual(finding.confidence, expected.confidence);
  assert.equal(finding.claimKey, 'locationComparisonConditional');
  assert.ok((content.findings as Record<string, unknown>)[finding.claimKey]);
  for (const scene of ['geolocation', 'permissions_summary', 'summary'] as const) {
    const block = compose(scene, o, evaluate(o));
    const card = block.findings.find((f) => f.id === 'locationComparison');
    assert.ok(card, scene);
    assert.deepEqual(
      card.confidence,
      expected.confidence,
      `${scene}: confidence and its evidence must remain exact`,
    );
    assert.equal(card.claimKey, finding.claimKey, scene);
    if (scene !== 'permissions_summary') {
      const prose = block.lines.join('');
      // The readable paragraph retains the measured distance and qualified
      // conclusion; it need not repeat every detailed helper limitation.
      assert.ok(prose.includes(expected.lines[0]), `${scene}: measured distance`);
      assert.match(prose, /大概率不在同一片地区/);
      assert.match(guessCopy.topics.location.lines.join(''), /模拟定位.*误差半径/);
      assert.ok(card.confidence!.conditions.some((line) => line.includes('模拟')));
      assert.match(prose, /IP 数据库|数据库标注/);
    }
  }
});

test('location comparison cards keep possible, unknown and contradictory sources distinct without selecting stronger wording', () => {
  const possible = fixture();
  delete (possible.geolocation.value as any).accuracy;
  assert.equal(
    evaluate(possible).find((f) => f.id === 'locationComparison')?.claimKey,
    'locationComparisonPossible',
  );
  const unknown = fixture();
  delete (unknown.network.value as any).geo;
  const unknownFinding = evaluate(unknown).find((f) => f.id === 'locationComparison')!;
  assert.equal(unknownFinding.claimKey, 'locationComparisonUnknown');
  assert.equal(unknownFinding.confidence?.level, 'unknown');
  const conflict = fixture();
  (conflict.network.value as any).intelligence = [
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
  const conflicting = evaluate(conflict).find((f) => f.id === 'locationComparison')!;
  assert.equal(conflicting.claimKey, 'locationComparisonConflict');
  assert.equal(conflicting.confidence?.level, 'conflict');
});

test('sensitive location association is excluded from AI and dropped after checkpoint redaction, without changing live evidence', () => {
  const o = fixture(),
    s = session(o),
    before = structuredClone(s);
  for (const stage of ['local', 'network', 'permissions', 'summary'] as const) {
    const input = summarizeForAi(
      o,
      evaluate(o),
      stage,
      [stage === 'local' ? 'privacy' : stage === 'permissions' ? 'permissions_summary' : stage],
      'test',
    );
    assert.equal(AiStageInput.safeParse(input).success, true);
    assert.ok(!input.findingIds.includes('locationComparison' as any));
    assert.doesNotMatch(JSON.stringify(input), /31\.23456789|121\.98765432|locationComparison/);
  }
  const saved = checkpointSession(s);
  assert.ok(!saved.findings.some((f) => f.id === 'locationComparison'));
  assert.ok(saved.history.every((b) => !b.findings.some((f) => f.id === 'locationComparison')));
  const restored = restoreHistoryCopy(saved);
  assert.ok(restored.history.every((b) => !b.findings.some((f) => f.id === 'locationComparison')));
  const exported = shareReport(s);
  assert.ok(!exported.findings.some((f) => f.id === 'locationComparison'));
  assert.doesNotMatch(JSON.stringify(exported), /31\.23456789|121\.98765432|大概率不在同一片地区/);
  assert.deepEqual(s, before);
});

test('Chinese with a non-east-eight timezone still gives a qualified preference inference and a complete final portrait', () => {
  const o = {
    languages: row('languages', ['zh-CN'], { scope: 'client_local' }),
    timezone: row('timezone', 'Australia/Brisbane', { scope: 'client_local' }),
  };
  const text = compose('locale', o, evaluate(o)).lines.join('');
  assert.match(text, /你平时常用中文吧/);
  assert.match(text, /澳大利亚东部标准时间/);
  assert.match(guessCopy.topics.locale.lines.join(''), /旅行.*找不到.*现在的位置/);
  assert.doesNotMatch(text, /你住在澳大利亚|你是中国人|还没有凑成更具体/);
  const summary = compose('summary', o, evaluate(o)).lines.join('');
  assert.match(summary, /平时常用中文吧/);
  assert.match(summary, /澳大利亚东部标准时间/);
});

test('other languages receive only a weak reading-preference inference and stale timezone is not joined to it', () => {
  const o = {
    languages: row('languages', ['en-US'], { scope: 'client_local' }),
    timezone: row('timezone', 'Asia/Shanghai', {
      scope: 'client_local',
      observedAt: '2026-11-06T01:01:00.000Z',
    }),
  };
  const locale = compose('locale', o, evaluate(o));
  assert.match(locale.lines[0], /你平时常用英文吧.*浏览器把英文设成了首选语言/);
  assert.doesNotMatch(locale.lines[0], /日常按|平时按|所在地|America/);
  assert.doesNotMatch(locale.lines[0], /Asia\/Shanghai|美国人/);
  const missing = compose('locale', { timezone: o.timezone }, []).lines.join('');
  assert.doesNotMatch(missing, /更习惯.*内容/);
});

test('hardware with CPU only starts from its usable reading and keeps missing-renderer details with the observation', () => {
  const o = {
    cpu: row('cpu', 5, { scope: 'client_local' }),
    webgl: row('webgl', undefined, { status: 'unsupported', scope: 'client_local' }),
  };
  const text = compose('hardware', o, evaluate(o)).lines.join('');
  assert.equal(text.split(content.variants.gpuUnknown).length - 1, 0);
  assert.match(text, /^浏览器报了 5 个逻辑处理器/);
  assert.equal(
    compose('hardware', o, evaluate(o)).observations.find((x) => x.probeId === 'webgl')?.status,
    'unsupported',
  );
  assert.match(text, /报了 5 个逻辑处理器/);
  assert.equal((text.match(/\b5\b/g) || []).length, 1);
  assert.doesNotMatch(text, /渲染器的名字藏不住/);
  const noRenderer = {
    webgl: row('webgl', { vendor: 'Fixture vendor' }, { scope: 'client_local' }),
  };
  const block = compose('hardware', noRenderer, evaluate(noRenderer));
  assert.ok(block.lines.length >= 2);
  assert.equal(block.lines.join('').split(content.variants.gpuUnknown).length - 1, 1);
});

test('fresh regional metadata explains observed ASN organization company and country even when HTTP ingress is private', async () => {
  const { networkAnalysis } = await import('../packages/story/network-analysis');
  const metadata = {
    source: 'ipapi.is',
    asn: 13335,
    organization: 'Cloudflare',
    company: 'OpenAI',
    countryName: 'Australia',
    timezone: 'Australia/Brisbane',
  };
  const results = ['route-de', 'route-us', 'route-sg'].map((providerId) => ({
    providerId,
    status: 'ok',
    address: '1.1.1.1',
    family: 4,
    observedAt: at,
    durationMs: 1,
    metadata,
  }));
  const o: ObservationMap = {
    network: row('network', { ip: '127.0.0.1', family: 4 }),
    networkRoutes: row('networkRoutes', { results }),
  };
  const lines = networkAnalysis(o),
    text = lines.join('');
  assert.match(text, /这几路查到的是同一份网络归属.*ipapi\.is/);
  assert.match(text, /德国观测点、美国观测点、新加坡观测点/);
  assert.match(text, /AS13335.*Cloudflare.*OpenAI.*澳大利亚/);
  assert.doesNotMatch(text, /你的雇主|你的手机卡/);
  assert.match(text, /地址段登记在 OpenAI 名下/);
  assert.match(text, /内网或回环地址/);
  assert.doesNotMatch(text, /你在OpenAI工作|你住在Australia|这是家宽|1\.1\.1\.1/);
  assert.ok(
    lines.filter((line) => line.includes('AS13335') || line.includes('公司未必是你的雇主'))
      .length <= 2,
  );
});

test('regional metadata disagreement is distinguished from an actual different route and stale or redacted responses are omitted', async () => {
  const { networkAnalysis } = await import('../packages/story/network-analysis');
  const metadata = {
    source: 'ipapi.is',
    asn: 13335,
    organization: 'Cloudflare',
    countryName: 'Australia',
  };
  const a = {
    providerId: 'route-de',
    status: 'ok',
    address: '1.1.1.1',
    family: 4,
    observedAt: at,
    durationMs: 1,
    metadata,
  };
  const b = {
    ...a,
    providerId: 'route-us',
    metadata: {
      ...metadata,
      asn: 15169,
      organization: 'Different network',
      countryName: 'United States',
    },
  };
  const o: ObservationMap = { networkRoutes: row('networkRoutes', { results: [a, b] }) };
  let text = networkAnalysis(o).join('');
  assert.match(text, /网络归属不同.*ipapi\.is/);
  assert.match(text, /地址没变.*登记却变了.*数据库资料没同步/);
  assert.doesNotMatch(text, /分流或多出口的猜法就更有依据/);
  b.address = '8.8.8.8';
  text = networkAnalysis(o).join('');
  assert.match(text, /分流或多出口的猜法就更有依据/);
  b.observedAt = '2026-11-06T01:00:31.000Z';
  text = networkAnalysis(o).join('');
  assert.doesNotMatch(text, /Different network|United States/);
  o.networkRoutes.reasonCode = 'omitted_on_restore';
  text = networkAnalysis(o).join('');
  assert.doesNotMatch(text, /AS13335|Cloudflare|Australia/);
});

test('fresh mainland and overseas targets with different same-family exits produce a qualified split-route conclusion', () => {
  const domestic = {
    providerId: 'route-cn',
    status: 'ok',
    address: '1.1.1.1',
    family: 4,
    observedAt: at,
    durationMs: 2,
  };
  const overseas = { ...domestic, providerId: 'route-de', address: '8.8.8.8' };
  const o: ObservationMap = {
    networkRoutes: row('networkRoutes', { results: [domestic, overseas] }),
  };
  const signals = networkSignals(o);
  assert.equal(signals.domesticRouteSplit, true);
  assert.equal(signals.routes.successful, 2);
  assert.equal(signals.routes.differs, true);
  assert.deepEqual(signals.geo, {});
  assert.equal(signals.ipquery, undefined);
  const finding = evaluate(o).find((f) => f.id === 'regionalRoutesDiffer')!;
  assert.equal(finding.claimKey, 'regionalDomesticSplit');
  assert.equal(finding.confidence?.level, 'likely');
  assert.deepEqual(finding.evidenceIds, [o.networkRoutes.id]);
  for (const scene of ['network', 'summary'] as const) {
    const block = compose(scene, o, evaluate(o)),
      text = block.lines.join('');
    assert.ok(block.findings.some((f) => f.claimKey === 'regionalDomesticSplit'));
    assert.match(text, /大陆.*海外(?:的入口|的观测点|观测点).*公网地址不一样/);
    assert.match(
      text,
      /应该(?:开了分流，或者用了不止一个出口|有按目标分流、代理或多个出口|设了境内外分流，或者用了多个出口|有境内外分流或多个出口)/,
    );
    if (scene === 'network') assert.match(text, /观测点分布在|访问中国大陆和海外观测点/);
    assert.doesNotMatch(text, /你住在中国|你人在中国|中国的公网出口|8\.8\.8\.8|1\.1\.1\.1/);
  }
});

test('mainland target names cannot strengthen equal, stale, failed or different-address-family observations', () => {
  const domestic = {
    providerId: 'route-cn',
    status: 'ok',
    address: '1.1.1.1',
    family: 4,
    observedAt: at,
    durationMs: 2,
  };
  const same = { ...domestic, providerId: 'route-de' };
  const cases = [
    [domestic, same],
    [{ providerId: 'route-cn', status: 'timeout', observedAt: at, durationMs: 1000 }, same],
    [domestic, { ...same, address: '8.8.8.8', observedAt: '2026-11-06T01:00:31.000Z' }],
    [domestic, { ...same, address: '2606:4700:4700::1111', family: 6 }],
    [domestic, { ...same, providerId: 'echo-v4', address: '8.8.8.8' }],
  ];
  for (const results of cases) {
    const o: ObservationMap = {
      networkRoutes: row(
        'networkRoutes',
        { results },
        { status: results.some((r) => r.status !== 'ok') ? 'partial' : 'ok' },
      ),
    };
    assert.equal(NetworkRoutesSchema.safeParse(o.networkRoutes.value).success, true);
    assert.equal(networkSignals(o).domesticRouteSplit, false);
    assert.ok(!evaluate(o).some((f) => f.claimKey === 'regionalDomesticSplit'));
    assert.doesNotMatch(networkAnalysis(o).join(''), /访问境内外目标时走了不同出口/);
  }
});

test('mainland echo has no geography metadata and cannot be relabeled as an ipapi source', () => {
  const domestic = {
    providerId: 'route-cn',
    status: 'ok',
    address: '1.1.1.1',
    family: 4,
    observedAt: at,
    durationMs: 2,
  };
  const metadata = {
    source: 'ipapi.is',
    asn: 13335,
    organization: 'Cloudflare',
    countryName: 'Australia',
  };
  const overseas = { ...domestic, providerId: 'route-de', metadata };
  assert.equal(
    NetworkRoutesSchema.safeParse({ results: [{ ...domestic, metadata }] }).success,
    false,
  );
  const o: ObservationMap = {
    networkRoutes: row('networkRoutes', { results: [domestic, overseas] }),
  };
  const lines = networkAnalysis(o),
    metadataLine = lines.find((line) => line.includes('ipapi.is') && line.includes('AS13335'))!;
  assert.ok(metadataLine);
  assert.match(metadataLine, /德国观测点/);
  assert.match(metadataLine, /AS13335.*Cloudflare.*澳大利亚/);
  assert.doesNotMatch(metadataLine, /中国大陆观测点|USTC/);
  assert.deepEqual(networkSignals(o).geo, {});
});
