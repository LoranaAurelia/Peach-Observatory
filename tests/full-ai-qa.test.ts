// These fixtures exercise advisory quality diagnostics, not live response acceptance.
import { sessionLifetime } from './session-lifetime';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createServer, type ServerResponse } from 'node:http';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { solveChallenge } from 'altcha-lib';
import { deriveKey } from 'altcha-lib/algorithms/pbkdf2';
import { buildServer } from '../apps/server/src/app';
import { createProvider } from '../apps/server/src/ai/provider';
import { auditNarration as validateNarration } from './helpers/ai-quality';
import { serverSchema, securitySchema, type ServerConfig } from '../packages/config/server';
import { compose, isReadableNarration } from '../packages/story/composer';
import { isSafeAiNarration } from '../packages/story/narration';
import { content } from '../packages/story/content';
import { RULE_VERSION } from '../packages/rules';
import { restoreHistoryCopy } from '../apps/web/src/recovery/history-copy';
import type { AiInput, Narration, ObservationMap, Session } from '../packages/contracts';
import serverRaw from '../config/server.json';
import securityRaw from '../config/security.json';

const scenes: Record<AiInput['stage'], AiInput['sceneIds']> = {
  local: ['identity', 'display', 'locale', 'hardware', 'privacy'],
  network: ['network'],
  geolocation: ['geolocation'],
  camera: ['camera'],
  microphone: ['microphone'],
  permissions: ['geolocation', 'camera', 'microphone', 'permissions_summary'],
  summary: ['summary'],
};
const answer = (
  input: Pick<AiInput, 'sceneIds'>,
  intro = '咱把这一页的线索先收好。',
): Narration => ({
  scenes: input.sceneIds.map((sceneId) => ({
    sceneId,
    intro,
    outro: '接下来，由你决定继续还是停在这里。',
    factRefs: [],
    findingRefs: [],
  })),
});
const wireAnswer = (value: Narration): Narration => ({
  ...value,
  scenes: value.scenes.map((scene) => ({ ...scene, analysis: scene.analysis ?? [] })),
});
function respond(response: ServerResponse, value: Narration) {
  response.setHeader('content-type', 'application/json');
  response.end(
    JSON.stringify({
      status: 'completed',
      output: [
        {
          type: 'message',
          content: [
            {
              type: 'output_text',
              text: JSON.stringify(wireAnswer(value)),
            },
          ],
        },
      ],
    }),
  );
}

