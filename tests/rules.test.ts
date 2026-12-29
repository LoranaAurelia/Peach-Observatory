import { test } from 'node:test';
import assert from 'node:assert/strict';
import { evaluate } from '../packages/rules';
import { compose, summarizeForAi } from '../packages/story/composer';
import { content, interpolate } from '../packages/story/content';
import { checkpointSession } from '../packages/story/privacy';
import { publicSchema } from '../packages/config/public';
import config from '../config/public.json';
import { securitySchema, serverSchema } from '../packages/config/server';
import server from '../config/server.json';
import security from '../config/security.json';
import type { ObservationMap, Observation, Session } from '../packages/contracts';
export const observation = (
  probeId: string,
  value: unknown,
  status: Observation['status'] = 'ok',
): Observation => ({
  id: 'snapshot:' + probeId,
  probeId,
  value,
  status,
  source: probeId,
  scope: 'client_local',
  observedAt: new Date().toISOString(),
  durationMs: 1,
  snapshotId: 'snapshot',
  semantics: 'reported',
  sensitivity: 'ordinary',
});
test('missing/blocked observations never manufacture mismatch', () => {
  for (const status of ['unsupported', 'unavailable', 'not_allowed', 'timeout', 'error'] as const) {
    const out = evaluate({
      platform: observation('platform', 'Linux', status),
      worker: observation('worker', { platform: 'Windows' }, status),
    });
    assert.ok(!out.some((f) => f.assessment === 'mismatch'));
  }
});
test('desktop UA plus mobile GPU and touch is unusual, never proof of spoofing', () => {
  const o = {
    ua: observation('ua', 'Mozilla X11 Linux'),
    webgl: observation('webgl', { renderer: 'Qualcomm Adreno' }),
    input: observation('input', { touchPoints: 5 }),
  };
  const f = evaluate(o).find((f) => f.id === 'desktopMobile');
  assert.equal(f?.assessment, 'unusual');
  assert.equal(f?.evidenceIds.length, 3);
});
test('touch laptops are not mismatches', () => {
  const o = {
    ua: observation('ua', 'Windows NT'),
    webgl: observation('webgl', { renderer: 'Intel Iris' }),
    input: observation('input', { touchPoints: 10 }),
  };
  assert.ok(!evaluate(o).some((f) => f.assessment === 'unusual' || f.assessment === 'mismatch'));
});
test('Worker compares only the same valid semantic fields', () => {
  const f = evaluate({
    platform: observation('platform', 'Linux'),
    worker: observation('worker', { platform: 'Windows' }),
  });
  assert.equal(f.find((x) => x.id === 'workerMismatch')?.assessment, 'mismatch');
});
test('effectiveType 4g generates an explanation rather than cellular contradiction', () => {
  const f = evaluate({ connection: observation('connection', { effectiveType: '4g' }) });
  assert.equal(f.find((x) => x.id === 'networkClass')?.assessment, 'inconclusive');
});
test('canvas differences remain unusual; stable reads do not prove anonymity', () => {
  for (const same of [true, false]) {
    const f = evaluate({ canvas: observation('canvas', { first: 'a', second: same ? 'a' : 'b' }) });
    assert.equal(f[0].id, same ? 'canvasStable' : 'canvasVaries');
    assert.notEqual(f[0].assessment, 'mismatch');
  }
});
test('all missing data and normal scenes have complete copy with no unresolved interpolation', () => {
  for (const scene of Object.keys(content.scenes)) {
    const b = compose(scene as any, {}, evaluate({}));
    if (['geolocation', 'camera', 'microphone'].includes(scene))
      assert.deepEqual(b.lines, [content.permissionResults.unattempted]);
    else assert.ok(b.lines.length >= 2);
    assert.ok(b.lines.every((line) => line.trim().length > 0));
    assert.ok(!b.lines.some((x) => /undefined|\{\w+\}/.test(x)));
    assert.ok((content.commands as any)[scene]);
  }
});
test('camera refusal never claims a camera was opened', () => {
  const b = compose('camera', { camera: observation('camera', undefined, 'not_allowed') }, []);
  assert.ok(!b.lines.join('').includes('已经停止'));
});
test('content references and placeholder keys are defined', () => {
  for (const chapter of content.chapters) {
    assert.ok((content.scenes as any)[chapter.id]);
    for (const key of chapter.keys) assert.ok((content.details as any)[key]);
  }
  const keys = new Set(
    Object.values(content.scenes).flatMap((s) =>
      s.lines.flatMap((t) => [...t.matchAll(/\{(\w+)\}/g)].map((m) => m[1])),
    ),
  );
  for (const key of keys)
    assert.ok(
      [
        'identityLine',
        'displayInsight',
        'localeInsight',
        'hardwareInsight',
        'hardwareCapacityLine',
        'networkInsight',
        'networkLocationLine',
        'networkBoundaryLine',
        'platformLine',
        'viewportLine',
        'inputLine',
        'preferencesLine',
        'languageLine',
        'timezoneLine',
        'gpuLine',
        'findingLine',
        'permissionLine',
        'count',
        'available',
        'dataBoundary',
        'networkMissing',
        'networkFindingLine',
        'permissionsSummary',
      ].includes(key),
    );
});
test('AI whitelist excludes raw IP, coordinate, hashes, media and UA', () => {
  const o: ObservationMap = {};
  for (const id of [
    'ua',
    'network',
    'geolocation',
    'camera',
    'microphone',
    'canvas',
    'audio',
    'fonts',
  ])
    o[id] = observation(id, { secret: '198.51.100.77' });
  const input = summarizeForAi(o, [], 'local', ['identity'], 'v1');
  assert.equal(input.facts.length, 0);
  assert.ok(!JSON.stringify(input).includes('198.51.100.77'));
});
test('checkpoints redact both evidence store and historical raw copies', () => {
  const raw = observation('geolocation', { latitude: 13.12345, longitude: 15.54321 });
  const s = {
    observations: { geolocation: raw },
    history: [{ observations: [raw] }],
  } as unknown as Session;
  const result = checkpointSession(s);
  assert.ok(!JSON.stringify(result).includes('13.12345'));
  assert.equal(result.history[0].observations[0].reasonCode, 'omitted_on_restore');
});
test('config enforces absolute 24h ceiling and mandatory AI verification', () => {
  assert.throws(() => publicSchema.parse({ ...config, checkpointMaxAgeSeconds: 86401 }));
  assert.throws(() => serverSchema.parse({ ...server, sessionMaxAgeSeconds: 86401 }));
  assert.throws(() => securitySchema.parse({ ...security, requiredForAi: false }));
  assert.throws(() => securitySchema.parse({ ...security, typo: 1 }));
});
