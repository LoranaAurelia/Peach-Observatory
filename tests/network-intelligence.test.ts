import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, request as httpRequest, type ServerResponse } from 'node:http';
import { once } from 'node:events';
import { queryIpIntelligence } from '../apps/server/src/network/intelligence';
import { normalizeLocalGeoResult } from '../apps/server/src/network/geo';
import type { CityResponse, AsnResponse } from 'maxmind';
import { NetworkIntelligenceSchema, normalizeIpQuery } from '../packages/network/intelligence';
import { buildServer } from '../apps/server/src/app';
import { serverSchema, securitySchema } from '../packages/config/server';
import type { NetworkProviderId } from '../packages/network/providers';
import rawServer from '../config/server.json';
import rawSecurity from '../config/security.json';

const at = '2026-11-05T12:00:00.000Z';
const upstream = (ip = '8.8.8.8') => ({
  ip,
  isp: { asn: 'AS15169', org: 'Google LLC', isp: 'Google LLC' },
  location: {
    country: 'United States',
    country_code: 'US',
    city: 'Mountain View',
    state: 'California',
    timezone: 'America/Los_Angeles',
    latitude: 37,
    longitude: -122,
    zipcode: '94043',
  },
  risk: {
    is_mobile: false,
    is_datacenter: true,
    is_vpn: false,
    is_proxy: false,
    is_tor: false,
    risk_score: 0,
  },
});
const json = (value: unknown) =>
  new Response(JSON.stringify(value), { headers: { 'content-type': 'application/json' } });
const mockFetch = (fn: (url: string, init?: RequestInit) => Promise<Response>): typeof fetch =>
  ((url, init) => fn(String(url), init)) as typeof fetch;

test('IPQuery normalization keeps source, independent ISP/ASN fields and approximate network coordinates', () => {
  const actual = normalizeIpQuery(upstream(), '8.8.8.8', at)!;
  assert.deepEqual(actual, {
    provider: 'ipquery',
    status: 'ok',
    queriedAt: at,
    ip: '8.8.8.8',
    family: 4,
    asn: 15169,
    isp: 'Google LLC',
    organization: 'Google LLC',
    country: 'US',
    countryName: 'United States',
    city: 'Mountain View',
    region: 'California',
    timezone: 'America/Los_Angeles',
    latitude: 37,
    longitude: -122,
    isMobile: false,
    isDatacenter: true,
    isVpn: false,
    isProxy: false,
    isTor: false,
    riskScore: 0,
  });
  assert.ok(NetworkIntelligenceSchema.safeParse(actual).success);
  assert.equal(
    'accuracyRadiusKm' in actual,
    false,
    'an absent accuracy radius is unknown, not zero',
  );
  assert.equal('zipcode' in actual, false);
  assert.equal(
    'isResidential' in actual,
    false,
    'false VPN flags never become residential evidence',
  );
});

test('IP-database coordinates require a finite bounded pair and never coerce missing values to zero', () => {
  for (const [latitude, longitude] of [
    [undefined, undefined],
    [null, null],
    ['', ''],
    ['37', '-122'],
    [37, undefined],
    [undefined, -122],
    [NaN, 10],
    [10, Infinity],
    [-91, 10],
    [91, 10],
    [10, -181],
    [10, 181],
    [0, 0],
  ]) {
    const row = normalizeIpQuery(
      { ...upstream(), location: { latitude, longitude } },
      '8.8.8.8',
      at,
    )!;
    assert.equal('latitude' in row, false, JSON.stringify([latitude, longitude]));
    assert.equal('longitude' in row, false);
    const local = normalizeLocalGeoResult(
      { location: { latitude, longitude } } as unknown as CityResponse & AsnResponse,
      { type: 'fixture', buildEpoch: new Date(at) },
    );
    assert.equal('latitude' in local, false);
    assert.equal('longitude' in local, false);
  }
  for (const [latitude, longitude] of [
    [0, 30],
    [30, 0],
    [-90, -180],
    [90, 180],
  ]) {
    const row = normalizeIpQuery(
      { ...upstream(), location: { latitude, longitude } },
      '8.8.8.8',
      at,
    )!;
    assert.equal(row.latitude, latitude);
    assert.equal(row.longitude, longitude);
  }
  const row = normalizeIpQuery(upstream(), '8.8.8.8', at)!;
  assert.equal(
    NetworkIntelligenceSchema.safeParse({ ...row, longitude: undefined }).success,
    false,
  );
  assert.equal(
    NetworkIntelligenceSchema.safeParse({ ...row, latitude: 0, longitude: 0 }).success,
    false,
  );
});

