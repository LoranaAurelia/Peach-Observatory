import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, writeFile, rm } from 'node:fs/promises';
import { resolve, dirname } from 'node:path';
import { pathToFileURL } from 'node:url';
import { compile } from 'svelte/compiler';
import { render } from 'svelte/server';
import { get } from 'svelte/store';
import {
  newId,
  AI_FACTS_VERSION,
  AiStageInput,
  type AiInput,
  type Narration,
  type Observation,
  type Session,
} from '../packages/contracts';
import { compose, summarizeForAi } from '../packages/story/composer';
import { aiPermissionFacts } from '../packages/story/ai-permission-facts';
import { checkpointSession } from '../packages/story/privacy';
import { createProvider, validateNarration } from '../apps/server/src/ai/provider';
import { serverSchema } from '../packages/config/server';
import { SessionController } from '../apps/web/src/session';
import { readPresentation } from './read-presentation';
import { sessionLifetime } from './session-lifetime';
import config from '../config/server.json';

const row = (probeId: string, value: unknown): Observation => ({
  id: newId(),
  probeId,
  value,
  status: 'ok',
  scope: `permission.${probeId}` as Observation['scope'],
  observedAt: new Date().toISOString(),
  snapshotId: newId(),
  durationMs: 1,
  source: 'fixture',
  semantics: 'reported',
  sensitivity: 'sensitive',
});
const answer = (sceneIds: readonly string[]): Narration => ({
  scenes: sceneIds.map((sceneId) => ({
    sceneId,
    intro: '',
    outro: '',
    factRefs: [],
    findingRefs: [],
    analysis: [
      { text: `咱读到的 ${sceneId} 线索，这次可以接着往下猜。`, factRefs: [], findingRefs: [] },
    ],
  })),
});
function environment() {
  const names = ['document', 'navigator', 'isSecureContext'] as const;
  const originals = names.map((name) => Object.getOwnPropertyDescriptor(globalThis, name));
  const fetch = globalThis.fetch;
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    value: Object.assign(new EventTarget(), { hidden: false }),
  });
  Object.defineProperty(globalThis, 'isSecureContext', { configurable: true, value: true });
  return () => {
    globalThis.fetch = fetch;
    names.forEach((name, i) =>
      originals[i]
        ? Object.defineProperty(globalThis, name, originals[i]!)
        : Reflect.deleteProperty(globalThis, name),
    );
  };
}
function session(engine: SessionController): Session {
  return {
    id: newId(),
    epoch: 1,
    ...sessionLifetime(),
    stage: 'permissions',
    localIndex: 4,
    mode: 'ai',
    history: [],
    observations: {},
    findings: [],
    checkpointEnabled: false,
    networkConsent: false,
    aiEverSent: false,
    aiSessionId: newId(),
    aiDisclosureVersion: AI_FACTS_VERSION,
    cleanup: [],
    closed: false,
    seed: 1,
    viewport: { following: true },
    policyVersion: get(engine.store).runtime.policyVersion,
  };
}

test('live validation accepts free paragraphs, empty framing and ordinary line breaks without prose logs', async () => {
  const input = summarizeForAi(
    {
      languages: { ...row('languages', ['zh-CN']), scope: 'client_local', sensitivity: 'ordinary' },
    },
    [],
    'local',
    ['locale'],
    config.policyVersion,
  );
  const expected = answer(['locale']);
  expected.scenes[0].analysis = Array.from({ length: 4 }, (_, i) => ({
    text: `第 ${i + 1} 个观察，咱换个角度说。\n这一行也可以自然换行。`,
    factRefs: [],
    findingRefs: [],
  }));
  const logs: unknown[] = [];
  let calls = 0;
  const provider = createProvider(serverSchema.parse(config), undefined, {
    apiKey: 'fixture',
    log: (v) => logs.push(v),
    request: async () => {
      calls++;
      return Response.json({
        status: 'completed',
        output: [{ content: [{ type: 'output_text', text: JSON.stringify(expected) }] }],
      });
    },
  });
  assert.deepEqual(await provider(input, new AbortController().signal), expected);
  assert.equal(calls, 1);
  assert.deepEqual(logs, []);
  const block = compose(
    'locale',
    {
      languages: { ...row('languages', ['zh-CN']), scope: 'client_local', sensitivity: 'ordinary' },
    },
    [],
    expected,
    { mode: 'ai' },
  );
  assert.equal(block.narrationSource, 'ai');
  assert.equal(block.lines.length, 4);
  assert.ok(block.lines.every((line) => line.trim()));
  const bad = structuredClone(expected);
  bad.scenes[0].factRefs = ['missing'];
  assert.throws(() => validateNarration(bad, input), /AI_INVALID/);
});

