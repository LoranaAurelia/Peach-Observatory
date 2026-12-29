import { test } from 'node:test';
import assert from 'node:assert/strict';
import { preview, statusLabel, observedTime } from '../apps/web/src/format';
import type { Observation } from '../packages/contracts';
import { content } from '../packages/story/content';
import messages from '../content/locales/zh-CN/ui/format.json';

function observation(
  probeId: string,
  value: unknown,
  fields: Partial<Observation> = {},
): Observation {
  return {
    id: `test:${probeId}`,
    probeId,
    value,
    status: 'ok',
    scope: 'client_local',
    source: 'readability fixture',
    observedAt: '2026-11-05T00:00:00Z',
    snapshotId: 'test',
    durationMs: 0,
    semantics: 'reported',
    sensitivity: 'ordinary',
    ...fields,
  };
}

test('result previews give a readable fallback for absent or malformed values instead of success or JSON', () => {
  const ids = [
    'ua',
    'platform',
    'timezone',
    'uaHints',
    'worker',
    'screen',
    'viewport',
    'input',
    'preferences',
    'languages',
    'cpu',
    'memory',
    'webgl',
    'webgpu',
    'canvas',
    'audio',
    'fonts',
    'storage',
    'network',
    'geolocation',
    'camera',
    'microphone',
    'capabilities',
    'formats',
    'media',
    'privacy',
    'permissions',
    'connection',
  ];
  for (const id of ids)
    for (const value of [undefined, null, {}, [], NaN, Infinity, '', '   ']) {
      assert.equal(
        preview(observation(id, value)),
        messages.unavailable,
        `${id}: ${String(value)}`,
      );
    }
});

test('partial data never invents a pointer, preference, device stop or complete permission result', () => {
  assert.match(preview(observation('input', { touchPoints: 0 })), /指针类型未提供/);
  assert.match(preview(observation('preferences', { dark: false })), /动态偏好未提供/);
  assert.doesNotMatch(
    preview(observation('preferences', { dark: false })),
    /浅色偏好/,
    'a false dark query does not establish an affirmative light preference',
  );
  assert.match(preview(observation('permissions', { camera: 'prompt' })), /其余状态未提供/);
  const media = preview(observation('camera', { tracks: [{ kind: 'video' }] }));
  assert.equal(media, messages.unavailable);
  assert.ok(!media.includes('已停止'));
  assert.equal(preview(observation('camera', { tracks: [] })), messages.unavailable);
  assert.equal(preview(observation('viewport', { width: NaN, height: 844 })), messages.unavailable);
  assert.equal(preview(observation('storage', { quota: Infinity })), messages.unavailable);
  assert.equal(preview(observation('languages', ['', {}, '   '])), messages.unavailable);
});

test('successful and partial previews remain meaningful for valid false, zero and mixed values', () => {
  const samples: Array<[string, unknown, RegExp]> = [
    ['viewport', { width: 390, height: 844 }, /390 × 844/],
    ['input', { touchPoints: 0, fine: false, coarse: false }, /0 个触控点 · 无主要指针/],
    ['preferences', { dark: false, reducedMotion: false }, /未请求深色配色 · 常规动态效果/],
    ['storage', { quota: 0 }, /0.0 GiB/],
    ['languages', ['zh-CN', 'en-AU'], /zh-CN \/ en-AU/],
    ['privacy', { cookieEnabled: false, gpc: false }, /Cookie 不可用 · 未启用 GPC/],
    ['network', { family: 4, ip: '198.51.100.23' }, /IPv4 · 198.51.\*.\*/],
    ['camera', { tracks: [{ kind: 'video' }], tracksStopped: true }, /1 条媒体轨道 · 已停止/],
    [
      'connection',
      { effectiveType: '4g', rtt: 0, downlink: 0 },
      /估计性能等级 4g · 估计往返时延 0 ms/,
    ],
  ];
  for (const [id, value, expected] of samples)
    for (const status of ['ok', 'partial'] as const) {
      const rendered = preview(observation(id, value, { status }));
      assert.match(rendered, expected);
      assert.doesNotMatch(rendered, /undefined|NaN|Infinity|\[object Object\]|\{\w+\}/);
    }
});

test('restored, failed and cancelled observations do not expose a stale success value', () => {
  const value = { width: 390, height: 844 };
  assert.equal(
    preview(observation('viewport', value, { reasonCode: 'omitted_on_restore' })),
    content.task.omitted,
  );
  for (const status of [
    'error',
    'cancelled',
    'timeout',
    'unsupported',
    'unavailable',
    'skipped',
    'not_allowed',
  ] as const) {
    assert.equal(preview(observation('viewport', value, { status })), content.task[status]);
  }
  assert.equal(
    statusLabel(observation('viewport', value, { status: 'unexpected' as any })),
    content.task.unknown,
  );
});

test('string-only fields never render object coercions or placeholder tokens as values', () => {
  for (const value of [{}, 'undefined', 'null', 'NaN', '[object Object]', '{platform}']) {
    assert.equal(preview(observation('worker', { platform: value })), messages.unavailable);
    assert.equal(preview(observation('webgl', { renderer: value })), messages.unavailable);
    assert.equal(
      preview(observation('webgl', { renderer: value, vendor: 'Fixture vendor' })),
      messages.detailsAvailable,
    );
    assert.equal(preview(observation('ua', value)), messages.unavailable);
  }
});

test('historical missing timestamps have a human-readable fallback', () => {
  for (const value of ['', 'invalid', 'undefined'])
    assert.equal(observedTime(value), messages.unknownTime);
  assert.notEqual(observedTime('2026-11-05T00:00:00Z'), messages.unknownTime);
});
