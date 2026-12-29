import { guessCopy } from '../packages/story/guess-feedback';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  networkSignals,
  networkAnalysis,
  networkProfileAnalysis,
} from '../packages/story/network-analysis';
import { evaluate } from '../packages/rules';
import { compose } from '../packages/story/composer';
import { hasUsableValue } from '../packages/story/observations';
import type { Observation, ObservationMap } from '../packages/contracts';
const stamp = '2026-11-05T00:00:00.000Z';
const row = (probeId: string, value: unknown, fields: Partial<Observation> = {}): Observation => ({
  id: `s:${probeId}`,
  probeId,
  value,
  status: 'ok',
  scope: 'network_observation',
  source: probeId,
  observedAt: stamp,
  durationMs: 0,
  snapshotId: probeId,
  semantics: 'reported',
  sensitivity: 'sensitive',
  ...fields,
});
const provider = (fields: Record<string, unknown> = {}) => ({
  provider: 'ipquery',
  status: 'ok',
  queriedAt: stamp,
  ip: '8.8.8.8',
  family: 4,
  ...fields,
});
const fixture = (entry = provider()): ObservationMap => ({
  network: row('network', { ip: '8.8.8.8', family: 4, intelligence: [entry] }),
});
const result = (providerId: string, address?: string, status = 'ok', observedAt = stamp) => ({
  providerId,
  status,
  ...(address ? { address, family: address.includes(':') ? 6 : 4 } : {}),
  observedAt,
  durationMs: 1,
});
const routes = (results: ReturnType<typeof result>[]) => row('networkRoutes', { results });

test('IPQuery labels remain provider-attributed and unknown properties never become negative or residential facts', () => {
  const o = fixture(
    provider({
      isVpn: true,
      isDatacenter: true,
      isMobile: true,
      asn: 15169,
      isp: 'Fixture ISP',
      organization: 'Fixture Network',
      riskScore: 87,
    }),
  );
  const s = networkSignals(o);
  assert.equal(s.ipquery?.isVpn, true);
  assert.equal(s.ipquery?.isProxy, undefined);
  const text = networkAnalysis(o).join('');
  assert.match(text, /IPQuery.*VPN/);
  assert.match(text, /机房标签.*可能是租来的服务器/);
  assert.match(text, /还带着移动网络标签/);
  assert.match(text, /AS15169/);
  assert.match(text, /87\/100/);
  assert.match(text, /IPQuery 的风险评分/);
  assert.doesNotMatch(text, /被识别的概率|被攻击的概率/);
  assert.match(guessCopy.networkReplies.provider.join(''), /不能直接认成你的手机卡或宽带套餐/);
  assert.doesNotMatch(text, /这是家宽|你是公司用户|你使用了VPN软件|8\.8\.8\.8/);
  const findings = evaluate(o);
  for (const id of ['providerProxySignal', 'providerHostingSignal', 'providerMobileSignal'])
    assert.ok(findings.some((f) => f.id === id));
});

test('false risk flags, absent fields and failed providers have distinct readable branches', () => {
  const negatives = networkAnalysis(
    fixture(
      provider({
        isVpn: false,
        isProxy: false,
        isDatacenter: false,
        isMobile: false,
        riskScore: 0,
      }),
    ),
  ).join('');
  assert.match(negatives, /IPQuery 没标出VPN、代理、机房、移动网络；Tor这几项没有返回/);
  assert.match(negatives, /0\/100/);
  assert.doesNotMatch(negatives, /已确认.*家宽|完全安全|证明没有代理/);
  const missing = networkAnalysis(fixture()).join('');
  assert.match(missing, /IPQuery 没返回网络类型/);
  for (const status of ['unavailable', 'timeout', 'cancelled', 'error', 'rate_limited']) {
    const o = fixture({ provider: 'ipquery', status, queriedAt: stamp } as any);
    assert.equal(networkSignals(o).ipquery, undefined);
    assert.match(networkAnalysis(o).join(''), /IPQuery 这次/);
    assert.ok(!evaluate(o).some((f) => f.id === 'providerProxySignal'));
  }
});

