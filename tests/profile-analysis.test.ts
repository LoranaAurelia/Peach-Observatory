import { guessCopy } from '../packages/story/guess-feedback';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { coarseProfileFacts, profileAnalysis } from '../packages/story/profile-analysis';
import { compose, summarizeForAi } from '../packages/story/composer';
import { evaluate } from '../packages/rules';
import type { Observation, ObservationMap } from '../packages/contracts';
import { copyMatrixCaseById } from './copy-matrix-catalog';
function row(probeId: string, value: unknown, fields: Partial<Observation> = {}): Observation {
  return {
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
  };
}
const phone = (): ObservationMap => ({
  ua: row(
    'ua',
    'Mozilla/5.0 (Linux; Android 16; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36',
  ),
  platform: row('platform', 'Linux armv8l'),
  input: row('input', { touchPoints: 5, coarse: true, fine: false, hover: false }),
  viewport: row('viewport', { width: 408, height: 786 }),
  webgl: row('webgl', { renderer: 'Adreno (TM) 740' }),
  cpu: row('cpu', 8),
  memory: row('memory', 8),
  languages: row('languages', ['zh-CN', 'zh']),
  timezone: row('timezone', 'Asia/Shanghai'),
  preferences: row('preferences', { dark: true, reducedMotion: false }),
  canvas: row('canvas', { first: 'fixture-a', second: 'fixture-a' }),
  privacy: row('privacy', { gpc: true }),
  network: row(
    'network',
    {
      family: 4,
      ip: '8.8.8.8',
      geo: { status: 'ok', country: 'AU', timezone: 'Australia/Sydney' },
    },
    {
      scope: 'network_observation',
      snapshotId: 'n',
      observedAt: '2026-11-05T00:01:00Z',
      sensitivity: 'sensitive',
    },
  ),
});

test('final portrait joins mobile GPU, browser, habit and route into a qualified coherent chain', () => {
  const lines = profileAnalysis(phone()),
    text = lines.join('\n');
  assert.match(lines[0], /咱猜你/);
  assert.match(lines[0], /Android 手机/);
  assert.match(lines[0], /Chrome 系浏览器/);
  assert.match(lines[0], /Adreno.*高通/);
  assert.match(
    compose('hardware', phone(), evaluate(phone())).lines.join(''),
    /8 个逻辑处理器.*8 GiB/,
  );
  assert.match(lines[1], /你平时常用中文吧.*东八区.*深色/);
  assert.match(text, /代理.*本地 IP 数据库.*网页出口标在澳大利亚/);
  assert.doesNotMatch(
    text,
    /画布.*可重复/,
    'summary does not repeat stable rendering explanations',
  );
  assert.ok(text.length < 500, 'the joined portrait stays readable');
  assert.match(text, /GPC.*这些信息还是读到了/);
  assert.match(text, /名字还没问/);
  assert.doesNotMatch(text, /你人在中国|你在中国|中国人|真实IP|WebRTC|8\.8\.8\.8|骁龙|住址是/);
  assert.deepEqual(coarseProfileFacts(phone()), {
    browserFamily: 'Chrome',
    systemFamily: 'Android',
    graphicsClass: 'mobile',
    graphicsFamily: 'adreno',
  });
});

test('browser markers take priority over embedded Chrome and system declaration takes priority over Linux compatibility platform', () => {
  for (const [marker, expected] of [
    ['EdgA/140.0', 'Edge'],
    ['SamsungBrowser/28.0', 'Samsung Internet'],
    ['OPR/120.0', 'Opera'],
  ] as const) {
    const o = phone();
    o.ua.value += ' ' + marker;
    assert.equal(coarseProfileFacts(o).browserFamily, expected);
    assert.equal(coarseProfileFacts(o).systemFamily, 'Android');
    assert.match(profileAnalysis(o)[0], new RegExp(expected.replace(' ', '\\s')));
    assert.doesNotMatch(profileAnalysis(o)[0], /Chrome 系浏览器/);
  }
});

