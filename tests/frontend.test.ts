import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildServer } from '../apps/server/src/app';
import { registerFrontend } from '../apps/server/src/frontend';
test('production static serving preserves API routes and cannot escape its root', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'airisu-route-'));
  const root = join(dir, 'public');
  mkdirSync(root);
  writeFileSync(join(root, 'index.html'), '<!doctype html><title>fixture</title>');
  writeFileSync(join(dir, 'private.txt'), 'NEVER_SERVE_PRIVATE_MARKER');
  const { app } = await buildServer({ database: ':memory:', development: true });
  try {
    await registerFrontend(app, root);
    assert.equal((await app.inject('/')).statusCode, 200);
    assert.equal((await app.inject('/api/health')).json().status, 'ok');
    assert.equal((await app.inject('/api/unknown')).statusCode, 404);
    for (const path of [
      '/../private.txt',
      '/%2e%2e/private.txt',
      '/%2e%2e%2fprivate.txt',
      '/..%5cprivate.txt',
      '/.env',
    ]) {
      const response = await app.inject(path);
      assert.ok(!response.body.includes('NEVER_SERVE_PRIVATE_MARKER'), path);
    }
  } finally {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
