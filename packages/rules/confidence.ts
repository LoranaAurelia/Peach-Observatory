import { english } from '../config/locale';
import { z } from 'zod';
import copyZh from '../../content/locales/zh-CN/findings/confidence.json';
import copyEn from '../../content/locales/en/findings/confidence.json';
const copy = english ? copyEn : copyZh;

export const CONFIDENCE_LEVELS = [
  'unknown',
  'conflict',
  'possible',
  'likely',
  'conditional',
  'observed',
] as const;
export type ConfidenceLevel = (typeof CONFIDENCE_LEVELS)[number];
const label = z
  .string()
  .trim()
  .min(1)
  .max(240)
  .refine((value) => !/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/.test(value));
export const ClaimConfidenceSchema = z
  .object({
    level: z.enum(CONFIDENCE_LEVELS),
    evidenceIds: z.array(z.string().min(1).max(80)).max(64),
    conditions: z.array(label).max(8),
    counterEvidence: z.array(label).max(8),
  })
  .strict()
  .refine((value) => value.level === 'unknown' || value.evidenceIds.length > 0, {
    message: 'Graded confidence requires supporting evidence',
    path: ['evidenceIds'],
  });
export type ClaimConfidence = z.infer<typeof ClaimConfidenceSchema>;
export const confidenceCopy = copy;

/** Labels describe evidence support, not calibrated numerical probabilities. */
export function makeConfidence(
  level: ConfidenceLevel,
  evidenceIds: readonly string[],
  conditions: readonly string[] = [],
  counterEvidence: readonly string[] = [],
): ClaimConfidence {
  return ClaimConfidenceSchema.parse({
    level,
    evidenceIds: [...new Set(evidenceIds)],
    conditions: [...new Set(conditions)],
    counterEvidence: [...new Set(counterEvidence)],
  });
}

export function attachConfidence<T extends { evidenceIds: string[] }>(
  finding: T,
  level: ConfidenceLevel,
  conditions: readonly string[] = [],
  counterEvidence: readonly string[] = [],
): T & { confidence: ClaimConfidence } {
  return {
    ...finding,
    confidence: makeConfidence(level, finding.evidenceIds, conditions, counterEvidence),
  };
}
