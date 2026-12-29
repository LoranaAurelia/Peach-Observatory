import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, writeFile, rm } from 'node:fs/promises';
import { resolve, dirname } from 'node:path';
import { pathToFileURL } from 'node:url';
import { compile } from 'svelte/compiler';
import { render } from 'svelte/server';
import { newId, type Observation, type HistoryBlock } from '../packages/contracts';
import {
  networkEvidence,
  networkEvidenceCopy as copy,
} from '../apps/web/src/components/network-evidence';
import { routeEndpointProbe, type RouteEndpointsValue } from '../packages/probes/route-endpoints';
const stamp = new Date().toISOString();
const observation = (probeId: string, value: unknown): Observation => ({
  id: newId(),
  probeId,
  value,
  scope: 'network_observation',
  sensitivity: 'sensitive',
  status: 'ok',
  source: 'fixture',
  observedAt: stamp,
  snapshotId: newId(),
  semantics: 'reported',
  durationMs: 5,
});
function fixture() {
  const network = observation('network', {
    ip: '8.8.8.8',
    family: 4,
    observedAt: stamp,
    intelligence: [
      {
        provider: 'ipquery',
        status: 'ok',
        queriedAt: stamp,
        ip: '8.8.8.8',
        family: 4,
        asn: 15169,
        organization: '<img src=x onerror=alert(1)> 8.8.8.8',
        isp: 'Example ISP',
        country: 'AU',
        countryName: 'Australia',
        isVpn: false,
        isProxy: true,
        isDatacenter: false,
        riskScore: 80,
      },
    ],
  });
  const routes = observation('networkRoutes', {
    results: [
      {
        providerId: 'route-de',
        status: 'ok',
        address: '1.1.1.1',
        family: 4,
        observedAt: stamp,
        durationMs: 10,
        metadata: {
          source: 'ipapi.is',
          asn: 13335,
          organization: 'Example route organization',
          company: '<script>alert(1)</script>',
          countryName: 'Australia',
          region: 'Queensland',
          city: 'Brisbane',
          timezone: 'Australia/Brisbane',
        },
      },
      {
        providerId: 'route-us',
        status: 'rate_limited',
        observedAt: stamp,
        durationMs: 10,
        reasonCode: 'provider_rate_limit',
      },
    ],
  });
  const webrtc = observation('webrtc', {
    publicCandidates: [
      { address: '2606:4700:4700::1111', family: 6, type: 'host', protocol: 'udp' },
    ],
    hiddenCandidates: { private: 0, mdns: 0 },
    gathering: 'complete',
    stunConfigured: true,
  });
  return [network, routes, webrtc];
}

test('network cards keep every source separate, distinguish endpoint region from IP country and retain unknown flags', () => {
  const cards = networkEvidence(fixture());
  const main = cards.find((card) => card.id === 'ipquery-0')!;
  const route = cards.find((card) => card.id === 'route-de')!;
  const value = (card: typeof main, label: string) =>
    card.rows.find((row) => row.label === label)?.value;
  assert.equal(value(main, copy.asn), 'AS15169');
  assert.equal(value(main, copy.isp), 'Example ISP');
  assert.equal(value(main, copy.mobile), copy.unknown);
  assert.equal(value(main, copy.vpn), copy.flagNo);
  assert.equal(value(main, copy.proxy), copy.flagYes);
  assert.equal(value(main, copy.residential), copy.residentialUnknown);
  assert.match(value(main, copy.risk)!, /80 \/ 100.*非概率/);
  assert.equal(value(route, copy.target), '德国');
  assert.equal(value(route, copy.country), 'Australia');
  assert.equal(value(route, copy.asn), 'AS13335');
  assert.ok(
    !route.rows.some((row) => row.label === copy.vpn || row.label === copy.risk),
    'HTTP classifications must never leak onto regional paths',
  );
  assert.equal(cards.find((card) => card.id === 'route-us')!.status, copy.statuses.rate_limited);
});

test('revealing addresses changes only locally derived display strings and default display contains no raw address', () => {
  const observations = fixture();
  const before = structuredClone(observations);
  const masked = JSON.stringify(networkEvidence(observations));
  const revealed = JSON.stringify(networkEvidence(observations, true));
  for (const address of ['8.8.8.8', '1.1.1.1', '2606:4700:4700::1111']) {
    assert.ok(!masked.includes(address));
    assert.ok(revealed.includes(address));
  }
  assert.deepEqual(observations, before);
});

