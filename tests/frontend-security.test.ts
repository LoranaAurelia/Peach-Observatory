import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, writeFile, rm } from 'node:fs/promises';
import { resolve, dirname } from 'node:path';
import { pathToFileURL } from 'node:url';
import { compile } from 'svelte/compiler';
import { render } from 'svelte/server';
import {
  AiStageInput,
  DeliveryProviderSchema,
  PublicRuntimeSchema,
  newId,
  type Observation,
  type ObservationMap,
  type Session,
} from '../packages/contracts';
import { checkpointSession, redactObservation, shareReport } from '../packages/story/privacy';
import { summarizeForAi } from '../packages/story/composer';
import { maskedObservationText } from '../apps/web/src/components/detail-copy';
import { getRuntime, safeRuntime } from '../apps/web/src/api';

const privateMarker = 'PRIVATE_AUDIT_MARKER';
function observation(
  probeId: string,
  value: unknown,
  sensitivity: Observation['sensitivity'] = 'sensitive',
): Observation {
  return {
    id: `audit:${probeId}`,
    probeId,
    value,
    scope: 'client_local',
    status: 'ok',
    source: 'audit fixture',
    observedAt: new Date().toISOString(),
    durationMs: 1,
    snapshotId: 'audit',
    semantics: 'reported',
    sensitivity,
  };
}
function session(observations: ObservationMap): Session {
  return {
    id: newId(),
    epoch: 1,
    createdAt: Date.now(),
    expiresAt: Date.now() + 60000,
    stage: 'review',
    localIndex: 4,
    mode: 'ai',
    history: [
      {
        id: newId(),
        scene: 'summary',
        observations: Object.values(observations),
        findings: [],
        lines: ['Frozen report text'],
        narrationSource: 'template',
        snapshotId: 'audit',
        durationMs: 1,
      },
    ],
    observations,
    findings: [],
    checkpointEnabled: true,
    networkConsent: true,
    aiEverSent: true,
    aiSessionId: newId(),
    aiAdmissionOperationId: newId(),
    aiJob: { id: newId(), stage: 'summary' },
    aiStages: { summary: { operationId: newId(), jobId: newId(), status: 'submitted' } },
    consentReceipts: [],
    cleanup: [],
    closed: true,
    seed: 1,
    viewport: { following: true },
  };
}

test('sensitive probe values cannot enter checkpoints, clipboard or export even if mislabelled ordinary', () => {
  const probes = [
    'ua',
    'uaHints',
    'worker',
    'canvas',
    'audio',
    'fonts',
    'network',
    'geolocation',
    'camera',
    'microphone',
    'futureProbe',
  ];
  const observations = Object.fromEntries(
    probes.map((id) => [id, observation(id, { secret: privateMarker }, 'ordinary')]),
  );
  for (const value of Object.values(observations)) {
    const redacted = redactObservation(value);
    assert.equal(redacted.value, undefined, value.probeId);
    assert.equal(redacted.reasonCode, 'omitted_on_restore');
  }
  const original = session(observations);
  for (const value of [
    checkpointSession(original),
    shareReport(original),
    maskedObservationText(Object.values(observations)),
  ])
    assert.ok(!JSON.stringify(value).includes(privateMarker));
  assert.ok(
    JSON.stringify(original).includes(privateMarker),
    'redaction must not mutate the live report',
  );
});

test('nested future identifiers are stripped from persisted ordinary GPU metadata', () => {
  const value = observation(
    'webgpu',
    {
      info: {
        vendor: 'fixture',
        architecture: 'fixture',
        device: 'fixture',
        description: 'fixture',
        serial: privateMarker,
      },
      features: ['shader-f16'],
      limits: { maxTextureDimension2D: 8192, maxBufferSize: 4096, account: privateMarker },
      token: privateMarker,
    },
    'ordinary',
  );
  const result = redactObservation(value);
  assert.equal(result.reasonCode, undefined);
  assert.ok(!JSON.stringify(result).includes(privateMarker));
  assert.equal((result.value as any).info.vendor, 'fixture');
});

test('shareable exports omit local and remote session handles and all operation identifiers', () => {
  const original = session({ platform: observation('platform', 'Linux', 'ordinary') });
  // Identity can now quote a raw declared model. Its prose must be regenerated
  // from retained evidence, just like the current report summary.
  original.history[0].scene = 'identity';
  const exported = JSON.stringify(shareReport(original));
  for (const secret of [
    original.id,
    original.aiSessionId,
    original.aiAdmissionOperationId,
    original.aiJob!.id,
    original.aiStages!.summary!.jobId,
    original.aiStages!.summary!.operationId,
  ])
    assert.ok(secret && !exported.includes(secret));
  assert.ok(!exported.includes('Frozen report text'));
  assert.ok(exported.includes('Linux'));
});