test('provider metadata must match the actual public HTTP address and sampling time', () => {
  for (const fields of [
    { ip: '1.1.1.1' },
    { family: 6 },
    { queriedAt: '2026-11-05T00:00:31.000Z' },
    { queriedAt: 'bad' },
    { isVpn: 'true' },
    { riskScore: 101 },
  ]) {
    const o = fixture(provider({ isVpn: true, ...fields }));
    assert.equal(networkSignals(o).ipquery, undefined, JSON.stringify(fields));
    assert.ok(!evaluate(o).some((f) => f.id === 'providerProxySignal'));
  }
  const duplicate = fixture();
  (duplicate.network.value as any).intelligence = [
    provider({ isVpn: true }),
    provider({ isVpn: false }),
  ];
  assert.equal(networkSignals(duplicate).ipquery, undefined);
  const privateIp = fixture(provider({ isVpn: true }));
  (privateIp.network.value as any).ip = '127.0.0.1';
  assert.equal(networkSignals(privateIp).ipquery, undefined);
});

test('IPQuery geography is a cited fallback while disagreement with MMDB suppresses route-by-geography inference', () => {
  const o = fixture(provider({ country: 'AU', timezone: 'Australia/Sydney' }));
  o.languages = row('languages', ['zh-CN'], { scope: 'client_local', snapshotId: 'local' });
  o.timezone = row('timezone', 'Asia/Shanghai', { scope: 'client_local', snapshotId: 'local' });
  assert.deepEqual(networkSignals(o).geo, {
    country: 'AU',
    timezone: 'Australia/Sydney',
    source: 'IPQuery',
  });
  assert.ok(evaluate(o).some((f) => f.id === 'networkLocale'));
  assert.match(networkAnalysis(o).join(''), /IPQuery.*出口标在澳大利亚/);
  (o.network.value as any).geo = { status: 'ok', country: 'SG', timezone: 'Asia/Singapore' };
  const conflict = networkSignals(o);
  assert.equal(conflict.geoConflict, true);
  assert.deepEqual(conflict.geo, {});
  assert.ok(evaluate(o).some((f) => f.id === 'networkGeoConflict'));
  assert.ok(!evaluate(o).some((f) => f.id === 'networkLocale' || f.id === 'networkTimezone'));
  const text = networkAnalysis(o).join('');
  assert.match(text, /本地数据库.*新加坡.*IPQuery.*澳大利亚/);
  assert.match(text, /同一个出口.*归属先留个问号/);
});

test('same-family regional echo differences are actual route evidence, endpoint regions are not IP location', () => {
  const o: ObservationMap = {
    network: row('network', { ip: '8.8.8.8', family: 4 }),
    networkRoutes: routes([
      result('route-de', '8.8.8.8'),
      result('route-us', '1.1.1.1'),
      result('route-sg', '9.9.9.9'),
    ]),
  };
  assert.equal(hasUsableValue(o.networkRoutes), true);
  assert.equal(networkSignals(o).routes.differs, true);
  assert.ok(evaluate(o).some((f) => f.id === 'regionalRoutesDiffer'));
  const text = networkAnalysis(o).join('');
  assert.match(text, /对方看到的公网地址就变了/);
  assert.match(text, /德国、美国、新加坡/);
  assert.match(text, /观测点分布在/);
  assert.doesNotMatch(text, /8\.8\.8\.8|1\.1\.1\.1|9\.9\.9\.9|你在德国/);
  const block = compose('network', o, evaluate(o));
  assert.ok(block.observations.some((r) => r.probeId === 'networkRoutes'));
});

