import { publicAddress } from '../../../../packages/network/address';
import { createHmac, randomBytes } from 'node:crypto';
import { classificationState, ipQueryFlags } from '../../../../packages/network/classification';
import {
  normalizeIpQuery,
  type NetworkIntelligence,
} from '../../../../packages/network/intelligence';

export interface IntelligenceOptions {
  fetcher?: typeof fetch;
  timeoutMs?: number;
  maxBytes?: number;
  log?: (entry: Record<string, unknown>) => void;
}
const diagnosticSalt = randomBytes(32);
type LookupDiagnostic = {
  httpStatus?: number;
  rawFlags?: Record<string, boolean | null | 'invalid'>;
};

/** Independent implementation against IPQuery's public single-IP API. No keys,
 * arbitrary targets, redirects, retries, persisted addresses or provider HTML. */
export async function queryIpIntelligence(
  ip: string,
  signal?: AbortSignal,
  options: IntelligenceOptions = {},
): Promise<NetworkIntelligence> {
  const started = Date.now(),
    diagnostic: LookupDiagnostic = {};
  const result = await performQuery(ip, signal, options, diagnostic);
  const address = publicAddress(ip);
  const log =
    options.log ??
    ((entry) =>
      console.info(JSON.stringify({ time: new Date().toISOString(), scope: 'network', ...entry })));
  log({
    event: 'ipquery_result',
    status: result.status,
    reasonCode: result.reasonCode,
    targetTag: address
      ? createHmac('sha256', diagnosticSalt).update(address.address).digest('hex').slice(0, 12)
      : undefined,
    family: address?.family,
    httpStatus: diagnostic.httpStatus,
    elapsedMs: Date.now() - started,
    asn: result.asn,
    classification: result.status === 'ok' ? classificationState(result).state : undefined,
    rawFlags: diagnostic.rawFlags,
    flags:
      result.status === 'ok'
        ? Object.fromEntries(ipQueryFlags.map(([key, raw]) => [raw, result[key] ?? null]))
        : undefined,
  });
  return result;
}

async function performQuery(
  ip: string,
  signal: AbortSignal | undefined,
  options: IntelligenceOptions,
  diagnostic: LookupDiagnostic,
): Promise<NetworkIntelligence> {
  const queriedAt = new Date().toISOString();
  const base = { provider: 'ipquery' as const, queriedAt };
  const address = publicAddress(ip);
  if (!address) return { ...base, status: 'unavailable', reasonCode: 'non_public_address' };
  if (signal?.aborted) return { ...base, status: 'cancelled', reasonCode: 'cancelled' };
  const controller = new AbortController();
  let timedOut = false;
  const forwardAbort = () => controller.abort();
  signal?.addEventListener('abort', forwardAbort, { once: true });
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, options.timeoutMs ?? 3500);
  const maxBytes = options.maxBytes ?? 65536;
  try {
    const response = await (options.fetcher ?? fetch)(
      `https://api.ipquery.io/${encodeURIComponent(address.address)}?format=json`,
      {
        method: 'GET',
        redirect: 'error',
        signal: controller.signal,
        headers: { Accept: 'application/json' },
      },
    );
    diagnostic.httpStatus = response.status;
    if (!response.ok) {
      await response.body?.cancel();
      return {
        ...base,
        status: response.status === 429 ? 'rate_limited' : 'error',
        reasonCode: response.status === 429 ? 'provider_quota' : 'request_failed',
      };
    }
    const declared = Number(response.headers.get('content-length'));
    if (Number.isFinite(declared) && declared > maxBytes) {
      await response.body?.cancel();
      return { ...base, status: 'error', reasonCode: 'response_too_large' };
    }
    const reader = response.body?.getReader();
    if (!reader) return { ...base, status: 'error', reasonCode: 'response_invalid' };
    const decoder = new TextDecoder();
    let raw = '',
      bytes = 0;
    try {
      for (;;) {
        const chunk = await reader.read();
        if (chunk.done) break;
        bytes += chunk.value.byteLength;
        if (bytes > maxBytes) {
          await reader.cancel();
          return { ...base, status: 'error', reasonCode: 'response_too_large' };
        }
        raw += decoder.decode(chunk.value, { stream: true });
      }
      raw += decoder.decode();
    } finally {
      reader.releaseLock();
    }
    if (controller.signal.aborted)
      return {
        ...base,
        status: timedOut ? 'timeout' : 'cancelled',
        reasonCode: timedOut ? 'deadline' : 'cancelled',
      };
    try {
      const parsed = JSON.parse(raw);
      const risk = parsed?.risk;
      diagnostic.rawFlags = Object.fromEntries(
        ipQueryFlags.map(([, key]) => [
          key,
          risk && Object.hasOwn(risk, key)
            ? typeof risk[key] === 'boolean'
              ? risk[key]
              : 'invalid'
            : null,
        ]),
      );
      return (
        normalizeIpQuery(parsed, address.address, queriedAt) ?? {
          ...base,
          status: 'error',
          reasonCode: 'response_invalid',
        }
      );
    } catch {
      return { ...base, status: 'error', reasonCode: 'response_invalid' };
    }
  } catch {
    return {
      ...base,
      status: timedOut ? 'timeout' : signal?.aborted ? 'cancelled' : 'error',
      reasonCode: timedOut ? 'deadline' : signal?.aborted ? 'cancelled' : 'request_failed',
    };
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', forwardAbort);
  }
}
