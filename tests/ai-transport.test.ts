import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer as httpServer } from 'node:http';
import { createServer as netServer, connect, type Socket } from 'node:net';
import { once } from 'node:events';
import { createServer as tlsServer } from 'node:https';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createAiFetch, readAiProxy } from '../apps/server/src/ai/transport';
import { aiDiagnostic, httpDiagnostic } from '../apps/server/src/ai/diagnostics';
import { checkAiStartup } from '../apps/server/src/ai/startup';
import { serverSchema } from '../packages/config/server';
import serverRaw from '../config/server.json';

async function listen(server: ReturnType<typeof netServer>) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  return address.port;
}
function track(server: ReturnType<typeof netServer>) {
  const sockets = new Set<Socket>();
  server.on('connection', (s) => {
    sockets.add(s);
    s.once('close', () => sockets.delete(s));
  });
  return async () => {
    for (const s of sockets) s.destroy();
    await new Promise<void>((r) => server.close(() => r()));
  };
}
function bytes(socket: Socket) {
  let buffer = Buffer.alloc(0),
    wake: (() => void) | undefined;
  const receive = (chunk: Buffer) => {
    buffer = Buffer.concat([buffer, chunk]);
    wake?.();
  };
  socket.on('data', receive);
  return {
    async read(n: number) {
      while (buffer.length < n)
        await new Promise<void>((r) => {
          wake = r;
        });
      const part = buffer.subarray(0, n);
      buffer = buffer.subarray(n);
      return part;
    },
    release() {
      socket.pause();
      socket.off('data', receive);
      if (buffer.length) socket.unshift(buffer);
    },
  };
}
test('proxy config supports separate raw credentials, percent-encoded URL credentials and rejects unsafe schemes without reflecting secrets', () => {
  const p = readAiProxy({
    AIRISU_AI_PROXY_URL: 'socks5://test:1080',
    AIRISU_AI_PROXY_USERNAME: 'user@x',
    AIRISU_AI_PROXY_PASSWORD: 'p#:@ /',
  });
  assert.equal(p?.protocol, 'socks5h:');
  assert.equal(decodeURIComponent(p!.password), 'p#:@ /');
  assert.equal(
    readAiProxy({
      AIRISU_AI_PROXY_URL: 'http://u:p%40ss@test:3128',
      AIRISU_AI_PROXY_USERNAME: '',
      AIRISU_AI_PROXY_PASSWORD: '',
    })?.password,
    'p%40ss',
  );
  assert.throws(
    () => readAiProxy({ AIRISU_AI_PROXY_URL: 'ftp://SENSITIVE:SECRET@host' }),
    (e) => e instanceof Error && !/SENSITIVE|SECRET/.test(e.message),
  );
});
test('authenticated HTTP CONNECT carries the API authorization only inside the tunnel and never follows a redirect', async () => {
  let proxyAuth = '',
    originAuth = '',
    leaked = false;
  const origin = httpServer((req, res) => {
    originAuth = req.headers.authorization ?? '';
    leaked = !!req.headers['proxy-authorization'];
    if (req.url === '/redirect') {
      res.writeHead(307, { location: '/elsewhere' });
      res.end();
    } else res.end('ok');
  });
  const closeOrigin = track(origin),
    op = await listen(origin);
  const proxy = httpServer();
  const closeProxy = track(proxy);
  proxy.on('connect', (req, socket, head) => {
    proxyAuth = req.headers['proxy-authorization'] ?? '';
    assert.equal(req.headers.authorization, undefined);
    const upstream = connect(op, '127.0.0.1', () => {
      socket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      if (head.length) upstream.write(head);
      socket.pipe(upstream).pipe(socket);
    });
    socket.on('close', () => upstream.destroy());
    upstream.on('error', () => socket.destroy());
  });
  const pp = await listen(proxy),
    request = createAiFetch(
      readAiProxy({ AIRISU_AI_PROXY_URL: `http://u:p%40ss@127.0.0.1:${pp}` }),
    );
  try {
    const r = await request(`http://127.0.0.1:${op}/`, {
      headers: { Authorization: 'Bearer PRIVATE_KEY' },
    });
    assert.equal(await r.text(), 'ok');
    assert.equal(proxyAuth, 'Basic ' + Buffer.from('u:p@ss').toString('base64'));
    assert.equal(originAuth, 'Bearer PRIVATE_KEY');
    assert.equal(leaked, false);
    await assert.rejects(request(`http://127.0.0.1:${op}/redirect`, {}), {
      message: 'AI_REDIRECT',
    });
  } finally {
    await closeProxy();
    await closeOrigin();
  }
});
test('SOCKS5 username/password handshake resolves the target at the proxy', async () => {
  let hostname = '',
    credentials = '';
  const origin = httpServer((_req, res) => res.end('socks-ok')),
    closeOrigin = track(origin),
    op = await listen(origin);
  const proxy = netServer((socket) => {
    void (async () => {
      const io = bytes(socket);
      const hello = await io.read(2);
      await io.read(hello[1]);
      socket.write(Buffer.from([5, 2]));
      const auth = await io.read(2);
      const user = await io.read(auth[1]);
      const len = await io.read(1);
      const pass = await io.read(len[0]);
      credentials = user + ':' + pass;
      socket.write(Buffer.from([1, 0]));
      const header = await io.read(4);
      assert.equal(header[3], 3);
      const n = await io.read(1);
      hostname = (await io.read(n[0])).toString();
      await io.read(2);
      const upstream = connect(op, '127.0.0.1', () => {
        io.release();
        socket.write(Buffer.from([5, 0, 0, 1, 127, 0, 0, 1, 0, 80]));
        socket.pipe(upstream).pipe(socket);
        socket.resume();
      });
      socket.on('close', () => upstream.destroy());
      upstream.on('error', () => socket.destroy());
    })().catch(() => socket.destroy());
  });
  const closeProxy = track(proxy),
    pp = await listen(proxy);
  try {
    const request = createAiFetch(
      readAiProxy({ AIRISU_AI_PROXY_URL: `socks5://name:password@127.0.0.1:${pp}` }),
    );
    const r = await request('http://upstream.invalid/test', {});
    assert.equal(await r.text(), 'socks-ok');
    assert.equal(hostname, 'upstream.invalid');
    assert.equal(credentials, 'name:password');
  } finally {
    await closeProxy();
    await closeOrigin();
  }
});
test('abort cancels a stalled proxy handshake without waiting for a response or leaking the tunnel', async () => {
  let socket: Socket | undefined;
  const proxy = netServer((s) => {
    socket = s;
    s.resume();
  });
  const close = track(proxy),
    port = await listen(proxy);
  try {
    const request = createAiFetch(new URL(`http://127.0.0.1:${port}`), 2000);
    const started = Date.now();
    await assert.rejects(
      request('https://api.openai.com/v1/models/test', { signal: AbortSignal.timeout(80) }),
    );
    assert.ok(Date.now() - started < 1500);
    if (socket && !socket.destroyed) await once(socket, 'close');
  } finally {
    await close();
  }
});
test('startup check uses a read-only model request, has bounded time, and logs no keys or provider body', async () => {
  const logs: unknown[] = [],
    env = { OPENAI_API_KEY: 'PRIVATE_KEY' },
    config = serverSchema.parse({ ...serverRaw, aiEnabled: true, model: 'model/test' });
  const ok = await checkAiStartup(config, {
    env,
    log: (e) => logs.push(e),
    request: async (url, init) => {
      assert.match(url, /models\/model%2Ftest$/);
      assert.equal(init.method, 'GET');
      assert.equal(init.body, undefined);
      assert.equal(new Headers(init.headers).get('Authorization'), 'Bearer PRIVATE_KEY');
      return new Response('SECRET_BODY', { status: 401, headers: { 'x-request-id': 'req_test' } });
    },
  });
  assert.equal(ok, false);
  const text = JSON.stringify(logs);
  assert.match(text, /AI_AUTH/);
  assert.match(text, /req_test/);
  assert.doesNotMatch(text, /PRIVATE_KEY|SECRET_BODY/);
  assert.equal(httpDiagnostic(new Response('', { status: 407 })).code, 'AI_PROXY_AUTH');
  assert.equal(
    aiDiagnostic(
      Object.assign(new Error('socks5://u:SECRET@private'), { cause: { code: 'ECONNREFUSED' } }),
    ).transportCode,
    'ECONNREFUSED',
  );
});
test('HTTPS inside CONNECT validates the actual upstream certificate before transmitting the API key', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'peach-tls-'));
  execFileSync(
    'openssl',
    [
      'req',
      '-x509',
      '-newkey',
      'rsa:2048',
      '-nodes',
      '-keyout',
      join(dir, 'key.pem'),
      '-out',
      join(dir, 'cert.pem'),
      '-days',
      '1',
      '-subj',
      '/CN=localhost',
      '-addext',
      'subjectAltName=DNS:localhost',
    ],
    { stdio: 'ignore' },
  );
  const ca = readFileSync(join(dir, 'cert.pem'));
  let originCalls = 0;
  const origin = tlsServer({ key: readFileSync(join(dir, 'key.pem')), cert: ca }, (req, res) => {
    originCalls++;
    assert.equal(req.headers.authorization, 'Bearer tls-test');
    res.end('tls-ok');
  });
  const closeOrigin = track(origin),
    op = await listen(origin),
    proxy = httpServer(),
    closeProxy = track(proxy);
  proxy.on('connect', (_req, socket, head) => {
    const upstream = connect(op, '127.0.0.1', () => {
      socket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      if (head.length) upstream.write(head);
      socket.pipe(upstream).pipe(socket);
    });
    upstream.on('error', () => socket.destroy());
    socket.on('close', () => upstream.destroy());
  });
  const pp = await listen(proxy),
    url = new URL(`http://127.0.0.1:${pp}`),
    target = `https://localhost:${op}/`;
  try {
    await assert.rejects(
      createAiFetch(url)(target, { headers: { Authorization: 'Bearer tls-test' } }),
    );
    assert.equal(originCalls, 0);
    const response = await createAiFetch(url, 2000, { ca })(target, {
      headers: { Authorization: 'Bearer tls-test' },
    });
    assert.equal(await response.text(), 'tls-ok');
    assert.equal(originCalls, 1);
  } finally {
    await closeProxy();
    await closeOrigin();
    rmSync(dir, { recursive: true, force: true });
  }
});
