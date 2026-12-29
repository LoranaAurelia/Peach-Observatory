import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { Readable } from 'node:stream';
import { HttpsProxyAgent } from 'https-proxy-agent';
import { SocksProxyAgent } from 'socks-proxy-agent';

export type AiFetch = (url: string, init: RequestInit) => Promise<Response>;
export function readAiProxy(env: NodeJS.ProcessEnv = process.env): URL | undefined {
  const raw = env.AIRISU_AI_PROXY_URL?.trim();
  if (!raw) return;
  try {
    const url = new URL(raw);
    if (
      !['http:', 'https:', 'socks5:', 'socks5h:'].includes(url.protocol) ||
      !url.hostname ||
      url.search ||
      url.hash ||
      (url.pathname && url.pathname !== '/')
    )
      throw 0;
    // SOCKS5 resolves the destination at the proxy, including the short alias.
    if (url.protocol === 'socks5:') url.protocol = 'socks5h:';
    if (!url.port)
      url.port = url.protocol === 'socks5h:' ? '1080' : url.protocol === 'https:' ? '443' : '80';
    const user = env.AIRISU_AI_PROXY_USERNAME || decodeURIComponent(url.username);
    const pass = env.AIRISU_AI_PROXY_PASSWORD || decodeURIComponent(url.password);
    if (
      /[\r\n\0]/.test(user + pass) ||
      Buffer.byteLength(user) > 255 ||
      Buffer.byteLength(pass) > 255
    )
      throw 0;
    url.username = encodeURIComponent(user);
    url.password = encodeURIComponent(pass);
    return url;
  } catch {
    // Never echo a credential-bearing URL or URL parser exception.
    throw new Error('AIRISU_AI_PROXY_URL: expected http(s)://host:port or socks5(h)://host:port');
  }
}
export function proxySummary(proxy?: URL) {
  return {
    transport: proxy ? proxy.protocol.slice(0, -1) : 'direct',
    proxyAuth: !!(proxy?.username || proxy?.password),
  };
}
export function createAiFetch(
  proxy = readAiProxy(),
  timeoutMs = 90000,
  trust: { ca?: string | Buffer } = {},
): AiFetch {
  return async (url, init) => {
    if (!proxy) return fetch(url, { ...init, redirect: 'error' });
    const target = new URL(url);
    if (!['http:', 'https:'].includes(target.protocol)) throw new Error('AI_CONNECTION');
    const signal = AbortSignal.any([
      ...(init.signal ? [init.signal] : []),
      AbortSignal.timeout(timeoutMs),
    ]);
    signal.throwIfAborted();
    // One agent per call: close tunnels after consumption and on cancellation.
    // The signal also covers proxy negotiation before ClientRequest has a socket.
    const agent =
      proxy.protocol === 'socks5h:'
        ? new SocksProxyAgent(proxy, { timeout: timeoutMs, socketOptions: { signal } })
        : new HttpsProxyAgent(proxy, { signal, ...trust });
    const headers = new Headers(init.headers);
    if (!headers.has('accept-encoding')) headers.set('accept-encoding', 'identity');
    return new Promise<Response>((resolve, reject) => {
      const req = (target.protocol === 'https:' ? httpsRequest : httpRequest)(target, {
        ...trust,
        method: init.method ?? 'GET',
        headers: Object.fromEntries(headers),
        agent,
        signal,
      });
      const cleanup = () => agent.destroy();
      req.once('error', (error) => {
        cleanup();
        reject(error);
      });
      req.once('response', (res) => {
        res.once('close', cleanup);
        if (res.statusCode! >= 300 && res.statusCode! < 400) {
          res.destroy();
          cleanup();
          reject(new Error('AI_REDIRECT'));
          return;
        }
        const headers = new Headers();
        for (const [key, value] of Object.entries(res.headers)) {
          if (value !== undefined)
            headers.set(key, Array.isArray(value) ? value.join(', ') : value);
        }
        const noBody = [204, 205, 304].includes(res.statusCode!) || init.method === 'HEAD';
        if (noBody) res.resume();
        resolve(
          new Response(noBody ? null : (Readable.toWeb(res) as ReadableStream<Uint8Array>), {
            status: res.statusCode,
            headers,
          }),
        );
      });
      req.end(typeof init.body === 'string' ? init.body : undefined);
    });
  };
}
