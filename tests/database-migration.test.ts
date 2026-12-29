import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Database } from '../apps/server/src/sessions/database';

const addSession = (db: Database, id: string, expires: number) => {
  db.run(
    'INSERT INTO sessions(id,token,subject,ipkey,created,expires,admitted,reservation,started,policy) VALUES(?,?,?,?,?,?,?,?,?,?)',
    id,
    id,
    'subject',
    'ipkey',
    Date.now(),
    expires,
    expires,
    expires,
    1,
    'policy',
  );
};
const addJob = (db: Database, id: string, sid: string, expires: number) => {
  db.run(
    'INSERT INTO jobs(id,sid,stage,status,input_hash,created,expires,reserved) VALUES(?,?,?,?,?,?,?,?)',
    id,
    sid,
    'local',
    'running',
    'hash',
    Date.now(),
    expires,
    0.01,
  );
};

test('SQLite sweep deletes expired report children and keeps independent live quota', () => {
  const db = new Database(':memory:');
  try {
    const now = Date.now();
    addSession(db, 'expired', now - 1);
    addJob(db, 'expired-job', 'expired', now + 60000);
    db.run(
      'INSERT INTO challenges(id,subject,action,sid,challenge,expires) VALUES(?,?,?,?,?,?)',
      'challenge',
      'subject',
      'renew',
      'expired',
      '{}',
      now + 60000,
    );
    db.run('INSERT INTO quota(key,sid,expires) VALUES(?,?,?)', 'quota', 'expired', now + 60000);
    db.sweep(now);
    assert.equal(db.get('SELECT count(*) n FROM sessions').n, 0);
    assert.equal(db.get('SELECT count(*) n FROM jobs').n, 0);
    assert.equal(db.get('SELECT count(*) n FROM challenges').n, 0);
    assert.equal(db.get('SELECT count(*) n FROM quota').n, 1);
  } finally {
    db.close();
  }
});

test('SQLite startup fences unfinished work and removes expired records before recovery', () => {
  const directory = mkdtempSync(join(tmpdir(), 'airisu-db-'));
  const path = join(directory, 'session.sqlite');
  try {
    let db = new Database(path);
    const now = Date.now();
    addSession(db, 'live', now + 60000);
    addJob(db, 'live-job', 'live', now + 60000);
    addSession(db, 'expired', now - 1);
    addJob(db, 'expired-job', 'expired', now - 1);
    db.close();
    db = new Database(path);
    assert.equal(db.get('SELECT status FROM jobs WHERE id=?', 'live-job').status, 'uncertain');
    assert.equal(db.get('SELECT count(*) n FROM sessions').n, 1);
    assert.equal(db.get('SELECT count(*) n FROM jobs').n, 1);
    db.close();
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('SQLite migration adds version metadata to old databases without rewriting results', () => {
  const directory = mkdtempSync(join(tmpdir(), 'airisu-migration-'));
  const path = join(directory, 'session.sqlite');
  try {
    const old = new DatabaseSync(path);
    old.exec(
      'CREATE TABLE jobs(id TEXT PRIMARY KEY,sid TEXT NOT NULL,stage TEXT NOT NULL,status TEXT NOT NULL,input_hash TEXT NOT NULL,result TEXT,created INTEGER NOT NULL,expires INTEGER NOT NULL,reserved REAL NOT NULL,UNIQUE(sid,stage))',
    );
    old
      .prepare('INSERT INTO jobs VALUES(?,?,?,?,?,?,?,?,?)')
      .run(
        'completed',
        'session',
        'local',
        'accepted',
        'hash',
        '{"scenes":[]}',
        Date.now(),
        Date.now() + 60000,
        0.01,
      );
    old.close();
    const db = new Database(path);
    const fields = db.all('PRAGMA table_info(jobs)').map((x) => x.name);
    for (const name of ['prompt_hash', 'model', 'policy_version', 'error_code'])
      assert.ok(fields.includes(name));
    assert.equal(db.get('SELECT result FROM jobs').result, '{"scenes":[]}');
    db.close();
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
