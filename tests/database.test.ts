import test from 'node:test';
import assert from 'node:assert/strict';
import { Database } from '../apps/server/src/sessions/database';

test('explicit report cleanup is repeatable and keeps quota until its own expiry', () => {
  const db = new Database(':memory:');
  try {
    const now = Date.now(), expires = now + 60000;
    db.run('INSERT INTO sessions(id,token,subject,ipkey,created,expires,admitted,reservation,started,policy) VALUES(?,?,?,?,?,?,?,?,?,?)',
      'active', 'token', 'subject', 'ip', now, expires, expires, expires, 1, 'fixture');
    db.run('INSERT INTO jobs(id,sid,stage,status,input_hash,created,expires,reserved) VALUES(?,?,?,?,?,?,?,?)',
      'job', 'active', 'local', 'accepted', 'hash', now, expires, 0.01);
    db.run('INSERT INTO quota(key,sid,expires) VALUES(?,?,?)', 'quota', 'active', expires);
    db.removeSession('active');
    db.removeSession('active');
    assert.equal(db.get('SELECT count(*) n FROM sessions')?.n, 0);
    assert.equal(db.get('SELECT count(*) n FROM jobs')?.n, 0);
    assert.equal(db.get('SELECT count(*) n FROM quota')?.n, 1);
    db.sweep(expires);
    assert.equal(db.get('SELECT count(*) n FROM quota')?.n, 0);
  } finally { db.close(); }
});
test('transaction failure rolls back all writes and leaves connection usable', () => {
  const db = new Database(':memory:');
  try {
    assert.throws(() => db.atomic(() => {
      db.run('INSERT INTO daily(day,reserved) VALUES(?,?)', '2026-11-05', 1);
      throw new Error('interrupted');
    }));
    assert.equal(db.get('SELECT count(*) n FROM daily')?.n, 0);
    db.atomic(() => db.run('INSERT INTO daily(day,reserved) VALUES(?,?)', '2026-11-05', 2));
    assert.equal(db.get('SELECT reserved FROM daily')?.reserved, 2);
  } finally { db.close(); }
});
