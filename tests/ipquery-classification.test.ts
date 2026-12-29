import test from 'node:test';
import assert from 'node:assert/strict';
import { queryIpIntelligence } from '../apps/server/src/network/intelligence';
import { classificationState } from '../packages/network/classification';
import { networkAnalysis } from '../packages/story/network-analysis';
import type { ObservationMap } from '../packages/contracts';

test('IPQuery false, missing, invalid and true flags remain distinguishable through the HTTP parser and logs', async () => {
  const rawFlags = {
    is_mobile: false,
    is_vpn: false,
    is_proxy: false,
    is_tor: false,
    is_datacenter: false,
  };
  const logs: Record<string, any>[] = [];
  const run = (risk: unknown, ip = '1.1.1.1') =>
    queryIpIntelligence(ip, undefined, {
      log: (entry) => logs.push(entry),
      fetcher: async () => Response.json({ ip, risk }),
    });
  const all = await run(rawFlags);
  assert.equal(classificationState(all).state, 'all_negative');
  const partial = await run({ is_vpn: false });
  assert.equal(classificationState(partial).state, 'partial');
  const missing = await run({ is_vpn: 'false' });
  assert.equal(classificationState(missing).state, 'missing');
  const hosting = await run({ ...rawFlags, is_datacenter: true });
  assert.equal(hosting.isDatacenter, true);
  assert.equal(logs[2].rawFlags.is_vpn, 'invalid');
  assert.equal(logs[2].flags.is_vpn, null);
  assert.equal(logs[3].flags.is_datacenter, true);
  assert.equal(logs[0].targetTag, logs[3].targetTag);
  await run(rawFlags, '8.8.8.8');
  assert.notEqual(logs[4].targetTag, logs[0].targetTag);
  assert.doesNotMatch(JSON.stringify(logs), /1\.1\.1\.1|8\.8\.8\.8/);
});
test('a partially supplied classification is never described as all five types being unmarked', async () => {
  const result = await queryIpIntelligence('1.1.1.1', undefined, {
    log: () => {},
    fetcher: async () => Response.json({ ip: '1.1.1.1', risk: { is_vpn: false } }),
  });
  const o: ObservationMap = {
    network: {
      id: 'net',
      probeId: 'network',
      status: 'ok',
      observedAt: result.queriedAt,
      snapshotId: 'net',
      source: 'fixture',
      scope: 'network_observation',
      durationMs: 1,
      semantics: 'reported',
      sensitivity: 'sensitive',
      value: { ip: '1.1.1.1', family: 4, intelligence: [result] },
    },
  };
  const text = networkAnalysis(o).join('');
  assert.match(text, /没标出VPN/);
  assert.match(text, /代理、Tor、机房、移动网络这几项没有返回/);
  assert.doesNotMatch(text, /没把这个出口列进|分不清它属于/);
});
