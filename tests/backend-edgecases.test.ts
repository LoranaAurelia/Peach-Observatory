import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { solveChallenge } from 'altcha-lib';
import { deriveKey } from 'altcha-lib/algorithms/pbkdf2';
import { buildServer } from '../apps/server/src/app';
import { Database } from '../apps/server/src/sessions/database';
import { serverSchema, securitySchema } from '../packages/config/server';
import type { AiInput, Narration } from '../packages/contracts';
import type { Provider } from '../apps/server/src/ai/provider';
import serverRaw from '../config/server.json';
import securityRaw from '../config/security.json';

const origin = 'http://localhost';
const answer = (input: AiInput): Narration => ({ scenes: input.sceneIds.map(sceneId => ({
  sceneId, intro: '这条线索先放在这里。', outro: '咱们继续观察。', factRefs: [], findingRefs: [],
})) });
async function setup(provider?: Provider, maxRequestsPerMinute = 120) {
  const server = serverSchema.parse({ ...serverRaw, aiEnabled: true, model: 'edgecase-fixture',
    inputPricePerMillion: 0.1, outputPricePerMillion: 0.5, dailyBudgetUsd: 1 });
  const security = securitySchema.parse({ ...securityRaw, verificationCost: 1000, maxRequestsPerMinute });
  let calls = 0;
  const box = await buildServer({ server, security, database: ':memory:', development: true,
    secret: 'isolated-edgecase-tests-secret-123456789',
    provider: async (...args) => { calls++; return provider ? provider(...args) : answer(args[0]); },
  });
  type Client = { jar: Map<string,string>; ip: string };
  const client = (ip = '127.0.0.1'): Client => ({ jar: new Map(), ip });
  const request = async (who: Client, path: string, body?: unknown, method = body === undefined ? 'GET' : 'POST') => {
    const result = await box.app.inject({ url: path, method: method as any, remoteAddress: who.ip,
      headers: { origin, host: 'localhost', 'content-type': 'application/json',
        cookie: [...who.jar].map(([k,v]) => `${k}=${v}`).join(';') },
      payload: body === undefined ? undefined : JSON.stringify(body),
    });
    for (const cookie of result.cookies) who.jar.set(cookie.name, cookie.value);
    return result;
  };
  const proof = async (who: Client, action = 'create') => {
    const binding = action === 'renew' ? {expectedSessionId: (await request(who, '/api/ai/session')).json().id} : {};
    const response = await request(who, '/api/verification/challenge', { action, ...binding });
    assert.equal(response.statusCode, 200, response.body);
    const data = response.json();
    const solution = await solveChallenge({ challenge: data.challenge, deriveKey, timeout: 5000 });
    assert.ok(solution);
    return { challengeId: data.id, ...binding, operationId: randomUUID(), solution,
      consent: { accepted: true, policyVersion: server.policyVersion } };
  };
  const admit = async (who: Client) => {
    const response = await request(who, '/api/ai/sessions', await proof(who));
    assert.equal(response.statusCode, 200, response.body);
    return response.json();
  };
  const stage = (name: 'local' | 'network' | 'permissions' | 'summary' = 'local'): AiInput => ({
    stage: name, operationId: randomUUID(), facts: [], findingIds: [],
    sceneIds: name === 'local' ? ['identity'] : name === 'permissions' ? ['permissions_summary'] : [name],
    policyVersion: server.policyVersion,
  });
  return { ...box, client, request, proof, admit, stage, calls: () => calls, config: {server,security} };
}