test('tablet and desktop portraits distinguish device combinations and quote only reported GPU models', () => {
  const tablet = phone();
  tablet.ua = row(
    'ua',
    'Mozilla/5.0 (Linux; Android 16; Tablet) AppleWebKit/537.36 Chrome/140.0 Safari/537.36',
  );
  tablet.viewport = row('viewport', { width: 800, height: 1280 });
  tablet.webgl = row('webgl', { renderer: 'Mali-G715' });
  const t = profileAnalysis(tablet).join('');
  assert.match(t, /Android 平板/);
  assert.match(t, /Mali 是 Arm 的图形系列/);
  assert.doesNotMatch(t, /三星芯片|联发科芯片|骁龙/);
  const desktop = phone();
  desktop.ua = row(
    'ua',
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/140.0 Safari/537.36 Edg/140.0',
  );
  desktop.input = row('input', { touchPoints: 0, coarse: false, fine: true, hover: true });
  desktop.viewport = row('viewport', { width: 1440, height: 900 });
  desktop.webgl = row('webgl', { renderer: 'ANGLE (NVIDIA, NVIDIA GeForce RTX 4070)' });
  const d = profileAnalysis(desktop)[0];
  assert.match(d, /Windows 电脑.*Edge.*RTX 4070/);
  assert.doesNotMatch(d, /独立显卡一定|台式主机/);
  assert.equal(coarseProfileFacts(desktop).graphicsClass, 'desktop');
});

test('software rendering and desktop disguised mobile combinations alter the synthesis rather than blindly trusting UA', () => {
  const soft = phone();
  soft.webgl = row('webgl', { renderer: 'ANGLE Google SwiftShader' });
  assert.match(profileAnalysis(soft)[0], /软件渲染器.*CPU/);
  assert.equal(coarseProfileFacts(soft).graphicsClass, 'software');
  const disguised = phone();
  disguised.ua = row('ua', 'Mozilla/5.0 (X11; Linux x86_64) Chrome/140.0 Safari/537.36');
  const d = profileAnalysis(disguised)[0];
  assert.match(d, /咱猜你可能在用 Android 的桌面版浏览/);
  assert.match(d, /Linux.*触屏.*图形也属于移动系列/);
  assert.equal((d.match(/桌面版浏览/g) ?? []).length, 1);
  assert.doesNotMatch(d, /你在用一台.*电脑/);
});

test('no geodatabase and same-offset geography do not manufacture a proxy route or a physical country', () => {
  const absent = phone();
  absent.network.value = { family: 4, ip: '8.8.8.8', geo: { status: 'unavailable' } };
  const a = profileAnalysis(absent).join('');
  assert.match(a, /归属地没查到/);
  assert.doesNotMatch(a, /澳大利亚|你可能用代理/);
  const equal = phone();
  equal.network.value = {
    family: 4,
    ip: '8.8.8.8',
    geo: { status: 'ok', country: 'AU', timezone: 'Australia/Perth' },
  };
  const e = profileAnalysis(equal).join('');
  assert.match(e, /澳大利亚/);
  assert.match(e, /网页出口标在澳大利亚/);
  assert.doesNotMatch(e, /你可能用代理/);
});

test('stale, failed, cross-snapshot and redacted clues cannot be joined into the original rich portrait', () => {
  for (const changed of [
    { observedAt: '2026-11-05T00:00:06Z' },
    { snapshotId: 'other' },
    { status: 'unavailable' as const },
    { reasonCode: 'omitted_on_restore' },
    { value: undefined },
  ]) {
    const o = phone();
    o.webgl = { ...o.webgl, ...changed };
    assert.doesNotMatch(profileAnalysis(o)[0], /Adreno|高通/);
  }
  const stale = phone();
  stale.network.observedAt = '2026-11-05T01:00:00Z';
  assert.doesNotMatch(profileAnalysis(stale).join(''), /你可能用代理/);
  const restored = phone();
  for (const key of ['ua', 'webgl', 'network'])
    restored[key] = { ...restored[key], value: undefined, reasonCode: 'omitted_on_restore' };
  const text = profileAnalysis(restored).join('');
  assert.doesNotMatch(text, /Chrome|Adreno|高通|澳大利亚|你可能用代理|Android 手机/);
  const invalid = phone();
  invalid.ua.observedAt = 'not-a-time';
  assert.equal(coarseProfileFacts(invalid).browserFamily, undefined);
  assert.doesNotMatch(profileAnalysis(invalid)[0], /Android 手机/);
});

