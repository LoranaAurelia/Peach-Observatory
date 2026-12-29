import { test } from 'node:test';
import assert from 'node:assert/strict';
import { request } from 'node:http';
import { createServer } from 'vite';

test('actual Vite development server rejects arbitrary hosts while preserving local and QA access', async () => {
  // Load the real vite.config.ts, rather than testing a separate copy of its
  // policy. The ephemeral listener remains loopback-only for this regression.
  const server = await createServer({
    server: { host: '127.0.0.1', port: 0 },
    logLevel: 'silent',
  });
  try {
    await server.listen();
    const address = server.httpServer?.address();
    assert.ok(address && typeof address !== 'string');
    const port = address.port;
    async function get(host: string) {
      return await new Promise<{ status: number; body: string }>((resolve, reject) => {
        const req = request({ host: '127.0.0.1', port, path: '/', headers: { host } }, res => {
          let body = '';
          res.setEncoding('utf8');
          res.on('data', chunk => { body += chunk; });
          res.on('end', () => resolve({ status: res.statusCode ?? 0, body }));
          res.on('error', reject);
        });
        req.on('error', reject);
        req.end();
      });
    }
    for (const host of ['localhost', '127.0.0.1', 'terminal.local']) {
      const result = await get(host);
      assert.equal(result.status, 200, `${host}: ${result.body}`);
      assert.match(result.body, /AIRISUTEK/);
    }
    for (const host of ['attacker.example', 'terminal.local.attacker.example']) {
      const result = await get(host);
      assert.equal(result.status, 403, `${host}: ${result.body}`);
      assert.match(result.body, /not allowed/);
      assert.ok(!result.body.includes('/apps/web/src/main.ts'));
    }
  } finally {
    await server.close();
  }
});
