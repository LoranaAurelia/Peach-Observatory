import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync, cpSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createServer } from 'node:net';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { solveChallenge } from 'altcha-lib';
import { deriveKey } from 'altcha-lib/algorithms/pbkdf2';
import { buildServer } from '../apps/server/src/app';
import { serverSchema, securitySchema } from '../packages/config/server';
import { publicConfig } from '../packages/config/public';
import { defaultBranding } from '../packages/config/branding';
import type { AiInput } from '../packages/contracts';
import rawServer from '../config/server.json';
import rawSecurity from '../config/security.json';

const origin = 'https://qa.airisutek.invalid';
const oldSecret = 'old-secret-only-for-isolated-tests-12345678';
const newSecret = 'new-secret-only-for-isolated-tests-87654321';
const config = (aiEnabled = false) => ({
  server: serverSchema.parse({ ...rawServer, aiEnabled, model: 'fixture', inputPricePerMillion: 0.1,
    outputPricePerMillion: 0.5, dailyBudgetUsd: 1 }),
  security: securitySchema.parse({ ...rawSecurity, allowedOrigins: [origin],
    maxRequestsPerMinute: 120, verificationCost: 1000 }),
});
const mockProvider = async (input: AiInput) => ({ scenes: input.sceneIds.map(sceneId => ({
  sceneId, intro: '这一页线索先收好。', outro: '咱们接着往下看。', factRefs: [], findingRefs: [],
})) });
async function setup(options: { ai?: boolean; secret?: string; database?: string; maxRequests?: number; proxies?: string[] } = {}) {
  const c = config(options.ai);
  if (options.maxRequests) c.security.maxRequestsPerMinute = options.maxRequests;
  if (options.proxies) c.security.trustedProxies = options.proxies;
  const box = await buildServer({ ...c, development: false, database: options.database ?? ':memory:',
    secret: options.secret ?? oldSecret, provider: mockProvider });
  const jar = new Map<string, string>();
  async function request(path: string, body?: unknown, cookies = jar, ip = '127.0.0.1') {
    const result = await box.app.inject({ url: path, method: body === undefined ? 'GET' : 'POST', remoteAddress: ip,
      headers: { host: 'qa.airisutek.invalid', origin, 'content-type': 'application/json',
        cookie: [...cookies].map(([k, v]) => `${k}=${v}`).join(';') },
      payload: body === undefined ? undefined : JSON.stringify(body),
    });
    for (const cookie of result.cookies) cookies.set(cookie.name, cookie.value);
    return result;
  }
  async function admit(ip = '127.0.0.1', localExpiresAt?: number) {
    const challenge = await request('/api/verification/challenge', { action: 'create' }, jar, ip);
    assert.equal(challenge.statusCode, 200, challenge.body);
    const data = challenge.json();
    const solution = await solveChallenge({ challenge: data.challenge, deriveKey, timeout: 5000 });
    assert.ok(solution);
    const admitted = await request('/api/ai/sessions', { challengeId: data.id, solution, operationId: randomUUID(),
      consent: { accepted: true, policyVersion: c.server.policyVersion },
      ...(localExpiresAt ? { localExpiresAt } : {}),
    }, jar, ip);
    assert.equal(admitted.statusCode, 200, admitted.body);
    return admitted;
  }
  return { ...box, jar, request, admit, config: c };
}

