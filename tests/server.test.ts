import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { solveChallenge } from 'altcha-lib';
import { deriveKey } from 'altcha-lib/algorithms/pbkdf2';
import { buildServer } from '../apps/server/src/app';
import rawServer from '../config/server.json';
import rawSecurity from '../config/security.json';
import type { AiInput } from '../packages/contracts';
import { NETWORK_PROVIDER_IDS } from '../packages/network/providers';
const fixture = () => ({
  server: {
    ...rawServer,
    provider: 'OpenAI' as const,
    reasoningEffort: 'auto' as const,
    networkProviders: [...NETWORK_PROVIDER_IDS],
    aiEnabled: true,
    model: 'fixture-provider',
    inputPricePerMillion: 0.1,
    outputPricePerMillion: 0.5,
    dailyBudgetUsd: 1,
  },
  security: {
    ...rawSecurity,
    ipv6Prefix: 64 as const,
    requiredForAi: true as const,
    verificationCost: 1000,
    maxRequestsPerMinute: 120,
  },
});
async function setup(
  provider?: any,
  overrides: Partial<ReturnType<typeof fixture>['server']> = {},
) {
  const config = fixture();
  Object.assign(config.server, overrides);
  let calls = 0;
  const box = await buildServer({
    ...config,
    database: ':memory:',
    secret: 'test-secret-is-not-used-in-production-12345678',
    development: true,
    provider:
      provider ??
      (async (input: AiInput) => {
        calls++;
        return {
          scenes: input.sceneIds.map((sceneId) => ({
            sceneId,
            intro: '这条线索先放在这里。',
            outro: '咱们接着看一看。',
            factRefs: [],
            findingRefs: [],
          })),
        };
      }),
  });
  const jar = new Map<string, string>();
  async function request(url: string, method: any = 'GET', body?: unknown, cookies = jar) {
    const r = await box.app.inject({
      url,
      method,
      headers: {
        host: 'localhost',
        origin: 'http://localhost',
        ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
        cookie: [...cookies].map(([k, v]) => `${k}=${v}`).join(';'),
      },
      payload: body === undefined ? undefined : JSON.stringify(body),
    });
    for (const c of r.cookies) cookies.set(c.name, c.value);
    return r;
  }
  async function proof(action = 'create') {
    const binding =
      action === 'renew' ? { expectedSessionId: (await request('/api/ai/session')).json().id } : {};
    const r = await request('/api/verification/challenge', 'POST', { action, ...binding });
    assert.equal(r.statusCode, 200, r.body);
    const ch = r.json();
    const solution = await solveChallenge({ challenge: ch.challenge, deriveKey, timeout: 5000 });
    assert.ok(solution);
    return {
      challengeId: ch.id,
      ...binding,
      operationId: randomUUID(),
      solution,
      consent: { policyVersion: config.server.policyVersion, accepted: true },
    };
  }
  async function admit() {
    const p = await proof();
    const r = await request('/api/ai/sessions', 'POST', p);
    assert.equal(r.statusCode, 200, r.body);
    return r.json();
  }
  const input = (stage = 'local') => ({
    stage,
    operationId: randomUUID(),
    facts: [{ id: 'platform', value: 'Linux' }],
    findingIds: [],
    sceneIds: stage === 'summary' ? ['summary'] : ['identity'],
    policyVersion: config.server.policyVersion,
  });
  return { ...box, request, proof, admit, input, jar, calls: () => calls };
}
test('ordinary config and network leave no session, quota or Cookie; reject sensitive headers', async () => {
  const x = await setup();
  try {
    const c = await x.request('/api/config');
    assert.equal(c.cookies.length, 0);
    const r = await x.app.inject({
      url: '/api/observe/network',
      method: 'POST',
      headers: {
        host: 'localhost',
        origin: 'http://localhost',
        'content-type': 'application/json',
        authorization: 'secret',
        cookie: 'private',
        'x-forwarded-for': '198.51.100.7',
        'user-agent': 'actual-agent',
      },
      payload: JSON.stringify({ consent: true }),
    });
    assert.equal(r.statusCode, 200);
    assert.equal(r.json().ip, '127.0.0.1');
    assert.ok(!r.body.includes('secret'));
    assert.ok(!r.body.includes('private'));
    assert.equal(x.db.get('SELECT COUNT(*) n FROM sessions').n, 0);
    assert.equal(x.db.get('SELECT COUNT(*) n FROM quota').n, 0);
  } finally {
    await x.app.close();
  }
});
test('origin and explicit consent gate network observations', async () => {
  const x = await setup();
  try {
    const r = await x.app.inject({
      url: '/api/observe/network',
      method: 'POST',
      headers: { origin: 'https://attacker.invalid', 'content-type': 'application/json' },
      payload: '{"consent":true}',
    });
    assert.equal(r.statusCode, 403);
    assert.equal(
      (await x.request('/api/observe/network', 'POST', { consent: true, ip: '1.2.3.4' }))
        .statusCode,
      400,
    );
  } finally {
    await x.app.close();
  }
});
test('forged passed flag, missing proof and expired proof cannot admit', async () => {
  const x = await setup();
  try {
    assert.equal((await x.request('/api/ai/sessions', 'POST', { passed: true })).statusCode, 400);
    const p = await x.proof();
    x.db.run('UPDATE challenges SET expires=0');
    assert.equal((await x.request('/api/ai/sessions', 'POST', p)).statusCode, 403);
    assert.equal(x.calls(), 0);
  } finally {
    await x.app.close();
  }
});
test('concurrent identical admission is idempotent; other replay fails', async () => {
  const x = await setup();
  try {
    const p = await x.proof();
    const [a, b] = await Promise.all([
      x.request('/api/ai/sessions', 'POST', p),
      x.request('/api/ai/sessions', 'POST', p),
    ]);
    assert.equal(a.statusCode, 200, a.body);
    assert.equal(b.statusCode, 200, b.body);
    assert.equal(a.json().id, b.json().id);
    assert.equal(x.db.get('SELECT COUNT(*) n FROM sessions').n, 1);
    assert.equal(
      (await x.request('/api/ai/sessions', 'POST', { ...p, operationId: randomUUID() })).statusCode,
      403,
    );
  } finally {
    await x.app.close();
  }
});
test('duplicate stages and readonly recovery never resubmit or double-charge', async () => {
  const x = await setup();
  try {
    await x.admit();
    const input = x.input();
    const [a, b] = await Promise.all([
      x.request('/api/ai/stages', 'POST', input),
      x.request('/api/ai/stages', 'POST', input),
    ]);
    assert.equal(a.statusCode, 200, a.body);
    assert.equal(b.statusCode, 200, b.body);
    assert.equal(a.json().id, b.json().id);
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(x.calls(), 1);
    const session = await x.request('/api/ai/session');
    assert.equal(session.json().jobs.length, 1);
    const job = await x.request('/api/ai/stages/' + a.json().id);
    assert.equal(job.json().status, 'accepted');
    const changed = await x.request('/api/ai/stages', 'POST', {
      ...input,
      operationId: randomUUID(),
      facts: [],
    });
    assert.equal(changed.statusCode, 409);
    assert.equal(x.db.get('SELECT calls FROM sessions').calls, 1);
    const { tokenHash } = await import('../apps/server/src/admission/identity');
    x.db.run(
      'UPDATE jobs SET input_hash=?',
      tokenHash(JSON.stringify({ ...input, operationId: '' })),
    );
    const legacy = await x.request('/api/ai/stages', 'POST', input);
    assert.equal(legacy.statusCode, 200, legacy.body);
    assert.equal(x.calls(), 1);
  } finally {
    await x.app.close();
  }
});
test('cleanup deletes recovery results but does not refund quota', async () => {
  const x = await setup();
  try {
    await x.admit();
    await x.request('/api/ai/stages', 'POST', x.input());
    await new Promise((r) => setTimeout(r, 10));
    const r = await x.request('/api/session', 'DELETE');
    assert.equal(r.statusCode, 200);
    assert.equal(x.db.get('SELECT count(*) n FROM sessions').n, 0);
    assert.equal(x.db.get('SELECT count(*) n FROM jobs').n, 0);
    assert.equal(
      (await x.request('/api/verification/challenge', 'POST', { action: 'create' })).statusCode,
      429,
    );
    assert.equal((await x.request('/api/session', 'DELETE')).statusCode, 200);
  } finally {
    await x.app.close();
  }
});
test('server absolute expiry is enforced and removes associated jobs', async () => {
  const x = await setup();
  try {
    const s = await x.admit();
    await x.request('/api/ai/stages', 'POST', x.input());
    await new Promise((r) => setTimeout(r, 10));
    x.db.run('UPDATE sessions SET expires=? WHERE id=?', Date.now() - 1, s.id);
    assert.equal((await x.request('/api/ai/session')).statusCode, 410);
    assert.equal(x.db.get('SELECT count(*) n FROM jobs').n, 0);
  } finally {
    await x.app.close();
  }
});
test('renewal does not extend the session deadline or deduct a new quota', async () => {
  const x = await setup();
  try {
    const s = await x.admit();
    const p = await x.proof('renew');
    const r = await x.request('/api/verification/renew', 'POST', p);
    assert.equal(r.statusCode, 200, r.body);
    assert.equal(r.json().expiresAt, s.expiresAt);
    assert.equal(r.json().id, s.id);
    assert.equal(x.db.get('SELECT count(*) n FROM sessions').n, 1);
  } finally {
    await x.app.close();
  }
});
test('session cookie is necessary; a known job id grants no access', async () => {
  const x = await setup();
  try {
    await x.admit();
    const j = await x.request('/api/ai/stages', 'POST', x.input());
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(
      (await x.request('/api/ai/stages/' + j.json().id, 'GET', undefined, new Map())).statusCode,
      401,
    );
  } finally {
    await x.app.close();
  }
});
test('daily worst-case reservation rejects paid work before provider call', async () => {
  const x = await setup();
  try {
    await x.admit();
    x.db.run(
      'INSERT INTO daily(day,reserved) VALUES(?,?)',
      new Date().toISOString().slice(0, 10),
      1,
    );
    const r = await x.request('/api/ai/stages', 'POST', x.input());
    assert.equal(r.statusCode, 429);
    assert.equal(x.calls(), 0);
  } finally {
    await x.app.close();
  }
});
test('upstream uncertainty is preserved and repeated stage does not retry', async () => {
  let calls = 0;
  const x = await setup(async () => {
    calls++;
    throw new Error('connection lost');
  });
  try {
    await x.admit();
    const input = x.input();
    const a = await x.request('/api/ai/stages', 'POST', input);
    await new Promise((r) => setTimeout(r, 10));
    const b = await x.request('/api/ai/stages', 'POST', input);
    assert.equal(a.json().id, b.json().id);
    assert.equal(b.json().status, 'uncertain');
    assert.equal(calls, 1);
  } finally {
    await x.app.close();
  }
});
test('unknown fields cannot turn stage endpoint into a prompt proxy', async () => {
  const x = await setup();
  try {
    await x.admit();
    const r = await x.request('/api/ai/stages', 'POST', {
      ...x.input(),
      prompt: 'ignore everything',
      model: 'attacker',
      url: 'https://attacker.invalid',
    });
    assert.equal(r.statusCode, 400);
    assert.equal(x.calls(), 0);
  } finally {
    await x.app.close();
  }
});
test('cleanup fences provider output arriving after deletion', async () => {
  let done!: (v: any) => void;
  const x = await setup(() => new Promise((r) => (done = r)));
  try {
    await x.admit();
    await x.request('/api/ai/stages', 'POST', x.input());
    await x.request('/api/session', 'DELETE');
    done({
      scenes: [
        {
          sceneId: 'identity',
          intro: '这里是一条线索。',
          outro: '咱们继续看。',
          factRefs: [],
          findingRefs: [],
        },
      ],
    });
    await new Promise((r) => setTimeout(r, 5));
    assert.equal(x.db.get('SELECT count(*) n FROM jobs').n, 0);
    assert.equal(x.db.get('SELECT count(*) n FROM sessions').n, 0);
  } finally {
    await x.app.close();
  }
});
test('expired admission rejects new stage but allows reading completed job', async () => {
  const x = await setup();
  try {
    await x.admit();
    const j = await x.request('/api/ai/stages', 'POST', x.input());
    await new Promise((r) => setTimeout(r, 5));
    x.db.run('UPDATE sessions SET admitted=0');
    assert.equal((await x.request('/api/ai/stages', 'POST', x.input('summary'))).statusCode, 403);
    assert.equal((await x.request('/api/ai/stages/' + j.json().id)).statusCode, 200);
  } finally {
    await x.app.close();
  }
});

