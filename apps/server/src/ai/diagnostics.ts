import { AiValidationError } from './validation-error';
import copy from '../../../../server-content/logs/ai.json';
import { publicAiError, upstreamHttpError } from './errors';
export type AiLog = (entry: Record<string, string | number | boolean | undefined>) => void;
export const consoleAiLog: AiLog = (entry) =>
  console.info(JSON.stringify({ time: new Date().toISOString(), scope: 'ai', ...entry }));
export function aiDiagnostic(error: unknown) {
  const e = error as
    | { message?: string; name?: string; code?: string; cause?: { code?: string } }
    | undefined;
  const transport = e?.cause?.code ?? e?.code;
  const safeCodes = [
    'ENOTFOUND',
    'EAI_AGAIN',
    'ECONNREFUSED',
    'ECONNRESET',
    'ETIMEDOUT',
    'ENETUNREACH',
    'EHOSTUNREACH',
    'CERT_HAS_EXPIRED',
    'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
    'DEPTH_ZERO_SELF_SIGNED_CERT',
    'ERR_TLS_CERT_ALTNAME_INVALID',
    'UND_ERR_CONNECT_TIMEOUT',
  ];
  const code = /Socks5 Authentication failed|InvalidSocks5AuthenticationType/i.test(
    e?.message ?? '',
  )
    ? 'AI_PROXY_AUTH'
    : (publicAiError(e?.message) ??
      (e?.name === 'TimeoutError'
        ? 'AI_TIMEOUT'
        : e?.name === 'AbortError'
          ? 'AI_CANCELLED'
          : e?.message === 'AI_REDIRECT'
            ? 'AI_REDIRECT'
            : 'AI_CONNECTION'));
  return {
    code,
    ...(error instanceof AiValidationError ? error.diagnostic : {}),
    transportCode: transport && safeCodes.includes(transport) ? transport : undefined,
    hint: copy[code as keyof typeof copy] ?? copy.AI_CONNECTION,
  };
}
export function httpDiagnostic(response: Response) {
  const code = response.status === 407 ? 'AI_PROXY_AUTH' : upstreamHttpError(response.status);
  const requestId = responseRequestId(response);
  return {
    code,
    httpStatus: response.status,
    requestId,
    hint: copy[code as keyof typeof copy] ?? copy.AI_UPSTREAM,
  };
}

export function responseRequestId(response: Response) {
  const value = response.headers.get('x-request-id');
  return value && /^req_[a-zA-Z0-9_-]{1,160}$/.test(value) ? value : undefined;
}
