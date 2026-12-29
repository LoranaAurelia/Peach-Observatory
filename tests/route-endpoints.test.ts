import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, writeFile, rm } from 'node:fs/promises';
import { resolve, dirname } from 'node:path';
import { pathToFileURL } from 'node:url';
import { compile } from 'svelte/compiler';
import { render } from 'svelte/server';
import { newId } from '../packages/contracts';
import { networkProviders, type NetworkProviderId } from '../packages/network/providers';
import { routeEndpointProbe, type RouteEndpointsValue } from '../packages/probes/route-endpoints';
import { NetworkRoutesSchema, BROWSER_ROUTE_IDS } from '../packages/network/route-evidence';

const results = (observation: Awaited<ReturnType<typeof routeEndpointProbe>>) =>
  (observation.value as RouteEndpointsValue).results;

test('browser endpoint requests use only selected fixed destinations, omit credentials/referrer and retain each address family', async () => {
  const original = globalThis.fetch;
  const calls: { url: string; options?: RequestInit }[] = [];
  globalThis.fetch = async (url, options) => {
    calls.push({ url: String(url), options });
    return Response.json({
      ip: String(url) === networkProviders['echo-v6'].endpoint ? '2606:4700:4700::1111' : '1.1.1.1',
      ignored: 'never retained',
    });
  };
  try {
    const observation = await routeEndpointProbe(
      ['ipquery', 'route-de', 'echo-v4', 'echo-v6'],
      new AbortController().signal,
    );
    assert.equal(observation.status, 'ok');
    assert.deepEqual(
      calls.map((call) => call.url),
      ['route-de', 'echo-v4', 'echo-v6'].map(
        (id) => networkProviders[id as NetworkProviderId].endpoint,
      ),
    );
    for (const { options } of calls) {
      assert.equal(options?.credentials, 'omit');
      assert.equal(options?.referrerPolicy, 'no-referrer');
      assert.equal(options?.mode, 'cors');
      assert.equal(options?.redirect, 'error');
      assert.equal(options?.method, 'GET');
      assert.equal(options?.body, undefined);
      assert.equal(options?.headers, undefined);
    }
    assert.deepEqual(
      results(observation).map((result) => result.family),
      [4, 4, 6],
    );
    assert.ok(
      results(observation).every(
        (result) => Number.isFinite(Date.parse(result.observedAt)) && result.durationMs >= 0,
      ),
    );
    assert.ok(!JSON.stringify(observation).includes('never retained'));
    assert.equal(observation.sensitivity, 'sensitive');
  } finally {
    globalThis.fetch = original;
  }
});

test('empty/server-only/invalid provider selections never call an external endpoint', async () => {
  const original = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => {
    calls++;
    throw new Error('unexpected request');
  };
  try {
    assert.equal((await routeEndpointProbe([], new AbortController().signal)).status, 'skipped');
    assert.equal(
      (await routeEndpointProbe(['ipquery'], new AbortController().signal)).status,
      'skipped',
    );
    assert.equal(
      (
        await routeEndpointProbe(
          ['https://attacker.invalid'] as unknown as NetworkProviderId[],
          new AbortController().signal,
        )
      ).status,
      'error',
    );
    assert.equal(
      (await routeEndpointProbe(['echo-v4', 'echo-v4'], new AbortController().signal)).status,
      'error',
    );
    assert.equal(calls, 0);
  } finally {
    globalThis.fetch = original;
  }
});

test('rate limits, invalid output and CORS/network failures remain separate results without retries', async () => {
  const original = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async (url) => {
    calls++;
    if (String(url) === networkProviders['route-de'].endpoint)
      return new Response('', { status: 429 });
    if (String(url) === networkProviders['route-us'].endpoint)
      return Response.json({ ip: '192.168.1.1' });
    throw new TypeError('CORS or network failure');
  };
  try {
    const observation = await routeEndpointProbe(
      ['route-de', 'route-us', 'route-sg'],
      new AbortController().signal,
    );
    assert.equal(observation.status, 'partial');
    assert.equal(calls, 3);
    assert.deepEqual(
      results(observation).map((result) => result.status),
      ['rate_limited', 'error', 'error'],
    );
    assert.ok(results(observation).every((result) => result.address === undefined));
  } finally {
    globalThis.fetch = original;
  }
});

test('IPv4/IPv6 echo endpoints reject an unexpected address family', async () => {
  const original = globalThis.fetch;
  globalThis.fetch = async () => Response.json({ ip: '1.1.1.1' });
  try {
    const observation = await routeEndpointProbe(['echo-v6'], new AbortController().signal);
    assert.equal(results(observation)[0].status, 'error');
    assert.equal(results(observation)[0].reasonCode, 'unexpected_address_family');
  } finally {
    globalThis.fetch = original;
  }
});

