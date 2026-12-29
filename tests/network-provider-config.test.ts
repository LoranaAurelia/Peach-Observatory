import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  NETWORK_PROVIDER_IDS,
  NetworkProviderIdsSchema,
  networkProviders,
} from '../packages/network/providers';
import { serverSchema } from '../packages/config/server';
import { PublicRuntimeSchema } from '../packages/contracts';
import { safeRuntime } from '../apps/web/src/api';
import serverRaw from '../config/server.json';

test('network capabilities use fixed documented HTTPS destinations and cannot contain arbitrary URLs or duplicate requests', () => {
  for (const id of NETWORK_PROVIDER_IDS) {
    const provider = networkProviders[id];
    const endpoint = new URL(provider.endpoint.replace('{ip}', '8.8.8.8'));
    assert.equal(endpoint.protocol, 'https:');
    assert.equal(endpoint.username, '');
    assert.equal(endpoint.password, '');
    assert.equal(new URL(provider.docsUrl).protocol, 'https:');
    assert.ok(provider.dataSent && provider.limits && provider.purpose);
  }
  assert.equal(networkProviders.ipquery.execution, 'server');
  assert.equal(
    networkProviders['route-cn'].endpoint,
    'https://test.ustc.edu.cn/backend/getIP.php?cors=true',
  );
  assert.equal(networkProviders['route-cn'].regionLabel, '中国大陆');
  assert.equal(networkProviders['route-cn'].execution, 'browser');
  assert.equal(
    NETWORK_PROVIDER_IDS.filter((id) => networkProviders[id].execution === 'server').length,
    1,
  );
  for (const invalid of [
    ['https://example.com'],
    ['ipquery', 'ipquery'],
    ['toString'],
    ['__proto__'],
  ])
    assert.equal(NetworkProviderIdsSchema.safeParse(invalid).success, false);
});

test('server capabilities can all be disabled while old public payloads never imply third-party permission', () => {
  const { networkProviders: _serverProviders, ...legacyServer } = serverRaw;
  const { networkProviders: _runtimeProviders, ...legacyRuntime } = safeRuntime;
  assert.deepEqual(serverSchema.parse(legacyServer).networkProviders, [...NETWORK_PROVIDER_IDS]);
  assert.deepEqual(serverSchema.parse(serverRaw).networkProviders, [...NETWORK_PROVIDER_IDS]);
  assert.deepEqual(serverSchema.parse({ ...serverRaw, networkProviders: [] }).networkProviders, []);
  assert.deepEqual(PublicRuntimeSchema.parse(legacyRuntime).networkProviders, []);
  assert.deepEqual(
    PublicRuntimeSchema.parse({ ...safeRuntime, networkProviders: ['ipquery'] }).networkProviders,
    ['ipquery'],
  );
  assert.deepEqual(
    PublicRuntimeSchema.parse({ ...safeRuntime, networkProviders: ['route-cn'] }).networkProviders,
    ['route-cn'],
  );
  assert.throws(() =>
    serverSchema.parse({ ...serverRaw, networkProviders: ['http://localhost:3000'] }),
  );
});
