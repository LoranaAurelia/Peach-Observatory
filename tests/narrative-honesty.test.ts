import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compose, summarizeForAi } from '../packages/story/composer';
import { hasUsableValue } from '../packages/story/observations';
import { evaluate } from '../packages/rules';
import { content, interpolate, type SceneId } from '../packages/story/content';
import { permissionProbe } from '../packages/probes/permissions';
import type { Narration, Observation, ObservationMap } from '../packages/contracts';

function row(probeId: string, value: unknown, fields: Partial<Observation> = {}): Observation {
  return {
    id: `sample:${probeId}`,
    probeId,
    value,
    status: 'ok',
    scope: 'client_local',
    source: 'honesty fixture',
    observedAt: '2026-11-05T00:00:00Z',
    snapshotId: 'sample',
    durationMs: 1,
    sensitivity: 'ordinary',
    semantics: 'reported',
    ...fields,
  };
}
const comparisonIds = new Set([
  'canvasStable',
  'canvasVaries',
  'workerMismatch',
  'desktopMobile',
  'networkTimezone',
  'noConflict',
]);
function assertNotCompared(map: ObservationMap) {
  const findings = evaluate(map);
  assert.ok(findings.some((finding) => finding.id === 'insufficientEvidence'));
  assert.ok(!findings.some((finding) => comparisonIds.has(finding.id)), JSON.stringify(findings));
  return findings;
}
function networkFact(value: unknown) {
  const input = summarizeForAi(
    { network: row('network', value) },
    [],
    'network',
    ['network'],
    'honesty',
  );
  return input.facts.find((fact) => fact.id === 'networkSummary')?.value;
}

test('placeholder Canvas strings cannot become a stable fingerprint or an all-clear conclusion', () => {
  for (const value of [
    { first: 'undefined', second: 'undefined' },
    { first: 'a', second: '{second}' },
    { first: 'a', second: '' },
    { first: 'a' },
  ]) {
    const map = { canvas: row('canvas', value) };
    const findings = assertNotCompared(map);
    const lines = compose('privacy', map, findings).lines;
    assert.ok(lines.includes(content.findings.insufficientEvidence.body));
    assert.ok(!lines.includes(content.findings.noConflict.body));
  }
  const invalidTime = {
    canvas: row('canvas', { first: 'a', second: 'a' }, { observedAt: 'not-a-time' }),
  };
  assertNotCompared(invalidTime);
});

test('a valid sibling field does not legitimize an invalid Worker comparison field', () => {
  const cases: ObservationMap[] = [
    {
      platform: row('platform', 'Linux'),
      worker: row('worker', { platform: 'undefined', languages: ['zh-CN'] }),
    },
    {
      platform: row('platform', 'Linux'),
      worker: row('worker', { platform: '{platform}', hardwareConcurrency: 8 }),
    },
    {
      languages: row('languages', ['zh-CN']),
      worker: row('worker', { platform: 'Linux', languages: [{}] }),
    },
    {
      languages: row('languages', ['zh-CN']),
      worker: row('worker', { platform: 'Linux', languages: ['not a language'] }),
    },
    {
      languages: row('languages', ['zh-CN']),
      worker: row('worker', { platform: 'Linux', languages: [] }),
    },
  ];
  for (const map of cases) {
    assert.equal(hasUsableValue(map.worker), true, 'the real sibling field remains usable');
    assertNotCompared(map);
  }
  const valid = {
    languages: row('languages', ['zh-CN']),
    worker: row('worker', { platform: 'undefined', languages: ['en-US'] }),
  };
  const mismatch = evaluate(valid).find((finding) => finding.id === 'workerMismatch');
  assert.deepEqual(mismatch?.evidenceIds, ['sample:languages', 'sample:worker']);
});

test('invalid renderer or touch counts cannot create an effective desktop/mobile comparison', () => {
  const base = {
    ua: row('ua', 'Mozilla X11'),
    webgl: row('webgl', { renderer: 'Adreno', vendor: 'Fixture' }),
    input: row('input', { touchPoints: 1, coarse: true }),
  };
  for (const renderer of ['undefined', '', '{renderer}'])
    assertNotCompared({ ...base, webgl: row('webgl', { renderer, vendor: 'Fixture' }) });
  for (const touchPoints of [-1, 0.5, '1', undefined])
    assertNotCompared({ ...base, input: row('input', { touchPoints, coarse: true }) });
});

