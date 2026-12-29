import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createConnection } from 'node:net';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { solveChallenge } from 'altcha-lib';
import { deriveKey } from 'altcha-lib/algorithms/pbkdf2';
import { buildServer, type ServerOptions } from '../apps/server/src/app';
import { cacheHeaders } from '../apps/server/src/http-security';
import { securitySchema, serverSchema } from '../packages/config/server';
import rawServer from '../config/server.json';
import rawSecurity from '../config/security.json';

const origin = 'https://network-qa.airisutek.invalid';

const cases = [
  {
    name: 'no trusted proxies ignores forwarded claims',
    trusted: [], peer: '198.51.100.8', forwarded: '192.0.2.5',
    ip: '198.51.100.8', point: 'application-connection',
  },
  {
    name: 'configured proxy does not turn an untrusted direct socket into a proxy',
    trusted: ['127.0.0.1'], peer: '198.51.100.8',
    ip: '198.51.100.8', point: 'application-connection',
  },
  {
    name: 'untrusted direct socket cannot forge a proxy observation with XFF',
    trusted: ['127.0.0.1'], peer: '198.51.100.8', forwarded: '192.0.2.5',
    ip: '198.51.100.8', point: 'application-connection',
  },
  {
    name: 'trusted address without a forwarding chain remains an application connection',
    trusted: ['127.0.0.1'], peer: '127.0.0.1',
    ip: '127.0.0.1', point: 'application-connection',
  },
  {
    name: 'empty forwarding header provides no evidence of a proxy hop',
    trusted: ['127.0.0.1'], peer: '127.0.0.1', forwarded: '',
    ip: '127.0.0.1', point: 'application-connection',
  },
  {
    name: 'accepted single-hop chain identifies the application-side proxy connection',
    trusted: ['127.0.0.1'], peer: '127.0.0.1', forwarded: '2001:db8::5',
    ip: '2001:db8::5', point: 'configured-proxy-to-application',
  },
  {
    name: 'multi-hop chain stops at the nearest untrusted hop',
    trusted: ['127.0.0.1'], peer: '127.0.0.1', forwarded: '192.0.2.5, 198.51.100.8',
    ip: '198.51.100.8', point: 'configured-proxy-to-application',
  },
  {
    name: 'explicitly trusted intermediate hop permits the next client address',
    trusted: ['127.0.0.1', '198.51.100.8'], peer: '127.0.0.1',
    forwarded: '192.0.2.5, 198.51.100.8', ip: '192.0.2.5',
    point: 'configured-proxy-to-application',
  },
];

for (const item of cases) {
  test(`network observation: ${item.name}`, async () => {
    const { app } = await buildServer({
      development: false, database: ':memory:',
      secret: 'isolated-network-qa-secret-0123456789',
      server: serverSchema.parse({ ...rawServer, aiEnabled: false }),
      security: securitySchema.parse({ ...rawSecurity, allowedOrigins: [origin],
        trustedProxies: item.trusted }),
      provider: async () => { throw new Error('Network observation must never call AI'); },
    });
    try {
      const response = await app.inject({
        method: 'POST', url: '/api/observe/network', remoteAddress: item.peer,
        headers: {
          origin, 'content-type': 'application/json',
          ...(item.forwarded === undefined ? {} : { 'x-forwarded-for': item.forwarded }),
          'x-forwarded-proto': 'https', 'x-forwarded-http-version': '3',
          'cf-visitor': '{"scheme":"https"}', 'cf-connecting-ip': '192.0.2.250',
          'forwarded': 'for=192.0.2.251;proto=https',
        },
        payload: { consent: true },
      });
      assert.equal(response.statusCode, 200);
      const result = response.json();
      assert.equal(result.ip, item.ip);
      assert.deepEqual(result.protocol, {
        http: '1.1', observationPoint: item.point, visitorTls: 'unavailable',
      }, 'protocol reflects the application socket, never an unverified visitor TLS/HTTP claim');
      for (const header of cacheHeaders)
        assert.equal(response.headers[header.toLowerCase()], 'no-store');
    } finally {
      await app.close();
    }
  });
}

