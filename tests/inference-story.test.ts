import { guessCopy } from '../packages/story/guess-feedback';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { evaluate } from '../packages/rules';
import { compose, summarizeForAi } from '../packages/story/composer';
import { content } from '../packages/story/content';
import { AiStageInput, type Observation, type ObservationMap } from '../packages/contracts';
const time = '2026-11-05T00:00:00Z';
function row(probeId: string, value: unknown, fields: Partial<Observation> = {}): Observation {
  return {
    id: `s:${probeId}`,
    probeId,
    value,
    scope: 'client_local',
    status: 'ok',
    source: probeId,
    observedAt: time,
    durationMs: 0,
    snapshotId: 's',
    semantics: 'reported',
    sensitivity: 'ordinary',
    ...fields,
  };
}
const phone = (): ObservationMap => ({
  ua: row(
    'ua',
    'Mozilla/5.0 (Linux; Android 16; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36',
  ),
  input: row('input', { touchPoints: 5, coarse: true, fine: false, hover: false }),
  viewport: row('viewport', { width: 408, height: 786 }),
  preferences: row('preferences', { dark: true, reducedMotion: false }),
});
const locale = (): ObservationMap => ({
  languages: row('languages', ['zh-CN', 'zh']),
  timezone: row('timezone', 'Asia/Shanghai'),
});
const network = (timezone = 'Australia/Sydney', country = 'AU') =>
  row(
    'network',
    {
      family: 4,
      ip: '8.8.8.8',
      geo: { status: 'ok', country, timezone },
    },
    {
      scope: 'network_observation',
      snapshotId: 'n',
      observedAt: '2026-11-05T00:01:00Z',
      sensitivity: 'sensitive',
    },
  );

test('phone inference combines browser declaration, touch and compact viewport while keeping alternatives in the feedback dialogue', () => {
  const map = phone();
  const findings = evaluate(map);
  const finding = findings.find((f) => f.id === 'likelyPhone')!;
  assert.deepEqual(finding.evidenceIds, ['s:ua', 's:input', 's:viewport']);
  assert.equal(finding.strength, 'moderate');
  const lines = compose('display', map, findings).lines;
  assert.match(lines[0], /^用手机打开的吧？/);
  assert.match(lines[0], /窗口窄，又能触屏.*移动版/);
  assert.match(guessCopy.topics.device.lines.join(''), /设备模拟.*远程桌面/);
  assert.doesNotMatch(
    lines.join(''),
    /408 × 786/,
    'the device reasoning already explains the window',
  );
  assert.deepEqual(
    compose('display', map, findings).observations.find((o) => o.probeId === 'viewport')?.value,
    { width: 408, height: 786 },
  );
  assert.equal(
    lines.filter((line) => /配色偏好/.test(line)).length,
    1,
    'display preference appears once without repeating the window explanation',
  );
  assert.doesNotMatch(lines.join(''), /不能只凭这一项|不能用来确认身份/);
  assert.match(
    compose('identity', { ...map, platform: row('platform', 'Linux armv8l') }, findings).lines[0],
    /Android.*浏览器是 Chrome/,
  );
});

test('device hypotheses never combine missing, redacted, stale, mismatched snapshots or contradictory input', () => {
  for (const key of ['ua', 'input', 'viewport']) {
    for (const override of [
      { status: 'error' as const },
      { value: undefined },
      { reasonCode: 'omitted_on_restore' },
      { snapshotId: 'other' },
      { observedAt: '2026-11-05T00:00:06Z' },
      { observedAt: 'invalid' },
    ]) {
      const map = phone();
      map[key] = { ...map[key], ...override };
      assert.ok(
        !evaluate(map).some((f) => f.id === 'likelyPhone'),
        `${key}/${JSON.stringify(override)}`,
      );
      assert.doesNotMatch(
        compose('display', map, [
          {
            id: 'likelyPhone',
            claimKey: 'likelyPhone',
            assessment: 'consistent',
            strength: 'moderate',
            evidenceIds: ['s:ua', 's:input', 's:viewport'],
            ruleVersion: '5',
          },
        ]).lines.join(''),
        /咱猜你正在用手机/,
      );
    }
  }
  for (const input of [
    { touchPoints: 0, coarse: true },
    { touchPoints: 5, coarse: false },
    { touchPoints: 1.5, coarse: true },
  ]) {
    const map = phone();
    map.input = row('input', input);
    assert.ok(!evaluate(map).some((f) => f.id === 'likelyPhone'));
  }
});

