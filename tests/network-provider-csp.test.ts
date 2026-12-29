import { test } from 'node:test';
import assert from 'node:assert/strict';
import { contentSecurityPolicy } from '../apps/server/src/http-security';
import { buildServer } from '../apps/server/src/app';
import { serverSchema, securitySchema } from '../packages/config/server';
import serverRaw from '../config/server.json';
import securityRaw from '../config/security.json';
import { NETWORK_PROVIDER_IDS } from '../packages/network/providers';

const connect = (policy: string) =>
  policy
    .split(';')
    .map((part) => part.trim())
    .find((part) => part.startsWith('connect-src '));

test('production CSP permits only configured browser provider origins, never server-only enrichment or arbitrary connections', () => {
  assert.equal(
    connect(contentSecurityPolicy([])),
    "connect-src 'self' https://api.bigdatacloud.net",
  );
  assert.equal(
    connect(contentSecurityPolicy(['ipquery'])),
    "connect-src 'self' https://api.bigdatacloud.net",
  );
  const selected = contentSecurityPolicy(['route-de', 'echo-v6', 'ipquery']);
  assert.equal(
    connect(selected),
    "connect-src 'self' https://de.ipapi.is https://api6.ipify.org https://api.bigdatacloud.net",
  );
  for (const disallowed of [
    'api.ipquery.io',
    'test.ustc.edu.cn',
    'us.ipapi.is',
    'sg.ipapi.is',
    'api.ipify.org',
    '*',
    'https:;',
  ])
    assert.ok(!selected.includes(disallowed), disallowed);
  assert.match(selected, /script-src 'self';/);
  assert.match(selected, /media-src 'none';/);
  assert.match(selected, /frame-ancestors 'none';/);
  const all = connect(contentSecurityPolicy(NETWORK_PROVIDER_IDS))!;
  assert.equal(
    all.split(' ').length,
    9,
    'self plus six network origins and separately consented place lookup',
  );
  assert.equal(
    connect(contentSecurityPolicy(['route-cn'])),
    "connect-src 'self' https://test.ustc.edu.cn https://api.bigdatacloud.net",
  );
});

test('real production response exposes the same provider capability set admitted by its CSP', async () => {
  const server = serverSchema.parse({
    ...serverRaw,
    networkProviders: ['route-cn', 'route-us', 'echo-v4', 'ipquery'],
  });
  const { app } = await buildServer({
    server,
    security: securitySchema.parse({ ...securityRaw, allowedOrigins: ['https://example.com'] }),
    database: ':memory:',
    development: false,
    secret: 'network-csp-fixture-secret-1234567890',
  });
  try {
    const response = await app.inject('/api/config');
    assert.equal(response.statusCode, 200);
    assert.deepEqual(response.json().networkProviders, server.networkProviders);
    assert.equal(
      connect(String(response.headers['content-security-policy'])),
      "connect-src 'self' https://test.ustc.edu.cn https://us.ipapi.is https://api.ipify.org https://api.bigdatacloud.net",
    );
  } finally {
    await app.close();
  }
});