test('production entrypoint serves the release, enforces headers and consent, and shuts down cleanly', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'airisu-production-'));
  // Build in isolation so a clean checkout tests current code rather than a stale
  // root dist/ or a fixture standing in for the application's real frontend.
  const build = spawnSync(process.execPath, [resolve('node_modules/vite/bin/vite.js'), 'build', '--outDir', join(dir, 'dist')], {
    cwd: process.cwd(), encoding: 'utf8', timeout: 30000,
  });
  if (build.status !== 0) {
    rmSync(dir, { recursive: true, force: true });
    assert.fail(build.stderr || build.stdout || String(build.error));
  }
  cpSync(resolve('config'), join(dir, 'config'), { recursive: true });
  const startupBranding = { ...defaultBranding, projectName: '部署验证台', pageTitle: '运行时配置标题' };
  writeFileSync(join(dir, 'config/branding.json'), JSON.stringify(startupBranding));
  // A disposable loopback port is allocated before spawning the actual entrypoint.
  const reservation = createServer();
  reservation.listen(0, '127.0.0.1');
  await once(reservation, 'listening');
  const address = reservation.address();
  assert.ok(address && typeof address !== 'string');
  const port = address.port;
  await new Promise<void>(resolve => reservation.close(() => resolve()));
  const child = spawn(process.execPath, ['--import', import.meta.resolve('tsx'), resolve('apps/server/src/main.ts'), '--port', String(port), '--host', '127.0.0.1'], {
    cwd: dir, env: { ...process.env, NODE_ENV: 'production', AIRISU_ORIGIN: origin,
      AIRISU_DATABASE: join(dir, 'test.sqlite'), AIRISU_HMAC_SECRET: oldSecret }, stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout.on('data', chunk => { output += String(chunk); });
  child.stderr.on('data', chunk => { output += String(chunk); });
  const exited = once(child, 'exit');
  const base = `http://127.0.0.1:${port}`;
  try {
    for (let i = 0; i < 100 && !output.includes(`${startupBranding.projectName} listening on`); i++) {
      assert.equal(child.exitCode, null, output);
      await delay(25);
    }
    assert.ok(output.includes(`${startupBranding.projectName} listening on`), output);
    const health = await fetch(`${base}/api/health`);
    assert.equal(health.status, 200);
    assert.deepEqual(await health.json(), { status: 'ok', version: publicConfig.version });
    assert.equal(health.headers.get('cache-control'), 'no-store');
    assert.equal(health.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(health.headers.get('x-frame-options'), 'DENY');
    assert.match(health.headers.get('content-security-policy') ?? '', /connect-src 'self'/);
    assert.match(health.headers.get('permissions-policy') ?? '', /camera=\(self\), microphone=\(self\), geolocation=\(self\)/);
    const root = await fetch(`${base}/`);
    assert.equal(root.status, 200);
    const html = await root.text();
    assert.match(html, /<title>运行时配置标题<\/title>/);
    assert.ok(!html.includes(`<title>${defaultBranding.pageTitle}</title>`));
    const assetPath = html.match(/src="([^"]+\.js)"/)?.[1];
    assert.ok(assetPath, 'production HTML includes a built JavaScript asset');
    const asset = await fetch(new URL(assetPath, base));
    assert.equal(asset.status, 200);
    assert.match(asset.headers.get('content-type') ?? '', /javascript/);
    assert.ok((await asset.text()).includes(publicConfig.version), 'frontend asset uses the current version');
    const fonts = [...html.matchAll(/href="([^"]+\.woff2)"/g)].map(match => match[1]);
    assert.equal(fonts.length, 2, 'the initial UI preloads its local text and mono fonts');
    for (const path of fonts) {
      const font = await fetch(new URL(path, base));
      assert.equal(font.status, 200);
      assert.match(font.headers.get('content-type') ?? '', /font\/woff2/);
      const bytes = Buffer.from(await font.arrayBuffer());
      assert.equal(bytes.subarray(0, 4).toString(), 'wOF2');
    }
    assert.equal((await fetch(`${base}/api/missing`)).status, 404);
    const publicResponse = await fetch(`${base}/api/config`);
    const publicText = await publicResponse.text();
    assert.equal(JSON.parse(publicText).aiEnabled, false);
    assert.deepEqual(JSON.parse(publicText).branding, startupBranding);
    assert.equal(publicResponse.headers.get('set-cookie'), null);
    assert.ok(!/endpoint|secret|apiKey|prompt_hash/.test(publicText));
    const post = (body: string, extra: Record<string,string> = {}, includeOrigin = true) => fetch(`${base}/api/observe/network`, {
      method: 'POST', headers: { ...(includeOrigin ? { origin } : {}), 'content-type': 'application/json', ...extra }, body,
    });
    assert.equal((await post('{"consent":true}', {}, false)).status, 403);
    assert.equal((await post('{"consent":true}', { origin: 'https://elsewhere.invalid' })).status, 403);
    assert.equal((await post('{"consent":true}', { 'sec-fetch-site': 'cross-site' })).status, 403);
    assert.equal((await post('{"consent":false}')).status, 400);
    for (const malformed of ['{', '']) {
      const invalid = await post(malformed);
      assert.equal(invalid.status, 400);
      assert.deepEqual(await invalid.json(), { code: 'INPUT' });
    }
    assert.equal((await post('{"consent":true,"ip":"198.51.100.1"}')).status, 400);
    assert.equal((await post('{"consent":true}', { 'content-type': 'text/plain' })).status, 415);
    assert.equal((await post(JSON.stringify({ consent: true, tooLarge: 'x'.repeat(40000) }))).status, 413);
    const network = await post('{"consent":true}', { authorization: 'private-test-marker', cookie: 'secret-test-marker',
      'x-forwarded-for': '198.51.100.2', 'x-forwarded-proto': 'https', 'user-agent': 'release-smoke' });
    const report = await network.json() as any;
    assert.equal(network.status, 200);
    assert.equal(report.ip, '127.0.0.1');
    assert.equal(report.protocol.visitorTls, 'unavailable');
    assert.equal(report.geo.status, 'unavailable');
    assert.equal(report.headers['user-agent'], 'release-smoke');
    assert.ok(!JSON.stringify(report).includes('test-marker'));
    assert.equal(network.headers.get('set-cookie'), null);
  } finally {
    if (child.exitCode === null) child.kill('SIGTERM');
    const [code, signal] = await exited;
    rmSync(dir, { recursive: true, force: true });
    assert.equal(code, 0, output);
    assert.equal(signal, null);
  }
});