test('local MMDB coordinates retain coarse meaning and only a valid supplied accuracy radius', () => {
  for (const radius of [undefined, null, '', 0, -1, NaN, Infinity, 20041, '20', 20]) {
    const row = normalizeLocalGeoResult(
      {
        location: { latitude: 31.2, longitude: 121.5, accuracy_radius: radius },
      } as unknown as CityResponse & AsnResponse,
      { type: 'fixture', buildEpoch: new Date(at) },
    );
    assert.equal(row.source, 'local MMDB');
    assert.equal(row.meaning, 'coarse_network_location_not_device_location');
    assert.equal(row.latitude, 31.2);
    assert.equal(row.longitude, 121.5);
    assert.equal(row.accuracyRadiusKm, radius === 20 ? 20 : undefined);
  }
});

test('missing, malformed and control-containing provider values stay unknown', () => {
  const result = normalizeIpQuery(
    {
      ip: '8.8.8.8',
      isp: { asn: 'AS4294967296', org: 'a\u202eb', isp: 'x'.repeat(161) },
      location: { country_code: 'USA', timezone: 'not/a/timezone', city: '\u0000bad' },
      risk: { is_mobile: 'false', is_vpn: 0, risk_score: 101, is_residential: true },
    },
    '8.8.8.8',
    at,
  );
  assert.deepEqual(result, {
    provider: 'ipquery',
    status: 'ok',
    queriedAt: at,
    ip: '8.8.8.8',
    family: 4,
  });
  assert.equal(normalizeIpQuery({ error: 'upstream error' }, '8.8.8.8', at), undefined);
  assert.equal(normalizeIpQuery(upstream('1.1.1.1'), '8.8.8.8', at), undefined);
  assert.equal(normalizeIpQuery(upstream('127.0.0.1'), '127.0.0.1', at), undefined);
  assert.equal(normalizeIpQuery([upstream()], '8.8.8.8', at), undefined);
});

test('IPQuery addresses compare canonically, including mapped IPv4 and equivalent IPv6', () => {
  assert.equal(normalizeIpQuery(upstream('8.8.8.8'), '::ffff:8.8.8.8', at)?.family, 4);
  assert.equal(
    normalizeIpQuery(upstream('2001:4860:4860::8888'), '2001:4860:4860:0:0:0:0:8888', at)?.family,
    6,
  );
});

test('lookup has one fixed HTTPS target, explicit visitor address, no credentials and no redirects', async () => {
  let calls = 0;
  const result = await queryIpIntelligence('::ffff:8.8.8.8', undefined, {
    fetcher: mockFetch(async (url, init) => {
      calls++;
      assert.equal(url, 'https://api.ipquery.io/8.8.8.8?format=json');
      assert.deepEqual(Object.keys(init!).sort(), ['headers', 'method', 'redirect', 'signal']);
      assert.equal(init?.redirect, 'error');
      assert.equal(init?.method, 'GET');
      assert.deepEqual(init?.headers, { Accept: 'application/json' });
      assert.ok(init?.signal instanceof AbortSignal);
      return json(upstream());
    }),
  });
  assert.equal(calls, 1);
  assert.equal(result.status, 'ok');
  assert.equal(result.ip, '8.8.8.8');
});

