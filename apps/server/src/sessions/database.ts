import { DatabaseSync } from 'node:sqlite';
import { closeSync, constants, fchmodSync, mkdirSync, openSync } from 'node:fs';
import { dirname } from 'node:path';
export class Database {
  db: DatabaseSync;
  constructor(path: string) {
    if (path !== ':memory:') {
      mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
      // SQLite otherwise inherits a typical 022 umask and creates a world-
      // readable file when runtime/ already exists with broader permissions.
      // Create/tighten the file before any session data or journal is written;
      // never alter the permissions of an existing, potentially shared parent.
      const fd = openSync(path, constants.O_CREAT | constants.O_RDWR, 0o600);
      try {
        fchmodSync(fd, 0o600);
      } finally {
        closeSync(fd);
      }
    }
    this.db = new DatabaseSync(path);
    this.db
      .exec(`PRAGMA foreign_keys=ON; PRAGMA secure_delete=ON; PRAGMA journal_mode=DELETE; PRAGMA busy_timeout=5000;
 CREATE TABLE IF NOT EXISTS sessions(id TEXT PRIMARY KEY,token TEXT UNIQUE NOT NULL,subject TEXT NOT NULL,ipkey TEXT NOT NULL,created INTEGER NOT NULL,expires INTEGER NOT NULL,admitted INTEGER NOT NULL,reservation INTEGER NOT NULL,started INTEGER NOT NULL DEFAULT 0,calls INTEGER NOT NULL DEFAULT 0,budget REAL NOT NULL DEFAULT 0,policy TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS challenges(id TEXT PRIMARY KEY,subject TEXT NOT NULL,action TEXT NOT NULL,sid TEXT,challenge TEXT NOT NULL,expires INTEGER NOT NULL,consumed INTEGER NOT NULL DEFAULT 0,operation TEXT,session_created TEXT);
 CREATE TABLE IF NOT EXISTS quota(key TEXT PRIMARY KEY,sid TEXT NOT NULL,expires INTEGER NOT NULL);
 CREATE TABLE IF NOT EXISTS jobs(id TEXT PRIMARY KEY,sid TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,stage TEXT NOT NULL,status TEXT NOT NULL,input_hash TEXT NOT NULL,result TEXT,created INTEGER NOT NULL,expires INTEGER NOT NULL,reserved REAL NOT NULL,UNIQUE(sid,stage));
 CREATE TABLE IF NOT EXISTS daily(day TEXT PRIMARY KEY,reserved REAL NOT NULL DEFAULT 0);`);
    // Add metadata without altering existing reports or replaying paid work.
    const columns = new Set(
      this.all<{ name: string }>('PRAGMA table_info(jobs)').map((c) => c.name),
    );
    for (const name of ['prompt_hash', 'model', 'policy_version', 'error_code']) {
      if (!columns.has(name)) this.db.exec(`ALTER TABLE jobs ADD COLUMN ${name} TEXT`);
    }
    this.db.exec("UPDATE jobs SET status='uncertain' WHERE status IN ('running','queued')");
    this.sweep();
  }
  get<T = any>(sql: string, ...params: any[]): T | undefined {
    return this.db.prepare(sql).get(...params) as T | undefined;
  }
  all<T = any>(sql: string, ...params: any[]): T[] {
    return this.db.prepare(sql).all(...params) as T[];
  }
  run(sql: string, ...params: any[]) {
    return this.db.prepare(sql).run(...params);
  }
  atomic<T>(fn: () => T): T {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const value = fn();
      this.db.exec('COMMIT');
      return value;
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
  }
  sweep(now = Date.now()) {
    this.atomic(() => {
      this.run('DELETE FROM sessions WHERE expires<=? OR (started=0 AND reservation<=?)', now, now);
      this.run(
        'DELETE FROM challenges WHERE expires<=? OR (sid IS NOT NULL AND sid NOT IN (SELECT id FROM sessions)) OR (session_created IS NOT NULL AND session_created NOT IN (SELECT id FROM sessions))',
        now,
      );
      this.run('DELETE FROM jobs WHERE expires<=?', now);
      this.run('DELETE FROM quota WHERE expires<=?', now);
      this.run(
        'DELETE FROM daily WHERE day<?',
        new Date(now - 3 * 86400000).toISOString().slice(0, 10),
      );
    });
  }
  removeSession(id: string) {
    this.atomic(() => {
      this.run('DELETE FROM challenges WHERE sid=? OR session_created=?', id, id);
      this.run('DELETE FROM sessions WHERE id=?', id);
    });
  }
  close() {
    this.db.close();
  }
}