test('permissions enrich the final report without copying coordinates, labels or inventing country lookups', () => {
  const o = phone();
  o.geolocation = row(
    'geolocation',
    { latitude: 31.234567, longitude: 121.987654, accuracy: 20 },
    { scope: 'permission.geolocation', sensitivity: 'sensitive' },
  );
  o.camera = row(
    'camera',
    {
      tracksStopped: true,
      tracks: [{ kind: 'video', label: 'PRIVATE_CAMERA', settings: { width: 640 } }],
    },
    { scope: 'permission.camera', sensitivity: 'sensitive' },
  );
  const text = profileAnalysis(o).join('');
  assert.match(text, /定位坐标也读到了/);
  assert.doesNotMatch(
    text,
    /本次查到的地名/,
    'no reverse lookup result must not imply a successful lookup',
  );
  assert.match(text, /没有拍照/);
  assert.doesNotMatch(text, /31\.234567|121\.987654|PRIVATE_CAMERA|你在上海|你在中国/);
});

test('sparse and malformed portraits remain complete natural paragraphs without inventing observations', () => {
  for (const o of [
    {},
    { ua: row('ua', undefined) },
    { network: row('network', undefined, { status: 'error' }) },
    { platform: row('platform', 'Linux') },
  ] as ObservationMap[]) {
    const lines = profileAnalysis(o);
    assert.ok(lines.length >= 2);
    for (const line of lines) {
      assert.ok(line.trim());
      assert.doesNotMatch(line, /undefined|\bnull\b|NaN|\{[^{}]*\}|\[object Object\]/);
    }
    assert.doesNotMatch(lines.join(''), /咱会先猜你在用一部|澳大利亚|高通/);
  }
});

test('HTTP route differences do not invent WebRTC candidates and preferences form a separate sentence', () => {
  const o = phone();
  o.timezone.value = 'Australia/Brisbane';
  o.networkRoutes = row(
    'networkRoutes',
    {
      results: [
        {
          providerId: 'route-cn',
          status: 'ok',
          address: '1.1.1.1',
          family: 4,
          observedAt: '2026-11-05T00:01:00Z',
          durationMs: 10,
        },
        {
          providerId: 'echo-v4',
          status: 'ok',
          address: '8.8.8.8',
          family: 4,
          observedAt: '2026-11-05T00:01:00Z',
          durationMs: 10,
        },
      ],
    },
    { scope: 'network_observation', snapshotId: 'n', observedAt: '2026-11-05T00:01:00Z' },
  );
  const text = profileAnalysis(o).join('\n');
  assert.match(text, /应该有按目标分流、代理或多个出口.*换个观测点.*公网地址就变了/);
  assert.doesNotMatch(text, /WebRTC|候选/);
  assert.match(text, /。配色偏好选了深色/);
});

test('known system conflicts stay explicit in the summary and do not become a single AI system fact', () => {
  const o = copyMatrixCaseById(
    'declaration-conflict__zh-shanghai__failed__none__live',
  ).observations;
  const lines = profileAnalysis(o);
  assert.doesNotMatch(lines[0], /Windows 电脑|macOS 电脑/);
  assert.match(lines[1], /一处写 Windows.*补充信息却写 macOS.*先不认定是哪一个/);
  assert.equal(coarseProfileFacts(o).systemFamily, undefined);
  const input = summarizeForAi(o, evaluate(o), 'summary', ['summary'], 'test');
  assert.ok(input.facts.some((fact) => fact.id === 'browserFamily' && fact.value === 'Edge'));
  assert.ok(!input.facts.some((fact) => fact.id === 'platform'));
  assert.doesNotMatch(JSON.stringify(input), /Mozilla|MacIntel/);
});

