import { newId, type Observation } from '../contracts';
import { publicAddress } from '../network/address';
import { normalizeIpapiMetadata, type RouteMetadata } from '../network/route-metadata';
import {
  networkProviders,
  NetworkProviderIdsSchema,
  type NetworkProviderId,
} from '../network/providers';

export type RouteEndpointStatus =
  | 'ok'
  | 'timeout'
  | 'cancelled'
  | 'unsupported'
  | 'error'
  | 'rate_limited';
export interface RouteEndpointResult {
  providerId: NetworkProviderId;
  status: RouteEndpointStatus;
  observedAt: string;
  durationMs: number;
  address?: string;
  family?: 4 | 6;
  reasonCode?: string;
  metadata?: RouteMetadata;
}
export interface RouteEndpointsValue {
  results: RouteEndpointResult[];
}
const MAX_RESPONSE_BYTES = 32768;

async function boundedJson(response: Response, signal: AbortSignal): Promise<unknown> {
  const length = Number(response.headers.get('content-length'));
  if (Number.isFinite(length) && length > MAX_RESPONSE_BYTES) {
    void response.body?.cancel().catch(() => {});
    throw new Error('response_too_large');
  }
  const reader = response.body?.getReader();
  if (!reader) throw new Error('empty_response');
  const abort = () => {
    void reader.cancel().catch(() => {});
  };
  signal.addEventListener('abort', abort, { once: true });
  const decoder = new TextDecoder();
  let bytes = 0,
    text = '';
  try {
    while (true) {
      if (signal.aborted) throw new Error('aborted');
      const chunk = await reader.read();
      if (signal.aborted) throw new Error('aborted');
      if (chunk.done) break;
      bytes += chunk.value.byteLength;
      if (bytes > MAX_RESPONSE_BYTES) {
        void reader.cancel().catch(() => {});
        throw new Error('response_too_large');
      }
      text += decoder.decode(chunk.value, { stream: true });
    }
    text += decoder.decode();
    return JSON.parse(text);
  } finally {
    signal.removeEventListener('abort', abort);
    reader.releaseLock();
  }
}

async function endpoint(
  providerId: NetworkProviderId,
  parentSignal: AbortSignal,
  timeoutMs: number,
): Promise<RouteEndpointResult> {
  const start = performance.now();
  const observedAt = new Date().toISOString();
  const done = (
    status: RouteEndpointStatus,
    details: Partial<RouteEndpointResult> = {},
  ): RouteEndpointResult => ({
    providerId,
    status,
    observedAt,
    durationMs: Math.max(0, performance.now() - start),
    ...details,
  });
  if (parentSignal.aborted) return done('cancelled', { reasonCode: 'cancelled' });
  if (typeof fetch === 'undefined') return done('unsupported', { reasonCode: 'fetch_unsupported' });
  const controller = new AbortController();
  let abortKind: 'cancelled' | 'timeout' | undefined;
  const abort = (kind: 'cancelled' | 'timeout') => {
    if (controller.signal.aborted) return;
    abortKind = kind;
    controller.abort();
  };
  const cancel = () => abort('cancelled');
  parentSignal.addEventListener('abort', cancel, { once: true });
  if (parentSignal.aborted) cancel();
  const timer = setTimeout(() => abort('timeout'), timeoutMs);
  try {
    const response = await fetch(networkProviders[providerId].endpoint, {
      method: 'GET',
      mode: 'cors',
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      cache: 'no-store',
      redirect: 'error',
      signal: controller.signal,
    });
    if (controller.signal.aborted) throw new Error('aborted');
    if (!response.ok) {
      void response.body?.cancel().catch(() => {});
      return done(response.status === 429 ? 'rate_limited' : 'error', {
        reasonCode: response.status === 429 ? 'provider_rate_limit' : 'provider_http_error',
      });
    }
    const payload = await boundedJson(response, controller.signal);
    if (controller.signal.aborted) throw new Error('aborted');
    const field = providerId === 'route-cn' ? 'processedString' : 'ip';
    const ip =
      payload && typeof payload === 'object' && field in payload
        ? (payload as Record<string, unknown>)[field]
        : undefined;
    const address = publicAddress(ip);
    if (!address) return done('error', { reasonCode: 'invalid_public_address' });
    if (
      ((providerId === 'echo-v4' || providerId === 'route-cn') && address.family !== 4) ||
      (providerId === 'echo-v6' && address.family !== 6)
    )
      return done('error', { reasonCode: 'unexpected_address_family' });
    const metadata = ['route-de', 'route-us', 'route-sg'].includes(providerId)
      ? normalizeIpapiMetadata(payload, address.address)
      : undefined;
    return done('ok', { ...address, ...(metadata ? { metadata } : {}) });
  } catch (error) {
    if (abortKind)
      return done(abortKind, {
        reasonCode: abortKind === 'timeout' ? 'endpoint_timeout' : 'cancelled',
      });
    return done('error', {
      reasonCode:
        error instanceof Error && error.message === 'response_too_large'
          ? 'response_too_large'
          : 'endpoint_unavailable',
    });
  } finally {
    clearTimeout(timer);
    parentSignal.removeEventListener('abort', cancel);
  }
}

/** Browser-direct requests only after explicit consent listing every selected
 * provider. Registry IDs resolve to fixed endpoints; no retries, proxying,
 * credentials, page referrer, unrequested response fields or arbitrary URL inputs. */
export async function routeEndpointProbe(
  providerIds: NetworkProviderId[],
  signal: AbortSignal,
  timeoutMs = 5500,
  onResult?: (result: RouteEndpointResult) => void,
): Promise<Observation> {
  const start = performance.now();
  const base = {
    id: newId(),
    probeId: 'networkRoutes',
    scope: 'network_observation' as const,
    source: 'Browser fetch / configured fixed network echo endpoints',
    observedAt: new Date().toISOString(),
    snapshotId: newId(),
    semantics: 'reported' as const,
    sensitivity: 'sensitive' as const,
  };
  const invalid = () => ({
    ...base,
    status: 'error' as const,
    reasonCode: 'invalid_provider_configuration',
    durationMs: Math.max(0, performance.now() - start),
  });
  const parsed = NetworkProviderIdsSchema.safeParse(providerIds);
  if (!parsed.success) return invalid();
  const selected = parsed.data.filter((id) => networkProviders[id].execution === 'browser');
  if (!selected.length)
    return {
      ...base,
      status: 'skipped',
      reasonCode: 'no_echo_endpoints',
      durationMs: Math.max(0, performance.now() - start),
    };
  const deadline = Number.isFinite(timeoutMs) ? Math.max(1, Math.min(10000, timeoutMs)) : 5500;
  const results = await Promise.all(
    selected.map(async (id) => {
      const result = await endpoint(id, signal, deadline);
      onResult?.(result);
      return result;
    }),
  );
  const status = results.every((result) => result.status === 'ok')
    ? 'ok'
    : results.every((result) => result.status === 'cancelled')
      ? 'cancelled'
      : 'partial';
  return {
    ...base,
    status,
    value: { results },
    durationMs: Math.max(0, performance.now() - start),
  };
}
