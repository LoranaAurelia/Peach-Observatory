import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { setImmediate as nextTurn } from 'node:timers/promises';
import { solveChallenge } from 'altcha-lib';
import { deriveKey } from 'altcha-lib/algorithms/pbkdf2';
import { buildServer } from '../apps/server/src/app';
import { Jobs } from '../apps/server/src/ai/jobs';
import type { Provider } from '../apps/server/src/ai/provider';
import { securitySchema, serverSchema } from '../packages/config/server';
import type { AiInput, Narration } from '../packages/contracts';
import serverRaw from '../config/server.json';
import securityRaw from '../config/security.json';

const answer = (input: AiInput): Narration => ({
  scenes: input.sceneIds.map((sceneId) => ({
    sceneId,
    intro: '咱把已有的结果放在这里。',
    outro: '这些记录可以继续核对。',
    factRefs: [],
    findingRefs: [],
  })),
});

async function fixture(provider: Provider) {
  let calls = 0;
  const server = serverSchema.parse({
    ...serverRaw,
    aiEnabled: true,
    model: 'storage-failure-fixture',
    maxConcurrent: 1,
    inputPricePerMillion: 0.1,
    outputPricePerMillion: 0.5,
    dailyBudgetUsd: 1,
  });
  const security = securitySchema.parse({
    ...securityRaw,
    verificationCost: 1000,
    cleanupSeconds: 1,
    maxRequestsPerMinute: 120,
  });
  const box = await buildServer({
    server,
    security,
    database: ':memory:',
    development: true,
    secret: 'recheck-storage-fixture-secret-123456789',
    provider: async (...args) => {
      calls++;
      return provider(...args);
    },
  });
  const jar = new Map<string, string>();
  const request = async (url: string, body?: unknown, method = body ? 'POST' : 'GET') => {
    const response = await box.app.inject({
      url,
      method: method as any,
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
  };
  const admit = async (localExpiresAt?: number) => {
    const challenge = await request('/api/verification/challenge', { action: 'create' });
    assert.equal(challenge.statusCode, 200, challenge.body);
    const data = challenge.json();
    const solution = await solveChallenge({ challenge: data.challenge, deriveKey, timeout: 5000 });
    assert.ok(solution);
    const response = await request('/api/ai/sessions', {
      challengeId: data.id,
      operationId: randomUUID(),
      solution,
      consent: { accepted: true, policyVersion: server.policyVersion },
      ...(localExpiresAt === undefined ? {} : { localExpiresAt }),
    });
    assert.equal(response.statusCode, 200, response.body);
    return response.json().id as string;
  };
  const input = (sid: string, stage: AiInput['stage'] = 'local'): AiInput => ({
    stage,
    operationId: randomUUID(),
    expectedSessionId: sid,
    facts: [],
    findingIds: [],
    sceneIds:
      stage === 'local'
        ? ['identity']
        : stage === 'permissions'
          ? ['permissions_summary']
          : [stage],
    policyVersion: server.policyVersion,
  });
  return { ...box, request, admit, input, server, security, calls: () => calls };
}

for (const outcome of ['success', 'invalid'] as const)
  test(`a ${outcome} provider result during a real SQLite write failure stays terminal without releasing its reservation`, async () => {
    let release!: (value: Narration) => void;
    const x = await fixture(
      async () =>
        new Promise<Narration>((resolve) => {
          release = resolve;
        }),
    );
    try {
      const sid = await x.admit();
      const input = x.input(sid);
      const created = await x.request('/api/ai/stages', input);
      assert.equal(created.statusCode, 200, created.body);
      const jobId = created.json().id;
      const budget = x.db.get('SELECT calls,budget FROM sessions WHERE id=?', sid);
      const daily = x.db.all('SELECT * FROM daily');
      x.db.db.exec('PRAGMA query_only=ON');
      release(outcome === 'success' ? answer(input) : { scenes: [] });
      await nextTurn();
      const expected = outcome === 'success' ? 'uncertain' : 'failed';
      const polled = await x.request(`/api/ai/stages/${jobId}`);
      assert.equal(polled.statusCode, 200, polled.body);
      assert.equal(polled.json().status, expected);
      assert.equal(
        polled.json().errorCode,
        outcome === 'success' ? 'AI_CONNECTION' : 'AI_UPSTREAM',
      );
      assert.equal(polled.json().result, undefined);
      const recovered = await x.request('/api/ai/session');
      assert.equal(recovered.json().jobs[0].status, expected);
      const replay = await x.request('/api/ai/stages', input);
      // SQLite also refuses BEGIN IMMEDIATE in query-only mode. Creation,
      // including replay POSTs, stays closed while the read endpoints work.
      assert.equal(replay.statusCode, 500, replay.body);
      assert.equal(x.db.get('SELECT status FROM jobs WHERE id=?', jobId).status, 'running');
      const blocked = await x.request('/api/ai/stages', x.input(sid, 'network'));
      assert.equal(blocked.statusCode, 500, blocked.body);
      assert.equal(x.calls(), 1);
      assert.deepEqual(x.db.get('SELECT calls,budget FROM sessions WHERE id=?', sid), budget);
      assert.deepEqual(x.db.all('SELECT * FROM daily'), daily);
      x.db.db.exec('PRAGMA query_only=OFF');
      const retriedRead = await x.request(`/api/ai/stages/${jobId}`);
      assert.equal(retriedRead.json().status, expected);
      assert.equal(
        retriedRead.json().errorCode,
        outcome === 'success' ? 'AI_CONNECTION' : 'AI_UPSTREAM',
      );
      assert.equal(x.db.get('SELECT status FROM jobs WHERE id=?', jobId).status, expected);
      assert.equal(
        x.db.get('SELECT error_code FROM jobs WHERE id=?', jobId).error_code,
        outcome === 'success' ? 'AI_STORAGE' : 'AI_INVALID',
      );
      assert.deepEqual(x.db.all('SELECT * FROM daily'), daily);
      assert.equal(x.calls(), 1, 'reconciliation retries only the local write');
    } finally {
      x.db.db.exec('PRAGMA query_only=OFF');
      await x.app.close();
    }
  });

test('cancelling during a SQLite write failure aborts the adapter and only frees the slot after persistence recovers', async () => {
  let signal!: AbortSignal;
  let release!: (value: Narration) => void;
  const x = await fixture(async (input, incoming) => {
    signal = incoming;
    if (input.stage === 'network') return answer(input);
    return new Promise<Narration>((resolve) => {
      release = resolve;
    });
  });
  try {
    const sid = await x.admit();
    const input = x.input(sid);
    assert.equal((await x.request('/api/ai/stages', input)).statusCode, 200);
    const budget = x.db.get('SELECT calls,budget FROM sessions WHERE id=?', sid);
    x.db.db.exec('PRAGMA query_only=ON');
    const cancelled = await x.request('/api/ai/cancel', { expectedSessionId: sid });
    assert.equal(cancelled.statusCode, 200, cancelled.body);
    assert.equal(signal.aborted, true);
    release(answer(input));
    await nextTurn();
    assert.equal((await x.request('/api/ai/session')).json().jobs[0].status, 'uncertain');
    const network = x.input(sid, 'network');
    assert.equal((await x.request('/api/ai/stages', network)).statusCode, 500);
    assert.deepEqual(x.db.get('SELECT calls,budget FROM sessions WHERE id=?', sid), budget);
    assert.equal(x.calls(), 1);
    x.db.db.exec('PRAGMA query_only=OFF');
    assert.equal((await x.request('/api/ai/stages', network)).statusCode, 200);
    await nextTurn();
    assert.equal(x.calls(), 2);
    assert.equal(
      x.db.get('SELECT status FROM jobs WHERE id=?', input.operationId).status,
      'uncertain',
    );
    assert.equal(x.db.get('SELECT result FROM jobs WHERE id=?', input.operationId).result, null);
  } finally {
    x.db.db.exec('PRAGMA query_only=OFF');
    await x.app.close();
  }
});

test('periodic cleanup and exact session expiry tolerate a temporary SQLite write failure and delete after recovery', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: Date.now() });
  let release!: (value: Narration) => void;
  const x = await fixture(
    async () =>
      new Promise<Narration>((resolve) => {
        release = resolve;
      }),
  );
  try {
    const sid = await x.admit(Date.now() + 1500);
    const input = x.input(sid);
    assert.equal((await x.request('/api/ai/stages', input)).statusCode, 200);
    const daily = x.db.all('SELECT * FROM daily');
    x.db.db.exec('PRAGMA query_only=ON');
    assert.doesNotThrow(() => t.mock.timers.tick(2000));
    await nextTurn();
    assert.equal(x.db.get('SELECT COUNT(*) n FROM sessions').n, 1);
    assert.equal(x.calls(), 1);
    release(answer(input));
    await nextTurn();
    assert.equal(x.db.get('SELECT result FROM jobs').result, null);
    x.db.db.exec('PRAGMA query_only=OFF');
    assert.doesNotThrow(() => t.mock.timers.tick(1000));
    await nextTurn();
    assert.equal(x.db.get('SELECT COUNT(*) n FROM sessions').n, 0);
    assert.equal(x.db.get('SELECT COUNT(*) n FROM jobs').n, 0);
    assert.deepEqual(x.db.all('SELECT * FROM daily'), daily);
    assert.equal(x.calls(), 1);
  } finally {
    x.db.db.exec('PRAGMA query_only=OFF');
    await x.app.close();
    t.mock.timers.reset();
  }
});