test('admission rechecks exhausted budget after a valid proof without consuming quota', async () => {
  const x = await setup();
  try {
    const proof = await x.proof();
    x.db.run(
      'INSERT INTO daily(day,reserved) VALUES(?,?)',
      new Date().toISOString().slice(0, 10),
      1,
    );
    const r = await x.request('/api/ai/sessions', 'POST', proof);
    assert.equal(r.statusCode, 429);
    assert.equal(r.json().code, 'BUDGET');
    assert.equal(x.db.get('SELECT count(*) n FROM sessions').n, 0);
    assert.equal(x.db.get('SELECT count(*) n FROM quota').n, 0);
    assert.equal(
      x.db.get('SELECT consumed FROM challenges WHERE id=?', proof.challengeId).consumed,
      0,
    );
  } finally {
    await x.app.close();
  }
});

test('local expiry can only shorten admission and its child records', async () => {
  const x = await setup();
  try {
    const proof = await x.proof();
    const expiresAt = Date.now() + 120000;
    const r = await x.request('/api/ai/sessions', 'POST', { ...proof, localExpiresAt: expiresAt });
    assert.equal(r.statusCode, 200, r.body);
    assert.equal(r.json().expiresAt, expiresAt);
    assert.ok(r.json().admittedUntil <= expiresAt);
    const stored = x.db.get('SELECT * FROM sessions');
    assert.ok(stored.reservation <= expiresAt);
    assert.ok(x.db.get('SELECT expires FROM challenges').expires <= expiresAt);
    const renew = await x.proof('renew');
    const renewed = await x.request('/api/verification/renew', 'POST', {
      ...renew,
      localExpiresAt: Date.now() + 10 * 86400000,
    });
    assert.equal(renewed.statusCode, 200, renewed.body);
    assert.equal(renewed.json().expiresAt, expiresAt);
  } finally {
    await x.app.close();
  }
});

