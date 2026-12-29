import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Observation, ObservationMap } from '../packages/contracts';
import { profileAnalysis } from '../packages/story/profile-analysis';
import { localProfileInsights } from '../packages/story/local-analysis';
import { advertisingProfile } from '../packages/story/advertising-profile';

const row = (probeId: string, value: unknown): Observation => ({
  id: `voice:${probeId}`,
  probeId,
  value,
  status: 'ok',
  scope: 'client_local',
  source: probeId,
  observedAt: '2026-11-06T06:00:00Z',
  durationMs: 0,
  snapshotId: 'voice',
  semantics: 'reported',
  sensitivity: 'ordinary',
});

test('unclassified identity with a known renderer contributes one graphics paragraph', () => {
  for (const renderer of ['NVIDIA GeForce RTX 5080', 'Google SwiftShader']) {
    const data = {
      ua: row('ua', 'UnclassifiedBrowser/1.0'),
      webgl: row('webgl', { renderer }),
    };
    const lines = profileAnalysis(data);
    const marker = renderer.includes('NVIDIA') ? 'NVIDIA' : '软件渲染器';
    assert.equal(lines.filter((line) => line.includes(marker)).length, 1);
    assert.equal(lines.join('').split(marker).length - 1, 1);
    assert.doesNotMatch(lines.join(''), /你在用.*电脑|你在用.*手机/);
  }
});

test('a rich summary preserves identity conflicts while keeping routine measurements in their chapters', () => {
  const data: ObservationMap = Object.fromEntries(
    Object.entries({
      ua: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/140.0',
      platform: 'Win32',
      worker: { platform: 'Linux', languages: ['zh-CN'] },
      input: { touchPoints: 0, coarse: false, fine: true, hover: true },
      viewport: { width: 1440, height: 900 },
      screen: { width: 1920, height: 1080, dpr: 2, orientation: 'landscape-primary' },
      webgl: { renderer: 'NVIDIA GeForce RTX 5080' },
      cpu: 24,
      memory: 8,
      languages: ['zh-CN'],
      timezone: 'Asia/Shanghai',
      preferences: { dark: true, reducedMotion: false, p3: true, hdr: true },
      canvas: { first: 'a'.repeat(64), second: 'a'.repeat(64) },
      privacy: { gpc: true },
    }).map(([key, value]) => [key, row(key, value)]),
  );
  const lines = profileAnalysis(data);
  assert.match(lines.join(''), /页面说是 Windows.*Worker 却说是 Linux/);
  assert.doesNotMatch(lines.join(''), /在用.*Windows 电脑/);
  assert.doesNotMatch(
    lines.join(''),
    /画布两次/,
    'stable drawing should not crowd the final portrait',
  );
  assert.match(lines.join(''), /浏览器开着 GPC/);
  assert.doesNotMatch(lines.join(''), /DNT/, 'do not invent a signal absent from the sample');
  for (const insight of localProfileInsights(data))
    assert.ok(!lines.includes(insight.text), insight.id);
  assert.ok(
    lines.every((line) => line.length < 400),
    JSON.stringify(lines.map((line) => line.length)),
  );
});

test('the marketing demo distinguishes its local selection from future click-based recommendation', () => {
  const profile = advertisingProfile({
    languages: row('languages', ['zh-CN']),
    timezone: row('timezone', 'Asia/Shanghai'),
  });
  assert.match(profile.summary, /贴了 1 个标签.*猜测来排/);
  assert.doesNotMatch(profile.summary, /收集了.*点击|已经.*追踪/);
  assert.doesNotMatch(profile.summary, /(?:本页|这里|咱)已经[^。]*收集[^。]*点击|根据你的点击记录/);
});