for (const kind of ['same cookie across IPs', 'shared IPv4 with separate cookies', 'shared IPv6 prefix with separate cookies'] as const) {
  test(`distinct concurrent admissions reserve only one investigation for ${kind}`, async () => {
    const x = await setup();
    try {
      const a = x.client(kind.startsWith('shared IPv6') ? '2001:db8:1234:5678::1' : '198.51.100.1');
      const first = await x.proof(a);
      const b = x.client(kind === 'same cookie across IPs' ? '198.51.100.2'
        : kind.startsWith('shared IPv6') ? '2001:db8:1234:5678::abcd' : a.ip);
      if (kind === 'same cookie across IPs') b.jar = new Map(a.jar);
      const second = await x.proof(b);
      assert.notEqual(first.operationId, second.operationId);
      const replies = await Promise.all([
        x.request(a, '/api/ai/sessions', first), x.request(b, '/api/ai/sessions', second),
      ]);
      assert.deepEqual(replies.map(r => r.statusCode).sort(), [200, 429]);
      assert.equal(replies.find(r => r.statusCode === 429)!.json().code, 'QUOTA');
      assert.equal(x.db.get('SELECT COUNT(*) n FROM sessions').n, 1);
      assert.equal(x.db.get('SELECT COUNT(*) n FROM challenges WHERE consumed=1').n, 1);
      assert.equal(x.db.get('SELECT COUNT(*) n FROM quota').n, 2);
      assert.equal(x.calls(), 0);
    } finally { await x.app.close(); }
  });
}

test('concurrent distinct stages cannot reserve twice while one stage is running; cancel retains costs', async () => {
  let release!: () => void;
  const x = await setup(async input => { await new Promise<void>(resolve => { release = resolve; }); return answer(input); });
  const who = x.client();
  try {
    const session = await x.admit(who);
    const one = x.stage('local'), two = x.stage('network');
    const replies = await Promise.all([
      x.request(who, '/api/ai/stages', one), x.request(who, '/api/ai/stages', two),
    ]);
    assert.deepEqual(replies.map(r => r.statusCode).sort(), [200, 429]);
    const accepted = replies.find(r => r.statusCode === 200)!.json();
    assert.equal(x.calls(), 1);
    const before = x.db.get('SELECT calls,budget FROM sessions');
    const daily = x.db.get('SELECT reserved FROM daily').reserved;
    assert.equal(before.calls, 1);
    assert.ok(before.budget > 0);
    assert.equal(daily, before.budget);
    const cancel = await x.request(who, '/api/ai/cancel', { expectedSessionId: session.id });
    assert.equal(cancel.statusCode, 200);
    assert.equal(x.db.get('SELECT status FROM jobs').status, 'uncertain');
    assert.deepEqual(x.db.get('SELECT calls,budget FROM sessions'), before);
    assert.equal(x.db.get('SELECT reserved FROM daily').reserved, daily);
    release();
    await delay(0);
    assert.equal(x.db.get('SELECT result FROM jobs').result, null);
    const repeated = await x.request(who, '/api/ai/stages', accepted.stage === 'local' ? one : two);
    assert.equal(repeated.json().status, 'uncertain');
    assert.equal(x.calls(), 1);
  } finally { release?.(); await x.app.close(); }
});

test('quota window starts with first paid stage and does not slide on renew, later stages, reads or deletion', async () => {
  const realNow = Date.now;
  let now = realNow();
  Date.now = () => now;
  const x = await setup();
  const who = x.client();
  try {
    const session = await x.admit(who);
    const reservedUntil = x.db.get('SELECT expires FROM quota').expires;
    assert.equal(reservedUntil, now + x.config.security.reservationSeconds * 1000);
    now += 1000;
    const first = await x.request(who, '/api/ai/stages', x.stage());
    assert.equal(first.statusCode, 200);
    await delay(0);
    const expiry = now + x.config.security.quotaWindowSeconds * 1000;
    const originalQuota = x.db.all('SELECT * FROM quota ORDER BY key');
    assert.ok(originalQuota.every(q => q.expires === expiry));
    now += 1000;
    assert.equal((await x.request(who, '/api/verification/renew', await x.proof(who, 'renew'))).statusCode, 200);
    assert.equal((await x.request(who, '/api/ai/stages', x.stage('network'))).statusCode, 200);
    await delay(0);
    assert.equal((await x.request(who, '/api/ai/session')).statusCode, 200);
    assert.deepEqual(x.db.all('SELECT * FROM quota ORDER BY key'), originalQuota);
    assert.equal((await x.request(who, '/api/session', {expectedSessionId: session.id}, 'DELETE')).statusCode, 200);
    assert.deepEqual(x.db.all('SELECT * FROM quota ORDER BY key'), originalQuota);
    assert.equal((await x.request(who, '/api/verification/challenge', {action:'create'})).statusCode, 429);
    now = expiry;
    assert.equal((await x.request(who, '/api/verification/challenge', {action:'create'})).statusCode, 200);
  } finally { Date.now = realNow; await x.app.close(); }
});