test('permission inputs contain useful parameters while excluding exact position, names and arbitrary nested data', () => {
  const o = {
    geolocation: row('geolocation', {
      latitude: 1.301251,
      longitude: 103.798132,
      accuracy: 19192.36,
      secret: 'PRIVATE_COORDINATE',
    }),
    camera: row('camera', {
      tracksStopped: true,
      tracks: [
        {
          kind: 'video',
          label: 'PRIVATE_DEVICE USB camera',
          deviceId: 'PRIVATE_ID',
          settings: {
            width: 1920,
            height: 1080,
            frameRate: 30,
            facingMode: 'user',
            deviceId: 'PRIVATE_ID',
          },
        },
      ],
    }),
    microphone: row('microphone', {
      tracksStopped: true,
      tracks: [
        {
          kind: 'audio',
          label: 'PRIVATE_DEVICE Virtual Audio',
          settings: {
            sampleRate: 48000,
            channelCount: 1,
            echoCancellation: true,
            noiseSuppression: false,
          },
        },
      ],
    }),
  };
  for (const kind of ['geolocation', 'camera', 'microphone'] as const) {
    const input = summarizeForAi(o, [], kind, [kind], config.policyVersion);
    assert.ok(AiStageInput.safeParse(input).success);
    assert.equal(input.observationId, o[kind].id);
    assert.deepEqual(input.facts.find((f) => f.id === 'permissionSummary')?.value, {
      [kind]: 'ok',
    });
    assert.ok(input.facts.some((f) => f.id === `${kind}Evidence`));
    assert.doesNotMatch(
      JSON.stringify(input.facts),
      /PRIVATE_|latitude|longitude|deviceId|label"|1\.301251|103\.798132/,
    );
    const block = compose(kind, o, [], answer([kind]), { mode: 'ai' });
    assert.equal(block.narrationSource, 'ai');
    assert.ok(block.lines.some((line) => line.includes(`咱读到的 ${kind}`)));
    assert.deepEqual(
      aiPermissionFacts({ ...o, [kind]: { ...o[kind], status: 'not_allowed' } }, kind),
      [],
    );
    const failed = compose(
      kind,
      { ...o, [kind]: { ...o[kind], status: 'not_allowed' } },
      [],
      answer([kind]),
      { mode: 'ai' },
    );
    assert.ok(
      failed.lines.every((line) => !line.includes('媒体轨道已停止')),
      'stale success fields cannot create an operation receipt',
    );
  }
  assert.match(JSON.stringify(aiPermissionFacts(o, 'geolocation')), /19192\.36/);
  assert.match(JSON.stringify(aiPermissionFacts(o, 'camera')), /1920/);
  assert.match(JSON.stringify(aiPermissionFacts(o, 'microphone')), /48000/);
});

test('each permission result calls its own AI job after device stop; a repeated experiment uses a fresh observation', async () => {
  const reset = environment();
  const engine = new SessionController();
  const requests: AiInput[] = [];
  let stopped = 0;
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: {
      geolocation: {
        getCurrentPosition(ok: (p: unknown) => void) {
          ok({
            coords: { latitude: 1.3, longitude: 103.8, accuracy: 19000 },
            timestamp: Date.now(),
          });
        },
      },
      mediaDevices: {
        async getUserMedia(c: { video: boolean }) {
          return {
            getTracks: () => [
              {
                kind: c.video ? 'video' : 'audio',
                label: 'USB fixture',
                getSettings: () =>
                  c.video ? { width: 1280, height: 720 } : { sampleRate: 48000, channelCount: 1 },
                stop: () => {
                  stopped++;
                },
              },
            ],
          };
        },
      },
    },
  });
  globalThis.fetch = async (_url, options) => {
    const input = JSON.parse(String(options?.body)) as AiInput;
    if (input.stage === 'camera' || input.stage === 'microphone')
      assert.ok(stopped > 0, 'media stops before waiting for AI');
    requests.push(input);
    return Response.json({
      id: input.operationId,
      stage: input.stage,
      status: 'accepted',
      result: answer(input.sceneIds),
    });
  };
  engine.store.update((v) => ({ ...v, initialized: true, fast: true, session: session(engine) }));
  try {
    for (const kind of ['geolocation', 'camera', 'microphone', 'camera'] as const) {
      await engine.preparePermission(kind);
      await engine.permission(kind);
      const block = get(engine.store).session!.history.at(-1)!;
      assert.equal(block.scene, kind);
      assert.equal(block.narrationSource, 'ai');
      readPresentation(engine.presenter);
      await engine.next(block.id);
    }
    assert.deepEqual(
      requests.map((r) => r.stage),
      ['geolocation', 'camera', 'microphone', 'camera'],
    );
    assert.notEqual(requests[1].observationId, requests[3].observationId);
    assert.notEqual(requests[1].operationId, requests[3].operationId);
    assert.equal(stopped, 3);
    const saved = checkpointSession(get(engine.store).session!);
    assert.equal(saved.aiStages?.camera?.observationId, requests[3].observationId);
    assert.ok(
      saved.aiNarration?.scenes.every(
        (s) => !['camera', 'microphone', 'geolocation'].includes(s.sceneId),
      ),
    );
    assert.doesNotMatch(
      JSON.stringify(saved.history),
      /咱读到的 camera|咱读到的 microphone|咱读到的 geolocation/,
    );
  } finally {
    engine.destroy();
    reset();
  }
});

