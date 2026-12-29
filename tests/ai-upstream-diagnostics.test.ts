import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createServer, type ServerResponse } from 'node:http';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { Jobs } from '../apps/server/src/ai/jobs';
import { createProvider } from '../apps/server/src/ai/provider';
import { Database } from '../apps/server/src/sessions/database';
import { serverSchema, securitySchema } from '../packages/config/server';
import type { AiInput } from '../packages/contracts';
import serverRaw from '../config/server.json';
import securityRaw from '../config/security.json';

async function fixture(
  reply: (response: ServerResponse) => void,
  timeout = 2000,
  database = ':memory:',
) {
  let calls = 0;
  const upstream = createServer(async (request, response) => {
    for await (const _ of request) {
      /* Drain the one request without retaining its content. */
    }
    calls++;
    reply(response);
  });
  upstream.listen(0, '127.0.0.1');
  await once(upstream, 'listening');
  const address = upstream.address();
  assert.ok(address && typeof address !== 'string');
  const config = serverSchema.parse({
    ...serverRaw,
    endpoint: `http://127.0.0.1:${address.port}/v1/responses`,
    aiEnabled: true,
    model: 'diagnostic-fixture',
    upstreamTimeoutMs: timeout,
    inputPricePerMillion: 0.01,
    outputPricePerMillion: 0.01,
    dailyBudgetUsd: 1,
  });
  const db = new Database(database);
  const now = Date.now(),
    sid = randomUUID();
  db.run(
    'INSERT INTO sessions(id,token,subject,ipkey,created,expires,admitted,reservation,policy) VALUES(?,?,?,?,?,?,?,?,?)',
    sid,
    randomUUID(),
    randomUUID(),
    randomUUID(),
    now,
    now + 86400000,
    now + 60000,
    now + 60000,
    config.policyVersion,
  );
  const session = db.get('SELECT * FROM sessions WHERE id=?', sid);
  const jobs = new Jobs(db, config, securitySchema.parse(securityRaw), createProvider(config));
  const input: AiInput = {
    stage: 'local',
    operationId: randomUUID(),
    expectedSessionId: sid,
    facts: [],
    findingIds: [],
    sceneIds: ['identity'],
    policyVersion: config.policyVersion,
  };
  const read = () => jobs.publicJob(db.get('SELECT * FROM jobs WHERE id=?', input.operationId));
  const terminal = async () => {
    for (let i = 0; i < 300; i++) {
      const job = read();
      if (job.status !== 'running') return job;
      await delay(10);
    }
    throw new Error('Fixture did not finish');
  };
  return {
    jobs,
    db,
    config,
    session,
    input,
    read,
    terminal,
    calls: () => calls,
    async close() {
      jobs.close();
      upstream.closeAllConnections();
      await new Promise<void>((resolve, reject) =>
        upstream.close((error) => (error ? reject(error) : resolve())),
      );
      db.close();
    },
  };
}

for (const [status, code] of [
  [400, 'AI_REQUEST'],
  [401, 'AI_AUTH'],
  [403, 'AI_ACCESS'],
  [404, 'AI_MODEL'],
  [422, 'AI_REQUEST'],
  [429, 'AI_RATE_LIMIT'],
  [500, 'AI_UPSTREAM'],
  [503, 'AI_UPSTREAM'],
] as const) {
  test(`HTTP ${status} is a definite ${code}, survives reads and never resubmits`, async () => {
    const x = await fixture((response) => {
      response.statusCode = status;
      response.end('{"error":{"message":"private-provider-body sk-proj-DO-NOT-RETURN"}}');
    });
    try {
      x.jobs.create(x.session, x.input);
      const job = await x.terminal();
      assert.equal(job.status, 'failed');
      assert.equal(job.errorCode, 'AI_UPSTREAM');
      assert.equal(x.db.get('SELECT error_code FROM jobs').error_code, code);
      assert.equal(job.remainingMs, 0);
      assert.equal(job.result, undefined);
      const budget = x.db.get('SELECT calls,budget FROM sessions');
      assert.equal(
        x.jobs.create(x.session, { ...x.input, operationId: randomUUID() }).errorCode,
        'AI_UPSTREAM',
      );
      assert.equal(x.read().errorCode, 'AI_UPSTREAM');
      assert.deepEqual(x.db.get('SELECT calls,budget FROM sessions'), budget);
      assert.equal(x.calls(), 1);
      assert.doesNotMatch(
        JSON.stringify(x.db.all('SELECT * FROM jobs')),
        /private-provider-body|sk-proj/,
      );
    } finally {
      await x.close();
    }
  });
}

test('a rejected HTTP request does not wait for a stalled error body and become uncertain', async () => {
  const x = await fixture((response) => {
    response.statusCode = 429;
    response.write('{"error":');
  }, 1000);
  try {
    x.jobs.create(x.session, x.input);
    const job = await x.terminal();
    assert.equal(job.status, 'failed');
    assert.equal(job.errorCode, 'AI_UPSTREAM');
    assert.equal(x.calls(), 1);
  } finally {
    await x.close();
  }
});