test('rate bucket recovers at its fixed minute boundary without extending the window on rejected requests', async () => {
  const realNow = Date.now;
  let now = realNow();
  Date.now = () => now;
  const x = await setup(undefined, 4), who = x.client();
  try {
    const start = now;
    for (let i=0;i<4;i++) assert.equal((await x.request(who, '/api/observe/network', {consent:true})).statusCode, 200);
    now = start + 59000;
    assert.equal((await x.request(who, '/api/observe/network', {consent:true})).statusCode, 429);
    now = start + 60000;
    assert.equal((await x.request(who, '/api/observe/network', {consent:true})).statusCode, 200);
  } finally { Date.now = realNow; await x.app.close(); }
});

test('failed provider validation consumes its original reservation and repeated stage cannot generate again', async () => {
  const x = await setup(async () => ({scenes:[]}) as Narration), who = x.client();
  try {
    await x.admit(who);
    const body = x.stage();
    const first = await x.request(who, '/api/ai/stages', body);
    assert.equal(first.statusCode, 200);
    await delay(0);
    const reservation = x.db.get('SELECT calls,budget FROM sessions');
    const job = (await x.request(who, '/api/ai/stages/' + first.json().id)).json();
    assert.equal(job.status, 'failed');
    assert.equal(job.result, undefined);
    const repeated = await x.request(who, '/api/ai/stages', {...body,operationId:randomUUID()});
    assert.equal(repeated.json().id, job.id);
    assert.equal(repeated.json().status, 'failed');
    assert.deepEqual(x.db.get('SELECT calls,budget FROM sessions'), reservation);
    assert.equal(x.calls(), 1);
  } finally { await x.app.close(); }
});

test('corrupt SQLite file fails closed without replacing the existing bytes', () => {
  const dir = mkdtempSync(join(tmpdir(), 'airisu-corrupt-db-'));
  const path = join(dir, 'session.sqlite');
  const original = Buffer.from('This is deliberately not a SQLite database. Preserve this test fixture.');
  writeFileSync(path, original);
  try {
    assert.throws(() => new Database(path), /database|file|malformed/i);
    assert.deepEqual(readFileSync(path), original);
  } finally { rmSync(dir, {recursive:true,force:true}); }
});

test('invalid stored result fails closed and cannot cause a replacement paid request', async () => {
  const x = await setup(), who = x.client();
  try {
    await x.admit(who);
    const body = x.stage();
    const first = await x.request(who, '/api/ai/stages', body);
    await delay(0);
    const budget = x.db.get('SELECT budget,calls FROM sessions');
    x.db.run('UPDATE jobs SET result=? WHERE id=?', '{invalid', first.json().id);
    const recovered = await x.request(who, '/api/ai/session');
    assert.equal(recovered.statusCode, 500);
    assert.deepEqual(recovered.json(), {code:'UNKNOWN'});
    const repeated = await x.request(who, '/api/ai/stages', body);
    assert.equal(repeated.statusCode, 500);
    assert.equal(x.calls(), 1);
    assert.deepEqual(x.db.get('SELECT budget,calls FROM sessions'), budget);
  } finally { await x.app.close(); }
});

