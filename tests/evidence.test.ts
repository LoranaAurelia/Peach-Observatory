import { test } from 'node:test';
import assert from 'node:assert/strict';
import { evaluate, ruleRegistry } from '../packages/rules';
import { compose, summarizeForAi } from '../packages/story/composer';
import { content } from '../packages/story/content';
import { redactObservation, checkpointSession } from '../packages/story/privacy';
import { execute } from '../packages/probes/runner';
import { AiStageInput, type Observation, type ObservationMap } from '../packages/contracts';
function observation(
  probeId: string,
  value: unknown,
  options: Partial<Observation> = {},
): Observation {
  return {
    id: `snapshot:${probeId}`,
    probeId,
    value,
    scope: 'client_local',
    status: 'ok',
    source: probeId,
    observedAt: '2026-11-05T00:00:00.000Z',
    durationMs: 1,
    snapshotId: 'snapshot',
    semantics: 'reported',
    sensitivity: 'ordinary',
    ...options,
  };
}
test('empty or unusable observations cannot become a consistency finding', () => {
  const cases: ObservationMap[] = [
    {},
    { platform: observation('platform', undefined, { status: 'unsupported' }) },
  ];
  for (const o of cases) {
    assert.ok(!evaluate(o).some((f) => f.assessment === 'consistent'));
    assert.ok(evaluate(o).some((f) => f.id === 'insufficientEvidence'));
  }
});
test('Worker mismatch requires same snapshot and narrow time window', () => {
  for (const options of [
    { snapshotId: 'different' },
    { observedAt: '2026-11-05T00:01:00.000Z' },
    { observedAt: 'invalid' },
  ]) {
    const o = {
      platform: observation('platform', 'Linux'),
      worker: observation('worker', { platform: 'Windows' }, options),
    };
    assert.ok(!evaluate(o).some((f) => f.id === 'workerMismatch'));
  }
});
test('Worker evidence points only to fields actually compared', () => {
  const o = {
    platform: observation('platform', 'Linux'),
    languages: observation('languages', undefined, { status: 'unsupported' }),
    worker: observation('worker', { platform: 'Windows' }),
  };
  assert.deepEqual(evaluate(o).find((f) => f.id === 'workerMismatch')?.evidenceIds, [
    'snapshot:platform',
    'snapshot:worker',
  ]);
});
test('network timezone relation is weak unusual evidence and never a location verdict', () => {
  const o = {
    timezone: observation('timezone', 'Asia/Shanghai'),
    network: observation(
      'network',
      { ip: '8.8.8.8', family: 4, geo: { status: 'ok', timezone: 'America/New_York' } },
      {
        snapshotId: 'network',
        observedAt: '2026-11-05T00:03:00.000Z',
        scope: 'network_observation',
      },
    ),
  };
  const f = evaluate(o).find((x) => x.id === 'networkTimezone');
  assert.equal(f?.assessment, 'unusual');
  assert.equal(f?.strength, 'weak');
  const equalOffset = {
    ...o,
    network: observation(
      'network',
      { ip: '8.8.8.8', family: 4, geo: { status: 'ok', timezone: 'Asia/Singapore' } },
      { scope: 'network_observation' },
    ),
  };
  assert.ok(!evaluate(equalOffset).some((x) => x.id === 'networkTimezone'));
  assert.ok(
    !evaluate({ ...o, network: { ...o.network, observedAt: '2026-11-05T02:00:00Z' } }).some(
      (x) => x.id === 'networkTimezone',
    ),
  );
});
test('AI privacy narration discloses remote summary flow and failed network does not claim returned data', () => {
  const local = { privacy: observation('privacy', { gpc: true }) };
  const ai = compose('privacy', local, evaluate(local), undefined, { mode: 'ai', seed: 1 });
  assert.match(ai.lines.join(''), /同意范围内的摘要送到本站后端/);
  const failed = compose(
    'network',
    { network: observation('network', undefined, { status: 'timeout' }) },
    [],
  );
  assert.equal(failed.lines[0], content.scenes.network.missing.lead);
  assert.doesNotMatch(failed.lines.join(''), /出口位于|HTTP 出口被标在/);
  assert.ok(!failed.lines.join('').includes('这次换到本站服务器的视角了'));
});
test('factual openings stay stable across session seeds', () => {
  const o = { platform: observation('platform', 'Linux') };
  const first = compose('identity', o, [], undefined, { seed: 42 });
  assert.deepEqual(first.lines, compose('identity', o, [], undefined, { seed: 42 }).lines);
  const starts = new Set(
    Array.from(
      { length: 8 },
      (_, seed) => compose('identity', o, [], undefined, { seed }).lines[0],
    ),
  );
  assert.equal(starts.size, 1);
});
test('network and permission stage inputs contain only purpose-specific safe summaries', () => {
  const o: ObservationMap = {
    timezone: observation('timezone', 'Asia/Shanghai'),
    network: observation('network', {
      ip: '8.8.8.8',
      family: 4,
      headers: { secret: 'cookie' },
      geo: { status: 'ok', country: 'AU', city: 'private', timezone: 'Australia/Brisbane' },
    }),
    camera: observation('camera', { tracks: [{ label: 'personal-device' }] }),
    geolocation: observation('geolocation', { latitude: 40.123456, longitude: 116.654321 }),
  };
  const net = summarizeForAi(o, evaluate(o), 'network', ['network'], 'v1');
  const perm = summarizeForAi(o, evaluate(o), 'permissions', ['permissions_summary'], 'v1');
  AiStageInput.parse(net);
  AiStageInput.parse(perm);
  assert.deepEqual(perm.facts, [
    { id: 'permissionSummary', value: { geolocation: 'ok', camera: 'ok' } },
  ]);
  assert.ok(
    !JSON.stringify([net, perm]).match(/8\.8\.8\.8|40\.123456|personal-device|cookie|private/),
  );
  assert.ok(net.facts.some((x) => x.id === 'networkSummary'));
});
test('checkpoint persistence is allowlisted at probe and nested-field level', () => {
  const unknown = redactObservation(observation('futureSensitiveProbe', { token: 'private' }));
  assert.equal(unknown.value, undefined);
  assert.equal(unknown.reasonCode, 'omitted_on_restore');
  const storage = redactObservation(
    observation('storage', { quota: 100, usage: 20, private: 'private' }),
  );
  assert.deepEqual(storage.value, { quota: 100, usage: 20 });
  const failed = redactObservation(
    observation('camera', undefined, { status: 'not_allowed', reasonCode: 'unknown' }),
  );
  assert.equal(failed.reasonCode, 'unknown');
});
test('abort before scheduled probe execution never invokes the underlying API', async () => {
  const controller = new AbortController();
  let calls = 0;
  const result = execute(
    {
      id: 'late',
      source: 'fixture',
      run: () => {
        calls++;
        return true;
      },
    },
    'snapshot',
    controller.signal,
  );
  controller.abort();
  assert.equal((await result).status, 'cancelled');
  assert.equal(calls, 0);
});
test('every rule has external copy and complete missing branches resolve their slots', () => {
  const variantKeys: Partial<Record<keyof typeof ruleRegistry, string[]>> = {
    locationComparison: [
      'locationComparisonConditional',
      'locationComparisonPossible',
      'locationComparisonOrigin',
      'locationComparisonConflict',
      'locationComparisonUnknown',
    ],
    regionalRoutesDiffer: ['regionalRoutesDiffer', 'regionalDomesticSplit'],
  };
  for (const id of Object.keys(ruleRegistry) as Array<keyof typeof ruleRegistry>) {
    for (const key of variantKeys[id] ?? [id]) {
      const copy = (
        content.findings as Record<string, { title: string; body: string; alternatives: string[] }>
      )[key];
      assert.ok(copy, key);
      assert.ok(copy.title.trim(), key);
      assert.ok(copy.body.trim(), key);
      assert.ok(Array.isArray(copy.alternatives), key);
    }
  }
  for (const scene of Object.keys(content.scenes) as Array<keyof typeof content.scenes>) {
    const block = compose(scene, {}, evaluate({}));
    assert.ok(!block.lines.some((line) => /\{\w+\}|undefined|null/.test(line)), scene);
    assert.ok((content.commands as Record<string, string>)[scene], scene);
  }
});

test('checkpoint session metadata and history do not opt new arbitrary fields into persistence', () => {
  const s = {
    id: 'session',
    observations: {},
    findings: [],
    history: [{ observations: [], findings: [], lines: [], secret: 'private-history' }],
    viewport: { following: true, secret: 'private-viewport' },
    cleanup: [],
    secret: 'private-session',
    aiStages: { local: { operationId: 'op', status: 'prepared', prompt: 'private-prompt' } },
  } as any;
  const result = JSON.stringify(checkpointSession(s));
  assert.ok(!result.includes('private-'));
  assert.ok(result.includes('prepared'));
});
