import { sessionLifetime } from './session-lifetime';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { indexedDB } from 'fake-indexeddb';
import { newId, type Session } from '../packages/contracts';
import { CheckpointRepository } from '../apps/web/src/recovery/repository';
Object.defineProperty(globalThis, 'indexedDB', { value: indexedDB });
const fixture = (): Session => ({
  id: newId(),
  epoch: 1,
  ...sessionLifetime(),
  stage: 'local',
  localIndex: 0,
  mode: 'standard',
  history: [],
  observations: {},
  findings: [],
  checkpointEnabled: true,
  networkConsent: false,
  aiEverSent: false,
  cleanup: [],
  closed: false,
  seed: 1,
  viewport: { following: false, anchorId: 'block', offsetPx: -40 },
});
async function open() {
  const r = new CheckpointRepository();
  await r.open();
  return r;
}
test('transaction lease admits only one writer; takeover fences the original tab', async () => {
  const a = await open(),
    b = await open();
  try {
    const s = fixture();
    assert.ok(await a.claim(s, true));
    assert.equal(await b.claim(s), false);
    assert.ok(await b.claim(s, true));
    assert.equal(await a.write(s), false);
    assert.ok(await b.write(s));
    assert.equal(await a.owns(s.id), false);
    assert.ok(await b.owns(s.id));
  } finally {
    a.close();
    b.close();
  }
});
test('cleared tombstone prevents both late writes and stale-tab reclaim', async () => {
  const a = await open(),
    b = await open();
  try {
    const s = fixture();
    await a.claim(s, true);
    await a.revoke(s.id);
    assert.equal(await a.write(s), false);
    assert.equal(await b.claim(s, true), false);
    assert.equal((await b.load()).status, 'none');
  } finally {
    a.close();
    b.close();
  }
});
test('local deadline does not slide with writes; expired progress is removed', async () => {
  const r = await open();
  try {
    const s = fixture();
    s.expiresAt = Date.now() + 200;
    await r.claim(s, true);
    s.expiresAt += 50000;
    await r.write(s);
    const c = await r.load();
    assert.equal(c.status, 'candidate');
    await new Promise((r) => setTimeout(r, 210));
    assert.equal((await r.load()).status, 'expired');
    assert.equal((await r.load()).status, 'none');
  } finally {
    r.close();
  }
});
test('release permits prompt-free ownership claim; viewport survives recovery', async () => {
  const a = await open(),
    b = await open();
  try {
    const s = fixture();
    await a.claim(s, true);
    await a.release();
    assert.ok(await b.claim(s));
    const c = await b.load();
    assert.equal(c.status, 'candidate');
    if (c.status === 'candidate') assert.deepEqual(c.session.viewport, s.viewport);
  } finally {
    a.close();
    b.close();
  }
});

test('a new session does not erase the fence for a previously cleared session', async () => {
  const a=await open(), stale=await open();
  try {
    const old=fixture();await a.claim(old,true);await a.revoke(old.id);
    const current=fixture();assert.ok(await a.claim(current,true));
    assert.equal(await stale.claim(old,true),false);
    const c=await a.load();assert.equal(c.status,'candidate');
    if(c.status==='candidate')assert.equal(c.session.id,current.id);
  } finally {a.close();stale.close();}
});
test('accepted narration and stage operation identity are checkpointed for recovery', async () => {
  const r=await open();
  try {
    const s=fixture(), op=newId();
    s.aiStages={local:{operationId:op,jobId:op,status:'accepted'}};
    s.aiNarration={scenes:[{sceneId:'display',intro:'kept intro',outro:'kept outro',factRefs:[],findingRefs:[]}]};
    await r.claim(s,true);
    const c=await r.load();assert.equal(c.status,'candidate');
    if(c.status==='candidate') {
      assert.deepEqual(c.session.aiStages,s.aiStages);
      assert.deepEqual(c.session.aiNarration,s.aiNarration);
    }
  } finally {r.close();}
});

test('taking over retains the newest checkpoint instead of an older recovery-dialog snapshot', async () => {
  const a=await open(),b=await open();
  try {
    const stale=fixture();await a.claim(stale,true);
    await a.write({...stale,stage:'network_gate',localIndex:4});
    assert.ok(await b.claim(stale,true));
    const c=await b.load();assert.equal(c.status,'candidate');
    if(c.status==='candidate')assert.equal(c.session.stage,'network_gate');
  } finally {a.close();b.close();}
});
test('invalid checkpoints reject the write rather than advertising an unrecoverable save', async () => {
  const r=await open();
  try {
    const s=fixture();await r.claim(s,true);
    await assert.rejects(r.write({...s,localIndex:100}));
    const c=await r.load();assert.equal(c.status,'candidate');
    if(c.status==='candidate')assert.equal(c.session.localIndex,0);
  } finally {r.close();}
});