test('mismatched IPQuery addresses cannot supply HTTP classifications or ownership', () => {
  const observations = fixture();
  (observations[0].value as any).intelligence[0].ip = '9.9.9.9';
  const card = networkEvidence(observations).find((card) => card.id === 'ipquery-0')!;
  assert.equal(card.note, copy.providerRejected);
  assert.equal(card.status, copy.statuses.error);
  assert.equal(card.rows.find((row) => row.label === copy.proxy)?.value, copy.unknown);
  assert.equal(card.rows.find((row) => row.label === copy.asn)?.value, copy.unknown);
});

test('actual network evidence markup escapes source labels and has no default hidden or visible full IP', async () => {
  const filename = resolve('apps/web/src/components/NetworkEvidence.svelte');
  const temp = resolve(dirname(filename), `.network-evidence-${newId()}.mjs`);
  let calls = 0;
  const original = globalThis.fetch;
  globalThis.fetch = async () => {
    calls++;
    throw new Error('rendering must not request anything');
  };
  try {
    await writeFile(
      temp,
      compile(await readFile(filename, 'utf8'), { filename, generate: 'server' }).js.code,
    );
    const Component = (await import(pathToFileURL(temp).href)).default;
    const block: HistoryBlock = {
      id: newId(),
      scene: 'network',
      observations: fixture(),
      findings: [],
      lines: [],
      narrationSource: 'template',
      snapshotId: newId(),
      durationMs: 20,
    };
    const output = render(Component, { props: { block } }).body;
    for (const address of ['8.8.8.8', '1.1.1.1', '2606:4700:4700::1111'])
      assert.ok(!output.includes(address));
    assert.ok(output.includes(copy.expand));
    assert.ok(
      !/<details[^>]*\bopen(?:[\s=>]|$)/.test(output),
      'network details must be collapsed by default',
    );
    assert.ok(output.includes('8.8.*.*'));
    assert.ok(output.includes('1.1.*.*'));
    assert.ok(output.includes(copy.reveal));
    assert.ok(!output.includes('<img src=x'));
    assert.ok(!output.includes('<script>alert(1)</script>'));
    assert.ok(output.includes('&lt;img'));
    assert.ok(output.includes('&lt;script>'));
    assert.equal(calls, 0);
  } finally {
    globalThis.fetch = original;
    await rm(temp, { force: true });
  }
});

test('anonymous regional metadata is retained from the existing response without another request or paid-tier fields', async () => {
  let calls = 0;
  const original = globalThis.fetch;
  globalThis.fetch = async () => {
    calls++;
    return Response.json({
      ip: '1.1.1.1',
      asn: 'AS13335 Example transit',
      company: 'Example company',
      country: 'Australia',
      region: 'Queensland',
      city: 'Brisbane',
      timezone: 'Australia/Brisbane',
      is_vpn: true,
      location: { country_code: 'DE' },
    });
  };
  try {
    const observation = await routeEndpointProbe(['route-de'], new AbortController().signal);
    const metadata = (observation.value as RouteEndpointsValue).results[0].metadata;
    assert.equal(calls, 1);
    assert.equal(metadata?.asn, 13335);
    assert.equal(metadata?.organization, 'Example transit');
    assert.equal(metadata?.company, 'Example company');
    assert.equal(metadata?.countryName, 'Australia');
    assert.ok(!JSON.stringify(metadata).includes('is_vpn'));
    assert.ok(!JSON.stringify(metadata).includes('country_code'));
  } finally {
    globalThis.fetch = original;
  }
});

for (const [name, mutate] of [
  [
    'stale query',
    (observations: Observation[]) => {
      (observations[0].value as any).intelligence[0].queriedAt = new Date(
        Date.parse(stamp) + 60000,
      ).toISOString();
    },
  ],
  [
    'wrong address family',
    (observations: Observation[]) => {
      (observations[0].value as any).intelligence[0].family = 6;
    },
  ],
  [
    'duplicate provider',
    (observations: Observation[]) => {
      const entries = (observations[0].value as any).intelligence;
      entries.push(structuredClone(entries[0]));
    },
  ],
  [
    'failed observation',
    (observations: Observation[]) => {
      observations[0].status = 'error';
    },
  ],
  [
    'private HTTP and absent query IP',
    (observations: Observation[]) => {
      const value = observations[0].value as any;
      value.ip = '127.0.0.1';
      delete value.intelligence[0].ip;
    },
  ],
] as const) {
  test(`network evidence rejects ${name} using the same boundary as narration`, () => {
    const observations = fixture();
    mutate(observations);
    const cards = networkEvidence(observations).filter((card) => card.id.startsWith('ipquery-'));
    assert.ok(cards.length);
    for (const card of cards) {
      assert.equal(card.status, copy.statuses.error);
      assert.equal(card.note, copy.providerRejected);
      assert.equal(card.rows.find((row) => row.label === copy.proxy)?.value, copy.unknown);
      assert.equal(card.rows.find((row) => row.label === copy.asn)?.value, copy.unknown);
      assert.ok(card.rows.some((row) => row.label === copy.providerTime));
    }
  });
}