test('expiry cancels running work, removes report rows and retains worst-case billing reservation', async () => {
  let release!: () => void;
  let signal!: AbortSignal;
  const x = await setup(async (input, incoming) => {
    signal = incoming;
    await new Promise<void>(resolve => { release = resolve; });
    return answer(input);
  }), who = x.client();
  try {
    const proof = await x.proof(who);
    const expiresAt = Date.now() + 250;
    const admitted = await x.request(who, '/api/ai/sessions', {...proof,localExpiresAt:expiresAt});
    assert.equal(admitted.statusCode, 200);
    assert.equal((await x.request(who, '/api/ai/stages', x.stage())).statusCode, 200);
    const reservation = x.db.get('SELECT reserved FROM daily').reserved;
    assert.ok(reservation > 0);
    await delay(Math.max(0, expiresAt-Date.now()) + 40);
    assert.equal(signal.aborted,true);
    assert.equal(x.db.get('SELECT COUNT(*) n FROM sessions').n,0);
    assert.equal(x.db.get('SELECT COUNT(*) n FROM jobs').n,0);
    assert.equal(x.db.get('SELECT COUNT(*) n FROM challenges').n,0);
    assert.equal(x.db.get('SELECT COUNT(*) n FROM quota WHERE expires>?',Date.now()).n,2);
    assert.equal(x.db.get('SELECT reserved FROM daily').reserved,reservation);
    release();
    await delay(0);
    assert.equal(x.db.get('SELECT COUNT(*) n FROM jobs').n,0);
    assert.equal(x.calls(),1);
  } finally { release?.(); await x.app.close(); }
});

test('global concurrent limit admits only available slots and charges a rejected client only after retry', async () => {
  const releases = new Map<string,()=>void>();
  const x = await setup(async input => {
    await new Promise<void>(resolve => {releases.set(input.operationId,resolve);});
    return answer(input);
  });
  const clients = Array.from({length:4},(_,i)=>x.client(`198.51.100.${i+1}`));
  const inputs = clients.map(()=>x.stage());
  try {
    const sessions = [];
    for(const client of clients) sessions.push(await x.admit(client));
    const replies = await Promise.all(clients.map((client,i)=>x.request(client,'/api/ai/stages',inputs[i])));
    assert.deepEqual(replies.map(r=>r.statusCode).sort(),[200,200,200,429]);
    const rejected = replies.findIndex(r=>r.statusCode===429);
    const first = replies.findIndex(r=>r.statusCode===200);
    assert.equal(x.calls(),3);
    assert.equal(x.db.get('SELECT calls FROM sessions WHERE id=?',sessions[rejected].id).calls,0);
    assert.equal(x.db.get('SELECT COUNT(*) n FROM jobs').n,3);
    assert.equal((await x.request(clients[first],'/api/ai/cancel',{expectedSessionId:sessions[first].id})).statusCode,200);
    assert.equal((await x.request(clients[rejected],'/api/ai/stages',inputs[rejected])).statusCode,200);
    assert.equal(x.calls(),4);
    assert.equal(x.db.get('SELECT calls FROM sessions WHERE id=?',sessions[rejected].id).calls,1);
  } finally {
    for(const release of releases.values()) release();
    await delay(0);
    await x.app.close();
  }
});

test('old policy cannot consume a proof or allocate new paid work', async () => {
  const x = await setup(), who = x.client();
  try {
    const proof = await x.proof(who);
    const refused = await x.request(who,'/api/ai/sessions',{...proof,consent:{accepted:true,policyVersion:'old-policy'}});
    assert.equal(refused.statusCode,409);
    assert.equal(refused.json().code,'CONSENT');
    assert.equal(x.db.get('SELECT consumed FROM challenges WHERE id=?',proof.challengeId).consumed,0);
    assert.equal(x.db.get('SELECT COUNT(*) n FROM quota').n,0);
    assert.equal((await x.request(who,'/api/ai/sessions',proof)).statusCode,200);
    const body = x.stage();
    const old = await x.request(who,'/api/ai/stages',{...body,policyVersion:'old-policy'});
    assert.equal(old.statusCode,409);
    assert.equal(old.json().code,'CONSENT');
    assert.equal(x.calls(),0);
    assert.equal(x.db.get('SELECT calls FROM sessions').calls,0);
    assert.equal((await x.request(who,'/api/ai/stages',body)).statusCode,200);
    await delay(0);
    assert.equal(x.calls(),1);
  } finally {await x.app.close();}
});

