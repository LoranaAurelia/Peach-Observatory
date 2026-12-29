import { createHash, timingSafeEqual } from 'node:crypto';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { networkProviders, type NetworkProviderId } from '../../../packages/network/providers';
import { locationPlaceProvider } from '../../../packages/network/geolocation-place';

export const cacheHeaders = [
  'Cache-Control',
  'CDN-Cache-Control',
  'Cloudflare-CDN-Cache-Control',
] as const;
export const immutableCache = 'public, max-age=31536000, immutable';

export function contentSecurityPolicy(providers: readonly NetworkProviderId[]) {
  const origins = [
    ...new Set(
      providers
        .filter((id) => networkProviders[id].execution === 'browser')
        .map((id) => new URL(networkProviders[id].endpoint).origin),
    ),
  ];
  // The independently disclosed permission experiment has one fixed browser
  // destination. CSP availability alone never initiates a request.
  const connect = ["'self'", ...origins, new URL(locationPlaceProvider.endpoint).origin].join(' ');
  return `default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src ${connect}; worker-src 'self'; media-src 'none'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'`;
}

export function preventCaching(reply: FastifyReply) {
  for (const name of cacheHeaders) reply.header(name, 'no-store');
}

export function originAuthenticated(req: FastifyRequest, token: string) {
  // Only the raw connection can identify the local health checker; forwarded
  // client addresses must never grant this exception. The endpoint has no user data.
  const peer = req.raw.socket.remoteAddress;
  if (
    ['GET', 'HEAD'].includes(req.method) &&
    req.url.split('?')[0] === '/api/health' &&
    (peer === '127.0.0.1' || peer === '::1' || peer === '::ffff:127.0.0.1')
  )
    return true;
  const supplied = req.headers['x-airisu-origin-token'];
  if (typeof supplied !== 'string' || supplied.length > 256) return false;
  const digest = (value: string) => createHash('sha256').update(value).digest();
  return timingSafeEqual(digest(supplied), digest(token));
}
