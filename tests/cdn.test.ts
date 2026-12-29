import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { buildServer } from '../apps/server/src/app';
import { registerFrontend } from '../apps/server/src/frontend';
import { cacheHeaders, immutableCache } from '../apps/server/src/http-security';
import { securitySchema, serverSchema, validateOriginToken } from '../packages/config/server';
import rawServer from '../config/server.json';
import rawSecurity from '../config/security.json';

const origin = 'https://cdn.airisutek.invalid';
const token = 'isolated-cdn-test-origin-token-0123456789';
const asset = '/assets/index-test1234.js';
async function fixture(protectedOrigin = false, ai = false) {
  const root = mkdtempSync(join(tmpdir(), 'airisu-cdn-'));
  mkdirSync(join(root, 'assets'));
  writeFileSync(join(root, 'index.html'), '<!doctype html><title>CDN fixture</title>');
  writeFileSync(join(root, asset), '/* immutable fixture */');
  writeFileSync(join(root, 'assets/plain.js'), '/* unversioned fixture */');
  writeFileSync(join(root, 'iris.svg'), '<svg/>');
  const { app } = await buildServer({
    development: false, database: ':memory:', originToken: token,
    secret: 'isolated-cdn-test-cookie-secret-0123456789',
    server: serverSchema.parse({ ...rawServer, aiEnabled: ai, dailyBudgetUsd: 1 }),
    security: securitySchema.parse({ ...rawSecurity, allowedOrigins: [origin],
      trustedProxies: ['127.0.0.1'], originAuthRequired: protectedOrigin,
      deliveryProvider: { name: 'Fixture CDN', policyUrl: 'https://cdn.example/privacy' } }),
    provider: async () => ({ scenes: [] }),
  });
  await registerFrontend(app, root);
  return { app, close: async () => { await app.close(); rmSync(root, { recursive: true, force: true }); } };
}
function noStore(headers: Record<string, unknown>) {
  for (const name of cacheHeaders) assert.equal(headers[name.toLowerCase()], 'no-store', name);
}

test('CDN origin protection rejects missing or malformed secrets and retains safe config defaults', async () => {
  const { originAuthRequired: _a, deliveryProvider: _d, ...legacy } = rawSecurity;
  const parsed = securitySchema.parse(legacy);
  assert.equal(parsed.originAuthRequired, false);
  assert.equal(parsed.deliveryProvider, null);
  for (const value of [undefined, '', 'short', 'x'.repeat(257), ' '.repeat(32), 'x'.repeat(32) + '\n'])
    assert.throws(() => validateOriginToken(true, value));
  validateOriginToken(true, token);
  for (const policyUrl of ['javascript:alert(1)', 'http://cdn.example/privacy', 'https://name:secret@cdn.example/'])
    assert.throws(() => securitySchema.parse({ ...rawSecurity, deliveryProvider: { name: 'CDN', policyUrl } }));
  await assert.rejects(buildServer({ database: ':memory:', development: false, originToken: 'short',
    server: serverSchema.parse(rawServer), security: securitySchema.parse({ ...rawSecurity,
      allowedOrigins: [origin], originAuthRequired: true }) }), /AIRISU_ORIGIN_TOKEN/);
});