test('response size is capped for declared and streaming bodies', async () => {
  const original = globalThis.fetch;
  let cancelled = 0;
  globalThis.fetch = async (url) =>
    new Response(
      new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new TextEncoder().encode('x'.repeat(40000)));
        },
        cancel() {
          cancelled++;
        },
      }),
      {
        headers:
          String(url) === networkProviders['route-de'].endpoint
            ? { 'content-length': '40000' }
            : {},
      },
    );
  try {
    const observation = await routeEndpointProbe(
      ['route-de', 'route-us'],
      new AbortController().signal,
    );
    assert.deepEqual(
      results(observation).map((result) => result.reasonCode),
      ['response_too_large', 'response_too_large'],
    );
    assert.equal(cancelled, 2);
  } finally {
    globalThis.fetch = original;
  }
});

test('response reading is bounded by the endpoint timeout and cancels a stalled stream', async () => {
  const original = globalThis.fetch;
  let cancelled = 0;
  globalThis.fetch = async () =>
    new Response(
      new ReadableStream<Uint8Array>({
        cancel() {
          cancelled++;
        },
      }),
    );
  try {
    const observation = await routeEndpointProbe(['route-de'], new AbortController().signal, 10);
    assert.equal(results(observation)[0].status, 'timeout');
    assert.equal(cancelled, 1);
  } finally {
    globalThis.fetch = original;
  }
});

test('cancellation preserves completed endpoints and records all unfinished endpoints without addresses', async () => {
  const original = globalThis.fetch;
  const controller = new AbortController();
  let calls = 0;
  globalThis.fetch = async (url, init) => {
    calls++;
    if (String(url) === networkProviders['route-de'].endpoint)
      return Response.json({ ip: '1.1.1.1' });
    return new Promise((_resolve, reject) =>
      init?.signal?.addEventListener(
        'abort',
        () => reject(new DOMException('cancelled', 'AbortError')),
        { once: true },
      ),
    );
  };
  try {
    const seen: string[] = [];
    const task = routeEndpointProbe(
      ['route-de', 'route-us', 'route-sg'],
      controller.signal,
      1000,
      (result) => seen.push(result.providerId),
    );
    await new Promise((resolve) => setTimeout(resolve, 0));
    controller.abort();
    const observation = await task;
    assert.equal(calls, 3);
    assert.equal(observation.status, 'partial');
    assert.deepEqual(
      results(observation).map((result) => result.status),
      ['ok', 'cancelled', 'cancelled'],
    );
    assert.equal(results(observation)[0].address, '1.1.1.1');
    assert.ok(
      results(observation)
        .slice(1)
        .every((result) => result.address === undefined),
    );
    assert.equal(seen.length, 3);
  } finally {
    globalThis.fetch = original;
  }
});

test('already cancelled consent task contacts no endpoint and retains a status for every selected provider', async () => {
  const original = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => {
    calls++;
    throw new Error('unexpected');
  };
  const controller = new AbortController();
  controller.abort();
  try {
    const observation = await routeEndpointProbe(['echo-v4', 'echo-v6'], controller.signal);
    assert.equal(observation.status, 'cancelled');
    assert.equal(calls, 0);
    assert.deepEqual(
      results(observation).map((result) => result.status),
      ['cancelled', 'cancelled'],
    );
  } finally {
    globalThis.fetch = original;
  }
});