test('HTTP receive limits are finite and legacy security files receive safe defaults', () => {
  const { httpRequestTimeoutMs: _request, httpConnectionTimeoutMs: _connection, ...legacy } = rawSecurity;
  const security = securitySchema.parse(legacy);
  assert.equal(security.httpRequestTimeoutMs, 30000);
  assert.equal(security.httpConnectionTimeoutMs, 10000);
  for (const name of ['httpRequestTimeoutMs', 'httpConnectionTimeoutMs']) {
    for (const value of [0, -1, 999, 120001, Infinity, NaN, '1000'])
      assert.throws(() => securitySchema.parse({ ...legacy, [name]: value }));
  }
});

async function httpFixture(requestTimeout = 1000, connectionTimeout = 1000, ai = false,
  provider: ServerOptions['provider'] = async () => ({ scenes: [] })) {
  const server = serverSchema.parse({ ...rawServer, aiEnabled: ai, model: 'timeout-fixture',
    inputPricePerMillion: 0.1, outputPricePerMillion: 0.5, dailyBudgetUsd: 1 });
  const box = await buildServer({
    development: false, database: ':memory:', secret: 'isolated-http-qa-secret-0123456789',
    server, provider,
    security: securitySchema.parse({ ...rawSecurity, allowedOrigins: [origin],
      httpRequestTimeoutMs: requestTimeout, httpConnectionTimeoutMs: connectionTimeout,
      verificationCost: 1000, maxRequestsPerMinute: 120 }),
  });
  await box.app.listen({ host: '127.0.0.1', port: 0 });
  const address = box.app.server.address();
  assert.ok(address && typeof address !== 'string');
  return { ...box, server, port: address.port, base: `http://127.0.0.1:${address.port}` };
}

function rawExchange(port: number, initial: string, drip = '') {
  return new Promise<{ response: string; elapsed: number; writes: number }>((resolve, reject) => {
    const socket = createConnection({ host: '127.0.0.1', port });
    const started = Date.now();
    let response = '', writes = 0;
    let interval: ReturnType<typeof setInterval> | undefined;
    const guard = setTimeout(() => {
      socket.destroy();
      reject(new Error('Server left an incomplete HTTP request connected for over 5 seconds'));
    }, 5000);
    socket.setEncoding('utf8');
    socket.on('data', chunk => { response += chunk; });
    socket.on('error', error => {
      if ((error as NodeJS.ErrnoException).code !== 'ECONNRESET') reject(error);
    });
    socket.on('connect', () => {
      socket.write(initial);
      if (drip) interval = setInterval(() => { if (!socket.destroyed) { socket.write(drip); writes++; } }, 100);
    });
    socket.on('close', () => {
      clearTimeout(guard);
      clearInterval(interval);
      resolve({ response, elapsed: Date.now() - started, writes });
    });
  });
}

function rawNoStore(response: string, status: number) {
  assert.match(response, new RegExp(`^HTTP/1\\.1 ${status} `));
  for (const name of cacheHeaders) assert.ok(response.includes(`\r\n${name}: no-store\r\n`), name);
  assert.ok(response.endsWith('{"code":"INPUT"}'));
}

const incompleteBody = `POST /api/observe/network HTTP/1.1\r\nHost: localhost\r\nOrigin: ${origin}\r\nContent-Type: application/json\r\nContent-Length: 10000\r\n\r\n{"consent":`;