test('only explicitly trusted proxy hops can choose the observed visitor IP', async () => {
  for (const trusted of [false, true]) {
    const x = await setup({ proxies: trusted ? ['127.0.0.1'] : [] });
    try {
      const response = await x.app.inject({ url: '/api/observe/network', method: 'POST', remoteAddress: '127.0.0.1',
        headers: { origin, 'content-type': 'application/json', 'x-forwarded-for': '198.51.100.6', 'x-forwarded-proto': 'https' },
        payload: '{"consent":true}',
      });
      assert.equal(response.statusCode, 200);
      assert.equal(response.json().ip, trusted ? '198.51.100.6' : '127.0.0.1');
      assert.equal(response.json().protocol.visitorTls, 'unavailable');
    } finally { await x.app.close(); }
  }
});

test('API rate limit leaves health and public config available', async () => {
  const x = await setup({ maxRequests: 4 });
  try {
    for (let i = 0; i < 4; i++) assert.equal((await x.request('/api/observe/network', { consent: true })).statusCode, 200);
    const limited = await x.request('/api/observe/network', { consent: true });
    assert.equal(limited.statusCode, 429);
    assert.equal(limited.json().code, 'RATE');
    assert.equal((await x.request('/api/health')).statusCode, 200);
    assert.equal((await x.request('/api/config')).statusCode, 200);
  } finally { await x.app.close(); }
});

test('production PoW admission sets secure cookies and limits IPv6 visitors by /64', async () => {
  const x = await setup({ ai: true });
  try {
    const admitted = await x.admit('2001:db8:1:2::1');
    assert.ok(admitted.cookies.length);
    for (const cookie of admitted.cookies) {
      assert.equal(cookie.secure, true);
      assert.equal(cookie.httpOnly, true);
      assert.equal(cookie.sameSite, 'Strict');
    }
    const sameNetwork = await x.request('/api/verification/challenge', { action: 'create' }, new Map(), '2001:db8:1:2::abcd');
    assert.equal(sameNetwork.statusCode, 429);
    assert.equal(sameNetwork.json().code, 'QUOTA');
    const anotherNetwork = await x.request('/api/verification/challenge', { action: 'create' }, new Map(), '2001:db8:1:3::1');
    assert.equal(anotherNetwork.statusCode, 200);
  } finally { await x.app.close(); }
});

test('online absolute deadline removes the session without waiting for a request or periodic sweep', async () => {
  const x = await setup({ ai: true });
  try {
    const admitted = await x.admit('127.0.0.1', Date.now() + 350);
    assert.equal(x.db.get('SELECT COUNT(*) n FROM sessions').n, 1);
    await delay(Math.max(0, admitted.json().expiresAt - Date.now()) + 40);
    assert.equal(x.db.get('SELECT COUNT(*) n FROM sessions').n, 0);
    assert.equal(x.db.get('SELECT COUNT(*) n FROM challenges').n, 0);
    assert.equal((await x.request('/api/ai/session')).statusCode, 410);
  } finally { await x.app.close(); }
});

test('controlled signing-key rotation preserves old session access and quota', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'airisu-rotation-'));
  const dbPath = join(dir, 'session.sqlite');
  const previous = process.env.AIRISU_PREVIOUS_HMAC_SECRET;
  const x = await setup({ ai: true, database: dbPath, secret: oldSecret });
  let rotated: Awaited<ReturnType<typeof setup>> | undefined;
  try {
    const admitted = await x.admit();
    const sid = admitted.json().id;
    const cookies = new Map(x.jar);
    await x.app.close();
    process.env.AIRISU_PREVIOUS_HMAC_SECRET = oldSecret;
    rotated = await setup({ ai: true, database: dbPath, secret: newSecret });
    const recovered = await rotated.request('/api/ai/session', undefined, cookies);
    assert.equal(recovered.statusCode, 200, recovered.body);
    assert.equal(recovered.json().id, sid);
    const blocked = await rotated.request('/api/verification/challenge', { action: 'create' }, cookies);
    assert.equal(blocked.statusCode, 429);
    assert.equal(blocked.json().code, 'QUOTA');
    const anonymous = await rotated.request('/api/verification/challenge', { action: 'create' }, new Map());
    assert.equal(anonymous.statusCode, 429);
  } finally {
    await (rotated?.app ?? x.app).close();
    if (previous === undefined) delete process.env.AIRISU_PREVIOUS_HMAC_SECRET;
    else process.env.AIRISU_PREVIOUS_HMAC_SECRET = previous;
    rmSync(dir, { recursive: true, force: true });
  }
});
