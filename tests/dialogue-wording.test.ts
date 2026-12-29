import { test } from 'node:test';
import assert from 'node:assert/strict';
import { timezoneLabel } from '../packages/story/timezone-label';
import { compose } from '../packages/story/composer';
import { profileAnalysis } from '../packages/story/profile-analysis';
import { permissionAnalysis } from '../packages/story/permission-analysis';
import { evaluate } from '../packages/rules';
import { copyReviewFixtures } from './copy-review-fixtures';

const phone = () => structuredClone(copyReviewFixtures.phone.observations);

test('spoken timezones use the recorded season and safely fall back without changing the tag', () => {
  const winter = timezoneLabel('America/New_York', '2026-01-15T12:00:00Z');
  const summer = timezoneLabel('America/New_York', '2026-07-15T12:00:00Z');
  assert.match(winter, /标准时间/);
  assert.match(summer, /夏令时间/);
  assert.notEqual(winter, summer);
  assert.equal(timezoneLabel('Invalid/Zone', '2026-01-15T12:00:00Z'), 'Invalid/Zone');
  assert.equal(timezoneLabel('Asia/Shanghai', 'invalid'), 'Asia/Shanghai');
  const observations = phone();
  observations.timezone.value = 'Australia/Brisbane';
  const block = compose('locale', observations, evaluate(observations));
  assert.match(block.lines.join(''), /常用中文吧.*时区设在澳大利亚东部标准时间/);
  assert.doesNotMatch(block.lines.join(''), /你在澳大利亚|按 .*看时间/);
  assert.equal(
    block.observations.find((x) => x.probeId === 'timezone')?.value,
    'Australia/Brisbane',
  );
});

test('graphics copy names the reported object before interpreting it and does not call Tegra a desktop GPU', () => {
  const observations = phone();
  for (const renderer of ['Adreno (TM) 740', 'NVIDIA GeForce RTX 5080', 'NVIDIA Tegra']) {
    observations.webgl.value = { renderer };
    const text = compose('hardware', observations, evaluate(observations)).lines[0];
    const spoken = renderer === 'NVIDIA GeForce RTX 5080' ? 'RTX 5080' : renderer;
    assert.ok(text.startsWith(`渲染器报的是 ${spoken}。`) || text.startsWith(`诶，${spoken}！`));
    if (renderer === 'NVIDIA Tegra') {
      assert.match(text, /NVIDIA 的 Tegra/);
      assert.doesNotMatch(text, /电脑上(?:的|常见的)显卡|手机和平板上很常见/);
    }
  }
});

test('mixed microphone processing settings are reported separately instead of praising disabled processing', () => {
  for (const [echoCancellation, noiseSuppression] of [
    [true, false],
    [false, true],
  ]) {
    const observations = {
      microphone: {
        ...phone().ua,
        probeId: 'microphone',
        value: {
          tracksStopped: true,
          tracks: [
            {
              kind: 'audio',
              settings: {
                channelCount: 1,
                echoCancellation,
                noiseSuppression,
              },
            },
          ],
        },
      },
    };
    const text = permissionAnalysis('microphone', observations).join('');
    assert.match(text, /咱猜.*语音通话/);
    assert.ok(text.includes(`回声消除${echoCancellation ? '开' : '关'}着`));
    assert.ok(text.includes(`降噪${noiseSuppression ? '开' : '关'}着`));
    assert.doesNotMatch(text, /都在帮忙|都是为了|听到了/);
  }
});

test('the closing names the actual privacy requests instead of hedging between known flags', () => {
  for (const [gpc, dnt, expected, absent] of [
    [true, null, 'GPC', 'DNT'],
    [false, '1', 'DNT', 'GPC'],
    [true, '1', 'GPC、DNT', 'GPC 或 DNT'],
  ] as const) {
    const observations = phone();
    observations.privacy.value = { gpc, dnt, cookieEnabled: true };
    const text = profileAnalysis(observations).join('');
    assert.ok(text.includes(`浏览器开着 ${expected}`));
    assert.ok(!text.includes(absent));
  }
});

