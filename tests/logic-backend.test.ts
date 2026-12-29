import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { setImmediate as nextTurn } from 'node:timers/promises';
import { Jobs } from '../apps/server/src/ai/jobs';
import { Database } from '../apps/server/src/sessions/database';
import { serverSchema, securitySchema } from '../packages/config/server';
import type { AiInput, Narration } from '../packages/contracts';
import type { Provider } from '../apps/server/src/ai/provider';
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

function fixture(provider: Provider, lifespan = 60_000, upstreamTimeoutMs = 10_000) {
  const db = new Database(':memory:');
  const config = serverSchema.parse({
    ...serverRaw,
    aiEnabled: true,
    model: 'logic-fixture',
    upstreamTimeoutMs,
    inputPricePerMillion: 0.1,
    outputPricePerMillion: 0.5,
    dailyBudgetUsd: 1,
  });
  const security = securitySchema.parse(securityRaw);
  const now = Date.now(),
    id = randomUUID();
  db.run(
    'INSERT INTO sessions(id,token,subject,ipkey,created,expires,admitted,reservation,policy) VALUES(?,?,?,?,?,?,?,?,?)',
    id,
    randomUUID(),
    randomUUID(),
    randomUUID(),
    now,
    now + lifespan,
    now + lifespan,
    now + lifespan,
    config.policyVersion,
  );
  const session = db.get('SELECT * FROM sessions WHERE id=?', id);
  const jobs = new Jobs(db, config, security, provider);
  const input = (stage: AiInput['stage'] = 'local'): AiInput => ({
    stage,
    operationId: randomUUID(),
    facts: [],
    findingIds: [],
    sceneIds:
      stage === 'local'
        ? ['identity']
        : stage === 'permissions'
          ? ['permissions_summary']
          : [stage],
    policyVersion: config.policyVersion,
  });
  return {
    db,
    jobs,
    session,
    config,
    input,
    close() {
      jobs.close();
      db.close();
    },
  };
}

for (const boundary of ['upstream', 'session'] as const)
  for (const offset of [-1, 0, 1])
    test(`the ${boundary} result boundary at deadline ${offset < 0 ? '-' : '+'} ${Math.abs(offset)} ms is enforced even before a delayed timer fires`, async () => {
      const realNow = Date.now;
      let now = realNow();
      Date.now = () => now;
      let release!: (value: Narration) => void;
      let calls = 0;
      const x = fixture(
        async () => {
          calls++;
          return new Promise<Narration>((resolve) => {
            release = resolve;
          });
        },
        boundary === 'session' ? 5_000 : 60_000,
      );
      try {
        const input = x.input();
        const job = x.jobs.create(x.session, input);
        await nextTurn();
        const billing = x.db.get('SELECT calls,budget FROM sessions WHERE id=?', x.session.id);
        const daily = x.db.all('SELECT * FROM daily');
        now += (boundary === 'session' ? 5_000 : 10_000) + offset;
        release(answer(input));
        await nextTurn();
        const row = x.db.get('SELECT * FROM jobs WHERE id=?', job.id);
        const expected = offset < 0 ? 'accepted' : 'uncertain';
        assert.equal(row.status, expected);
        if (offset < 0) assert.deepEqual(JSON.parse(row.result), answer(input));
        else assert.equal(row.result, null);
        assert.equal(x.jobs.running.size, 0);
        assert.deepEqual(
          x.db.get('SELECT calls,budget FROM sessions WHERE id=?', x.session.id),
          billing,
        );
        assert.deepEqual(x.db.all('SELECT * FROM daily'), daily);
        if (boundary === 'upstream') {
          assert.equal(
            x.jobs.create(x.session, { ...input, operationId: randomUUID() }).status,
            expected,
          );
          assert.equal(calls, 1, 'replay cannot launch a second paid operation');
        }
      } finally {
        Date.now = realNow;
        x.close();
      }
    });

test('a provider is not dispatched when its scheduled microtask starts after session expiry', async () => {
  const realNow = Date.now;
  let now = realNow();
  Date.now = () => now;
  let calls = 0;
  const x = fixture(async (input) => {
    calls++;
    return answer(input);
  }, 1_000);
  try {
    const job = x.jobs.create(x.session, x.input());
    now += 1_001;
    await nextTurn();
    assert.equal(calls, 0);
    assert.equal(x.db.get('SELECT status FROM jobs WHERE id=?', job.id).status, 'uncertain');
    assert.equal(
      x.db.get('SELECT calls FROM sessions').calls,
      1,
      'the original reservation stays conservative',
    );
  } finally {
    Date.now = realNow;
    x.close();
  }
});

