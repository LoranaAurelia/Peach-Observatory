import { validateNarration, narrationQualityIssues } from '../../apps/server/src/ai/provider';
import { AiValidationError } from '../../apps/server/src/ai/validation-error';
import type { AiInput } from '../../packages/contracts';

/** Preserve the existing detailed diagnostic fixtures. A reported issue throws
 * only in this test adapter; live acceptance is tested directly in the provider
 * and acceptance tests and never uses this adapter. */
export function auditNarration(value: unknown, input: AiInput) {
  const result = validateNarration(value, input);
  const first = narrationQualityIssues(result, input)[0];
  if (first) {
    const { reason, ...location } = first;
    throw new AiValidationError(reason, location);
  }
  return result;
}
