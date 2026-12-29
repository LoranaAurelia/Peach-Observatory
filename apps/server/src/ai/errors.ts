// Public diagnostics are a closed vocabulary. Never return an upstream error
// body: it may contain request content, project identifiers or credentials.
export const AI_FAILURE_CODES = [
  'AI_INVALID',
  'AI_OUTPUT_LIMIT',
  'AI_AUTH',
  'AI_ACCESS',
  'AI_MODEL',
  'AI_REQUEST',
  'AI_RATE_LIMIT',
  'AI_UPSTREAM',
  'AI_REFUSED',
] as const;
export const AI_UNCERTAIN_CODES = ['AI_TIMEOUT', 'AI_CONNECTION', 'AI_STORAGE'] as const;
export function confirmedAiFailure(code: unknown): code is (typeof AI_FAILURE_CODES)[number] {
  return typeof code === 'string' && (AI_FAILURE_CODES as readonly string[]).includes(code);
}
export function publicAiError(code: unknown): string | undefined {
  return confirmedAiFailure(code) ||
    (typeof code === 'string' && (AI_UNCERTAIN_CODES as readonly string[]).includes(code))
    ? (code as string)
    : undefined;
}
export function upstreamHttpError(status: number): string {
  if (status === 401) return 'AI_AUTH';
  if (status === 403) return 'AI_ACCESS';
  if (status === 404) return 'AI_MODEL';
  // A 429 may mean either rate limiting or exhausted provider credit. The
  // visitor-facing wording covers both; do not read/log an untrusted body just
  // to distinguish them, or let a stalled error body hide a known rejection.
  if (status === 429) return 'AI_RATE_LIMIT';
  if (status >= 400 && status < 500) return 'AI_REQUEST';
  return 'AI_UPSTREAM';
}