for (const [body, expected] of [
  [{ status: 'failed', error: { message: 'private-error' } }, 'AI_UPSTREAM'],
  [{ status: 'incomplete', incomplete_details: { reason: 'content_filter' } }, 'AI_REFUSED'],
  [
    { status: 'completed', output: [{ content: [{ type: 'refusal', refusal: 'private-error' }] }] },
    'AI_REFUSED',
  ],
] as const) {
  test(`known Responses terminal status reports ${expected} without a second generation`, async () => {
    const x = await fixture((response) => response.end(JSON.stringify(body)));
    try {
      x.jobs.create(x.session, x.input);
      const job = await x.terminal();
      assert.equal(job.status, 'failed');
      assert.equal(job.errorCode, 'AI_UPSTREAM');
      assert.doesNotMatch(JSON.stringify(job), /private-error/);
      assert.equal(x.jobs.create(x.session, x.input).errorCode, 'AI_UPSTREAM');
      assert.equal(x.calls(), 1);
    } finally {
      await x.close();
    }
  });
}

test('a real upstream deadline remains uncertain with a specific timeout cause', async () => {
  const x = await fixture((response) => response.write('{'), 100);
  try {
    x.jobs.create(x.session, x.input);
    const job = await x.terminal();
    assert.equal(job.status, 'uncertain');
    assert.equal(job.errorCode, 'AI_CONNECTION');
    assert.equal(x.jobs.create(x.session, x.input).errorCode, 'AI_CONNECTION');
    assert.equal(x.calls(), 1);
  } finally {
    await x.close();
  }
});

test('a broken upstream transport is distinguished from a timeout and explicit rejection', async () => {
  const x = await fixture((response) => {
    response.setHeader('content-length', '2000');
    response.write('{');
    setImmediate(() => response.destroy());
  });
  try {
    x.jobs.create(x.session, x.input);
    const job = await x.terminal();
    assert.equal(job.status, 'uncertain');
    assert.equal(job.errorCode, 'AI_CONNECTION');
    assert.equal(x.calls(), 1);
  } finally {
    await x.close();
  }
});

test('running jobs expose the actual remaining upstream deadline, bounded by session expiry', async () => {
  const x = await fixture((response) => response.write('{'), 120000);
  try {
    const job = x.jobs.create(x.session, x.input);
    assert.ok(job.remainingMs > 45000 && job.remainingMs <= 120000);
    const row = x.db.get('SELECT * FROM jobs');
    const bounded = x.jobs.publicJob({ ...row, expires: Date.now() + 3000 });
    assert.ok(bounded.remainingMs > 0 && bounded.remainingMs <= 3000);
    assert.equal(x.jobs.publicJob({ ...row, status: 'accepted' }).remainingMs, 0);
    assert.equal(x.jobs.publicJob({ ...row, created: Date.now() - 120001 }).remainingMs, 0);
  } finally {
    await x.close();
  }
});

test('restart preserves known failure diagnostics but never gives interrupted jobs another generation deadline', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'peach-ai-diagnostics-'));
  const path = join(directory, 'session.sqlite');
  let requests = 0;
  const x = await fixture(
    (response) => {
      if (++requests === 1) {
        response.statusCode = 401;
        response.end('private-body');
      } else response.write('{');
    },
    120000,
    path,
  );
  let closed = false;
  try {
    x.jobs.create(x.session, x.input);
    assert.equal((await x.terminal()).errorCode, 'AI_UPSTREAM');
    const network: AiInput = {
      ...x.input,
      operationId: randomUUID(),
      stage: 'network',
      sceneIds: ['network'],
    };
    assert.equal(x.jobs.create(x.session, network).status, 'running');
    await x.close();
    closed = true;
    const db = new Database(path);
    let callsAfterRestart = 0;
    const jobs = new Jobs(db, x.config, securitySchema.parse(securityRaw), async () => {
      callsAfterRestart++;
      throw new Error('Must never resubmit');
    });
    try {
      const known = jobs.publicJob(db.get('SELECT * FROM jobs WHERE id=?', x.input.operationId));
      assert.equal(known.status, 'failed');
      assert.equal(known.errorCode, 'AI_UPSTREAM');
      assert.equal(known.remainingMs, 0);
      const interrupted = jobs.publicJob(
        db.get('SELECT * FROM jobs WHERE id=?', network.operationId),
      );
      assert.equal(interrupted.status, 'uncertain');
      assert.equal(interrupted.errorCode, undefined);
      assert.equal(interrupted.remainingMs, 0);
      assert.equal(jobs.create(x.session, network).status, 'uncertain');
      assert.equal(callsAfterRestart, 0);
      const raw = db.get('SELECT * FROM jobs WHERE id=?', network.operationId);
      assert.equal(jobs.publicJob({ ...raw, error_code: 'private-body' }).errorCode, undefined);
    } finally {
      jobs.close();
      db.close();
    }
  } finally {
    if (!closed) await x.close();
    rmSync(directory, { recursive: true, force: true });
  }
});