// Official proof calculation plus actual loopback HTTP model transport. The
// application keeps its production endpoint validation; only its injected
// adapter receives the isolated fixture URL. No live model or browser CAPTCHA.
async function fixture(
  model = (input: AiInput, response: ServerResponse) => respond(response, answer(input)),
  overrides: Partial<ServerConfig> = {},
) {
  const payloads: any[] = [];
  const upstream = createServer(async (request, response) => {
    let body = '';
    for await (const chunk of request) body += chunk.toString();
    const payload = JSON.parse(body);
    payloads.push(payload);
    model(JSON.parse(payload.input[0].content[0].text), response);
  });
  upstream.listen(0, '127.0.0.1');
  await once(upstream, 'listening');
  const address = upstream.address();
  assert.ok(address && typeof address !== 'string');
  const server = serverSchema.parse({
    ...serverRaw,
    aiEnabled: true,
    model: 'full-ai-qa-fixture',
    inputPricePerMillion: 0.1,
    outputPricePerMillion: 0.5,
    dailyBudgetUsd: 1,
    ...overrides,
  });
  const provider = createProvider({
    ...server,
    endpoint: `http://127.0.0.1:${address.port}/v1/responses`,
  });
  const box = await buildServer({
    server,
    provider,
    database: ':memory:',
    development: true,
    security: securitySchema.parse({
      ...securityRaw,
      verificationCost: 1000,
      maxRequestsPerMinute: 120,
    }),
    secret: 'full-ai-qa-isolated-secret-123456789012345',
  });
  const jar = new Map<string, string>();
  async function request(
    path: string,
    body?: unknown,
    method: 'GET' | 'POST' | 'DELETE' = body === undefined ? 'GET' : 'POST',
  ) {
    const response = await box.app.inject({
      url: path,
      method,
      headers: {
        origin: 'http://localhost',
        host: 'localhost',
        'content-type': 'application/json',
        cookie: [...jar].map(([key, value]) => `${key}=${value}`).join(';'),
      },
      payload: body === undefined ? undefined : JSON.stringify(body),
    });
    for (const cookie of response.cookies) jar.set(cookie.name, cookie.value);
    return response;
  }
  async function admit() {
    const challenge = await request('/api/verification/challenge', { action: 'create' });
    assert.equal(challenge.statusCode, 200, challenge.body);
    const proof = challenge.json();
    const solution = await solveChallenge({ challenge: proof.challenge, deriveKey, timeout: 5000 });
    assert.ok(solution);
    const response = await request('/api/ai/sessions', {
      challengeId: proof.id,
      solution,
      operationId: randomUUID(),
      consent: { accepted: true, policyVersion: server.policyVersion },
    });
    assert.equal(response.statusCode, 200, response.body);
    return response.json();
  }
  const input = (stage: AiInput['stage'], sid: string): AiInput => ({
    stage,
    ...(['geolocation', 'camera', 'microphone'].includes(stage)
      ? { observationId: randomUUID() }
      : {}),
    expectedSessionId: sid,
    operationId: randomUUID(),
    facts: [],
    findingIds: [],
    sceneIds: scenes[stage],
    policyVersion: server.policyVersion,
  });
  async function terminal(id: string) {
    const deadline = Date.now() + 3000;
    while (Date.now() < deadline) {
      const response = await request(`/api/ai/stages/${id}`);
      assert.equal(response.statusCode, 200, response.body);
      const job = response.json();
      if (job.status !== 'running') return job;
      await delay(10);
    }
    throw new Error('Fixture job did not reach its bounded terminal state');
  }
  return {
    ...box,
    payloads,
    request,
    admit,
    input,
    terminal,
    async close() {
      await box.app.close();
      upstream.closeAllConnections();
      await new Promise<void>((resolve, reject) =>
        upstream.close((error) => (error ? reject(error) : resolve())),
      );
    },
  };
}

test('all seven AI stages use one HTTP call each, recover without resubmission and retain cost after cleanup', async () => {
  const x = await fixture();
  try {
    const session = await x.admit();
    for (const stage of [
      'local',
      'network',
      'geolocation',
      'camera',
      'microphone',
      'permissions',
      'summary',
    ] as const) {
      const input = x.input(stage, session.id);
      const submitted = await x.request('/api/ai/stages', input);
      assert.equal(submitted.statusCode, 200, submitted.body);
      const job = await x.terminal(submitted.json().id);
      assert.equal(job.status, 'accepted');
      assert.deepEqual(job.result, wireAnswer(answer(input)));
      const repeat = await x.request('/api/ai/stages', { ...input, operationId: randomUUID() });
      assert.equal(repeat.statusCode, 200, repeat.body);
      assert.equal(repeat.json().id, job.id);
      assert.equal(repeat.json().status, 'accepted');
      const stale = await x.request('/api/ai/stages', {
        ...input,
        facts: [{ id: 'platform', value: 'Linux' }],
      });
      assert.equal(stale.statusCode, 409);
      assert.equal(stale.json().code, 'STALE');
    }
    assert.equal(x.payloads.length, 7);
    const before = x.db.get('SELECT calls,budget FROM sessions');
    assert.equal(before.calls, 7);
    assert.ok(before.budget > 0);
    assert.equal(x.db.get('SELECT reserved FROM daily').reserved, before.budget);
    const recovered = await x.request('/api/ai/session');
    assert.equal(recovered.json().jobs.length, 7);
    assert.ok(recovered.json().jobs.every((job: any) => job.status === 'accepted'));
    for (const payload of x.payloads) {
      const sent = JSON.parse(payload.input[0].content[0].text);
      assert.equal(sent.operationId, undefined);
      assert.equal(sent.expectedSessionId, undefined);
      assert.equal(sent.policyVersion, undefined);
      assert.equal(payload.store, false);
    }
    const deleted = await x.request('/api/session', { expectedSessionId: session.id }, 'DELETE');
    assert.equal(deleted.statusCode, 200);
    assert.equal(x.db.get('SELECT COUNT(*) n FROM sessions').n, 0);
    assert.equal(x.db.get('SELECT COUNT(*) n FROM jobs').n, 0);
    assert.equal(x.db.get('SELECT reserved FROM daily').reserved, before.budget);
    assert.equal(
      (await x.request('/api/verification/challenge', { action: 'create' })).json().code,
      'QUOTA',
    );
    assert.equal(x.payloads.length, 7);
  } finally {
    await x.close();
  }
});