test('system conflict comparisons require usable fresh equivalent declarations', () => {
  for (const changed of [
    { observedAt: '2026-11-05T00:00:06Z' },
    { snapshotId: 'other' },
    { status: 'unavailable' as const },
    { reasonCode: 'omitted_on_restore' },
    { value: { platform: '[redacted]' } },
  ]) {
    const o = phone();
    o.uaHints = row('uaHints', { platform: 'Windows' }, changed);
    assert.equal(coarseProfileFacts(o).systemFamily, 'Android');
    assert.doesNotMatch(profileAnalysis(o).join(''), /页面说是.*Worker 却说是/);
  }
  const o = phone();
  o.uaHints = row('uaHints', { platform: 'Android' });
  o.worker = row('worker', {
    platform: 'Linux armv8l',
    userAgent: o.ua.value,
    languages: ['en-US'],
  });
  assert.equal(coarseProfileFacts(o).systemFamily, 'Android');
  assert.doesNotMatch(profileAnalysis(o).join(''), /页面说是.*Worker 却说是/);
  o.worker.value = { platform: 'MacIntel', languages: ['zh-CN', 'zh'] };
  assert.equal(coarseProfileFacts(o).systemFamily, undefined);
  assert.match(profileAnalysis(o).join(''), /页面说是 Linux.*Worker 却说是 macOS/);
});

test('virtual-camera clues survive synthesis without exposing labels or proving a virtual device', () => {
  const o = phone();
  o.camera = row('camera', {
    tracksStopped: true,
    tracks: [
      { kind: 'video', label: 'PRIVATE_PERSON OBS Virtual Camera', settings: { width: 1920 } },
    ],
  });
  o.microphone = row('microphone', {
    tracksStopped: true,
    tracks: [{ kind: 'audio', label: 'PRIVATE_MIC', settings: { sampleRate: 48000 } }],
  });
  const text = profileAnalysis(o).join('');
  assert.match(text, /摄像头名称里有虚拟设备的标记.*咱猜你的视频先经过了软件/);
  assert.match(text, /没有拍照.*视频输入已停止/);
  assert.match(text, /麦克风的设置.*没有录音.*音频输入已停止/);
  assert.doesNotMatch(text, /PRIVATE_PERSON|PRIVATE_MIC|OBS|1920/);
  o.webgl.value = { renderer: 'ANGLE Google SwiftShader' };
  assert.match(profileAnalysis(o).join(''), /图形由软件渲染.*虚拟摄像头.*更像经过软件中转/);
  o.camera.observedAt = '2026-11-05T01:00:00Z';
  assert.doesNotMatch(profileAnalysis(o).join(''), /虚拟摄像头标记，图形接口又报了软件渲染器/);
  assert.match(profileAnalysis(o).join(''), /摄像头名称里有虚拟设备的标记/);
  for (const fields of [
    { reasonCode: 'omitted_on_restore' },
    { status: 'not_allowed' as const },
    { observedAt: 'not-a-time' },
    { value: { tracksStopped: false, tracks: [{ kind: 'video', label: 'OBS Virtual Camera' }] } },
  ]) {
    const restored = { ...o, camera: { ...o.camera, ...fields } };
    assert.doesNotMatch(profileAnalysis(restored).join(''), /虚拟摄像头标记|没有拍照/);
  }
});

