import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compose, isReadableNarration, summarizeForAi } from '../packages/story/composer';
import { content, interpolate, type SceneId } from '../packages/story/content';
import { hasUsableValue } from '../packages/story/observations';
import {
  Status,
  PERMISSIONS,
  type Narration,
  type Observation,
  type ObservationMap,
} from '../packages/contracts';

const values: Record<string, unknown> = {
  ua: 'Fixture Browser',
  platform: 'Linux',
  uaHints: { platform: 'Linux' },
  worker: { platform: 'Linux' },
  capabilities: { secureContext: false },
  screen: { width: 1920, height: 1080 },
  viewport: { width: 390, height: 844 },
  input: { touchPoints: 0 },
  preferences: { dark: false, reducedMotion: false },
  languages: ['zh-CN'],
  timezone: 'Asia/Shanghai',
  formats: { calendar: 'gregory' },
  cpu: 8,
  memory: 8,
  webgl: { renderer: 'Fixture GPU' },
  webgpu: { limits: { maxTextureDimension2D: 8192 } },
  media: { av1: '' },
  canvas: { first: 'abc123', second: 'abc123' },
  audio: { sampleRate: 44100 },
  fonts: { baseline: 0 },
  storage: { quota: 0, usage: 0 },
  privacy: { cookieEnabled: false, gpc: false },
  permissions: { camera: 'denied' },
  connection: { saveData: false },
  network: { family: 4, geo: { status: 'unavailable' } },
  geolocation: { latitude: 0, longitude: 0, accuracy: 10 },
  camera: { tracks: [{ kind: 'video', settings: { width: 640 } }], tracksStopped: true },
  microphone: { tracks: [{ kind: 'audio', settings: { sampleRate: 48000 } }], tracksStopped: true },
};
const scenes = Object.keys(content.scenes) as SceneId[];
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
    source: 'narrative fixture',
    observedAt: '2026-11-05T00:00:00.000Z',
    snapshotId: 'snapshot',
    durationMs: 1,
    semantics: 'reported',
    sensitivity: 'ordinary',
    ...fields,
  };
}
function observations(
  fields: Partial<Observation> = {},
  override?: { value: unknown },
): ObservationMap {
  return Object.fromEntries(
    Object.entries(values).map(([key, value]) => [
      key,
      observation(key, override ? override.value : value, fields),
    ]),
  );
}
function narration(
  sceneId: SceneId,
  intro: unknown = '咱把这一页的线索记下了。',
  outro: unknown = '接下来，由你决定继续还是停在这里。',
): Narration {
  return { scenes: [{ sceneId, intro, outro, factRefs: [], findingRefs: [] }] } as Narration;
}
function assertReadable(lines: string[], context: string) {
  assert.ok(lines.length >= 1, context);
  for (const line of lines) {
    assert.equal(typeof line, 'string', context);
    assert.ok(line.trim().length > 0, context);
    assert.doesNotMatch(
      line,
      /\{[^{}]*\}|undefined|\bnull\b|NaN|Infinity|\[object Object\]|[\u0000-\u001f]/,
      context,
    );
    assert.doesNotMatch(
      line,
      /不可用 CSS 像素|未提供图形渲染器信息。CPU|首选语言是 未提供|时区设置为 未提供/,
      context,
    );
  }
}

test('all scenes have readable copy across every observation status, absent values, restore and AI fallback', () => {
  const matrices: Array<[string, ObservationMap]> = [['unattempted', {}]];
  for (const status of Status.options) {
    matrices.push([`${status}/value`, observations({ status })]);
    matrices.push([`${status}/no-value`, observations({ status }, { value: undefined })]);
  }
  for (const status of ['ok', 'partial'] as const) {
    matrices.push([
      `${status}/restored`,
      observations({ status, reasonCode: 'omitted_on_restore' }, { value: undefined }),
    ]);
    for (const value of [null, {}, [], '', '   ', NaN, Infinity, { width: NaN, height: Infinity }])
      matrices.push([`${status}/malformed:${String(value)}`, observations({ status }, { value })]);
  }
  let cases = 0;
  for (const scene of scenes)
    for (const [name, map] of matrices) {
      for (const ai of [undefined, narration(scene), narration(scene, ' ', '')]) {
        for (const mode of ['standard', 'ai'] as const) {
          const block = compose(scene, map, [], ai, {
            mode,
            aiEverSent: mode === 'ai',
            seed: cases++,
          });
          assertReadable(block.lines, `${scene}/${name}/${mode}/${ai ? 'ai' : 'template'}`);
          assert.ok(Number.isFinite(block.durationMs));
        }
      }
    }
  assert.equal(cases, 2442);
});