test('only existing content-hashed assets are cacheable, including conditional responses', async () => {
  const box = await fixture();
  try {
    const result = await box.app.inject(asset);
    assert.equal(result.statusCode, 200);
    for (const name of cacheHeaders) assert.equal(result.headers[name.toLowerCase()], immutableCache);
    assert.equal(result.headers['set-cookie'], undefined);
    const conditional = await box.app.inject({ url: asset, headers: { 'if-none-match': String(result.headers.etag) } });
    assert.equal(conditional.statusCode, 304);
    for (const name of cacheHeaders) assert.equal(conditional.headers[name.toLowerCase()], immutableCache);
    for (const url of ['/', '/index.html', '/some/story', '/iris.svg', '/assets/plain.js', '/api/config', '/api/health']) {
      const r = await box.app.inject(url);
      assert.equal(r.statusCode, 200, url);
      noStore(r.headers);
    }
    for (const url of ['/assets/missing-test1234.js', '/assets/', '/api', '/api/unknown.css', '/api/ai/jobs/unknown.js']) {
      const r = await box.app.inject(url);
      assert.equal(r.statusCode, 404, url);
      noStore(r.headers);
      assert.ok(!r.body.includes('<!doctype'), 'missing asset/API never becomes a cacheable SPA document');
    }
    const range = await box.app.inject({ url: asset, headers: { range: 'bytes=999999-1000000' } });
    assert.equal(range.statusCode, 416);
    noStore(range.headers);
  } finally { await box.close(); }
});

test('origin token protects HTML, assets and API and cannot be replaced by forwarded address headers', async () => {
  const box = await fixture(true);
  try {
    for (const url of ['/', asset, '/api/config', '/api/health']) {
      const denied = await box.app.inject({ url, remoteAddress: '198.51.100.8', headers: {
        'x-forwarded-for': '127.0.0.1', 'cf-connecting-ip': '127.0.0.1',
      } });
      assert.equal(denied.statusCode, 403, url);
      assert.deepEqual(denied.json(), { code: 'ORIGIN_AUTH' });
      noStore(denied.headers);
      const allowed = await box.app.inject({ url, remoteAddress: '198.51.100.8', headers: { 'x-airisu-origin-token': token } });
      assert.equal(allowed.statusCode, 200, url);
      assert.ok(!allowed.body.includes(token));
      assert.equal(allowed.headers['x-airisu-origin-token'], undefined);
    }
    for (const value of ['wrong', token + 'x', [token, 'duplicate']]) {
      const denied = await box.app.inject({ url: '/api/config', headers: { 'x-airisu-origin-token': value } });
      assert.equal(denied.statusCode, 403);
    }
    for (const peer of ['127.0.0.1', '::1', '::ffff:127.0.0.1']) {
      assert.equal((await box.app.inject({ url: '/api/health', method: 'HEAD', remoteAddress: peer })).statusCode, 200);
      assert.equal((await box.app.inject({ url: '/api/config', remoteAddress: peer })).statusCode, 403);
    }
    const disclosed = (await box.app.inject({ url: '/api/config', headers: { 'x-airisu-origin-token': token } })).json();
    assert.deepEqual(disclosed.deliveryProvider, { name: 'Fixture CDN', policyUrl: 'https://cdn.example/privacy' });
    assert.ok(!JSON.stringify(disclosed).includes('originAuthRequired'));
  } finally { await box.close(); }
});

test('malformed URLs rejected before routing are still non-cacheable and do not reflect input', async () => {
  // Exercise the framework's early errors without the static wildcard fallback.
  const { app } = await buildServer({ development: false, database: ':memory:', originToken: token,
    server: serverSchema.parse(rawServer), security: securitySchema.parse({ ...rawSecurity,
      allowedOrigins: [origin], originAuthRequired: true }) });
  try {
    for (const [url, status] of [['/api/%ZZ', 400], ['/assets/%ZZ', 400], ['/%', 400],
      ['/api/ai/stages/' + 'a'.repeat(200), 414]] as const) {
      const response = await app.inject(url);
      assert.equal(response.statusCode, status);
      noStore(response.headers);
      assert.equal(response.headers['x-content-type-options'], 'nosniff');
      assert.deepEqual(response.json(), { code: 'INPUT' });
    }
  } finally { await app.close(); }
});

