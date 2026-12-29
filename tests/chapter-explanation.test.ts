import test from 'node:test';
import assert from 'node:assert/strict';
import type { HistoryBlock, Observation } from '../packages/contracts';
import {
  chapterExplanation,
  additionalExplanation,
  explanationCopy,
} from '../apps/web/src/player/chapter-explanation';
import { replyLabel } from '../apps/web/src/player/reply-label';
import { content } from '../packages/story/content';

function row(probeId: string, value: unknown): Observation {
  return {
    id: `row-${probeId}`,
    probeId,
    value,
    status: 'ok',
    scope: 'client_local',
    observedAt: '2026-11-08T12:00:00Z',
    snapshotId: 'same-sample',
    durationMs: 1,
    source: 'fixture',
    semantics: 'reported',
    sensitivity: 'ordinary',
  };
}
function block(scene: string, observations: Observation[]): HistoryBlock {
  return {
    id: scene,
    scene,
    observations,
    findings: [],
    lines: [],
    narrationSource: 'template',
    snapshotId: 'same-sample',
    durationMs: 1,
  };
}

test('end-of-stage questions name their own subject; progression never asks for an explanation', () => {
  for (const scene of Object.keys(content.scenes)) {
    for (let seed = 0; seed < 32; seed++) {
      for (const phase of ['reading', 'more', 'permissionRead'] as const)
        assert.doesNotMatch(
          replyLabel(scene, phase, seed % 5, seed, 'same'),
          /怎么看|怎么连|依据|是什么/,
        );
      assert.doesNotMatch(
        replyLabel(scene, 'explain', 0, seed, 'same'),
        /这些判断有什么依据|这些是什么/,
      );
    }
    assert.doesNotMatch(content.scenes[scene as keyof typeof content.scenes].reply, /[？?]$/);
  }
  for (let seed = 0; seed < 32; seed++) {
    assert.match(replyLabel('locale', 'explain', 0, seed, 'same'), /语言|地区偏好/);
    assert.match(replyLabel('summary', 'explain', 0, seed, 'same'), /报告|汇总/);
  }
});

test('follow-up explains current collection methods without repeating values, uses or conclusions', () => {
  const target = block('locale', [
    row('languages', ['zh-CN', 'en-AU']),
    row('timezone', 'Australia/Brisbane'),
  ]);
  const result = chapterExplanation(target);
  assert.deepEqual(
    result.sections.map((x) => x.id),
    ['languages', 'timezone'],
  );
  assert.match(result.sections[0].text, /顺序/);
  assert.doesNotMatch(JSON.stringify(result), /zh-CN|en-AU|Australia\/Brisbane|中文使用|广告/);
  assert.ok(!('joined' in result) && !('evidence' in result) && !('intro' in result));
});

test('only the current stage owns the expanded explanation, even with mixed observation input', () => {
  const target = block('locale', [
    row('languages', ['en-AU']),
    row('timezone', 'Australia/Brisbane'),
    row('cpu', 16),
    row('ua', 'Linux'),
    row('geolocation', { latitude: 1.3, longitude: 103.8, accuracy: 19000 }),
  ]);
  const result = chapterExplanation(target);
  assert.deepEqual(
    result.sections.map((x) => x.id),
    ['languages', 'timezone'],
  );
  assert.doesNotMatch(JSON.stringify(result), /处理器|定位|Linux/);
  // Stale findings from another chapter cannot create another explanation.
  target.findings = [
    {
      id: 'likelyTablet',
      claimKey: 'likelyTablet',
      evidenceIds: ['row-ua'],
      ruleVersion: 'old',
      assessment: 'consistent',
      strength: 'moderate',
    },
  ];
  assert.deepEqual(chapterExplanation(target), result);
});

test('reports explain aggregation only instead of replaying earlier chapters', () => {
  for (const scene of ['summary', 'permissions_summary']) {
    const target = block(scene, [
      row('languages', ['zh-CN']),
      row('cpu', 16),
      row('camera', {
        tracks: [
          { kind: 'video', label: 'Private device', settings: { width: 1280, height: 720 } },
        ],
        tracksStopped: true,
      }),
    ]);
    const result = chapterExplanation(target);
    assert.equal(result.sections.length, 2);
    assert.ok(result.sections.every((x) => x.id.startsWith('method-')));
    assert.doesNotMatch(JSON.stringify(result), /Private device|zh-CN|1280|逻辑处理器/);
  }
});

test('unavailable, omitted and empty results do not fabricate a supplemental explanation', () => {
  for (const status of ['not_allowed', 'cancelled', 'error', 'unsupported'] as const) {
    const result = chapterExplanation(
      block('geolocation', [
        { ...row('geolocation', { latitude: 1.3, longitude: 103.8, accuracy: 19000 }), status },
      ]),
    );
    assert.deepEqual(result.sections, []);
    assert.equal(result.empty, explanationCopy.unavailable);
    assert.doesNotMatch(JSON.stringify(result), /19000|103\.8/);
  }
  assert.equal(chapterExplanation(block('camera', [])).empty, explanationCopy.empty);
  const restored = block('camera', [
    {
      ...row('camera', { secret: 'missing' }),
      status: 'skipped',
      reasonCode: 'omitted_on_restore',
    },
  ]);
  assert.equal(chapterExplanation(restored).empty, explanationCopy.restored);
});

test('sentences already in the same-stage narration are omitted for both template and AI', () => {
  for (const source of ['template', 'ai'] as const) {
    const target = block('locale', [
      row('languages', ['en-AU']),
      row('timezone', 'Australia/Brisbane'),
    ]);
    target.narrationSource = source;
    target.lines = [`嗯。${explanationCopy.how.languages}`, explanationCopy.how.timezone];
    const before = structuredClone(target);
    const result = chapterExplanation(target);
    assert.deepEqual(result.sections, []);
    assert.equal(result.empty, explanationCopy.covered);
    assert.deepEqual(target, before, 'display dedup never rejects or changes accepted narration');
  }
});

test('dedup tolerates spacing and punctuation while retaining genuinely additional sentences', () => {
  assert.equal(
    additionalExplanation(
      '这串语言代码由浏览器直接给出，偏好的先后顺序也一起带过来了。还有新的读取方法。',
      ['这串语言代码由浏览器直接给出, 偏好的先后顺序也一起带过来了!'],
    ),
    '还有新的读取方法。',
  );
  const target = block('locale', [row('languages', ['en-AU']), row('languages', ['en-AU'])]);
  assert.equal(chapterExplanation(target).sections.length, 1);
});

test('opening a follow-up never probes, sends an AI request or mutates the block', () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = () => {
    throw new Error('No network in follow-up');
  };
  try {
    const target = block('privacy', [
      row('connection', { effectiveType: '3g', rtt: 450, downlink: 1.55 }),
    ]);
    const before = structuredClone(target);
    const result = chapterExplanation(target);
    assert.match(result.sections[0].text, /不是.*测速/);
    assert.deepEqual(target, before);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