test('summary requests report, portrait and feed together and stores their readings in the report', async () => {
  const reset = environment();
  const engine = new SessionController();
  const s = session(engine);
  s.stage = 'summary';
  engine.store.update((v) => ({ ...v, initialized: true, fast: true, session: s }));
  let calls = 0;
  globalThis.fetch = async (_url, options) => {
    calls++;
    const input = JSON.parse(String(options?.body)) as AiInput;
    assert.deepEqual(input.sceneIds, ['summary', 'profile', 'recommendations']);
    assert.ok(input.facts.some((f) => f.id === 'profileHints'));
    return Response.json({
      id: input.operationId,
      status: 'accepted',
      result: answer(input.sceneIds),
    });
  };
  try {
    await (engine as any).completeSummary();
    const current = get(engine.store).session!;
    assert.equal(calls, 1);
    assert.deepEqual(
      current.history[0].profileNarration?.scenes.map((s) => s.sceneId),
      ['profile', 'recommendations'],
    );
    const saved = checkpointSession(current);
    assert.equal(saved.history[0].profileNarration, undefined);
    assert.ok(
      saved.aiNarration?.scenes.every((s) => !['profile', 'recommendations'].includes(s.sceneId)),
    );
  } finally {
    engine.destroy();
    reset();
  }
});

test('actual profile component shows separate AI readings and falls back when signal controls change', async () => {
  const filename = resolve('apps/web/src/components/ProfilingDemo.svelte');
  const source = await readFile(filename, 'utf8');
  for (const [step, enabled] of [
    [0, true],
    [1, true],
    [0, false],
  ] as const) {
    const temp = resolve(dirname(filename), `.profile-ai-${newId()}.mjs`);
    const modified = source
      .replace('let open = $state(false)', 'let open = $state(true)')
      .replace('let step = $state<0 | 1>(0)', `let step = $state<0 | 1>(${step})`)
      .replace('let network = $state(true)', `let network = $state(${enabled})`);
    try {
      await writeFile(temp, compile(modified, { filename, generate: 'server' }).js.code);
      const Component = (await import(pathToFileURL(temp).href)).default;
      const html = render(Component, {
        props: {
          id: 'fixture',
          observations: {},
          narration: answer(['profile', 'recommendations']),
        },
      }).body;
      if (enabled) {
        assert.ok(html.includes(`咱读到的 ${step ? 'recommendations' : 'profile'}`));
        assert.ok(!html.includes(`咱读到的 ${step ? 'profile' : 'recommendations'}`));
        assert.match(html, /profile-local-evidence[^>]*>/);
        assert.doesNotMatch(html, /<details[^>]*class="profile-local-evidence[^>]*\bopen/);
      } else {
        assert.doesNotMatch(html, /咱读到的/);
        assert.match(html, /线索已调整/);
      }
    } finally {
      await rm(temp, { force: true });
    }
  }
});

test('single-paragraph AI survives ordinary history recovery; remote permission/profile prose stays redacted', async () => {
  const { restoreHistoryCopy } = await import('../apps/web/src/recovery/history-copy');
  const { content } = await import('../packages/story/content');
  const { RULE_VERSION } = await import('../packages/rules');
  const reset = environment();
  const engine = new SessionController();
  try {
    const s = session(engine);
    const language = {
      ...row('languages', ['zh-CN']),
      scope: 'client_local' as const,
      sensitivity: 'ordinary' as const,
    };
    s.observations = { languages: language };
    s.history = [compose('locale', s.observations, [], answer(['locale']), { mode: 'ai' })];
    s.contentVersion = content.boot.version;
    s.ruleVersion = RULE_VERSION;
    assert.equal(s.history[0].lines.length, 1);
    const restored = restoreHistoryCopy(s);
    assert.equal(restored.updated, false);
    assert.equal(restored.history[0].narrationSource, 'ai');
    s.observations.camera = { ...row('camera', undefined), reasonCode: 'omitted_on_restore' };
    engine.store.update((v) => ({ ...v, initialized: true, session: s }));
    (engine as any).mergeNarration(
      answer(['camera', 'profile', 'recommendations', 'summary', 'locale']),
      true,
    );
    assert.deepEqual(
      get(engine.store).session?.aiNarration?.scenes.map((scene) => scene.sceneId),
      ['locale'],
    );
  } finally {
    engine.destroy();
    reset();
  }
});