for (const action of ['cancel', 'close'] as const)
  test(`${action} before the provider microtask prevents dispatch`, async () => {
    let calls = 0;
    const x = fixture(async (input) => {
      calls++;
      return answer(input);
    });
    try {
      x.jobs.create(x.session, x.input());
      if (action === 'cancel') x.jobs.cancel(x.session.id);
      else x.jobs.close();
      await nextTurn();
      assert.equal(calls, 0);
      assert.equal(x.jobs.running.size, 0);
      assert.equal(x.db.get('SELECT result FROM jobs').result, null);
      assert.equal(x.db.get('SELECT calls FROM sessions').calls, 1);
    } finally {
      x.close();
    }
  });

test('a cancelled old job cannot overwrite or detach a replacement session using the same operation ID', async () => {
  let release!: (value: Narration) => void;
  let signal!: AbortSignal;
  let calls = 0;
  const x = fixture(async (_input, incoming) => {
    calls++;
    signal = incoming;
    return new Promise<Narration>((resolve) => {
      release = resolve;
    });
  });
  try {
    const input = x.input();
    x.jobs.create(x.session, input);
    x.jobs.cancel(x.session.id);
    x.db.removeSession(x.session.id);
    const id = randomUUID(),
      now = Date.now(),
      expires = now + 60_000;
    x.db.run(
      'INSERT INTO sessions(id,token,subject,ipkey,created,expires,admitted,reservation,policy) VALUES(?,?,?,?,?,?,?,?,?)',
      id,
      randomUUID(),
      randomUUID(),
      randomUUID(),
      now,
      expires,
      expires,
      expires,
      x.config.policyVersion,
    );
    const replacement = x.db.get('SELECT * FROM sessions WHERE id=?', id);
    const next = x.jobs.create(replacement, input);
    await nextTurn();
    assert.equal(calls, 1, 'the cancelled operation must not dispatch; only its replacement runs');
    assert.equal(x.db.get('SELECT status,sid FROM jobs WHERE id=?', next.id).status, 'running');
    assert.equal(x.db.get('SELECT sid FROM jobs WHERE id=?', next.id).sid, replacement.id);
    assert.equal(x.jobs.running.size, 1, 'the old finally must retain the new controller');
    x.jobs.cancel(replacement.id);
    assert.equal(signal.aborted, true, 'replacement cancellation must still reach its adapter');
    release(answer(input));
    await nextTurn();
    assert.equal(x.db.get('SELECT status FROM jobs WHERE id=?', next.id).status, 'uncertain');
    assert.equal(x.db.get('SELECT result FROM jobs WHERE id=?', next.id).result, null);
    assert.equal(x.db.get('SELECT calls FROM sessions WHERE id=?', replacement.id).calls, 1);
  } finally {
    release?.(answer(x.input()));
    x.close();
  }
});

test('a storage failure after reservation writes rolls back quota, daily cost and session counters before retry', async () => {
  let calls = 0;
  const x = fixture(async (input) => {
    calls++;
    return answer(input);
  });
  try {
    const input = x.input();
    const before = x.db.get('SELECT * FROM sessions WHERE id=?', x.session.id);
    x.db.db.exec(
      "CREATE TRIGGER fail_job BEFORE INSERT ON jobs BEGIN SELECT RAISE(ABORT, 'injected-storage-failure'); END",
    );
    assert.throws(() => x.jobs.create(x.session, input), /injected-storage-failure/);
    await nextTurn();
    assert.equal(calls, 0);
    assert.equal(x.jobs.running.size, 0);
    assert.deepEqual(x.db.get('SELECT * FROM sessions WHERE id=?', x.session.id), before);
    for (const table of ['jobs', 'daily', 'quota'])
      assert.equal(x.db.get(`SELECT count(*) n FROM ${table}`).n, 0, table);
    x.db.db.exec('DROP TRIGGER fail_job');
    const job = x.jobs.create(x.session, input);
    await nextTurn();
    assert.equal(x.db.get('SELECT status FROM jobs WHERE id=?', job.id).status, 'accepted');
    assert.equal(calls, 1);
    assert.equal(x.db.get('SELECT calls FROM sessions').calls, 1);
    assert.equal(
      x.db.get('SELECT reserved FROM daily').reserved,
      x.db.get('SELECT budget FROM sessions').budget,
    );
    assert.equal(x.db.get('SELECT count(*) n FROM quota').n, 2);
  } finally {
    x.close();
  }
});
