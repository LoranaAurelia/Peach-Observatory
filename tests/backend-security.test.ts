import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { chmodSync, mkdtempSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { Database } from '../apps/server/src/sessions/database';
import { createProvider } from '../apps/server/src/ai/provider';
import { serverSchema } from '../packages/config/server';
import serverRaw from '../config/server.json';

async function listen(server: Server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  return `http://127.0.0.1:${address.port}`;
}
async function close(server: Server) {
  server.closeAllConnections();
  await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
}

for (const status of [307, 308]) {
  test(`provider refuses ${status} redirects without forwarding report or prompt to a second recipient`, async () => {
    let targetRequests = 0, initialRequests = 0;
    const target = createServer(async (req, res) => {
      targetRequests++;
      for await (const _chunk of req) { /* fully consume any unexpected disclosure */ }
      res.end(JSON.stringify({ status: 'completed', output: [{ content: [{ type: 'output_text', text: JSON.stringify({ scenes: [{
        sceneId: 'identity', intro: '先收好这张名片。', outro: '继续看看其他线索。', factRefs: [], findingRefs: [],
      }] }) }] }] }));
    });
    const targetUrl = await listen(target);
    const initial = createServer(async (req, res) => {
      initialRequests++;
      for await (const _chunk of req) { /* receive the intended provider request */ }
      res.writeHead(status, { location: `${targetUrl}/undeclared-recipient` });
      res.end();
    });
    const initialUrl = await listen(initial);
    try {
      const provider = createProvider(serverSchema.parse({ ...serverRaw, endpoint: `${initialUrl}/v1/responses`, model: 'redirect-security-fixture' }));
      await assert.rejects(provider({ stage: 'local', operationId: randomUUID(), facts: [{id:'platform',value:'Linux'}],
        findingIds: [], sceneIds: ['identity'], policyVersion: serverRaw.policyVersion,
      }, AbortSignal.timeout(3000)), 'A redirect must not produce an accepted model result');
      assert.equal(initialRequests, 1);
      assert.equal(targetRequests, 0, 'No request may reach an undeclared redirected recipient');
    } finally { await close(initial); await close(target); }
  });
}

test('SQLite database is owner-only even inside an existing shared directory and after reopening', { skip: process.platform === 'win32' }, () => {
  const dir = mkdtempSync(join(tmpdir(), 'airisu-db-permissions-'));
  chmodSync(dir, 0o755);
  const path = join(dir, 'session.sqlite');
  const originalUmask = process.umask(0o022);
  let db: Database | undefined;
  try {
    db = new Database(path);
    assert.equal(statSync(path).mode & 0o777, 0o600);
    db.close(); db = undefined;
    chmodSync(path, 0o644);
    db = new Database(path);
    assert.equal(statSync(path).mode & 0o777, 0o600, 'Existing permissive files must also be tightened');
    assert.equal(statSync(dir).mode & 0o777, 0o755, 'Do not chmod a potentially shared parent directory');
  } finally {
    db?.close();
    process.umask(originalUmask);
    rmSync(dir, { recursive: true, force: true });
  }
});
