import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compose } from '../packages/story/composer';
import { content } from '../packages/story/content';
import { evaluate } from '../packages/rules';
import { PERMISSIONS, type Observation, type ObservationMap } from '../packages/contracts';
import { formatQuotaWindow } from '../apps/web/src/format';

function observation(
  probeId: string,
  value: unknown,
  fields: Partial<Observation> = {},
): Observation {
  return {
    id: `snapshot:${probeId}`,
    probeId,
    scope: 'client_local',
    status: 'ok',
    value,
    source: 'content fixture',
    observedAt: '2026-11-05T00:00:00.000Z',
    snapshotId: 'snapshot',
    durationMs: 0,
    semantics: 'reported',
    sensitivity: 'ordinary',
    ...fields,
  };
}

test('partial display observations never claim unavailable preferences were read', () => {
  for (const status of ['unsupported', 'error', 'cancelled'] as const) {
    const observations = {
      viewport: observation('viewport', { width: 390, height: 844 }),
      input: observation('input', { touchPoints: 0 }),
      preferences: observation('preferences', undefined, { status }),
    };
    const lines = compose('display', observations, []).lines.join('\n');
    assert.match(lines, /390 × 844/);
    assert.doesNotMatch(lines, /请求了深色|更习惯深色|请求减少动态效果/);
    assert.ok(!lines.includes(content.variants.preferencesObserved));
    assert.ok(!lines.includes('我还看得到'));
  }
  const availableBlock = compose(
    'display',
    {
      preferences: observation('preferences', { dark: false, reducedMotion: false }),
    },
    [],
  );
  const available = availableBlock.lines.join('\n');
  assert.deepEqual(
    availableBlock.observations.find((item) => item.probeId === 'preferences')?.value,
    { dark: false, reducedMotion: false },
  );
  assert.doesNotMatch(available, /请求了深色|更习惯深色/);
  assert.ok(!available.includes(content.variants.preferencesUnknown));
  assert.ok(!available.includes(content.variants.preferencesDark));
});

test('unavailable privacy APIs do not hide an established finding from other chapters', () => {
  const observations: ObservationMap = {
    platform: observation('platform', 'Win32'),
    worker: observation('worker', { platform: 'Linux' }),
    privacy: observation('privacy', undefined, { status: 'unsupported' }),
    permissions: observation('permissions', undefined, { status: 'unsupported' }),
    connection: observation('connection', undefined, { status: 'unsupported' }),
  };
  const findings = evaluate(observations);
  assert.ok(findings.some((f) => f.id === 'workerMismatch'));
  const block = compose('privacy', observations, findings);
  assert.ok(block.lines.includes(content.findings.workerMismatch.body));
  assert.ok(block.lines.includes(content.scenes.privacy.missing.lead));
});

test('falling back to ordinary narration cannot erase disclosure of previous AI transmission', () => {
  for (const observations of [
    {},
    { privacy: observation('privacy', { gpc: true }) },
  ] as ObservationMap[]) {
    const block = compose('privacy', observations, evaluate(observations), undefined, {
      mode: 'standard',
      aiEverSent: true,
    });
    const text = block.lines.join('\n');
    assert.ok(text.includes(content.variants.priorAiBoundary));
    assert.ok(!text.includes(content.variants.localBoundary));
  }
});

test('ordinary-only and active AI narration retain their distinct data-flow disclosures', () => {
  const observations = { privacy: observation('privacy', { gpc: false }) };
  const ordinary = compose('privacy', observations, [], undefined, {
    mode: 'standard',
    aiEverSent: false,
  });
  const activeAi = compose('privacy', observations, [], undefined, {
    mode: 'ai',
    aiEverSent: true,
  });
  assert.ok(ordinary.lines.join('\n').includes(content.variants.localBoundary));
  assert.ok(activeAi.lines.join('\n').includes(content.variants.aiBoundary));
  assert.ok(!ordinary.lines.join('\n').includes(content.variants.priorAiBoundary));
});