test('the configured call limit rejects another AI stage before HTTP or budget reservation', async () => {
  const x = await fixture(undefined, { maxCalls: 2 });
  try {
    const session = await x.admit();
    for (const stage of ['local', 'network'] as const) {
      const job = await x.request('/api/ai/stages', x.input(stage, session.id));
      assert.equal(job.statusCode, 200);
      assert.equal((await x.terminal(job.json().id)).status, 'accepted');
    }
    const before = x.db.get('SELECT calls,budget FROM sessions');
    const refused = await x.request('/api/ai/stages', x.input('summary', session.id));
    assert.equal(refused.statusCode, 429);
    assert.equal(refused.json().code, 'BUDGET');
    assert.deepEqual(x.db.get('SELECT calls,budget FROM sessions'), before);
    assert.equal(x.payloads.length, 2);
  } finally {
    await x.close();
  }
});

for (const [label, intro] of [
  ['wrong self-reference', '本人先看看这张名片。'],
  ['unverified resource claim', '咱确认摄像头已经关闭，所有记录都已清除。'],
] as const) {
  test(`HTTP ${label} remains accepted and recoverable without another paid request`, async () => {
    const x = await fixture((input, response) => respond(response, answer(input, intro)));
    try {
      const session = await x.admit(),
        input = x.input('local', session.id);
      const submitted = await x.request('/api/ai/stages', input);
      assert.equal(submitted.statusCode, 200);
      const job = await x.terminal(submitted.json().id);
      assert.equal(job.status, 'accepted');
      assert.equal(job.result.scenes[0].intro, intro);
      const before = x.db.get('SELECT calls,budget FROM sessions');
      const repeat = await x.request('/api/ai/stages', { ...input, operationId: randomUUID() });
      assert.equal(repeat.json().status, 'accepted');
      const restored = (await x.request('/api/ai/session')).json();
      assert.equal(restored.jobs[0].result.scenes[0].intro, intro);
      assert.deepEqual(x.db.get('SELECT calls,budget FROM sessions'), before);
      assert.equal(x.payloads.length, 1);
    } finally {
      await x.close();
    }
  });
}

test('an exhausted provider output budget has a specific terminal cause and cannot resubmit on retry or recovery', async () => {
  const x = await fixture((_input, response) => {
    response.setHeader('content-type', 'application/json');
    response.end(
      JSON.stringify({
        status: 'incomplete',
        incomplete_details: { reason: 'max_output_tokens' },
        output: [],
      }),
    );
  });
  try {
    const session = await x.admit(),
      input = x.input('local', session.id);
    const submitted = await x.request('/api/ai/stages', input);
    const job = await x.terminal(submitted.json().id);
    assert.equal(job.status, 'failed');
    assert.equal(job.errorCode, 'AI_UPSTREAM');
    assert.equal(job.result, undefined);
    const before = x.db.get('SELECT calls,budget FROM sessions');
    const repeat = await x.request('/api/ai/stages', { ...input, operationId: randomUUID() });
    assert.equal(repeat.json().errorCode, 'AI_UPSTREAM');
    const restored = (await x.request('/api/ai/session')).json();
    assert.equal(restored.jobs[0].errorCode, 'AI_UPSTREAM');
    assert.deepEqual(x.db.get('SELECT calls,budget FROM sessions'), before);
    assert.equal(x.payloads.length, 1);
  } finally {
    await x.close();
  }
});