test('the network paragraph keeps its candidate attribution and moves alternatives into feedback', () => {
  const o = copyMatrixCaseById(
    'software__zh-brisbane__rtc-difference__camera-front__live',
  ).observations;
  const lines = profileAnalysis(o);
  assert.match(lines.join(''), /应该有代理或分流.*公网候选/);
  assert.equal(lines.filter((line) => /候选未必最后用上/.test(line)).length, 0);
  assert.match(guessCopy.networkReplies.rtc.join(''), /候选.*未必最后真的用上/);
  assert.match(lines.at(-1)!, /名字还没问.*拿这些挑内容/);
  assert.doesNotMatch(lines.at(-1)!, /候选|多出口|转发配置/);
});

test('near overlapping location reports override a weak locale proxy guess but retain independent route evidence', () => {
  const o = copyMatrixCaseById('edge__location-overlap').observations;
  let text = profileAnalysis(o).join('');
  assert.match(text, /相距约 0 公里/);
  assert.doesNotMatch(text, /你可能用(?:了|了通往海外的)代理/);
  assert.match(text, /澳大利亚/);
  o.webrtc.value = {
    publicCandidates: [{ address: '1.1.1.1', family: 4, type: 'srflx', protocol: 'udp' }],
    hiddenCandidates: { private: 0, mdns: 0 },
    gathering: 'complete',
    stunConfigured: true,
  };
  text = profileAnalysis(o).join('');
  assert.match(text, /应该有代理或分流.*网页访问用了一个出口.*WebRTC 又报出了另一个公网候选/);
  assert.doesNotMatch(text, /你可能用(?:了|了通往海外的)代理/);
  o.geolocation.observedAt = '2026-11-06T01:00:00Z';
  delete o.webrtc;
  assert.match(profileAnalysis(o).join(''), /你可能用(?:了|了通往海外的)代理/);
});

test('standalone graphics prose spaces Latin family names without breaking Chinese text', () => {
  assert.match(
    profileAnalysis({ webgl: row('webgl', { renderer: 'Adreno 740' }) })[0],
    /显示的是 Adreno/,
  );
  assert.match(
    profileAnalysis({ webgl: row('webgl', { renderer: 'Google SwiftShader' }) })[0],
    /显示的是软件渲染器/,
  );
});

test('Android Linux compatibility no longer hides tablet and attached-pointer analysis in the final portrait', () => {
  const o = phone();
  o.ua.value =
    'Mozilla/5.0 (Linux; Android 16; K) AppleWebKit/537.36 Chrome/140.0.0.0 Safari/537.36';
  o.viewport.value = { width: 1280, height: 800 };
  o.input.value = { touchPoints: 5, coarse: true, fine: true, hover: true };
  const text = profileAnalysis(o).join('');
  assert.match(text, /Android 平板/);
  assert.match(text, /鼠标、触控板/);
  assert.doesNotMatch(text, /Linux 电脑|Android 手机/);
  assert.doesNotMatch(profileAnalysis(o, ['device']).join(''), /Android 平板|鼠标、触控板/);
});

test('Windows version, architecture and wide workspace remain distinct and use compatible samples', () => {
  const o = phone();
  o.ua.value =
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/140.0.0.0 Safari/537.36';
  o.platform.value = 'Win32';
  o.uaHints = row('uaHints', {
    platform: 'Windows',
    platformVersion: '15.0.0',
    architecture: 'arm',
    bitness: '64',
  });
  o.input.value = { touchPoints: 0, coarse: false, fine: true, hover: true };
  o.viewport.value = { width: 1920, height: 1080 };
  o.webgl.value = { renderer: 'ANGLE (NVIDIA GeForce RTX 5070)' };
  const text = profileAnalysis(o).join('');
  assert.match(text, /Windows 11/);
  assert.match(text, /ARM|Arm|arm/);
  assert.match(text, /1920 × 1080 CSS 像素/);
  assert.match(text, /RTX 5070/);
  o.uaHints.snapshotId = 'older';
  o.viewport.observedAt = '2026-11-04T00:00:00Z';
  const stale = profileAnalysis(o).join('');
  assert.doesNotMatch(stale, /Windows 11|ARM|较宽的桌面工作区/);
});