test('a real inactive partial HTTP body is disconnected by the idle limit', async () => {
  const box = await httpFixture(5000, 1000);
  try {
    const result = await rawExchange(box.port, incompleteBody);
    assert.ok(result.elapsed >= 900 && result.elapsed < 4500, `closed after ${result.elapsed} ms`);
    assert.equal(result.response, '', 'No successful observation may be returned for an unfinished body');
    assert.equal((await fetch(`${box.base}/api/health`)).status, 200);
  } finally { await box.app.close(); }
});

test('a real continuously trickled HTTP body still expires at the total receive limit', async () => {
  const box = await httpFixture();
  try {
    const result = await rawExchange(box.port, incompleteBody, ' ');
    assert.ok(result.writes >= 5, 'The client was actively sending rather than triggering idle expiry');
    assert.ok(result.elapsed >= 900 && result.elapsed < 4500, `closed after ${result.elapsed} ms`);
    rawNoStore(result.response, 408);
  } finally { await box.app.close(); }
});

test('a real continuously trickled request header expires before reaching route hooks', async () => {
  const box = await httpFixture();
  try {
    const result = await rawExchange(box.port, 'GET /api/health HTTP/1.1\r\nHost: localhost\r\nX-Slow: ', 'x');
    assert.ok(result.writes >= 5);
    assert.ok(result.elapsed >= 900 && result.elapsed < 4500, `closed after ${result.elapsed} ms`);
    rawNoStore(result.response, 408);
  } finally { await box.app.close(); }
});

test('raw parser and header overflow rejections retain the same private error boundary', async () => {
  const box = await httpFixture();
  try {
    const malformed = await rawExchange(box.port, 'GE T /api/health HTTP/1.1\r\nHost: localhost\r\n\r\n');
    rawNoStore(malformed.response, 400);
    const overflow = await rawExchange(box.port, `GET /api/health HTTP/1.1\r\nHost: localhost\r\nX-Secret: ${'untrusted-value'.repeat(2000)}\r\n\r\n`);
    rawNoStore(overflow.response, 431);
    assert.ok(!overflow.response.includes('untrusted-value'));
  } finally { await box.app.close(); }
});

test('real HTTP AI polling survives a background job longer than either connection limit', async () => {
  let finish!: (value: unknown) => void;
  let calls = 0;
  const box = await httpFixture(1000, 1000, true, async () => {
    calls++;
    return await new Promise<any>(resolve => { finish = resolve; });
  });
  const jar = new Map<string, string>();
  async function request(path: string, body?: unknown) {
    const result = await fetch(`${box.base}${path}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { origin, 'content-type': 'application/json',
        cookie: [...jar].map(([name, value]) => `${name}=${value}`).join('; ') },
      body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(4000),
    });
    for (const value of result.headers.getSetCookie()) {
      const pair = value.split(';')[0];
      jar.set(pair.slice(0, pair.indexOf('=')), pair.slice(pair.indexOf('=') + 1));
    }
    assert.equal(result.status, 200);
    return await result.json();
  }
  try {
    const challenge = await request('/api/verification/challenge', { action: 'create' });
    const solution = await solveChallenge({ challenge: challenge.challenge, deriveKey, timeout: 5000 });
    assert.ok(solution);
    await request('/api/ai/sessions', { challengeId: challenge.id, operationId: randomUUID(), solution,
      consent: { accepted: true, policyVersion: box.server.policyVersion } });
    const job = await request('/api/ai/stages', { stage: 'summary', operationId: randomUUID(),
      facts: [], findingIds: [], sceneIds: ['summary'], policyVersion: box.server.policyVersion });
    assert.equal(job.status, 'running');
    await delay(1500);
    assert.equal((await request(`/api/ai/stages/${job.id}`)).status, 'running');
    finish({ scenes: [{ sceneId: 'summary', intro: '这一页先收好。', outro: '咱们接着往下看。', factRefs: [], findingRefs: [] }] });
    await delay(25);
    assert.equal((await request(`/api/ai/stages/${job.id}`)).status, 'accepted');
    assert.equal(calls, 1);
  } finally { await box.app.close(); }
});