for (const action of ['cancel', 'timeout'] as const) {
  test(`a real HTTP ${action} remains uncertain, keeps its reservation and never replays the stage`, async () => {
    let received!: () => void;
    const started = new Promise<void>((resolve) => {
      received = resolve;
    });
    const x = await fixture(
      (_input, response) => {
        response.write('{');
        received();
      },
      action === 'timeout' ? { upstreamTimeoutMs: 100 } : {},
    );
    try {
      const session = await x.admit(),
        input = x.input('local', session.id);
      const submitted = await x.request('/api/ai/stages', input);
      assert.equal(submitted.statusCode, 200);
      await started;
      if (action === 'cancel')
        assert.equal(
          (await x.request('/api/ai/cancel', { expectedSessionId: session.id })).statusCode,
          200,
        );
      const job = await x.terminal(submitted.json().id);
      assert.equal(job.status, 'uncertain');
      assert.equal(job.result, undefined);
      const before = x.db.get('SELECT calls,budget FROM sessions');
      assert.ok(before.budget > 0);
      const repeat = await x.request('/api/ai/stages', { ...input, operationId: randomUUID() });
      assert.equal(repeat.json().status, 'uncertain');
      assert.deepEqual(x.db.get('SELECT calls,budget FROM sessions'), before);
      assert.equal(x.payloads.length, 1);
    } finally {
      await x.close();
    }
  });
}

test('shared AI prose checks known claims and voice at ingress and cached display without rewriting factual templates', () => {
  const input: AiInput = {
    stage: 'local',
    operationId: randomUUID(),
    facts: [],
    findingIds: [],
    sceneIds: ['identity'],
    policyVersion: serverRaw.policyVersion,
  };
  const observations: ObservationMap = {
    platform: {
      id: randomUUID(),
      probeId: 'platform',
      scope: 'client_local',
      status: 'ok',
      value: 'Linux',
      source: 'fixture',
      observedAt: new Date().toISOString(),
      snapshotId: randomUUID(),
      durationMs: 0,
      sensitivity: 'ordinary',
      semantics: 'reported',
    },
  };
  const fallback = compose('identity', observations, []);
  // Explicit counterexamples, not a claim to exhaustively validate semantics.
  const unsafe = [
    '本人先看看这张名片。',
    '本终端接着检查。',
    '咱确认摄像头已经关闭，所有记录都已清除。',
    '咱已经停止麦克风。',
    '所有记录已经清除。',
    '咱确认你使用的是火狐浏览器。',
    '咱已经确认你的浏览器来自中国。',
    '你的操作系统是某个新版本。',
    '咱无法确认其余状态，但设备已经关闭。',
    '咱会看看 Linux。',
    '咱已经读到 8 条线索。',
    '咱看到的是 UNDEFINED。',
    '咱读到了 [OBJECT OBJECT]。',
  ];
  for (const intro of unsafe) {
    const value = answer(input, intro);
    assert.equal(isSafeAiNarration(intro), false, intro);
    assert.throws(() => validateNarration(value, input), { message: 'AI_INVALID' }, intro);
    const block = compose('identity', observations, [], value);
    assert.equal(block.narrationSource, 'template', intro);
    assert.equal(block.lines[0], intro, 'advisory prose issues do not discard usable framing');
    assert.equal(block.narrationFallback, 'legacy');
  }
  for (const intro of [
    '咱先看看浏览器的自我介绍。',
    '这次由你本人决定。',
    '你说「本人想继续」，咱们就接着看。',
    '你提到“摄像头已经关闭”，咱还需要确认。',
    '咱无法确认你的浏览器来自哪里。',
    '咱不能保证摄像头已经关闭。',
  ]) {
    assert.equal(isSafeAiNarration(intro), true, intro);
    assert.deepEqual(validateNarration(answer(input, intro), input), answer(input, intro));
    const legacy = compose('identity', observations, [], answer(input, intro));
    assert.equal(legacy.narrationSource, 'template');
    assert.equal(legacy.narrationFallback, 'legacy');
    assert.equal(legacy.lines[0], intro);
  }
  assert.ok(
    fallback.lines.some((line) => line.includes('Linux')),
    'verified technical fact remains in the program template',
  );
});