test('every AI stage excludes device values, precise geography, fingerprints and extra nested input', () => {
  const observations: ObservationMap = {
    platform: observation('platform', 'Linux', 'ordinary'),
    languages: observation('languages', ['zh-CN'], 'ordinary'),
    timezone: observation('timezone', 'Australia/Brisbane', 'ordinary'),
    cpu: observation('cpu', 8, 'ordinary'),
    network: observation('network', {
      family: 4,
      ip: privateMarker,
      headers: { authorization: privateMarker },
      geo: {
        status: 'ok',
        country: 'AU',
        timezone: 'Australia/Brisbane',
        city: privateMarker,
        latitude: 27.123456,
      },
    }),
    camera: observation('camera', { tracks: [{ label: privateMarker, deviceId: privateMarker }] }),
    microphone: observation('microphone', { tracks: [{ label: privateMarker }] }),
    geolocation: observation('geolocation', { latitude: 27.123456, longitude: 153.123456 }),
    canvas: observation('canvas', { first: privateMarker, second: privateMarker }),
    worker: observation('worker', { userAgent: privateMarker }),
  };
  for (const stage of ['local', 'network', 'permissions', 'summary'] as const) {
    const input = summarizeForAi(
      observations,
      [],
      stage,
      stage === 'local' ? ['identity'] : [stage === 'permissions' ? 'permissions_summary' : stage],
      'audit',
    );
    AiStageInput.parse(input);
    const body = JSON.stringify(input);
    assert.ok(!body.includes(privateMarker), stage);
    assert.ok(!body.includes('27.123456') && !body.includes('153.123456'), stage);
    assert.ok(!body.includes('deviceId') && !body.includes('authorization'), stage);
  }
});

test('AI contract rejects prompt-shaped values and unknown top-level or nested fields', () => {
  const valid = summarizeForAi(
    { platform: observation('platform', 'Linux', 'ordinary') },
    [],
    'local',
    ['identity'],
    'audit',
  );
  for (const extra of ['prompt', 'instructions', 'endpoint', 'tools', 'authorization'])
    assert.equal(
      AiStageInput.safeParse({ ...valid, [extra]: privateMarker }).success,
      false,
      extra,
    );
  for (const value of ['<script>alert(1)</script>', 'https://attacker.invalid/', privateMarker])
    assert.equal(
      AiStageInput.safeParse({ ...valid, facts: [{ id: 'platform', value }] }).success,
      false,
    );
  assert.equal(
    AiStageInput.safeParse({
      ...valid,
      facts: [
        {
          id: 'networkSummary',
          value: {
            status: 'ok',
            geoAvailable: false,
            ip: privateMarker,
          },
        },
      ],
    }).success,
    false,
  );
});