test('default masking covers mapped and expanded address spellings embedded in provider metadata', () => {
  const observations = fixture();
  const value = observations[0].value as any;
  value.intelligence[0].ip = '::ffff:808:808';
  value.intelligence[0].organization = 'Transit ::ffff:808:808';
  const rtc = observations[2].value as any;
  rtc.publicCandidates[0].address = '2606:4700:4700:0000:0000:0000:0000:1111';
  value.intelligence[0].isp = 'Route 2606:4700:4700:0000:0000:0000:0000:1111';
  const masked = JSON.stringify(networkEvidence(observations));
  assert.ok(!masked.includes('::ffff:808:808'));
  assert.ok(!masked.includes('2606:4700:4700:0000:0000:0000:0000:1111'));
  assert.ok(masked.includes('Transit 8.8.*.*'));
  const revealed = JSON.stringify(networkEvidence(observations, true));
  assert.ok(revealed.includes('::ffff:808:808'));
});

test('mapped IPv4 HTTP addresses retain the normalized IPv4 family label', () => {
  const observations = fixture();
  (observations[0].value as any).ip = '::ffff:8.8.8.8';
  const card = networkEvidence(observations).find((card) => card.id === 'http')!;
  assert.equal(card.rows.find((row) => row.label === copy.family)?.value, 'IPv4');
});

test('mainland endpoint keeps its own provider and never inherits ipapi ownership metadata', () => {
  const routes = observation('networkRoutes', {
    results: [
      {
        providerId: 'route-cn',
        status: 'ok',
        address: '1.1.1.1',
        family: 4,
        observedAt: stamp,
        durationMs: 10,
      },
    ],
  });
  const card = networkEvidence([routes])[0];
  assert.ok(card.source.includes('USTC') || card.source.includes('科大'));
  assert.ok(!card.source.includes('ipapi.is'));
  assert.equal(card.rows.find((row) => row.label === copy.target)?.value, '中国大陆');
  assert.equal(card.rows.find((row) => row.label === copy.country)?.value, copy.unknown);
  assert.equal(card.rows.find((row) => row.label === copy.asn)?.value, copy.unknown);
});

test('network overview separates infrastructure type from anonymity labels and preserves unknown access types', () => {
  const observations = fixture();
  const data = (observations[0].value as any).intelligence[0];
  Object.assign(data, {
    asn: 56046,
    organization: 'China Mobile communications corporation',
    isp: 'China Mobile communications corporation',
    isDatacenter: false,
    isMobile: false,
    isVpn: false,
    isProxy: false,
    isTor: false,
    riskScore: 0,
  });
  const overview = () => networkEvidence(observations).find((c) => c.id === 'ipquery-0')!.overview!;
  assert.equal(
    overview().find((r) => r.label === copy.networkType)!.value,
    copy.networkTypes.unknown,
  );
  assert.equal(overview().find((r) => r.label === copy.exitType)!.value, copy.flagNo);
  assert.match(
    overview().find((r) => r.label === copy.networkOwner)!.value,
    /AS56046.*China Mobile/,
  );
  for (const score of [0, 50, 100]) {
    data.riskScore = score;
    assert.equal(
      overview().find((r) => r.label === copy.networkType)!.value,
      copy.networkTypes.unknown,
    );
  }
  data.isDatacenter = true;
  data.isVpn = true;
  assert.equal(
    overview().find((r) => r.label === copy.networkType)!.value,
    copy.networkTypes.hosting,
  );
  assert.equal(overview().find((r) => r.label === copy.exitType)!.value, copy.exitTypes.vpn);
  data.isMobile = true;
  assert.equal(
    overview().find((r) => r.label === copy.networkType)!.value,
    copy.networkTypes.hostingMobile,
  );
  data.isDatacenter = false;
  assert.equal(
    overview().find((r) => r.label === copy.networkType)!.value,
    copy.networkTypes.mobile,
  );
  data.isMobile = false;
  data.isVpn = false;
  delete data.isProxy;
  assert.equal(overview().find((r) => r.label === copy.exitType)!.value, copy.incompleteFlags);
  data.ip = '1.1.1.1';
  assert.equal(
    networkEvidence(observations).find((c) => c.id === 'ipquery-0')!.overview,
    undefined,
  );
});