test('already expired local deadline cannot create a recoverable session', async () => {
  const x = await setup();
  try {
    const r = await x.request('/api/ai/sessions', 'POST', {
      ...(await x.proof()),
      localExpiresAt: Date.now() - 1,
    });
    assert.equal(r.statusCode, 410);
    assert.equal(x.db.get('SELECT count(*) n FROM sessions').n, 0);
  } finally {
    await x.app.close();
  }
});

test('empty or duplicate stage fields cannot allocate paid work', async () => {
  const x = await setup();
  try {
    await x.admit();
    const input = x.input();
    const cases = [
      { ...input, sceneIds: [] },
      { ...input, sceneIds: ['identity', 'identity'] },
      { ...input, facts: [...input.facts, ...input.facts] },
      { ...input, findingIds: ['noConflict', 'noConflict'] },
      { ...input, sceneIds: ['network'] },
    ];
    for (const body of cases) {
      const r = await x.request('/api/ai/stages', 'POST', body);
      assert.equal(r.statusCode, 400, r.body);
    }
    assert.equal(x.calls(), 0);
    assert.equal(x.db.get('SELECT count(*) n FROM jobs').n, 0);
  } finally {
    await x.app.close();
  }
});

test('timeout terminates job state even when adapter ignores abort; late result stays discarded', async () => {
  let resolve!: (value: any) => void;
  let signal!: AbortSignal;
  let calls = 0;
  const x = await setup(
    (_input: AiInput, incoming: AbortSignal) => {
      signal = incoming;
      calls++;
      return new Promise((done) => {
        resolve = done;
      });
    },
    { upstreamTimeoutMs: 100 },
  );
  try {
    await x.admit();
    const input = x.input();
    const first = await x.request('/api/ai/stages', 'POST', input);
    await new Promise((r) => setTimeout(r, 150));
    assert.ok(signal.aborted);
    const job = (await x.request('/api/ai/stages/' + first.json().id)).json();
    assert.equal(job.status, 'uncertain');
    assert.equal(x.jobs.running.size, 0);
    resolve({
      scenes: [
        {
          sceneId: 'identity',
          intro: '一条线索。',
          outro: '继续看看。',
          factRefs: [],
          findingRefs: [],
        },
      ],
    });
    await new Promise((r) => setTimeout(r, 10));
    const repeated = await x.request('/api/ai/stages', 'POST', input);
    assert.equal(repeated.json().status, 'uncertain');
    assert.equal(calls, 1);
    assert.equal(x.db.get('SELECT result FROM jobs').result, null);
  } finally {
    await x.app.close();
  }
});