test('actual Detail and Result components escape metadata, report values and AI narration as text nodes', async () => {
  const filename = resolve('apps/web/src/components/Detail.svelte');
  const suffix = newId();
  const temp = resolve(dirname(filename), `.security-audit-${suffix}.mjs`);
  const resultTemp = resolve(dirname(filename), `.security-result-${suffix}.mjs`);
  const profileTemp = resolve(dirname(filename), `.security-profile-${suffix}.mjs`);
  const networkTemp = resolve(dirname(filename), `.security-network-${suffix}.mjs`);
  const payload = '<img src=x onerror="globalThis.pwned=true"><script>alert(1)</script>';
  const value = observation('unknown', payload);
  value.source = payload;
  value.snapshotId = payload;
  const block = {
    id: newId(),
    scene: 'summary',
    observations: [value],
    lines: [payload],
    findings: [
      {
        id: 'unknown',
        claimKey: payload,
        evidenceIds: [payload],
        ruleVersion: '1',
        assessment: 'inconclusive',
        strength: 'weak',
      },
    ],
    narrationSource: 'ai',
    snapshotId: 'audit',
    durationMs: 1,
  };
  try {
    const result = compile(await readFile(filename, 'utf8'), { filename, generate: 'server' });
    await writeFile(temp, result.js.code);
    const component = (await import(pathToFileURL(temp).href)).default;
    const resultFilename = resolve(dirname(filename), 'Result.svelte');
    const profileFilename = resolve(dirname(filename), 'ProfilingDemo.svelte');
    await writeFile(
      profileTemp,
      compile(await readFile(profileFilename, 'utf8'), {
        filename: profileFilename,
        generate: 'server',
      }).js.code,
    );
    await writeFile(
      networkTemp,
      compile(await readFile(resolve(dirname(filename), 'NetworkEvidence.svelte'), 'utf8'), {
        filename: resolve(dirname(filename), 'NetworkEvidence.svelte'),
        generate: 'server',
      }).js.code,
    );
    const resultComponent = compile(await readFile(resultFilename, 'utf8'), {
      filename: resultFilename,
      generate: 'server',
    });
    await writeFile(
      resultTemp,
      resultComponent.js.code
        .replace(/(['"])\.\/Detail\.svelte\1/, JSON.stringify(pathToFileURL(temp).href))
        .replace(
          /(['"])\.\/ProfilingDemo\.svelte\1/,
          JSON.stringify(pathToFileURL(profileTemp).href),
        )
        .replace(
          /(['"])\.\/NetworkEvidence\.svelte\1/,
          JSON.stringify(pathToFileURL(networkTemp).href),
        ),
    );
    const Result = (await import(pathToFileURL(resultTemp).href)).default;
    const outputs = [
      render(component, { props: { block, onclose: () => {} } }).body,
      render(Result, {
        props: {
          block,
          presentation: { blockId: 'other', phase: 'ready' },
          selected: false,
          wide: false,
          ondetail: () => {},
          onclose: () => {},
        },
      }).body,
    ];
    for (const output of outputs) {
      assert.ok(!output.includes('<img src=x'));
      assert.ok(!output.includes('<script>alert(1)</script>'));
      assert.ok(output.includes('&lt;img src=x'));
      assert.ok(output.includes('&lt;script>alert(1)&lt;/script>'));
    }
  } finally {
    await Promise.all([
      rm(temp, { force: true }),
      rm(resultTemp, { force: true }),
      rm(profileTemp, { force: true }),
      rm(networkTemp, { force: true }),
    ]);
  }
});

test('legacy runtime has no declared CDN and configured delivery providers retain a safe policy link', () => {
  const { deliveryProvider: _provider, ...legacy } = safeRuntime;
  assert.equal(PublicRuntimeSchema.parse(legacy).deliveryProvider, null);
  const provider = { name: ' Example CDN ', policyUrl: 'https://cdn.example/privacy' };
  assert.deepEqual(
    PublicRuntimeSchema.parse({ ...legacy, deliveryProvider: provider }).deliveryProvider,
    { name: 'Example CDN', policyUrl: provider.policyUrl },
  );
  for (const policyUrl of [
    'not-a-url',
    'http://cdn.example/privacy',
    'javascript:alert(1)',
    'data:text/html,unsafe',
    'https://user:secret@cdn.example/privacy',
  ])
    assert.equal(
      DeliveryProviderSchema.safeParse({ ...provider, policyUrl }).success,
      false,
      policyUrl,
    );
  assert.equal(
    DeliveryProviderSchema.safeParse({ ...provider, token: privateMarker }).success,
    false,
  );
  assert.equal(DeliveryProviderSchema.safeParse({ ...provider, name: '   ' }).success, false);
});

test('runtime loading preserves declared CDN metadata and fails closed on unsafe links', async () => {
  const originalFetch = globalThis.fetch;
  try {
    const provider = { name: 'Example CDN', policyUrl: 'https://cdn.example/privacy' };
    globalThis.fetch = async () =>
      new Response(JSON.stringify({ ...safeRuntime, aiEnabled: true, deliveryProvider: provider }));
    assert.deepEqual((await getRuntime()).deliveryProvider, provider);
    globalThis.fetch = async () =>
      new Response(
        JSON.stringify({
          ...safeRuntime,
          aiEnabled: true,
          deliveryProvider: { ...provider, policyUrl: 'javascript:alert(1)' },
        }),
      );
    assert.deepEqual(await getRuntime(), safeRuntime);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('delivery disclosure renders the declared receiver and metadata boundary with safe escaped links', async () => {
  const filename = resolve('apps/web/src/components/DeliveryNotice.svelte');
  const temp = resolve(dirname(filename), `.security-delivery-${newId()}.mjs`);
  try {
    const result = compile(await readFile(filename, 'utf8'), { filename, generate: 'server' });
    await writeFile(temp, result.js.code);
    const component = (await import(pathToFileURL(temp).href)).default;
    const provider = DeliveryProviderSchema.parse({
      name: '<img src=x onerror=alert(1)>',
      policyUrl: 'https://cdn.example/privacy',
    });
    const output = render(component, { props: { provider } }).body;
    assert.ok(output.includes('&lt;img src=x'));
    assert.ok(!output.includes('<img src=x'));
    assert.ok(output.includes('href="https://cdn.example/privacy"'));
    assert.ok(output.includes('rel="noopener noreferrer"'));
    for (const boundary of [
      '本站 Cookie',
      'HTTPS 解密和转发',
      '转发的 API 请求和响应',
      '完整本地报告不会因此自动上传',
      '本页无法替它们清理',
    ])
      assert.ok(output.includes(boundary), boundary);
    const disabled = render(component, { props: { provider: null } }).body;
    assert.ok(!disabled.includes('cdn.example') && !disabled.includes('本站 CDN'));
  } finally {
    await rm(temp, { force: true });
  }
});
