import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { execute } from '../packages/probes/runner';
import { localDefs } from '../packages/probes/local';
import { permissionProbe } from '../packages/probes/permissions';
import { routeEndpointProbe, type RouteEndpointsValue } from '../packages/probes/route-endpoints';
import { NetworkRoutesSchema } from '../packages/network/route-evidence';

function globals(values: Record<string, unknown>) {
  const old = new Map(
    Object.keys(values).map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)]),
  );
  for (const [name, value] of Object.entries(values))
    Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
  return () => {
    for (const [name, descriptor] of old)
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else Reflect.deleteProperty(globalThis, name);
  };
}

class IdentityWorker {
  static last: IdentityWorker;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onerror: (() => void) | null = null;
  terminated = 0;
  constructor() {
    IdentityWorker.last = this;
  }
  terminate() {
    this.terminated++;
  }
}

test('cancelling local collection terminates its identity worker immediately and removes late callbacks', async (t) => {
  const restore = globals({ Worker: IdentityWorker });
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const controller = new AbortController();
  try {
    const pending = execute(
      localDefs().find((probe) => probe.id === 'worker')!,
      'cancel-worker',
      controller.signal,
    );
    await Promise.resolve();
    const worker = IdentityWorker.last;
    controller.abort();
    const result = await pending;
    assert.equal(result.status, 'cancelled');
    assert.equal(result.value, undefined);
    assert.equal(
      worker.terminated,
      1,
      'cancelled work must not continue until its 1.8 second timeout',
    );
    assert.equal(worker.onmessage, null);
    assert.equal(worker.onerror, null);
    t.mock.timers.tick(2500);
    assert.equal(worker.terminated, 1);
  } finally {
    t.mock.timers.reset();
    restore();
  }
});

test('an identity worker which never replies produces a timeout and releases its resources', async (t) => {
  const restore = globals({ Worker: IdentityWorker });
  t.mock.timers.enable({ apis: ['setTimeout'] });
  try {
    const pending = execute(localDefs().find((probe) => probe.id === 'worker')!, 'worker-deadline');
    await Promise.resolve();
    t.mock.timers.tick(1800);
    const result = await pending;
    assert.equal(result.status, 'timeout');
    assert.equal(result.reasonCode, 'worker_timeout');
    assert.equal(IdentityWorker.last.terminated, 1);
    assert.equal(IdentityWorker.last.onmessage, null);
    assert.equal(result.value, undefined);
  } finally {
    t.mock.timers.reset();
    restore();
  }
});

test('successful identity collection cannot be changed by later cancellation or worker errors', async (t) => {
  const restore = globals({ Worker: IdentityWorker });
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const controller = new AbortController();
  try {
    const pending = execute(
      localDefs().find((probe) => probe.id === 'worker')!,
      'worker-done',
      controller.signal,
    );
    await Promise.resolve();
    const worker = IdentityWorker.last;
    worker.onmessage?.({ data: { platform: 'Linux', languages: ['zh-CN'] } });
    const result = await pending;
    controller.abort();
    t.mock.timers.tick(2500);
    assert.equal(result.status, 'ok');
    assert.deepEqual(result.value, { platform: 'Linux', languages: ['zh-CN'] });
    assert.equal(worker.terminated, 1);
    assert.equal(worker.onmessage, null);
    assert.equal(worker.onerror, null);
  } finally {
    t.mock.timers.reset();
    restore();
  }
});

for (const first of ['timeout', 'cancelled'] as const)
  test(`permission interruption keeps ${first} as the first cause and stops every late media track`, async (t) => {
    let deliver!: (value: unknown) => void;
    let settingsRead = 0;
    const stopped: number[] = [];
    const restore = globals({
      isSecureContext: true,
      navigator: {
        mediaDevices: {
          getUserMedia: () =>
            new Promise((resolve) => {
              deliver = resolve;
            }),
        },
      },
    });
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const controller = new AbortController();
    try {
      const pending = permissionProbe('camera', controller.signal);
      await Promise.resolve();
      if (first === 'cancelled') controller.abort();
      t.mock.timers.tick(22000);
      if (first === 'timeout') controller.abort();
      const result = await pending;
      assert.equal(result.status, first);
      if (first === 'timeout') assert.equal(result.reasonCode, 'permission_timeout');
      deliver({
        getTracks: () =>
          [0, 1].map((index) => ({
            kind: 'video',
            label: 'late fixture',
            getSettings: () => {
              settingsRead++;
              return { width: 640 };
            },
            stop: () => stopped.push(index),
          })),
      });
      await Promise.resolve();
      await Promise.resolve();
      assert.deepEqual(stopped, [0, 1]);
      assert.equal(settingsRead, 0);
      assert.equal(result.value, undefined);
    } finally {
      t.mock.timers.reset();
      restore();
    }
  });