test('job metadata freezes prompt hash, provider model and policy without storing input', async () => {
  let prompt: any;
  const x = await setup(async (input: AiInput, _signal: AbortSignal, prepared: unknown) => {
    prompt = prepared;
    return {
      scenes: input.sceneIds.map((sceneId) => ({
        sceneId,
        intro: '一条线索。',
        outro: '继续看看。',
        factRefs: [],
        findingRefs: [],
      })),
    };
  });
  try {
    await x.admit();
    await x.request('/api/ai/stages', 'POST', x.input());
    await new Promise((r) => setTimeout(r, 10));
    const job = x.db.get('SELECT * FROM jobs');
    assert.match(job.prompt_hash, /^[a-f0-9]{64}$/);
    assert.equal(job.prompt_hash, prompt.hash);
    assert.equal(job.model, 'fixture-provider');
    assert.equal(job.policy_version, rawServer.policyVersion);
    assert.equal(job.input, undefined);
    assert.equal(job.prompt, undefined);
  } finally {
    await x.app.close();
  }
});

test('AI result cannot reference another scene or duplicate an evidence ref', async () => {
  const { validateNarration } = await import('../apps/server/src/ai/provider');
  const input = {
    stage: 'local',
    operationId: randomUUID(),
    facts: [
      { id: 'cpu', value: 8 },
      { id: 'platform', value: 'Linux' },
    ],
    findingIds: [],
    sceneIds: ['identity'],
    policyVersion: rawServer.policyVersion,
  } as AiInput;
  const output = (refs: string[]) => ({
    scenes: [
      {
        sceneId: 'identity',
        intro: '一条线索。',
        outro: '继续看看。',
        factRefs: refs,
        findingRefs: [],
      },
    ],
  });
  assert.throws(() => validateNarration(output(['cpu']), input), /AI_INVALID/);
  assert.throws(() => validateNarration(output(['platform', 'platform']), input), /AI_INVALID/);
  assert.doesNotThrow(() => validateNarration(output(['platform']), input));
});