test('an isolated usable observation selects a readable partial chapter without inventing other values', () => {
  for (const chapter of content.chapters)
    for (const key of chapter.keys) {
      const map = observations({ status: 'unsupported' }, { value: undefined });
      map[key] = observation(key, values[key], { status: 'partial' });
      const scene = chapter.id as SceneId;
      const block = compose(scene, map, []);
      assertReadable(block.lines, `${scene}/only:${key}`);
      const copy = content.scenes[scene] as { missing?: { lead: string } };
      assert.notEqual(block.lines[0], copy.missing?.lead, key);
    }
  const partials: Array<[SceneId, ObservationMap, string[]]> = [
    [
      'identity',
      { capabilities: observation('capabilities', { secureContext: false }) },
      [content.variants.platformUnknown],
    ],
    [
      'display',
      { preferences: observation('preferences', { dark: false }) },
      [content.variants.viewportUnknown, content.variants.inputUnknown],
    ],
    [
      'locale',
      { formats: observation('formats', { calendar: 'gregory' }) },
      [content.variants.timezoneUnknown],
    ],
    ['hardware', { cpu: observation('cpu', 8) }, ['报了 8 个逻辑处理器']],
  ];
  for (const [scene, map, expected] of partials) {
    const text = compose(scene, map, []).lines.join('\n');
    for (const line of expected) assert.ok(text.includes(line), `${scene}: ${line}`);
  }
});

test('successful status alone cannot select a success branch after values are omitted or malformed', () => {
  for (const scene of [...content.chapters.map((chapter) => chapter.id), 'network'] as SceneId[]) {
    const copy = content.scenes[scene] as { missing?: { lead: string } };
    for (const status of ['ok', 'partial'] as const) {
      for (const fields of [{ status }, { status, reasonCode: 'omitted_on_restore' }]) {
        for (const value of [undefined, null, {}, []]) {
          const block = compose(scene, observations(fields, { value }), [], narration(scene));
          assert.equal(block.lines[0], copy.missing!.lead, `${scene}/${status}`);
          assert.equal(block.narrationSource, 'template');
        }
      }
    }
  }
});

test('malformed interpolated browser values use complete unknown sentences', () => {
  const map = observations();
  map.platform.value = { os: 'Linux' };
  map.viewport.value = { width: NaN, height: 844 };
  map.input.value = { coarse: true, touchPoints: 'unknown' };
  map.languages.value = [{ language: 'zh-CN' }];
  map.timezone.value = '{timezone}';
  map.webgl.value = { renderer: { name: 'GPU' }, vendor: 'Fixture' };
  const expected: Array<[SceneId, string]> = [
    ['identity', content.variants.platformUnknown],
    ['display', content.variants.viewportUnknown],
    ['display', content.variants.inputPartial],
    ['locale', content.variants.timezoneUnknown],
    ['hardware', '8 个逻辑处理器'],
  ];
  for (const [scene, line] of expected) {
    const block = compose(scene, map, []);
    assertReadable(block.lines, scene);
    assert.ok(block.lines.join('\n').includes(line));
  }
  for (const value of ['undefined', 'NaN', '[object Object]', '{platform}', '\nLinux', '   ']) {
    map.platform.value = value;
    const block = compose('identity', map, []);
    assert.ok(block.lines.includes(content.variants.platformUnknown), value);
    assertReadable(block.lines, value);
  }
  for (const touchPoints of [-1, 0.5, NaN, Infinity, '0', {}, undefined]) {
    map.input.value = { coarse: true, touchPoints };
    const block = compose('display', map, []);
    assert.ok(block.lines.join('\n').includes(content.variants.inputPartial), String(touchPoints));
    assertReadable(block.lines, String(touchPoints));
  }
});

