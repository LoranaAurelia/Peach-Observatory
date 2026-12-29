import { NarrationSchema, type Narration } from '../../../packages/contracts';
import { publicConfig } from '../../../packages/config/public';
import { api, ApiError } from './api';

export const aiFailureCodes = new Set([
  'AI_INVALID',
  'AI_OUTPUT_LIMIT',
  'AI_AUTH',
  'AI_ACCESS',
  'AI_MODEL',
  'AI_REQUEST',
  'AI_RATE_LIMIT',
  'AI_UPSTREAM',
  'AI_REFUSED',
]);
const aiUncertainCodes = new Set(['AI_CONNECTION', 'AI_TIMEOUT', 'AI_STORAGE']);

export function transientAiRead(error: unknown): boolean {
  return (
    !(error instanceof ApiError) ||
    (error.code === 'NETWORK' &&
      (error.status === 0 || (error.status >= 200 && error.status < 300))) ||
    error.status === 408 ||
    error.status === 425 ||
    error.status === 429 ||
    error.status >= 500
  );
}

function pause(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const abort = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', abort);
      reject(new DOMException('cancelled', 'AbortError'));
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', abort);
      resolve();
    }, ms);
    signal.addEventListener('abort', abort, { once: true });
    if (signal.aborted) abort();
  });
}

/** Retry reads only. A missing POST response is never permission to generate again. */
async function readAiResource<T>(
  path: string,
  signal: AbortSignal,
  pendingSubmission = false,
): Promise<T> {
  const deadline = Date.now() + publicConfig.requestTimeoutMs;
  let lastError: unknown;
  for (let attempt = 0; ; attempt++) {
    if (signal.aborted) throw new DOMException('cancelled', 'AbortError');
    if (attempt > 0 && Date.now() >= deadline) throw lastError;
    try {
      return await api<T>(
        path,
        'GET',
        undefined,
        signal,
        Math.max(1, Math.min(5000, deadline - Date.now())),
      );
    } catch (error) {
      // Only a just-submitted operation can legitimately become visible after
      // its first lookup. A missing established job/session stays terminal.
      const notCreatedYet =
        pendingSubmission &&
        error instanceof ApiError &&
        error.status === 404 &&
        error.code === 'SESSION';
      lastError = error;
      if (
        signal.aborted ||
        (!transientAiRead(error) && !notCreatedYet) ||
        attempt >= (notCreatedYet ? 5 : 2) ||
        Date.now() >= deadline
      )
        throw error;
      await pause(Math.min(700 * (attempt + 1), deadline - Date.now()), signal);
    }
  }
}

export function readAiState<T>(path: string, signal: AbortSignal): Promise<T> {
  return readAiResource<T>(path, signal);
}

export function findSubmittedAiJob<T>(operationId: string, signal: AbortSignal): Promise<T> {
  return readAiResource<T>(`/api/ai/stages/${encodeURIComponent(operationId)}`, signal, true);
}

export function aiJobError(job: { status?: string; errorCode?: string }): ApiError {
  if (job.status === 'uncertain')
    return new ApiError(
      aiUncertainCodes.has(job.errorCode ?? '') ? job.errorCode! : 'UNCERTAIN',
      0,
    );
  return new ApiError(aiFailureCodes.has(job.errorCode ?? '') ? job.errorCode! : 'AI_INVALID', 0);
}

export async function awaitAiJob(
  initial: any,
  signal: AbortSignal,
  current: () => boolean,
): Promise<Narration | undefined> {
  let job = initial;
  const jobId = job?.id;
  if (typeof jobId !== 'string' || !jobId) throw new ApiError('AI_INVALID', 0);
  // The server's relative deadline avoids dependence on a visitor's clock.
  // One read's grace lets us retrieve the result after generation has finished.
  const remaining =
    typeof job.remainingMs === 'number' && Number.isFinite(job.remainingMs)
      ? Math.min(120000, Math.max(0, job.remainingMs))
      : publicConfig.aiTimeoutMs;
  const deadline = Date.now() + remaining + publicConfig.requestTimeoutMs;
  while (job.status === 'running' || job.status === 'queued') {
    if (!current() || signal.aborted) return;
    if (Date.now() >= deadline) throw new ApiError('AI_STATUS', 0);
    await pause(Math.min(2200, Math.max(1, deadline - Date.now())), signal);
    if (!current() || signal.aborted) return;
    try {
      const next: any = await api<any>(
        `/api/ai/stages/${encodeURIComponent(jobId)}`,
        'GET',
        undefined,
        signal,
        Math.max(1, Math.min(publicConfig.requestTimeoutMs, deadline - Date.now())),
      );
      if (next?.id !== jobId) throw new ApiError('AI_INVALID', 0);
      job = next;
    } catch (error) {
      if (!current() || signal.aborted) return;
      if (!transientAiRead(error)) throw error;
      // An interrupted read says nothing about the background generation.
      // Continue querying this ID within the original deadline, never POST it.
      if (Date.now() >= deadline) throw new ApiError('AI_STATUS', 0);
    }
  }
  if (!current() || signal.aborted) return;
  if (job.status === 'accepted') {
    const parsed = NarrationSchema.safeParse(job.result);
    if (!parsed.success) throw new ApiError('AI_INVALID', 0);
    return parsed.data;
  }
  throw aiJobError(job);
}
