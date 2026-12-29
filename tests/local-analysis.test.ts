import { guessCopy } from '../packages/story/guess-feedback';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Observation, ObservationMap } from '../packages/contracts';
import {
  localAnalysis,
  localProfileInsights,
  localInsightFacts,
} from '../packages/story/local-analysis';
import { isReadableNarration } from '../packages/story/narration';

const hashA = 'a'.repeat(64),
  hashB = 'b'.repeat(64);
function row(probeId: string, value: unknown, fields: Partial<Observation> = {}): Observation {
  return {
    id: `fixture:${probeId}`,
    probeId,
    value,
    scope: 'client_local',
    status: 'ok',
    source: 'local fixture',
    observedAt: '2026-11-06T00:00:00.000Z',
    snapshotId: 'one-sample',
    durationMs: 1,
    semantics: 'reported',
    sensitivity: 'ordinary',
    ...fields,
  };
}
function sample(): ObservationMap {
  return Object.fromEntries(
    Object.entries({
      ua: 'Mozilla Windows NT 10.0 PRIVATE_FULL_UA',
      platform: 'Win32',
      uaHints: { platform: 'Windows', bitness: '64', architecture: 'x86', model: 'PRIVATE_MODEL' },
      worker: {
        platform: 'Win32',
        userAgent: 'Mozilla Windows NT 10.0 PRIVATE_FULL_UA',
        languages: ['zh-CN'],
        hardwareConcurrency: 16,
      },
      capabilities: {
        webAssembly: true,
        webCodecs: true,
        webGPU: true,
        webTransport: false,
        serviceWorker: true,
      },
      screen: { width: 1920, height: 1080, dpr: 2, orientation: 'landscape-primary' },
      viewport: { width: 900, height: 700 },
      input: { touchPoints: 10, fine: true, coarse: false, hover: true },
      preferences: {
        dark: true,
        reducedMotion: true,
        p3: true,
        hdr: true,
        forcedColors: false,
        highContrast: false,
      },
      languages: ['zh-CN'],
      cpu: 16,
      memory: 8,
      webgl: { renderer: 'PRIVATE_GPU_NAME' },
      webgpu: {
        info: { description: 'PRIVATE_ADAPTER' },
        features: ['shader-f16'],
        limits: { maxTextureDimension2D: 8192 },
      },
      media: { av1: 'probably', h264: 'probably', vp9: 'maybe', hevc: '', opus: 'probably' },
      canvas: { first: hashA, second: hashA },
      audio: { sampleRate: 48000, hash: hashB },
      fonts: {
        baseline: 100,
        measurements: [
          { name: 'Arial', width: 90 },
          { name: 'Courier New', width: 100 },
        ],
      },
      storage: { quota: 10 * 2 ** 30, usage: 2 ** 30 },
      privacy: { gpc: true, dnt: '1', cookieEnabled: false },
      permissions: { geolocation: 'granted', camera: 'prompt', microphone: 'denied' },
      connection: { effectiveType: '4g', rtt: 50, downlink: 10, saveData: true },
    }).map(([key, value]) => [key, row(key, value)]),
  );
}

test('local chapter analysis quotes a declared model while keeping unrelated fingerprint inputs out of prose', () => {
  const data = sample();
  const text = ['identity', 'display', 'hardware', 'privacy']
    .flatMap((scene) => localAnalysis(scene, data))
    .join('\n');
  for (const expected of [
    /补充声明也写着 Windows.*两处对上了/,
    /连型号都有：PRIVATE_MODEL.*浏览器直接告诉咱的/,
    /后台问了一遍.*4 项可比信息和页面里的结果一致/,
    /像素比是 2/,
    /较小的窗口/,
    /精细指针和悬停/,
    /P3 广色域和 HDR/,
    /16 个逻辑处理器/,
    /WebGPU 找到了.*图形适配器/,
    /AV1/,
    /VP9.*可能支持/,
    /两遍同一幅图/,
    /网页在本地合成.*没用麦克风/,
    /用 2 种字体名称/,
    /10 GiB/,
    /目前用了约 10%/,
    /GPC 已开启/,
    /权限状态里有 1 项允许/,
    /省流量模式/,
  ])
    assert.match(text, expected);
  for (const secret of [
    hashA,
    hashB,
    'PRIVATE_FULL_UA',
    'PRIVATE_GPU_NAME',
    'PRIVATE_ADAPTER',
    'Courier New',
  ])
    assert.ok(!text.includes(secret), secret);
  for (const line of text.split('\n')) assert.ok(isReadableNarration(line), line);
});