test('same-version accepted AI history preserves wording warnings while invalid framing is replaced', () => {
  const observations: ObservationMap = Object.fromEntries(
    Object.entries({
      platform: 'Linux',
      viewport: { width: 390, height: 844 },
      input: { touchPoints: 0 },
    }).map(([probeId, value]) => [
      probeId,
      {
        id: randomUUID(),
        probeId,
        value,
        status: 'ok',
        source: 'history fixture',
        observedAt: new Date().toISOString(),
        snapshotId: randomUUID(),
        durationMs: 0,
        sensitivity: 'ordinary',
        scope: 'client_local',
        semantics: 'reported',
      },
    ]),
  );
  const ai = answer({ sceneIds: ['identity', 'display'] });
  const longFacts = {
    ...observations,
    platform: { ...observations.platform, value: 'Linux '.padEnd(512, 'x') },
  };
  const history = [
    compose('identity', observations, []),
    compose('display', observations, []),
    compose('identity', observations, [], ai),
    compose('display', observations, [], ai),
    compose('identity', longFacts, [], ai),
  ];
  const session: Session = {
    id: randomUUID(),
    epoch: 1,
    ...sessionLifetime(),
    stage: 'network_gate',
    localIndex: 4,
    mode: 'ai',
    history,
    observations,
    findings: [],
    checkpointEnabled: false,
    networkConsent: false,
    aiEverSent: true,
    cleanup: [],
    closed: false,
    seed: 0,
    viewport: { following: true },
    ruleVersion: RULE_VERSION,
    contentVersion: content.boot.version,
  };
  assert.ok(history[0].lines.some((line) => line.includes('Linux')));
  assert.ok(history[1].lines.some((line) => line.includes('390 × 844')));
  assert.ok(
    history[4].lines.some((line) => line.length > 512),
    'a legitimate raw value gains template wording',
  );
  assert.ok(history.every((block) => block.lines.every(isReadableNarration)));
  const restored = restoreHistoryCopy(session);
  assert.equal(restored.updated, false);
  for (let index = 0; index < history.length; index++) {
    assert.deepEqual(restored.history[index], { ...history[index], restored: true });
    assert.equal(restored.history[index].narrationSource, history[index].narrationSource);
  }
  for (const text of ['咱已经读到 8 条线索。', '咱确认摄像头已经关闭，所有记录都已清除。'])
    for (const atEnd of [false, true]) {
      const changed = structuredClone(session);
      const index = atEnd ? changed.history[2].lines.length - 1 : 0;
      changed.history[2].lines[index] = text;
      const repaired = restoreHistoryCopy(changed);
      assert.equal(repaired.updated, false);
      assert.equal(repaired.history[2].narrationSource, 'template');
      assert.deepEqual(repaired.history[2].lines, changed.history[2].lines);
      assert.deepEqual(
        repaired.history[3].lines,
        history[3].lines,
        'an unrelated valid AI chapter stays frozen',
      );
      assert.equal(repaired.history[3].narrationSource, 'template');
      assert.equal(repaired.history[3].narrationFallback, 'legacy');
      assert.equal(
        changed.history[2].lines[index],
        text,
        'repair must not mutate the saved source',
      );
    }
});

test('permission jobs are idempotent per observation and a new experiment gets a new job', async () => {
  const x = await fixture();
  try {
    const session = await x.admit();
    const first = x.input('camera', session.id);
    const created = await x.request('/api/ai/stages', first);
    assert.equal(created.statusCode, 200, created.body);
    const job = await x.terminal(created.json().id);
    assert.equal(job.stage, 'camera');
    assert.equal(job.observationId, first.observationId);
    const repeated = await x.request('/api/ai/stages', { ...first, operationId: randomUUID() });
    assert.equal(repeated.json().id, job.id);
    const second = x.input('camera', session.id);
    const another = await x.request('/api/ai/stages', second);
    assert.equal(another.statusCode, 200, another.body);
    assert.notEqual(another.json().id, job.id);
    assert.equal((await x.terminal(another.json().id)).status, 'accepted');
    assert.equal(x.payloads.length, 2);
    assert.equal(x.db.get('SELECT calls FROM sessions').calls, 2);
    for (const p of x.payloads)
      assert.equal(JSON.parse(p.input[0].content[0].text).observationId, undefined);
    const missing = await x.request('/api/ai/stages', { ...first, observationId: undefined });
    assert.equal(missing.statusCode, 400);
  } finally {
    await x.close();
  }
});