test('address-family success and failure stay separate from route divergence or unsupported IPv6 claims', () => {
  const dual: ObservationMap = {
    networkRoutes: routes([
      result('echo-v4', '1.1.1.1'),
      result('echo-v6', '2606:4700:4700::1111'),
    ]),
  };
  assert.equal(networkSignals(dual).dualStack, true);
  assert.equal(networkSignals(dual).routes.differs, false);
  assert.ok(evaluate(dual).some((f) => f.id === 'dualStackReachable'));
  const failed: ObservationMap = {
    networkRoutes: routes([result('echo-v4', '1.1.1.1'), result('echo-v6', undefined, 'timeout')]),
  };
  const s = networkSignals(failed);
  assert.equal(s.routes.successful, 1);
  assert.equal(s.routes.failed, 1);
  assert.equal(s.dualStack, false);
  const text = networkAnalysis(failed).join('');
  assert.match(text, /IPv6 这次没接通/);
  const allFailed: ObservationMap = {
    networkRoutes: routes([
      result('route-de', undefined, 'rate_limited'),
      result('echo-v6', undefined, 'error'),
    ]),
  };
  assert.equal(hasUsableValue(allFailed.networkRoutes), true);
  const failedText = networkAnalysis(allFailed).join('');
  assert.match(failedText, /2 个外部观测点，一个也没回来源地址/);
  assert.doesNotMatch(failedText, /0 个回了来源地址|全都回信了/);
  assert.equal(networkSignals(allFailed).routes.successful, 0);
  assert.ok(!evaluate(allFailed).some((f) => f.id === 'regionalRoutesDiffer'));
});

test('malformed, duplicated, private, stale or redacted echoes cannot create regional divergence', () => {
  const cases = [
    [result('route-de', '1.1.1.1'), result('route-de', '9.9.9.9')],
    [result('route-de', '192.168.0.1')],
    [result('echo-v6', '1.1.1.1')],
    [
      result('route-de', '1.1.1.1'),
      result('route-us', '9.9.9.9', 'ok', '2026-11-05T00:00:31.000Z'),
    ],
  ];
  for (const results of cases) {
    const o = { networkRoutes: routes(results) };
    assert.ok(!evaluate(o).some((f) => f.id === 'regionalRoutesDiffer'));
  }
  const redacted: ObservationMap = {
    networkRoutes: {
      ...routes([result('route-de', '1.1.1.1'), result('route-us', '9.9.9.9')]),
      reasonCode: 'omitted_on_restore',
    },
  };
  assert.equal(networkSignals(redacted).routes.attempted, 0);
  assert.ok(!evaluate(redacted).some((f) => f.id === 'regionalRoutesDiffer'));
});

test('network rendering keeps truthful paragraphs across selected-source combinations without leaking raw addresses', () => {
  for (const flags of [
    {},
    { isVpn: true },
    { isDatacenter: true },
    { isMobile: true },
    { isTor: true, isMobile: true },
    { isProxy: false, isVpn: false },
  ])
    for (const geo of [{}, { country: 'AU', timezone: 'Australia/Sydney' }]) {
      const o = fixture(provider({ ...flags, ...geo }));
      o.networkRoutes = routes([result('route-de', '1.1.1.1')]);
      for (const line of [...networkAnalysis(o), ...networkProfileAnalysis(o)]) {
        assert.ok(line.trim());
        assert.doesNotMatch(line, /undefined|\bnull\b|NaN|\{[^{}]*\}|8\.8\.8\.8|1\.1\.1\.1/);
      }
    }
});

test('optional regional metadata is accepted only as attributed actual provider output, never echo metadata or a failed result', async () => {
  const { NetworkRoutesSchema } = await import('../packages/network/route-evidence');
  const metadata = {
    source: 'ipapi.is',
    asn: 13335,
    organization: 'Fixture Network',
    company: 'Fixture Company',
    countryName: 'Australia',
    timezone: 'Australia/Sydney',
  };
  const actual = { ...result('route-de', '1.1.1.1'), metadata };
  assert.equal(NetworkRoutesSchema.safeParse({ results: [actual] }).success, true);
  for (const invalid of [
    { ...result('echo-v4', '1.1.1.1'), metadata },
    { ...result('route-de', undefined, 'timeout'), metadata },
    { ...actual, metadata: { ...metadata, timezone: 'not-a-zone' } },
    { ...actual, metadata: { ...metadata, organization: 'bad\nrecord' } },
  ])
    assert.equal(NetworkRoutesSchema.safeParse({ results: [invalid] }).success, false);
  const text = networkAnalysis({ networkRoutes: routes([actual]) }).join('');
  assert.match(text, /德国观测点/);
  assert.doesNotMatch(text, /你在德国|你在澳大利亚/);
});