test('touch laptop, tablet, desktop and narrow desktop window are distinguished without treating touch alone as mobile', () => {
  const map = phone();
  map.ua = row('ua', 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/140.0.0.0');
  map.input = row('input', { touchPoints: 10, coarse: false, fine: true, hover: true });
  assert.ok(
    !evaluate(map).some(
      (f) => f.id === 'likelyPhone' || f.id === 'likelyTablet' || f.id === 'desktopInput',
    ),
  );
  map.input = row('input', { touchPoints: 0, coarse: false, fine: true, hover: true });
  assert.ok(!evaluate(map).some((f) => f.id === 'desktopInput'));
  map.viewport = row('viewport', { width: 1440, height: 900 });
  assert.ok(evaluate(map).some((f) => f.id === 'desktopInput'));
  map.ua = row('ua', 'Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X) Mobile/15E148 Safari/604.1');
  map.input = row('input', { touchPoints: 5, coarse: true, fine: false, hover: false });
  map.viewport = row('viewport', { width: 768, height: 1024 });
  assert.ok(evaluate(map).some((f) => f.id === 'likelyTablet'));
});

test('Chinese and east-eight time settings support a habits hypothesis, not nationality or current location', () => {
  const map = locale();
  assert.ok(evaluate(map).some((f) => f.id === 'chineseLocale'));
  const text = compose('locale', map, evaluate(map)).lines.join('\n');
  assert.match(text, /平时常用中文吧/);
  assert.match(text, /东八区/);
  const observations = compose('locale', map, evaluate(map)).observations;
  assert.deepEqual(observations.find((x) => x.probeId === 'languages')?.value, ['zh-CN', 'zh']);
  assert.equal(observations.find((x) => x.probeId === 'timezone')?.value, 'Asia/Shanghai');
  assert.doesNotMatch(text, /你是中国人|你住在|你在中国|你的国籍/);
  for (const changed of [
    { value: ['en-US'] },
    { snapshotId: 'other' },
    { observedAt: '2026-11-05T00:00:06Z' },
  ])
    assert.ok(
      !evaluate({ ...map, languages: { ...map.languages, ...changed } }).some(
        (f) => f.id === 'chineseLocale',
      ),
    );
});

test('country plus actual time offset discrepancy produces a qualified proxy hypothesis without inventing WebRTC or leaking IP', () => {
  const map = { ...locale(), network: network() };
  const findings = evaluate(map);
  assert.ok(findings.some((f) => f.id === 'networkLocale'));
  assert.ok(
    !findings.some((f) => f.id === 'networkTimezone'),
    'one explanation card per network discrepancy',
  );
  const text = compose('network', map, findings).lines.join('\n');
  assert.match(text, /你可能用(?:了|了通往海外的)代理/);
  assert.match(text, /澳大利亚/);
  assert.match(text, /中国时区/);
  assert.match(guessCopy.topics.network.lines.join(''), /旅行.*IP 归属过时/);
  assert.doesNotMatch(text, /WebRTC|8\.8\.8\.8|真实IP|你在中国|你在澳大利亚/);
  assert.equal(
    AiStageInput.safeParse(summarizeForAi(map, findings, 'network', ['network'], 'test')).success,
    true,
  );
  const input = summarizeForAi(map, findings, 'network', ['network'], 'test');
  assert.ok(input.facts.some((f) => f.id === 'languages'));
  assert.ok(input.findingIds.includes('networkLocale'));
  assert.doesNotMatch(JSON.stringify(input), /8\.8\.8\.8/);
});

test('network inference distinguishes missing geography, equal offsets, stale comparison and bare timezone discrepancy', () => {
  const local = locale();
  for (const net of [
    row('network', { family: 4, geo: { status: 'unavailable' } }, { scope: 'network_observation' }),
    { ...network(), observedAt: '2026-11-05T00:31:00Z' },
    { ...network(), reasonCode: 'omitted_on_restore' },
  ]) {
    const map = { ...local, network: net };
    const findings = evaluate(map);
    assert.ok(!findings.some((f) => f.id === 'networkLocale' || f.id === 'networkTimezone'));
    assert.doesNotMatch(
      compose('network', map, findings).lines.join(''),
      /你可能用(?:了|了通往海外的)代理|咱会先猜.*代理/,
    );
  }
  const missing = {
    ...local,
    // An address was read but an ASN-only lookup still supplies no geography.
    network: row('network', { ip: '8.8.8.8', family: 4, geo: { status: 'ok', asn: 64500 } }),
  };
  assert.match(compose('network', missing, evaluate(missing)).lines.join(''), /归属地没查到/);
  const sameOffset = { ...local, network: network('Australia/Perth') };
  const text = compose('network', sameOffset, evaluate(sameOffset)).lines.join('');
  assert.match(text, /澳大利亚/);
  assert.match(text, /(?:出口标在|本地 IP 数据库).*澳大利亚/);
  const bare = { timezone: local.timezone, network: network() };
  assert.ok(evaluate(bare).some((f) => f.id === 'networkTimezone'));
});

test('hardware interpretation responds to actual renderer and capacity values with no invented device model', () => {
  for (const [renderer, phrase] of [
    ['Adreno (TM) 740', '手机和平板上很常见'],
    ['NVIDIA GeForce RTX 4070', '电脑上常见的显卡'],
    ['Google SwiftShader', '软件渲染器'],
  ] as const) {
    const map = { webgl: row('webgl', { renderer }), cpu: row('cpu', 8), memory: row('memory', 8) };
    const text = compose('hardware', map, evaluate(map)).lines.join('');
    assert.match(text, new RegExp(phrase));
    assert.match(text, /8 个逻辑处理器/);
    assert.match(text, /(?:内存大致在 8 GiB 这一档|约 8 GiB 的内存档位)/);
    assert.match(guessCopy.topics.graphics.lines.join(''), /没法当成装机清单/);
    assert.doesNotMatch(text, /你买了|你的显卡就是|真机型号/);
  }
});

test('summary and privacy prioritize supported hypotheses above generic caveats', () => {
  const map = {
    ...phone(),
    ...locale(),
    canvas: row('canvas', { first: 'a', second: 'a' }),
    privacy: row('privacy', { gpc: true }),
  };
  const findings = evaluate(map);
  assert.equal(findings[0].id, 'likelyPhone');
  const privacy = compose('privacy', map, findings);
  assert.ok(privacy.findings.some((finding) => finding.id === 'likelyPhone'));
  assert.ok(
    !privacy.lines.includes(content.findings.likelyPhone.body),
    'privacy keeps the finding card without replaying the display chapter',
  );
  assert.match(privacy.lines.join(''), /GPC/);
  const summary = compose('summary', map, findings).lines.join('');
  assert.match(summary, /咱猜你用的是一部\s*Android 手机/);
  assert.match(summary, /平时常用中文吧/);
});