test('insecure permission failures explain HTTPS without implying a native prompt or acquired media', () => {
  for (const kind of PERMISSIONS) {
    const failed = observation(kind, undefined, {
      scope: `permission.${kind}`,
      status: 'not_allowed',
      reasonCode: 'insecure_context',
    });
    const block = compose(kind, { [kind]: failed }, []);
    const text = block.lines.join('\n');
    assert.match(text, /HTTPS 或 localhost/);
    assert.match(text, /这次没有请求设备或位置/);
    assert.doesNotMatch(text, /(?:媒体轨道|视频输入|音频输入).*已(?:经)?停止/);
    assert.ok(!text.includes('原生权限弹框'));
    assert.equal(block.narrationSource, 'template');
  }
});

test('permission failure copy distinguishes lack of support, permission policy, missing device and timeout', () => {
  const cases: Array<{ status: Observation['status']; reasonCode: string; expected: string }> = [
    { status: 'unsupported', reasonCode: 'unsupported', expected: '没提供这项接口' },
    { status: 'not_allowed', reasonCode: 'unknown', expected: '不一定是你刚才点了拒绝' },
    { status: 'error', reasonCode: 'NotFoundError', expected: '没找到符合这次请求的设备' },
    {
      status: 'error',
      reasonCode: 'NotReadableError',
      expected: '可能被其他程序占着，也可能是系统限制',
    },
    { status: 'timeout', reasonCode: 'permission_timeout', expected: '等到时限了' },
    { status: 'cancelled', reasonCode: 'unavailable', expected: '本页已经停止等待' },
  ];
  for (const fields of cases) {
    const block = compose('camera', { camera: observation('camera', undefined, fields) }, []);
    const text = block.lines.join('\n');
    assert.ok(text.includes(fields.expected), fields.reasonCode);
    assert.doesNotMatch(text, /(?:媒体轨道|视频输入|音频输入).*已(?:经)?停止/);
    assert.equal(
      text.includes(content.permissions.cancel),
      ['timeout', 'cancelled'].includes(fields.status),
    );
  }
});

test('restored permission results acknowledge omitted values without pretending the experiment failed or reran', () => {
  for (const kind of PERMISSIONS) {
    const block = compose(
      kind,
      {
        [kind]: observation(kind, undefined, {
          status: 'ok',
          reasonCode: 'omitted_on_restore',
          scope: `permission.${kind}`,
        }),
      },
      [],
    );
    const text = block.lines.join('\n');
    assert.ok(text.includes(content.permissionResults.restored));
    assert.ok(text.includes(content.variants.permissionRestoredComplete));
    assert.equal((text.match(/记录还在/g) ?? []).length, 1);
    assert.ok(!text.includes(content.permissionResults.unavailableLead));
    assert.doesNotMatch(text, /(?:媒体轨道|视频输入|音频输入).*已(?:经)?停止/);
  }
});

test('permission partial results and unattempted experiments remain different narrative branches', () => {
  const partial = compose(
    'microphone',
    {
      microphone: observation(
        'microphone',
        {
          tracks: [{ kind: 'audio', settings: { sampleRate: 48000 } }],
          tracksStopped: true,
        },
        { status: 'partial' },
      ),
    },
    [],
  );
  assert.ok(partial.lines.includes(content.variants.permissionPartial));
  assert.ok(!partial.lines.includes(content.permissionResults.unavailableLead));
  for (const kind of PERMISSIONS) {
    const missing = compose(kind, {}, []).lines.join('\n');
    assert.ok(missing.includes(content.permissionResults.unattempted));
    assert.ok(!missing.includes('已经停止'));
    assert.ok(!/\{\w+\}|undefined/.test(missing));
  }
});

test('local cleanup uncertainty copy never promises immediate physical deletion', () => {
  assert.match(content.cleanup.localUnconfirmed, /可以重试/);
  assert.match(content.cleanup.localUnconfirmed, /网页关闭期间无法保证准点删除/);
  assert.ok(content.cleanup.localUnconfirmed !== content.cleanup.unconfirmed);
});

test('quota consent displays the exact configured window without rounding seconds to minutes', () => {
  assert.equal(formatQuotaWindow(60), '1 分钟');
  assert.equal(formatQuotaWindow(3600), '60 分钟');
  assert.equal(formatQuotaWindow(86400), '1440 分钟');
  assert.equal(formatQuotaWindow(61), '61 秒');
  assert.equal(formatQuotaWindow(89), '89 秒');
  assert.equal(formatQuotaWindow(90), '90 秒');
});