test('invalid, private and special-purpose addresses never contact an external API', async () => {
  let calls = 0;
  const fetcher = mockFetch(async () => {
    calls++;
    return json(upstream());
  });
  for (const ip of [
    '127.0.0.1',
    '10.0.0.1',
    '100.64.0.1',
    '169.254.169.254',
    '192.168.1.1',
    '198.51.100.1',
    '::1',
    'fe80::1',
    'fd12::1',
    '2001:db8::1',
    'https://attacker.invalid',
    '8.8.8.8/../../',
    '2130706433',
  ]) {
    const result = await queryIpIntelligence(ip, undefined, { fetcher });
    assert.equal(result.reasonCode, 'non_public_address', ip);
  }
  const controller = new AbortController();
  controller.abort();
  assert.equal(
    (await queryIpIntelligence('8.8.8.8', controller.signal, { fetcher })).status,
    'cancelled',
  );
  assert.equal(calls, 0);
});

test('provider rate limit, refusal and redirect responses are not retried', async () => {
  for (const status of [429, 403, 302, 500]) {
    let calls = 0;
    const result = await queryIpIntelligence('8.8.8.8', undefined, {
      fetcher: mockFetch(async () => {
        calls++;
        return new Response('provider detail not returned', { status });
      }),
    });
    assert.equal(calls, 1);
    assert.equal(result.status, status === 429 ? 'rate_limited' : 'error');
    assert.equal('ip' in result, false);
    assert.equal(JSON.stringify(result).includes('provider detail'), false);
  }
});

test('response size is bounded using actual bytes even without Content-Length', async () => {
  let cancelled = false;
  const streamed = await queryIpIntelligence('8.8.8.8', undefined, {
    maxBytes: 32,
    fetcher: mockFetch(
      async () =>
        new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(new TextEncoder().encode('桃'.repeat(12)));
            },
            cancel() {
              cancelled = true;
            },
          }),
        ),
    ),
  });
  assert.equal(streamed.reasonCode, 'response_too_large');
  assert.equal(cancelled, true);
  const declared = await queryIpIntelligence('8.8.8.8', undefined, {
    maxBytes: 32,
    fetcher: mockFetch(
      async () => new Response('{}', { headers: { 'content-length': '100000000' } }),
    ),
  });
  assert.equal(declared.reasonCode, 'response_too_large');
});

test('malformed or mismatched responses produce an attributed error without fabricated evidence', async () => {
  for (const response of [
    new Response('not JSON'),
    json(upstream('1.1.1.1')),
    new Response(null),
    json({ error: 'bad IP' }),
  ]) {
    const result = await queryIpIntelligence('8.8.8.8', undefined, {
      fetcher: mockFetch(async () => response),
    });
    assert.equal(result.provider, 'ipquery');
    assert.equal(result.reasonCode, 'response_invalid');
    assert.equal('isVpn' in result, false);
    assert.equal('ip' in result, false);
  }
});