test('invalid memory is missing evidence while the recognized DNT yes value is a privacy signal', () => {
  for (const memory of [-8, 0, NaN, Infinity, '8']) {
    const map = { memory: row('memory', memory) };
    const findings = evaluate(map);
    assert.equal(hasUsableValue(map.memory), false);
    assert.ok(!findings.some((finding) => finding.id === 'memoryRounded'));
    assert.ok(findings.some((finding) => finding.id === 'limited'));
  }
  assert.ok(
    evaluate({ privacy: row('privacy', { dnt: 'yes' }) }).some(
      (finding) => finding.id === 'privacySignal',
    ),
  );
  assert.ok(
    !evaluate({ privacy: row('privacy', { dnt: 'unspecified', cookieEnabled: true }) }).some(
      (finding) => finding.id === 'privacySignal',
    ),
  );
});

test('a successful ASN-only database match does not tell AI that geography is available', () => {
  const fact = networkFact({
    ip: '8.8.8.8',
    family: 4,
    geo: { status: 'ok', source: 'local MMDB', asn: 64500, organization: 'Fixture network' },
  });
  assert.deepEqual(fact, { status: 'ok', family: 4, geoAvailable: false });
  assert.deepEqual(networkFact({ ip: '8.8.8.8', family: 4, geo: { status: 'ok' } }), {
    status: 'ok',
    family: 4,
    geoAvailable: false,
  });
});

test('AI geography ignores failed and malformed fields without discarding a valid sibling field', () => {
  assert.deepEqual(
    networkFact({
      ip: '8.8.8.8',
      family: 4,
      geo: { status: 'unavailable', country: 'US', timezone: 'America/New_York' },
    }),
    { status: 'ok', family: 4, geoAvailable: false },
  );
  assert.deepEqual(
    networkFact({
      ip: '2606:4700:4700::1111',
      family: 6,
      geo: { status: 'ok', country: 'invalid-country', timezone: 'Asia/Shanghai' },
    }),
    {
      status: 'ok',
      family: 6,
      geoAvailable: true,
      geoSource: 'local MMDB',
      timezone: 'Asia/Shanghai',
    },
  );
  assert.deepEqual(
    networkFact({
      ip: '8.8.8.8',
      family: 4,
      geo: { status: 'ok', country: 'AU', timezone: 'not-a-timezone' },
    }),
    { status: 'ok', family: 4, geoAvailable: true, geoSource: 'local MMDB', country: 'AU' },
  );
  const local = row('timezone', 'Asia/Shanghai');
  for (const geo of [
    { status: 'unavailable', timezone: 'America/New_York' },
    { status: 'ok', timezone: 'not-a-timezone' },
  ])
    assertNotCompared({
      timezone: local,
      network: row('network', { ip: '8.8.8.8', family: 4, geo }),
    });
});

test('a known pointer with an unknown touch count remains partly known in the narrative', () => {
  const map = { input: row('input', { coarse: true, hover: false }, { status: 'partial' }) };
  const lines = compose('display', map, []).lines.join('\n');
  assert.ok(lines.includes(content.variants.inputPartial));
  assert.ok(!lines.includes(content.variants.inputUnknown));
  assert.match(lines, /触点上限.*没有可用读数/);
  assert.match(lines, /已有的指针信息/);
});

test('viewport copy calls the recorded dimensions a sample instead of the current window size', () => {
  const map = { viewport: row('viewport', { width: 390, height: 844 }) };
  const line = compose('display', map, []).lines.find((text) => text.includes('390 × 844'))!;
  assert.match(line, /这次测到的网页窗口是/);
  assert.doesNotMatch(line, /当前页面的视口是/);
});