test('trusted multi-hop forwarding stops at the nearest untrusted address', async () => {
  const box = await fixture(true);
  try {
    const observe = (peer: string, forwarded: string) => box.app.inject({
      method: 'POST', url: '/api/observe/network', remoteAddress: peer,
      headers: { origin, 'x-airisu-origin-token': token, 'content-type': 'application/json',
        'x-forwarded-for': forwarded, 'cf-connecting-ip': '192.0.2.250', 'true-client-ip': '192.0.2.251' },
      payload: { consent: true },
    });
    assert.equal((await observe('127.0.0.1', '192.0.2.99, 198.51.100.10')).json().ip, '198.51.100.10');
    assert.equal((await observe('198.51.100.11', '192.0.2.99')).json().ip, '198.51.100.11');
    const valid = await observe('127.0.0.1', '2001:db8::123');
    assert.equal(valid.json().ip, '2001:db8::123');
    assert.equal(valid.json().protocol.visitorTls, 'unavailable');
    assert.ok(!valid.body.includes(token));
    noStore(valid.headers);
  } finally { await box.close(); }
});

test('a real HTTP caching edge reuses assets but never shares visitor reports or verification cookies', async () => {
  const box = await fixture(true, true);
  await box.app.listen({ host: '127.0.0.1', port: 0 });
  const upstream = `http://127.0.0.1:${(box.app.server.address() as { port: number }).port}`;
  const cache = new Map<string, { headers: Record<string, string>; body: Buffer }>();
  let originRequests = 0;
  const edge = createServer(async (req, res) => {
    try {
      const key = req.url!;
      const cached = req.method === 'GET' ? cache.get(key) : undefined;
      if (cached) { res.writeHead(200, cached.headers); res.end(cached.body); return; }
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(Buffer.from(chunk));
      const headers = { origin, 'x-airisu-origin-token': token, 'x-forwarded-for': String(req.headers['x-fixture-visitor'] ?? '198.51.100.1'),
        ...(req.headers['content-type'] ? { 'content-type': String(req.headers['content-type']) } : {}) };
      originRequests++;
      const response = await fetch(upstream + key, { method: req.method, headers,
        body: ['GET', 'HEAD'].includes(req.method!) ? undefined : Buffer.concat(chunks) });
      const body = Buffer.from(await response.arrayBuffer());
      const replyHeaders = Object.fromEntries(response.headers);
      if (req.method === 'GET' && response.status === 200 &&
          response.headers.get('cdn-cache-control') === immutableCache && !response.headers.has('set-cookie'))
        cache.set(key, { body, headers: replyHeaders });
      res.writeHead(response.status, replyHeaders); res.end(body);
    } catch { res.writeHead(502); res.end('fixture upstream failure'); }
  });
  edge.listen(0, '127.0.0.1');
  await once(edge, 'listening');
  const base = `http://127.0.0.1:${(edge.address() as { port: number }).port}`;
  try {
    assert.equal((await fetch(base + asset)).status, 200);
    assert.equal((await fetch(base + asset)).status, 200);
    assert.equal(originRequests, 1, 'second static asset request is an edge cache hit');
    const cookies: string[] = [];
    for (const ip of ['198.51.100.21', '198.51.100.22']) {
      const headers = { 'content-type': 'application/json', 'x-fixture-visitor': ip };
      const report = await fetch(base + '/api/observe/network', { method: 'POST', headers, body: '{"consent":true}' });
      assert.equal(report.status, 200);
      assert.equal((await report.json() as { ip: string }).ip, ip);
      noStore(Object.fromEntries(report.headers));
      const challenge = await fetch(base + '/api/verification/challenge', { method: 'POST', headers, body: '{"action":"create"}' });
      assert.equal(challenge.status, 200);
      noStore(Object.fromEntries(challenge.headers));
      cookies.push(challenge.headers.get('set-cookie')!);
      assert.match(cookies.at(-1)!, /HttpOnly.*Secure.*SameSite=Strict/i);
    }
    assert.notEqual(cookies[0], cookies[1]);
    assert.equal(cache.size, 1);
    assert.equal((await fetch(upstream + '/api/config')).status, 403, 'direct origin requests cannot bypass edge token');
  } finally {
    await new Promise<void>((resolve, reject) => edge.close(error => error ? reject(error) : resolve()));
    await box.close();
  }
});