async function localProvider(handler: (response: ServerResponse) => void) {
  const server = createServer((_request, response) => handler(response));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const fetcher = mockFetch((_url, init) => fetch(`http://127.0.0.1:${address.port}/`, init));
  return {
    fetcher,
    close: async () => {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

test('deadline aborts a real HTTP response that stalls after headers', async () => {
  const fixture = await localProvider((response) => {
    response.writeHead(200, { 'content-type': 'application/json' });
    response.write('{');
  });
  try {
    const before = Date.now();
    const result = await queryIpIntelligence('8.8.8.8', undefined, {
      fetcher: fixture.fetcher,
      timeoutMs: 100,
    });
    assert.equal(result.status, 'timeout');
    assert.equal(result.reasonCode, 'deadline');
    assert.ok(Date.now() - before < 2000);
  } finally {
    await fixture.close();
  }
});

test('caller cancellation aborts a real HTTP response body and returns no partial evidence', async () => {
  const controller = new AbortController();
  const fixture = await localProvider((response) => {
    response.writeHead(200, { 'content-type': 'application/json' });
    response.write('{');
    controller.abort();
  });
  try {
    const result = await queryIpIntelligence('8.8.8.8', controller.signal, {
      fetcher: fixture.fetcher,
      timeoutMs: 1000,
    });
    assert.equal(result.status, 'cancelled');
    assert.equal('ip' in result, false);
  } finally {
    await fixture.close();
  }
});

async function appFixture(
  providers: NetworkProviderId[] = ['ipquery', 'route-de'],
  trustedProxies: string[] = [],
) {
  return buildServer({
    development: true,
    database: ':memory:',
    secret: 'network-intelligence-test-secret',
    server: serverSchema.parse({ ...rawServer, aiEnabled: false, networkProviders: providers }),
    security: securitySchema.parse({ ...rawSecurity, trustedProxies, maxRequestsPerMinute: 120 }),
  });
}
const request = (payload: unknown, remoteAddress = '8.8.8.8', forwarded?: string) => ({
  method: 'POST' as const,
  url: '/api/observe/network',
  remoteAddress,
  headers: {
    host: 'localhost',
    origin: 'http://localhost',
    'content-type': 'application/json',
    ...(forwarded ? { 'x-forwarded-for': forwarded } : {}),
  },
  payload: JSON.stringify(payload),
});

test('HTTP API contacts no provider for legacy consent, browser-only selections or rejected input', async (t) => {
  let calls = 0;
  t.mock.method(
    globalThis,
    'fetch',
    mockFetch(async () => {
      calls++;
      return json(upstream());
    }),
  );
  const { app } = await appFixture();
  try {
    for (const payload of [
      { consent: true },
      { consent: true, providers: [] },
      { consent: true, providers: ['route-de'] },
    ]) {
      const result = await app.inject(request(payload));
      assert.equal(result.statusCode, 200, result.body);
      assert.deepEqual(result.json().intelligence, []);
    }
    for (const payload of [
      { consent: false, providers: ['ipquery'] },
      { providers: ['ipquery'] },
      { consent: true, providers: ['unknown'] },
      { consent: true, providers: ['ipquery', 'ipquery'] },
      { consent: true, providers: ['ipquery'], ip: '1.1.1.1' },
      { consent: true, providers: ['ipquery'], endpoint: 'http://169.254.169.254/' },
    ]) {
      const result = await app.inject(request(payload));
      assert.equal(result.statusCode, 400, result.body);
    }
    const unconfigured = await app.inject(request({ consent: true, providers: ['route-us'] }));
    assert.equal(unconfigured.statusCode, 409);
    assert.equal(calls, 0);
  } finally {
    await app.close();
  }
});

test('HTTP API looks up the actual visitor socket address, ignores spoofed forwarding and preserves local geo status', async (t) => {
  const called: string[] = [];
  t.mock.method(
    globalThis,
    'fetch',
    mockFetch(async (url) => {
      called.push(url);
      return json(upstream());
    }),
  );
  const { app, db } = await appFixture();
  try {
    const result = await app.inject(
      request({ consent: true, providers: ['ipquery', 'route-de'] }, '8.8.8.8', '1.1.1.1'),
    );
    assert.equal(result.statusCode, 200, result.body);
    const body = result.json();
    assert.deepEqual(called, ['https://api.ipquery.io/8.8.8.8?format=json']);
    assert.equal(body.ip, '8.8.8.8');
    assert.equal(body.intelligence.length, 1);
    assert.equal(body.intelligence[0].provider, 'ipquery');
    assert.equal(body.intelligence[0].country, 'US');
    assert.ok(
      Math.abs(Date.parse(body.observedAt) - Date.parse(body.intelligence[0].queriedAt)) < 1000,
    );
    assert.equal(
      body.geo.status,
      'unavailable',
      'IPQuery must not silently masquerade as the local MMDB',
    );
    assert.equal(result.cookies.length, 0);
    assert.equal(db.get('SELECT COUNT(*) n FROM sessions').n, 0);
    assert.equal(db.get('SELECT COUNT(*) n FROM quota').n, 0);
    assert.equal(result.headers['cache-control'], 'no-store');
  } finally {
    await app.close();
  }
});

test('HTTP API honors only configured proxy hops and does not query the reverse proxy or server exit', async (t) => {
  const called: string[] = [];
  t.mock.method(
    globalThis,
    'fetch',
    mockFetch(async (url) => {
      called.push(url);
      return json(upstream('1.1.1.1'));
    }),
  );
  const { app } = await appFixture(['ipquery'], ['127.0.0.1']);
  try {
    const result = await app.inject(
      request({ consent: true, providers: ['ipquery'] }, '127.0.0.1', '1.1.1.1'),
    );
    assert.equal(result.statusCode, 200, result.body);
    assert.equal(result.json().ip, '1.1.1.1');
    assert.equal(result.json().intelligence[0].ip, '1.1.1.1');
    assert.deepEqual(called, ['https://api.ipquery.io/1.1.1.1?format=json']);
    const local = await app.inject(request({ consent: true, providers: ['ipquery'] }, '127.0.0.1'));
    assert.equal(local.json().intelligence[0].reasonCode, 'non_public_address');
    assert.equal(called.length, 1);
  } finally {
    await app.close();
  }
});

test('disabled provider configuration cannot be overridden by a client consent payload', async (t) => {
  let calls = 0;
  t.mock.method(
    globalThis,
    'fetch',
    mockFetch(async () => {
      calls++;
      return json(upstream());
    }),
  );
  const { app } = await appFixture([]);
  try {
    const result = await app.inject(request({ consent: true, providers: ['ipquery'] }));
    assert.equal(result.statusCode, 409);
    assert.equal(calls, 0);
  } finally {
    await app.close();
  }
});

test('provider failures retain successful same-origin HTTP evidence', async (t) => {
  t.mock.method(
    globalThis,
    'fetch',
    mockFetch(async () => new Response('quota exhausted', { status: 429 })),
  );
  const { app } = await appFixture();
  try {
    const result = await app.inject(request({ consent: true, providers: ['ipquery'] }));
    assert.equal(result.statusCode, 200, result.body);
    assert.equal(result.json().ip, '8.8.8.8');
    assert.equal(result.json().intelligence[0].status, 'rate_limited');
    assert.equal('isVpn' in result.json().intelligence[0], false);
  } finally {
    await app.close();
  }
});

test('closing the browser connection cancels an in-flight provider request', async (t) => {
  let start!: () => void, stopped!: () => void;
  const started = new Promise<void>((resolve) => {
    start = resolve;
  });
  const cancelled = new Promise<void>((resolve) => {
    stopped = resolve;
  });
  t.mock.method(
    globalThis,
    'fetch',
    mockFetch(
      (_url, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener(
            'abort',
            () => {
              stopped();
              reject(new DOMException('aborted', 'AbortError'));
            },
            { once: true },
          );
          start();
        }),
    ),
  );
  const { app } = await appFixture(['ipquery'], ['127.0.0.1']);
  let client: ReturnType<typeof httpRequest> | undefined;
  try {
    const origin = await app.listen({ host: '127.0.0.1', port: 0 });
    client = httpRequest(`${origin}/api/observe/network`, {
      method: 'POST',
      headers: { origin, 'content-type': 'application/json', 'x-forwarded-for': '8.8.8.8' },
    });
    client.on('error', () => {});
    client.end(JSON.stringify({ consent: true, providers: ['ipquery'] }));
    const deadline = (promise: Promise<void>) =>
      new Promise<void>((resolve, reject) => {
        const timer = setTimeout(
          () => reject(new Error('Expected network lifecycle event within 1 second')),
          1000,
        );
        promise.then(
          () => {
            clearTimeout(timer);
            resolve();
          },
          (error) => {
            clearTimeout(timer);
            reject(error);
          },
        );
      });
    await deadline(started);
    client.destroy();
    await deadline(cancelled);
  } finally {
    client?.destroy();
    await app.close();
  }
});