test('actual consent component groups configured services and exposes their endpoints, purposes and data transfers', async () => {
  const filename = resolve('apps/web/src/components/NetworkProviders.svelte');
  const temp = resolve(dirname(filename), `.network-consent-${newId()}.mjs`);
  try {
    await writeFile(
      temp,
      compile(await readFile(filename, 'utf8'), { filename, generate: 'server' }).js.code,
    );
    const Component = (await import(pathToFileURL(temp).href)).default;
    const output = render(Component, {
      props: {
        ids: ['ipquery', 'route-cn', 'route-de', 'route-us', 'route-sg', 'echo-v4', 'echo-v6'],
        stunUrls: ['stun:stun.example.com:3478'],
      },
    }).body;
    assert.match(output, /共 8 个端点/);
    for (const provider of Object.values(networkProviders)) {
      assert.ok(output.includes(provider.endpoint), provider.id);
      assert.ok(output.includes(provider.docsUrl), provider.id);
      assert.ok(output.includes(provider.dataSent), provider.id);
    }
    assert.match(output, /本站取得本次 HTTP 连接的有效公网 IP 时，会将它交给 IPQuery/);
    assert.match(output, /缺少公网来源的资料查询会跳过/);
    assert.match(output, /stun:stun\.example\.com:3478/);
    assert.ok((output.match(/<details/g) ?? []).length >= 5);
    const empty = render(Component, { props: { ids: [], stunUrls: [] } }).body;
    assert.match(empty, /本次只联系本站/);
    assert.ok(!empty.includes('<details'));
    const google = render(Component, {
      props: { ids: [], stunUrls: ['stun:stun.l.google.com:19302'] },
    }).body;
    assert.match(google, /本次可尝试 Google STUN/);
    const deceptive = render(Component, {
      props: { ids: [], stunUrls: ['stun:stun.l.google.com.example.com:19302'] },
    }).body;
    assert.ok(!deceptive.includes('Google STUN'));
    assert.ok(deceptive.includes('自定义 STUN 服务'));
    const browserOnly = render(Component, { props: { ids: ['echo-v4'], stunUrls: [] } }).body;
    assert.ok(!browserOnly.includes('交给 IPQuery'));
    assert.ok(!browserOnly.includes('STUN'));
  } finally {
    await rm(temp, { force: true });
  }
});

test('USTC mainland echo parses only processedString as a complete public IPv4 without requesting speed tests', async () => {
  const original = globalThis.fetch;
  const calls: string[] = [];
  globalThis.fetch = async (url) => {
    calls.push(String(url));
    return Response.json({
      processedString: '1.1.1.1',
      rawIspInfo: 'PRIVATE_PROVIDER_INFO',
      asn: 'AS1234 must not be adopted',
      company: 'not part of this endpoint contract',
    });
  };
  try {
    const observation = await routeEndpointProbe(['route-cn'], new AbortController().signal);
    assert.equal(observation.status, 'ok');
    assert.deepEqual(calls, ['https://test.ustc.edu.cn/backend/getIP.php?cors=true']);
    assert.equal(results(observation)[0].address, '1.1.1.1');
    assert.equal(results(observation)[0].family, 4);
    assert.equal(results(observation)[0].metadata, undefined);
    assert.ok(!JSON.stringify(observation).includes('PRIVATE_PROVIDER_INFO'));
    assert.ok(!JSON.stringify(observation).includes('AS1234'));
  } finally {
    globalThis.fetch = original;
  }
});

test('USTC echo rejects embedded addresses, HTML, alternate IP fields and IPv6 without fallback requests', async () => {
  const original = globalThis.fetch;
  let calls = 0;
  try {
    for (const body of [
      { processedString: '1.1.1.1 - Provider' },
      { processedString: '<span>1.1.1.1</span>' },
      { ip: '1.1.1.1' },
      { processedString: 'invalid', ip: '1.1.1.1' },
      { processedString: '127.0.0.1' },
      { processedString: '2606:4700:4700::1111' },
    ]) {
      globalThis.fetch = async () => {
        calls++;
        return Response.json(body);
      };
      const observation = await routeEndpointProbe(['route-cn'], new AbortController().signal);
      assert.equal(results(observation)[0].status, 'error');
      assert.equal(results(observation)[0].address, undefined);
    }
    assert.equal(calls, 6);
  } finally {
    globalThis.fetch = original;
  }
});

test('all six configured browser endpoints survive schema validation while mainland metadata injection is rejected', async () => {
  const original = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async (url) => {
    calls++;
    if (String(url) === networkProviders['route-cn'].endpoint)
      return Response.json({ processedString: '1.1.1.1', rawIspInfo: '' });
    return Response.json({
      ip: String(url) === networkProviders['echo-v6'].endpoint ? '2606:4700:4700::1111' : '1.1.1.1',
    });
  };
  try {
    const observation = await routeEndpointProbe(
      [...BROWSER_ROUTE_IDS],
      new AbortController().signal,
    );
    assert.equal(calls, 6);
    assert.equal(results(observation).length, 6);
    assert.equal(NetworkRoutesSchema.safeParse(observation.value).success, true);
    const changed = structuredClone(observation.value) as RouteEndpointsValue;
    changed.results.find((result) => result.providerId === 'route-cn')!.metadata = {
      source: 'ipapi.is',
      countryName: 'China',
    };
    assert.equal(NetworkRoutesSchema.safeParse(changed).success, false);
  } finally {
    globalThis.fetch = original;
  }
});