test('permission copy distinguishes current results, omitted history and unexecuted experiments', () => {
  for (const kind of PERMISSIONS) {
    for (const status of ['ok', 'partial'] as const) {
      const invalid = compose(kind, { [kind]: observation(kind, {}, { status }) }, []);
      assert.ok(invalid.lines.includes(content.variants.permissionNoValue));
      assert.ok(!invalid.lines.includes(content.variants.permissionComplete));
      assert.ok(!invalid.lines.includes(content.variants.permissionPartial));
      const restored = compose(
        kind,
        { [kind]: observation(kind, undefined, { status, reasonCode: 'omitted_on_restore' }) },
        [],
        narration(kind),
      );
      assert.ok(restored.lines.includes(content.variants.permissionRestoredComplete));
      assert.ok(!restored.lines.includes(content.variants.permissionComplete));
      assert.equal(restored.narrationSource, 'template');
      assert.doesNotMatch(restored.lines.join(''), /轨道已经停止/);
    }
  }
  for (const kind of ['camera', 'microphone'] as const) {
    const map = {
      [kind]: observation(kind, { ...(values[kind] as object), tracksStopped: false }),
    };
    const block = compose(kind, map, []);
    assert.ok(block.lines.includes(content.variants.permissionNoValue));
    assert.doesNotMatch(block.lines.join(''), /轨道已经停止/);
  }
  const map = {
    geolocation: observation('geolocation', values.geolocation),
    camera: observation('camera', undefined, { status: 'skipped' }),
    microphone: observation('microphone', undefined, { reasonCode: 'omitted_on_restore' }),
  };
  const block = compose('permissions_summary', map, []);
  const review = block.lines.join('');
  assert.match(review, /(?:记录里有 2 项实验试过|试过的 2 项实验|记录里的 2 项实验)/);
  assert.match(review, /目前有 1 项保留了可用读数/);
  assert.match(review, /另有 1 项没有尝试记录/);
  assert.match(review, /敏感原值没存下来/);
  assert.doesNotMatch(review, /弹窗前失败/);
});

test('summary counts actual readable values while preserving zero and false observations', () => {
  const map = {
    platform: observation('platform', {}),
    viewport: observation('viewport', { width: NaN, height: 844 }),
    preferences: observation('preferences', { dark: false, reducedMotion: false }),
    timezone: observation('timezone', 'Asia/Shanghai', { status: 'error' }),
    camera: observation('camera', undefined, { reasonCode: 'omitted_on_restore' }),
    storage: observation('storage', { usage: 0 }),
    futureProbe: observation('futureProbe', { notYetSupported: true }),
  };
  const block = compose('summary', map, []);
  assert.ok(
    block.lines.includes(interpolate(content.scenes.summary.lines[0], { count: 7, available: 2 })),
  );
  assert.ok(block.lines.includes(interpolate(content.variants.summaryUnknown, { missing: 5 })));
  const all = compose('summary', observations(), []);
  assert.ok(
    all.lines.includes(interpolate(content.scenes.summary.lines[0], { count: 28, available: 28 })),
  );
  assert.equal(all.lines.filter((line) => line.includes('28 项')).length, 1);
  assert.ok(!all.lines.includes(interpolate(content.variants.summaryUnknown, { missing: 0 })));
  const skipped = compose(
    'summary',
    { network: observation('network', undefined, { status: 'skipped' }) },
    [],
  );
  assert.ok(skipped.lines.includes(content.variants.summaryNetworkSkipped));
});

test('malformed AI narration falls back atomically without blank lines or an incorrect AI source label', () => {
  const map = observations();
  for (const scene of scenes) {
    const template = compose(scene, map, []);
    for (const value of [
      undefined,
      null,
      {},
      ['hello'],
      '咱\u0000看到了线索。',
      '咱\u202e看到了线索。',
    ]) {
      for (const field of ['intro', 'outro'] as const) {
        const ai = narration(scene);
        (ai.scenes[0] as unknown as Record<string, unknown>)[field] = value;
        const block = compose(scene, map, [], ai);
        assert.deepEqual(block.lines, template.lines, `${scene}/${String(value)}`);
        assert.equal(block.narrationSource, 'template');
      }
    }
    const valid = compose(scene, map, [], narration(scene));
    assert.equal(
      valid.narrationSource,
      'template',
      'legacy framing alone is not substantive AI analysis',
    );
    assert.equal(valid.lines[0], '咱把这一页的线索记下了。');
    assertReadable(valid.lines, scene);
  }
  for (const intro of [
    '浏览器的自我介绍，还需要其他线索核对。',
    '你刚才说“我想跳过”，咱会尊重这个选择。',
  ]) {
    const block = compose('identity', map, [], narration('identity', intro));
    assert.equal(block.narrationSource, 'template');
    assert.equal(block.narrationFallback, 'legacy');
    assert.equal(block.lines[0], intro);
  }
});