test('an unwritten old terminal state cannot overwrite a replacement session using the released operation ID', async () => {
  let oldRelease!: (value: Narration) => void;
  let nextRelease!: (value: Narration) => void;
  const x = await fixture(
    async () =>
      new Promise<Narration>((resolve) => {
        oldRelease = resolve;
      }),
  );
  const replacement = new Jobs(
    x.db,
    x.server,
    x.security,
    async () =>
      new Promise<Narration>((resolve) => {
        nextRelease = resolve;
      }),
  );
  try {
    const sid = await x.admit();
    const input = x.input(sid);
    assert.equal((await x.request('/api/ai/stages', input)).statusCode, 200);
    x.db.db.exec('PRAGMA query_only=ON');
    oldRelease({ scenes: [] });
    await nextTurn();
    assert.equal((await x.request('/api/ai/session')).json().jobs[0].status, 'failed');
    x.db.db.exec('PRAGMA query_only=OFF');
    x.db.removeSession(sid);
    const nextSid = randomUUID(),
      now = Date.now();
    x.db.run(
      'INSERT INTO sessions(id,token,subject,ipkey,created,expires,admitted,reservation,policy) VALUES(?,?,?,?,?,?,?,?,?)',
      nextSid,
      randomUUID(),
      randomUUID(),
      randomUUID(),
      now,
      now + 60000,
      now + 60000,
      now + 60000,
      x.server.policyVersion,
    );
    const nextInput = { ...input, expectedSessionId: nextSid };
    replacement.create(x.db.get('SELECT * FROM sessions WHERE id=?', nextSid), nextInput);
    await nextTurn();
    x.jobs.stopExpired();
    assert.equal(
      x.db.get('SELECT status FROM jobs WHERE id=?', input.operationId).status,
      'running',
    );
    assert.equal(x.db.get('SELECT sid FROM jobs WHERE id=?', input.operationId).sid, nextSid);
    nextRelease(answer(nextInput));
    await nextTurn();
    assert.equal(
      x.db.get('SELECT status FROM jobs WHERE id=?', input.operationId).status,
      'accepted',
    );
    assert.equal(x.db.get('SELECT calls FROM sessions WHERE id=?', nextSid).calls, 1);
  } finally {
    x.db.db.exec('PRAGMA query_only=OFF');
    replacement.close();
    await x.app.close();
  }
});