test('cross-signal conclusions require the same snapshot and nearby sampling times', () => {
  const data = sample();
  data.uaHints.value = { platform: 'Android' };
  assert.match(localAnalysis('identity', data).join('\n'), /这里写.*补充信息却写/);
  data.uaHints.snapshotId = 'another-sample';
  assert.doesNotMatch(localAnalysis('identity', data).join('\n'), /两张名片/);
  data.worker.observedAt = '2026-11-06T00:00:10.000Z';
  assert.doesNotMatch(localAnalysis('identity', data).join('\n'), /后台问了一遍/);
  data.viewport.snapshotId = 'other-window';
  assert.doesNotMatch(localAnalysis('display', data).join('\n'), /较小的窗口/);
  data.memory.observedAt = '2026-11-06T00:00:10.000Z';
  const hardware = localAnalysis('hardware', data).join('\n');
  assert.doesNotMatch(hardware, /浏览器告诉咱，有 .*内存大致/);
  assert.match(hardware, /报了 16 个逻辑处理器/);
});

test('missing, redacted, failed or malformed samples do not become apparent local capabilities', () => {
  for (const fields of [
    { status: 'unsupported' },
    { reasonCode: 'omitted_on_restore' },
    { value: undefined },
    { observedAt: 'bad-date' },
  ] as Partial<Observation>[]) {
    const data = Object.fromEntries(
      Object.entries(sample()).map(([key, value]) => [key, { ...value, ...fields }]),
    );
    for (const scene of ['identity', 'display', 'hardware', 'privacy'])
      assert.deepEqual(localAnalysis(scene, data), []);
    assert.deepEqual(localInsightFacts(data), {});
  }
  const malformed: ObservationMap = {
    canvas: row('canvas', { first: 'not-a-digest', second: 'not-a-digest' }),
    audio: row('audio', { sampleRate: NaN, hash: 'not-a-digest' }),
    fonts: row('fonts', {
      baseline: 100,
      measurements: [{ name: 'arbitrary-font-name', width: 80 }],
    }),
    storage: row('storage', { quota: Infinity, usage: NaN }),
  };
  assert.deepEqual(localAnalysis('hardware', malformed), []);
  assert.deepEqual(localInsightFacts(malformed), {});
});

test('canvas changes and software graphics produce conditional interpretations rather than false identification', () => {
  const data = sample();
  data.canvas.value = { first: hashA, second: hashB };
  data.webgl.value = { renderer: 'ANGLE SwiftShader PRIVATE_GPU' };
  const text = localAnalysis('hardware', data).join('\n');
  assert.match(text, /结果却变了/);
  assert.match(text, /咱猜.*隐私设置.*随机变化/);
  assert.match(guessCopy.topics.privacy.lines.join(''), /绘图时的状态变化.*都可能造成差别/);
  assert.match(text, /咱猜这次画网页主要靠 CPU/);
  assert.doesNotMatch(text, /已识别.*插件|设备唯一|肯定.*伪装|PRIVATE_GPU/);
});

test('media maybe never becomes verified playback and unavailable preferences do not become support', () => {
  const data: ObservationMap = {
    media: row('media', { av1: 'maybe' }),
    preferences: row('preferences', { p3: false, hdr: false, dark: false, reducedMotion: false }),
  };
  assert.match(localAnalysis('hardware', data).join('\n'), /只拿到了“可能支持”的回答/);
  assert.doesNotMatch(localAnalysis('hardware', data).join('\n'), /已经验证.*播放|硬件解码支持/);
  assert.deepEqual(localAnalysis('display', data), []);
});