test('another admitted session cannot read a known job or reuse its operation identity', async () => {
  const x = await setup(), a=x.client('198.51.100.1'), b=x.client('198.51.100.2');
  try {
    await x.admit(a); const bSession=await x.admit(b);
    const body=x.stage();
    const job=await x.request(a,'/api/ai/stages',body);
    await delay(0);
    assert.equal((await x.request(b,'/api/ai/stages/'+job.json().id)).statusCode,404);
    const collision=await x.request(b,'/api/ai/stages',body);
    assert.equal(collision.statusCode,409);
    assert.equal(collision.json().code,'STALE');
    assert.equal(x.db.get('SELECT calls FROM sessions WHERE id=?',bSession.id).calls,0);
    assert.equal(x.calls(),1);
  } finally {await x.app.close();}
});

test('renewal is bound to the page session before issuing or consuming proof', async () => {
  const x = await setup(), a = x.client('198.51.100.1'), b = x.client('198.51.100.2');
  try {
    const aSession = await x.admit(a), bSession = await x.admit(b);
    // The stale page belongs to A, but the shared browser cookie now identifies B.
    x.db.run('UPDATE sessions SET admitted=0 WHERE id=?', bSession.id);
    const before = x.db.get('SELECT * FROM sessions WHERE id=?', bSession.id);
    const challenges = x.db.get('SELECT COUNT(*) n FROM challenges').n;
    const quota = x.db.all('SELECT * FROM quota ORDER BY key');
    const staleChallenge = await x.request(b, '/api/verification/challenge', {
      action:'renew', expectedSessionId:aSession.id,
    });
    assert.equal(staleChallenge.statusCode, 409);
    assert.equal(staleChallenge.cookies.length, 0);
    assert.equal(x.db.get('SELECT COUNT(*) n FROM challenges').n, challenges);
    assert.deepEqual(x.db.get('SELECT * FROM sessions WHERE id=?', bSession.id), before);
    const unboundChallenge = await x.request(b, '/api/verification/challenge', {action:'renew'});
    assert.equal(unboundChallenge.statusCode, 400);
    const proof = await x.proof(b, 'renew');
    const staleRenewal = await x.request(b, '/api/verification/renew', {...proof,expectedSessionId:aSession.id});
    assert.equal(staleRenewal.statusCode, 409);
    assert.equal(x.db.get('SELECT consumed FROM challenges WHERE id=?', proof.challengeId).consumed, 0);
    assert.deepEqual(x.db.get('SELECT * FROM sessions WHERE id=?', bSession.id), before);
    const {expectedSessionId: _binding, ...unbound} = proof;
    assert.equal((await x.request(b, '/api/verification/renew', unbound)).statusCode, 400);
    assert.equal(x.db.get('SELECT consumed FROM challenges WHERE id=?', proof.challengeId).consumed, 0);
    const known = await x.request(b, '/api/verification/renew', proof);
    assert.equal(known.statusCode, 200, known.body);
    assert.equal(known.json().id, bSession.id);
    assert.equal(known.json().expiresAt, bSession.expiresAt);
    assert.ok(known.json().admittedUntil > Date.now());
    assert.deepEqual(x.db.all('SELECT * FROM quota ORDER BY key'), quota);
    assert.equal(x.calls(), 0);
  } finally {await x.app.close();}
});