test('the device conclusion finishes its sentence before adding graphics evidence', () => {
  const observations = phone();
  const text = profileAnalysis(observations)[0];
  assert.match(text, /咱猜你.*Android 手机.*Chrome/);
  assert.match(text, /。Adreno 是高通的图形系列/);
  assert.doesNotMatch(text, /；|方案透露出来|按东八区看时间/);
});

test('a sparse closing does not imply an earlier setting or obscure a known graphics name', () => {
  const observations = phone();
  observations.preferences.value = { reducedMotion: true };
  const habits = profileAnalysis(observations).find((line) => line.includes('减少动画'));
  assert.ok(habits);
  assert.doesNotMatch(habits, /也开着|深色/);
  const graphics = profileAnalysis({ webgl: observations.webgl }).join('');
  assert.match(graphics, /Adreno（高通）/);
  assert.doesNotMatch(graphics, /方案的标记|GPU 家族的标记/);
});

test('a summary states a source conflict once and keeps both source names and values', () => {
  const observations = structuredClone(copyReviewFixtures.routes.observations);
  const network = observations.network.value as any;
  network.intelligence[0].country = 'CN';
  network.intelligence[0].timezone = 'Asia/Shanghai';
  const text = profileAnalysis(observations).join('');
  assert.match(text, /本地数据库.*澳大利亚.*IPQuery.*中国/);
  assert.match(text, /这次归属先留个问号/);
  assert.doesNotMatch(text, /同一个网络出口，IP 资料却标在不同地方/);
  assert.doesNotMatch(text, /设备和出口大概率不在同一片地区/);
});

test('an identity-only summary keeps system and browser in separate grammatical roles', () => {
  const ua = phone().ua;
  const observations = {
    ua: { ...ua, value: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/140.0 Edg/140.0' },
  };
  const text = profileAnalysis(observations)[0];
  assert.match(text, /报的是 Windows.*用的应该是 Edge/);
  assert.doesNotMatch(text, /系统[^。]{0,12}Windows 上的 Edge/);
  observations.ua.value = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)';
  const systemOnly = profileAnalysis(observations)[0];
  assert.match(systemOnly, /系统应该是 Windows/);
  assert.doesNotMatch(systemOnly, /Edge|上的|undefined/);
});

test('isolated local details do not depend on a previous result that is absent', () => {
  const base = phone().ua;
  const cases = [
    ['identity', 'uaHints', { architecture: 'arm', bitness: '64' }, /64 位.*ARM/],
    ['identity', 'uaHints', { model: 'SYNTHETIC_MODEL' }, /连型号都有.*SYNTHETIC_MODEL/],
    ['hardware', 'cpu', 8, /8 个逻辑处理器/],
    [
      'hardware',
      'audio',
      { hash: 'a'.repeat(64), sampleRate: 48000 },
      /本地合成.*48000 Hz.*没用麦克风/,
    ],
    ['privacy', 'connection', { saveData: true }, /省流量模式开着/],
  ] as const;
  for (const [scene, probeId, value, expected] of cases) {
    const observations = { [probeId]: { ...base, id: `isolated:${probeId}`, probeId, value } };
    const lines = compose(scene, observations, evaluate(observations)).lines;
    assert.match(lines.join(''), expected);
    assert.doesNotMatch(lines[0], /^(?:还写着|声音也|咱还问到了)|省流量模式也开着/);
  }
});

test('coarse or unquantified coordinates do not end with a close-proximity guess', () => {
  for (const accuracy of [18, 150000, undefined]) {
    const observations = {
      geolocation: {
        ...phone().ua,
        probeId: 'geolocation',
        value: { latitude: 31.23, longitude: 121.47, accuracy },
      },
    };
    const text = permissionAnalysis('geolocation', observations).join('');
    assert.match(text, /纬度 31\.230000.*经度 121\.470000/);
    if (accuracy === 18) assert.match(text, /你应该就在这个点附近/);
    else assert.doesNotMatch(text, /你应该就在这个点附近/);
    if (accuracy === undefined)
      assert.equal((text.match(/没有给出可用的误差估计/g) ?? []).length, 1);
  }
});