test('font comparisons describe measured differences, not installed-font enumeration', () => {
  const data = {
    fonts: row('fonts', {
      baseline: 100,
      measurements: [
        { name: 'Arial', width: 100 },
        { name: 'Georgia', width: 100 },
      ],
    }),
  };
  assert.match(localAnalysis('hardware', data).join('\n'), /文字宽度都没明显变化/);
  assert.match(localAnalysis('hardware', data).join('\n'), /可能最后用的还是同一套字体/);
  assert.deepEqual(localInsightFacts(data).fonts, { tested: 2, differentFromBaseline: 0 });
  data.fonts.value = {
    baseline: 100,
    measurements: [
      { name: 'Arial', width: 80 },
      { name: 'Arial', width: 80 },
    ],
  };
  assert.equal(localInsightFacts(data).fonts, undefined);
});

test('storage summaries preserve tiny positive values and do not identify a disk or private browsing mode', () => {
  const data = { storage: row('storage', { quota: 1, usage: 0.001 }) };
  const facts = localInsightFacts(data);
  assert.ok(facts.storage!.quotaGiB > 0 && facts.storage!.quotaGiB < 1e-8);
  const text = localAnalysis('hardware', data).join('\n');
  assert.match(text, /约 1 B/);
  assert.match(text, /不足配额的 1%/);
  assert.doesNotMatch(text, /约占 0%|硬盘容量是|你开了无痕/);
  data.storage.value = { quota: 0 };
  assert.match(localAnalysis('hardware', data).join('\n'), /存储配额是零/);
});

test('permission query counts remain distinct from actual experiments or device access', () => {
  const data = {
    permissions: row('permissions', {
      camera: 'granted',
      microphone: 'denied',
      geolocation: 'prompt',
    }),
  };
  assert.deepEqual(localInsightFacts(data).permissionStates, {
    granted: 1,
    prompt: 1,
    denied: 1,
    unsupported: 0,
  });
  const text = localAnalysis('privacy', data).join('\n');
  assert.match(text, /这里只查了状态.*设备还没有因此打开/);
  assert.doesNotMatch(text, /本页已经读取|摄像头已打开/);
});

test('AI facts and profile supplements contain only supported coarse values and useful evidence keys', () => {
  const data = sample(),
    facts = localInsightFacts(data),
    json = JSON.stringify(facts);
  assert.deepEqual(facts.media, { probably: ['av1', 'h264', 'opus'], maybe: ['vp9'] });
  assert.deepEqual(facts.screen, { dprBand: 'dense', orientation: 'landscape' });
  for (const secret of [hashA, hashB, 'PRIVATE_', 'Arial', '100', 'userAgent', 'model'])
    assert.ok(!json.includes(secret), secret);
  const profile = localProfileInsights(data);
  assert.ok(profile.some((item) => item.id === 'hdrP3'));
  assert.ok(
    !profile.some((item) =>
      ['resources', 'canvasStable', 'workerAligned', 'privacyIntent'].includes(item.id),
    ),
    'existing primary profile facts are not duplicated',
  );
  for (const item of profile)
    assert.ok(item.priority > 0 && item.evidenceKeys.every((key) => data[key]));
});

test('reduced-motion observations describe a preference without promising the current playback setting', () => {
  for (const dark of [false, true]) {
    const observations = { preferences: row('preferences', { dark, reducedMotion: true }) };
    const text = localAnalysis('display', observations).join('\n');
    assert.match(text, /减少动画/);
    assert.doesNotMatch(
      text,
      /本页会减少动画|让文字直接出现|本页已关闭动画/,
      'a browser preference remains true even when the visitor separately turns fast display off',
    );
    if (dark)
      assert.match(
        text,
        /深色模式和减少动画都开着.*咱猜你喜欢/,
        'a combined display preference is only a qualified guess',
      );
  }
});