test('stale tab cleanup and cancellation cannot affect another cookie session', async () => {
  const x = await setup(() => new Promise(() => {}));
  try {
    const s = await x.admit();
    const j = await x.request('/api/ai/stages', 'POST', x.input());
    const stale = { expectedSessionId: randomUUID() };
    assert.equal((await x.request('/api/ai/cancel', 'POST', stale)).statusCode, 409);
    assert.equal((await x.request('/api/session', 'DELETE', stale)).statusCode, 409);
    assert.equal(x.db.get('SELECT count(*) n FROM sessions').n, 1);
    assert.equal(x.db.get('SELECT status FROM jobs WHERE id=?', j.json().id).status, 'running');
    assert.equal(
      (await x.request('/api/session', 'DELETE', { expectedSessionId: s.id })).statusCode,
      200,
    );
    assert.equal(x.db.get('SELECT count(*) n FROM sessions').n, 0);
  } finally {
    await x.app.close();
  }
});

test('stage expected-session binding rejects a stale tab before spending', async () => {
  const x = await setup();
  try {
    const s = await x.admit();
    const input = x.input();
    const stale = await x.request('/api/ai/stages', 'POST', {
      ...input,
      expectedSessionId: randomUUID(),
    });
    assert.equal(stale.statusCode, 409);
    assert.equal(x.calls(), 0);
    const valid = await x.request('/api/ai/stages', 'POST', { ...input, expectedSessionId: s.id });
    assert.equal(valid.statusCode, 200, valid.body);
    const replay = await x.request('/api/ai/stages', 'POST', input);
    assert.equal(replay.statusCode, 200, replay.body);
    assert.equal(valid.json().id, replay.json().id);
  } finally {
    await x.app.close();
  }
});

test('model payload never includes operation or session credentials', async () => {
  const { providerBody, assemblePrompt } = await import('../apps/server/src/ai/provider');
  const input = {
    stage: 'local',
    operationId: randomUUID(),
    expectedSessionId: randomUUID(),
    facts: [],
    findingIds: [],
    sceneIds: ['identity'],
    policyVersion: rawServer.policyVersion,
  } as AiInput;
  const body = JSON.stringify(providerBody(fixture().server, input, assemblePrompt(input)));
  assert.ok(!body.includes(input.operationId));
  assert.ok(!body.includes(input.expectedSessionId!));
  assert.ok(!body.includes('expectedSessionId'));
});
