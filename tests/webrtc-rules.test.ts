import { test } from 'node:test';
import assert from 'node:assert/strict';
import { evaluate } from '../packages/rules';
import { compose, summarizeForAi } from '../packages/story/composer';
import { profileAnalysis } from '../packages/story/profile-analysis';
import { AiStageInput, type Observation, type ObservationMap } from '../packages/contracts';
function row(probeId: string, value: unknown, fields: Partial<Observation> = {}): Observation {
  return {
    id: `s:${probeId}`,
    probeId,
    value,
    status: 'ok',
    scope: 'network_observation',
    source: probeId,
    observedAt: '2026-11-05T00:00:00Z',
    durationMs: 1,
    snapshotId: probeId,
    semantics: 'reported',
    sensitivity: 'sensitive',
    ...fields,
  };
}
function rtc(addresses: string[], types: string[] = []): Observation {
  return row('webrtc', {
    publicCandidates: addresses.map((address, i) => ({
      address,
      family: address.includes(':') ? 6 : 4,
      type: types[i] || 'srflx',
      protocol: 'udp',
    })),
    hiddenCandidates: { private: 0, mdns: 0 },
    gathering: 'complete',
    stunConfigured: true,
  });
}
function map(http = '8.8.8.8', candidates = ['1.1.1.1']): ObservationMap {
  return {
    network: row('network', { ip: http, family: http.includes(':') ? 6 : 4 }),
    webrtc: rtc(candidates),
  };
}
const routeFindings = (o: ObservationMap) =>
  evaluate(o).filter((f) => ['publicRouteMismatch', 'publicRouteFork'].includes(f.id));

test('different same-family STUN public candidates support a strong route discrepancy, without publishing literal addresses', () => {
  const o = map();
  const findings = routeFindings(o);
  assert.equal(findings.length, 1);
  assert.equal(findings[0].id, 'publicRouteMismatch');
  assert.equal(findings[0].strength, 'strong');
  assert.deepEqual(findings[0].evidenceIds, ['s:network', 's:webrtc']);
  const block = compose('network', o, evaluate(o));
  assert.deepEqual(
    block.observations.map((x) => x.probeId),
    ['network', 'webrtc'],
  );
  assert.match(block.lines[0], /应该(?:存在|有|用了)代理或分流/);
  assert.match(block.lines.join(''), /WebRTC.*公网候选地址.*访问网页时用的不是同一个/);
  assert.doesNotMatch(block.lines.join(''), /8\.8\.8\.8|1\.1\.1\.1/);
  assert.match(block.lines.join(''), /STUN.*不会打开摄像头或麦克风/);
  const synthesis = profileAnalysis(o).join('');
  assert.match(synthesis, /应该(?:存在|有|用了)代理或分流/);
  assert.doesNotMatch(synthesis, /8\.8\.8\.8|1\.1\.1\.1|中国|澳大利亚/);
  const input = summarizeForAi(o, evaluate(o), 'network', ['network'], 'test');
  assert.equal(AiStageInput.safeParse(input).success, true);
  assert.ok(input.findingIds.includes('publicRouteMismatch'));
  assert.doesNotMatch(JSON.stringify(input), /8\.8\.8\.8|1\.1\.1\.1/);
});

test('matching plus different candidates means a candidate fork rather than an all-different proxy conclusion', () => {
  const o = map('8.8.8.8', ['8.8.8.8', '1.1.1.1']);
  assert.equal(routeFindings(o)[0]?.id, 'publicRouteFork');
  const text = compose('network', o, evaluate(o)).lines.join('');
  assert.match(text, /应该有分流或多个出口.*有的和网页出口一样.*有的却不一样/);
  assert.doesNotMatch(text, /应该(?:存在|有|用了)代理或分流/);
  assert.match(profileAnalysis(o).join(''), /WebRTC 报出的公网候选/);
});

test('equal candidates never prove absence of proxy, and IPv4 versus IPv6 alone is not a mismatch', () => {
  for (const o of [
    map('8.8.8.8', ['8.8.8.8']),
    map('8.8.8.8', ['2606:4700:4700::1111']),
    map('2606:4700:4700::1111', ['1.1.1.1']),
  ]) {
    assert.equal(routeFindings(o).length, 0);
    assert.doesNotMatch(
      compose('network', o, evaluate(o)).lines.join(''),
      /没有代理|未使用代理|应该(?:存在|有|用了)代理或分流/,
    );
  }
  const normalized = map('2606:4700:4700::1111', ['2606:4700:4700:0:0:0:0:1111']);
  assert.equal(routeFindings(normalized).length, 0);
});

test('host-only, mDNS, private, reserved and malformed evidence never supports a strong public-route inference', () => {
  const host = map();
  host.webrtc = rtc(['1.1.1.1'], ['host']);
  assert.equal(routeFindings(host).length, 0);
  for (const address of [
    '192.168.1.2',
    '10.0.0.1',
    '127.0.0.1',
    '100.64.1.2',
    '198.51.100.2',
    'anything.local',
    '::1',
    'fc00::1',
    'invalid',
  ]) {
    assert.equal(routeFindings(map(address, ['1.1.1.1'])).length, 0, address);
    assert.equal(routeFindings(map('8.8.8.8', [address])).length, 0, address);
  }
  const empty = map();
  empty.webrtc = rtc([]);
  assert.equal(routeFindings(empty).length, 0);
});

test('failed, restored, malformed time and observations over thirty seconds apart do not combine routes', () => {
  for (const key of ['network', 'webrtc'])
    for (const fields of [
      { status: 'error' as const },
      { reasonCode: 'omitted_on_restore' },
      { value: undefined },
      { observedAt: 'invalid' },
      { observedAt: '2026-11-05T00:00:31Z' },
    ]) {
      const o = map();
      o[key] = { ...o[key], ...fields };
      assert.equal(routeFindings(o).length, 0, `${key}/${JSON.stringify(fields)}`);
    }
  const partial = map();
  partial.webrtc.status = 'partial';
  (partial.webrtc.value as any).gathering = 'timeout';
  assert.equal(
    routeFindings(partial)[0]?.id,
    'publicRouteMismatch',
    'an observed candidate remains real even if gathering timed out',
  );
});

test('private HTTP ingress is diagnosed without asserting a public location, even with a stray geo field', () => {
  const o = map('127.0.0.1');
  o.network.value = {
    ip: '127.0.0.1',
    family: 4,
    geo: { status: 'ok', country: 'AU', timezone: 'Australia/Sydney' },
  };
  o.timezone = row('timezone', 'Asia/Shanghai', { scope: 'client_local' });
  o.languages = row('languages', ['zh-CN'], { scope: 'client_local', snapshotId: 'timezone' });
  const findings = evaluate(o);
  assert.ok(
    !findings.some((f) =>
      ['publicRouteMismatch', 'publicRouteFork', 'networkLocale', 'networkTimezone'].includes(f.id),
    ),
  );
  const text = compose('network', o, findings).lines.join('');
  assert.match(text, /内网或回环地址/);
  assert.doesNotMatch(text, /澳大利亚/);
  assert.match(profileAnalysis(o).join(''), /只读到了内网或回环地址/);
  assert.doesNotMatch(profileAnalysis(o).join(''), /澳大利亚/);
  const input = summarizeForAi(o, findings, 'network', ['network'], 'test');
  assert.doesNotMatch(JSON.stringify(input), /AU|Australia/);
});