test('AI fact summaries do not turn malformed browser values into available facts', () => {
  const input = summarizeForAi(
    {
      platform: observation('platform', {}),
      languages: observation('languages', []),
      cpu: observation('cpu', NaN),
      timezone: observation('timezone', 'bad-timezone'),
      memory: observation('memory', 8, { reasonCode: 'omitted_on_restore' }),
    },
    [],
    'local',
    ['identity'],
    'narrative-test',
  );
  assert.deepEqual(input.facts, []);
});

test('shared availability rejects empty dimensions and unknown privacy states while retaining real partial results', () => {
  const missing: Array<[string, unknown]> = [
    ['screen', { width: 0, height: 1080 }],
    ['screen', { width: 1920, height: 0 }],
    ['viewport', { width: 0, height: 844 }],
    ['viewport', { width: 390, height: -1 }],
    ['privacy', { dnt: 'unspecified' }],
    ['privacy', { dnt: 'unknown', gpc: null }],
    [
      'permissions',
      { camera: 'unsupported', microphone: 'unsupported', geolocation: 'unsupported' },
    ],
    ['permissions', { camera: 'unknown' }],
    ['webgpu', { features: [] }],
    ['webgpu', { features: [''] }],
    ['webgpu', { features: ['undefined'] }],
    ['webgpu', { features: ['timestamp-query', null] }],
    ['webgpu', { features: [{ name: 'timestamp-query' }] }],
  ];
  for (const [key, value] of missing) {
    assert.equal(hasUsableValue(observation(key, value)), false, `${key}/${JSON.stringify(value)}`);
    const block = compose('summary', { [key]: observation(key, value) }, []);
    assert.match(block.lines.join('\n'), /记下了 1 项观察，当前能看到读数的有 0 项/);
    assert.equal(block.lines[0], content.scenes.summary.missing.lead);
    assert.doesNotMatch(block.lines.join('\n'), /所以，咱猜你/);
  }
  const partial: Array<[string, unknown]> = [
    ['screen', { width: 1920, height: 1080 }],
    ['viewport', { width: 390, height: 844 }],
    ...['1', '0', 'yes', 'no'].map((dnt): [string, unknown] => ['privacy', { dnt }]),
    ['privacy', { dnt: 'unspecified', gpc: false }],
    ['preferences', { forcedColors: false }],
    ['permissions', { camera: 'prompt', microphone: 'unsupported' }],
    ['webgpu', { features: ['timestamp-query', 'shader-f16'] }],
    ['webgl', { vendor: 'Fixture' }],
    ['storage', { usage: 0 }],
    ['worker', { languages: ['zh-CN'] }],
    ['connection', { saveData: false }],
  ];
  for (const [key, value] of partial) {
    assert.equal(hasUsableValue(observation(key, value, { status: 'partial' })), true, key);
    assert.equal(
      hasUsableValue(observation(key, value, { reasonCode: 'omitted_on_restore' })),
      false,
      key,
    );
    assert.equal(hasUsableValue(observation(key, value, { status: 'error' })), false, key);
    const block = compose('summary', { [key]: observation(key, value) }, []);
    assert.ok(
      block.lines.includes(
        interpolate(content.scenes.summary.lines[0], { count: 1, available: 1 }),
      ),
    );
    assert.ok(!block.lines.includes(interpolate(content.variants.summaryUnknown, { missing: 0 })));
  }
  assert.equal(hasUsableValue(undefined), false);
});

test('exported narration validation can reject malformed restored history without throwing', () => {
  for (const value of [
    undefined,
    null,
    {},
    [],
    0,
    '',
    '   ',
    'UNKNOWN',
    '……',
    '让我整理这些线索。',
    '本次结果是 undefined。',
    '咱\u200b会保留未知。',
  ])
    assert.equal(isReadableNarration(value), false);
  for (const value of [
    '咱会保留未知。',
    '浏览器的自我介绍，还需要核对。',
    '你说“我想跳过”，咱就停在这里。',
  ])
    assert.equal(isReadableNarration(value), true);
});
