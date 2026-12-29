import reasons from '../../../../server-content/logs/ai-validation.json';

type Location = {
  sceneId?: string;
  sceneIndex?: number;
  paragraphIndex?: number;
  field?: string;
  issueType?: string;
};
const scenes = new Set([
  'identity',
  'display',
  'locale',
  'hardware',
  'privacy',
  'network',
  'geolocation',
  'camera',
  'microphone',
  'summary',
  'permissions_summary',
]);
const fields = new Set([
  'scenes',
  'sceneId',
  'intro',
  'outro',
  'analysis',
  'text',
  'factRefs',
  'findingRefs',
]);
const issueTypes = new Set([
  'invalid_type',
  'invalid_value',
  'too_big',
  'too_small',
  'unrecognized_keys',
  'invalid_format',
  'not_multiple_of',
  'invalid_union',
  'invalid_key',
  'invalid_element',
  'custom',
]);

/** Keep the public/job error unchanged; retain only closed-vocabulary diagnostics. */
export class AiValidationError extends Error {
  readonly diagnostic: {
    validationReason: string;
    validationHint: string;
    sceneId?: string;
    sceneIndex?: number;
    paragraphIndex?: number;
    field?: string;
    issueType?: string;
  };
  constructor(reason: string, location: Location = {}) {
    super('AI_INVALID');
    const known = Object.hasOwn(reasons, reason)
      ? (reason as keyof typeof reasons)
      : 'VALIDATION_UNKNOWN';
    const index = (value: unknown) =>
      typeof value === 'number' && Number.isInteger(value) && value >= 0 && value < 100
        ? value
        : undefined;
    this.diagnostic = {
      validationReason: known,
      validationHint: reasons[known],
      sceneId: location.sceneId && scenes.has(location.sceneId) ? location.sceneId : undefined,
      sceneIndex: index(location.sceneIndex),
      paragraphIndex: index(location.paragraphIndex),
      field: location.field && fields.has(location.field) ? location.field : undefined,
      issueType:
        location.issueType && issueTypes.has(location.issueType) ? location.issueType : undefined,
    };
  }
}

/** Extract schema coordinates without logging messages, keys or received values. */
export function schemaFailure(error: { issues: readonly { path: PropertyKey[]; code: string }[] }) {
  const issue = error.issues[0];
  const path = issue?.path ?? [];
  return new AiValidationError('NARRATION_SCHEMA', {
    sceneIndex: path[0] === 'scenes' && typeof path[1] === 'number' ? path[1] : undefined,
    paragraphIndex: path[2] === 'analysis' && typeof path[3] === 'number' ? path[3] : undefined,
    field: [...path]
      .reverse()
      .find((key): key is string => typeof key === 'string' && fields.has(key)),
    issueType: issue?.code,
  });
}
