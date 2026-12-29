import { newId } from '../../../packages/contracts';
import { publicConfig } from '../../../packages/config/public';
import { api, ApiError } from './api';
export async function verify(
  action: 'create' | 'renew',
  policyVersion: string,
  signal: AbortSignal,
  operationId = newId(),
  localExpiresAt?: number,
  expectedSessionId?: string,
) {
  if (action === 'renew' && !expectedSessionId) throw new ApiError('SESSION', 409);
  const binding = action === 'renew' ? { expectedSessionId } : {};
  const c = await api<any>('/api/verification/challenge', 'POST', { action, ...binding }, signal);
  const solution = await new Promise<any>((resolve, reject) => {
    if (document.hidden) return reject(new ApiError('PROOF', 0));
    let worker: Worker;
    try {
      worker = new Worker(new URL('./verification.worker.ts', import.meta.url), { type: 'module' });
    } catch {
      return reject(new ApiError('PROOF', 0));
    }
    let done = false;
    const finish = (value: any, error?: string) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      worker.terminate();
      signal.removeEventListener('abort', abort);
      document.removeEventListener('visibilitychange', hidden);
      error ? reject(new ApiError(error, 0)) : resolve(value);
    };
    const timer = setTimeout(() => finish(undefined, 'VERIFY_TIMEOUT'), publicConfig.verificationTimeoutMs);
    const abort = () => finish(undefined, 'PROOF');
    const hidden = () => { if (document.hidden) finish(undefined, 'PROOF'); };
    document.addEventListener('visibilitychange', hidden);
    signal.addEventListener('abort', abort, { once: true });
    if (signal.aborted) return abort();
    worker.onmessage = (e) => finish(e.data.solution, e.data.error);
    worker.onerror = () => finish(undefined, 'PROOF');
    try { worker.postMessage(c.challenge); }
    catch { finish(undefined, 'PROOF'); }
  });
  return api<{ id: string; expiresAt: number; admittedUntil: number }>(
    action === 'create' ? '/api/ai/sessions' : '/api/verification/renew',
    'POST',
    {
      challengeId: c.id,
      operationId,
      ...binding,
      ...(localExpiresAt ? {localExpiresAt} : {}),
      solution,
      consent: { policyVersion, accepted: true },
    },
    signal,
  );
}
