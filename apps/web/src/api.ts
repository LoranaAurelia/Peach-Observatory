import { PublicRuntimeSchema, type PublicRuntime } from '../../../packages/contracts';
import { publicConfig } from '../../../packages/config/public';
import { readBrandingBootstrap } from '../../../packages/config/branding';
export const safeRuntime: PublicRuntime = {
  branding: readBrandingBootstrap(
    typeof document === 'undefined' ? null : document.getElementById('site-branding')?.textContent,
  ),
  networkAvailable: false,
  webrtcStunUrls: [],
  networkProviders: [],
  aiEnabled: false,
  provider: 'OpenAI',
  policyUrl: 'https://platform.openai.com/docs/guides/your-data',
  policyVersion: '2026-11-04',
  quotaWindowSeconds: 3600,
  sessionMaxAgeSeconds: 86400,
  deliveryProvider: null,
};
export class ApiError extends Error {
  constructor(
    public code: string,
    public status: number,
    public data?: any,
  ) {
    super(code);
  }
}
export async function api<T>(
  path: string,
  method = 'GET',
  body?: unknown,
  signal?: AbortSignal,
  timeoutMs = publicConfig.requestTimeoutMs,
): Promise<T> {
  const r = await fetch(path, {
    method,
    headers: body !== undefined ? { 'Content-Type': 'application/json' } : {},
    body: body !== undefined ? JSON.stringify(body) : undefined,
    credentials: 'same-origin',
    cache: 'no-store',
    signal: signal
      ? AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)])
      : AbortSignal.timeout(timeoutMs),
  });
  let data: any;
  try {
    data = await r.json();
  } catch {
    throw new ApiError('NETWORK', r.status);
  }
  if (!r.ok) throw new ApiError(data.code ?? 'UNKNOWN', r.status, data);
  return data as T;
}
export type RuntimeLoadResult = { status: 'ready' | 'error'; runtime: PublicRuntime };
type RuntimeLoadOptions = {
  signal?: AbortSignal;
  attempts?: number;
  timeoutMs?: number;
  retryDelayMs?: number;
};

function waitForRuntimeRetry(delayMs: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason);
      return;
    }
    const cancel = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', cancel);
      reject(signal?.reason);
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', cancel);
      resolve();
    }, delayMs);
    signal?.addEventListener('abort', cancel, { once: true });
  });
}

/** A missing response is not a confirmed disabled service. Retry only this idempotent read. */
export async function loadRuntime(options: RuntimeLoadOptions = {}): Promise<RuntimeLoadResult> {
  const attempts = Math.min(3, Math.max(1, options.attempts ?? 3));
  for (let attempt = 0; attempt < attempts; attempt++) {
    if (options.signal?.aborted) break;
    try {
      const payload = await api<unknown>(
        '/api/config',
        'GET',
        undefined,
        options.signal,
        options.timeoutMs ?? Math.min(publicConfig.requestTimeoutMs, 5000),
      );
      if (options.signal?.aborted) break;
      const parsed = PublicRuntimeSchema.safeParse(payload);
      // Invalid configuration cannot enable AI, and retrying a valid HTTP response
      // with an invalid schema would conceal a deployment/version problem.
      if (!parsed.success) break;
      const runtime = parsed.data;
      if (payload && typeof payload === 'object' && !('branding' in payload))
        runtime.branding = safeRuntime.branding;
      return { status: 'ready', runtime };
    } catch (error) {
      if (options.signal?.aborted) break;
      const retryable =
        !(error instanceof ApiError) ||
        error.status === 408 ||
        error.status === 425 ||
        error.status === 429 ||
        error.status >= 500;
      if (!retryable || attempt + 1 === attempts) break;
      try {
        await waitForRuntimeRetry((options.retryDelayMs ?? 350) * (attempt + 1), options.signal);
      } catch {
        break;
      }
    }
  }
  return { status: 'error', runtime: safeRuntime };
}

// Existing callers that need only a fail-closed value keep the single-read API.
export async function getRuntime(): Promise<PublicRuntime> {
  return (await loadRuntime({ attempts: 1 })).runtime;
}