test('an insecure-context attempt is not described as a browser permission grant or a device read', () => {
  const map = {
    camera: row('camera', undefined, {
      status: 'not_allowed',
      reasonCode: 'insecure_context',
      scope: 'permission.camera',
    }),
  };
  const experiment = compose('camera', map, []);
  const summary = compose('permissions_summary', map, []).lines.join('\n');
  assert.match(experiment.lines.join('\n'), /这次没有请求设备或位置/);
  assert.ok(
    summary.includes(
      interpolate(content.variants.permissionsNoneReadable, {
        attempted: 1,
        completed: 0,
        unattempted: 2,
      }),
    ),
  );
  assert.match(summary, /请求可能在系统弹窗前就失败，不能算作读到了设备/);
  assert.doesNotMatch(summary, /已授权|已经打开/);
  assert.doesNotMatch(content.scenes.camera.title, /标签.*可见/);
});

test('successful media tracks with empty settings do not invent sample-rate or channel readings', async () => {
  const navigatorDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const secureDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'isSecureContext');
  let stopped = 0;
  Object.defineProperty(globalThis, 'isSecureContext', { configurable: true, value: true });
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: {
      mediaDevices: {
        getUserMedia: async () => ({
          getTracks: () => [
            {
              kind: 'audio',
              label: '',
              getSettings: () => ({}),
              stop: () => {
                stopped++;
              },
            },
          ],
        }),
      },
    },
  });
  try {
    const result = await permissionProbe('microphone', new AbortController().signal);
    assert.equal(result.status, 'ok');
    assert.equal(stopped, 1);
    const text = compose('microphone', { microphone: result }, []).lines.join('\n');
    assert.match(text, /没提供声道数/);
    assert.match(text, /采样率这次没报出来/);
    assert.doesNotMatch(
      text,
      /采样率、声道等是浏览器为本次轨道报告的设置|\d+\s*Hz|单声道|两个声道|立体声/,
    );
  } finally {
    if (navigatorDescriptor) Object.defineProperty(globalThis, 'navigator', navigatorDescriptor);
    else Reflect.deleteProperty(globalThis, 'navigator');
    if (secureDescriptor) Object.defineProperty(globalThis, 'isSecureContext', secureDescriptor);
    else Reflect.deleteProperty(globalThis, 'isSecureContext');
  }
});

test('legacy AI framing retains fixed facts and disclosures while labeling the body as template', () => {
  const map = {
    viewport: row('viewport', { width: 390, height: 844 }),
    privacy: row('privacy', { gpc: true }),
  };
  for (const scene of ['display', 'privacy', 'summary', 'permissions_summary'] as SceneId[]) {
    const narration: Narration = {
      scenes: [
        {
          sceneId: scene,
          intro: '咱把这一页留给你慢慢看。',
          outro: '你可以按自己的节奏继续。',
          factRefs: [],
          findingRefs: [],
        },
      ],
    };
    const plain = compose(scene, map, evaluate(map), undefined, { mode: 'ai' });
    const ai = compose(scene, map, evaluate(map), narration, { mode: 'ai' });
    assert.equal(ai.narrationSource, 'template');
    assert.equal(ai.narrationFallback, 'legacy');
    for (const factualLine of plain.lines.slice(1))
      assert.ok(ai.lines.includes(factualLine), `${scene}: ${factualLine}`);
  }
});

test('a record stored under the wrong probe key cannot masquerade as dimensions, permissions or AI evidence', () => {
  const map = {
    viewport: row('input', { touchPoints: 1 }),
    preferences: row('preferences', { dark: false }),
    camera: row('platform', 'Linux'),
    network: row('connection', { effectiveType: '4g' }),
  };
  const lines = compose('display', map, []).lines.join('\n');
  assert.ok(lines.includes(content.variants.viewportUnknown));
  assert.doesNotMatch(lines, /undefined|CSS 像素/);
  const permissions = compose('permissions_summary', map, []).lines;
  assert.ok(permissions.includes(content.variants.summaryNoPermissions));
  const facts = summarizeForAi(map, [], 'summary', ['summary'], 'honesty').facts;
  assert.ok(!facts.some((fact) => fact.id === 'networkSummary' || fact.id === 'permissionSummary'));
  assertNotCompared({
    platform: row('ua', 'Linux'),
    worker: row('worker', { platform: 'Windows' }),
  });
});