test('a media settings failure still stops every acquired track and exposes no partial reading', async () => {
  const stopped: number[] = [];
  const restore = globals({
    isSecureContext: true,
    navigator: {
      mediaDevices: {
        getUserMedia: async () => ({
          getTracks: () =>
            [0, 1].map((index) => ({
              kind: 'audio',
              label: 'fixture',
              getSettings: () => {
                throw new DOMException('unavailable', 'NotReadableError');
              },
              stop: () => stopped.push(index),
            })),
        }),
      },
    },
  });
  try {
    const result = await permissionProbe('microphone', new AbortController().signal);
    assert.equal(result.status, 'error');
    assert.equal(result.value, undefined);
    assert.deepEqual(stopped, [0, 1]);
  } finally {
    restore();
  }
});

test('regional response parsing preserves fragmented UTF-8 labels but rejects trailing malformed JSON', async () => {
  const original = globalThis.fetch;
  const body = new TextEncoder().encode(
    JSON.stringify({ ip: '1.1.1.1', company: '测试网络', country: '澳大利亚' }),
  );
  try {
    for (const trailing of ['', 'not-json']) {
      globalThis.fetch = async () =>
        new Response(
          new ReadableStream<Uint8Array>({
            start(stream) {
              for (const byte of body) stream.enqueue(new Uint8Array([byte]));
              if (trailing) stream.enqueue(new TextEncoder().encode(trailing));
              stream.close();
            },
          }),
        );
      const observation = await routeEndpointProbe(['route-sg'], new AbortController().signal);
      const [result] = (observation.value as RouteEndpointsValue).results;
      assert.equal(NetworkRoutesSchema.safeParse(observation.value).success, true);
      if (trailing) {
        assert.equal(result.status, 'error');
        assert.equal(result.address, undefined);
        assert.equal(result.metadata, undefined);
      } else {
        assert.equal(result.status, 'ok');
        assert.equal(result.metadata?.company, '测试网络');
        assert.equal(result.metadata?.countryName, '澳大利亚');
      }
    }
  } finally {
    globalThis.fetch = original;
  }
});

test('cancelling an actual partially received HTTP echo closes the connection without retaining a partial IP', async () => {
  let disconnected!: () => void;
  const closed = new Promise<void>((resolve) => {
    disconnected = resolve;
  });
  const server = createServer((request, response) => {
    request.once('close', disconnected);
    response.writeHead(200, { 'content-type': 'application/json' });
    response.write('{"ip":"1.1.');
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const original = globalThis.fetch;
  let receivedHeaders!: () => void;
  const headers = new Promise<void>((resolve) => {
    receivedHeaders = resolve;
  });
  globalThis.fetch = async (_url, init) => {
    const response = await original(`http://127.0.0.1:${address.port}`, init);
    receivedHeaders();
    return response;
  };
  const controller = new AbortController();
  let closeDeadline: ReturnType<typeof setTimeout> | undefined;
  try {
    const pending = routeEndpointProbe(['route-sg'], controller.signal, 1000);
    await headers;
    controller.abort();
    const observation = await pending;
    assert.equal(observation.status, 'cancelled');
    const [result] = (observation.value as RouteEndpointsValue).results;
    assert.equal(result.status, 'cancelled');
    assert.equal(result.address, undefined);
    assert.equal(result.metadata, undefined);
    await Promise.race([
      closed,
      new Promise((_, reject) => {
        closeDeadline = setTimeout(() => reject(new Error('HTTP connection not closed')), 1000);
      }),
    ]);
  } finally {
    clearTimeout(closeDeadline);
    globalThis.fetch = original;
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
