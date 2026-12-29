import { z } from 'zod';
import {
  cleanText,
  AI_STAGES,
  ObservationSchema,
  SafeFact,
  NarrationSchema,
  type Observation,
  type Session,
  type Finding,
  type HistoryBlock,
  type AiInput,
  type AiStageReference,
} from '../contracts';
import { uiLocale, displayBranding } from '../config/locale';
import { defaultBranding, type Branding } from '../config/branding';
import { publicConfig } from '../config/public';
import { compose, type ComposeContext } from './composer';
import type { SceneId } from './content';
import { evaluate } from '../rules';
import { summaryFraming } from './recovery-framing';
import { isSafeAiNarration } from './narration';
import { ClaimConfidenceSchema, makeConfidence, confidenceCopy } from '../rules/confidence';
import { hasUsableValue } from './observations';
import { normalizeRejected } from './guess-feedback';
const text = (max = 240) =>
  z
    .string()
    .max(max)
    .transform((s) => cleanText(s, max));
const number = z.number().finite().nonnegative();
const optionalNumber = number.optional();
const boolean = z.boolean();
// This is an allowlist: adding a probe never silently opts its values into persistence.
// Object schemas deliberately strip unknown nested fields, including future device identifiers.
const persistedValues: Record<string, z.ZodType> = {
  platform: text(120),
  // Local recovery retains the browser's bounded list; the model's smaller
  // input allowance is a separate boundary and must not discard local evidence.
  languages: z.array(z.string().regex(/^[A-Za-z]{2,8}(?:-[A-Za-z0-9]{1,8}){0,4}$/)).max(64),
  screen: z.object({
    width: number,
    height: number,
    availableWidth: number,
    availableHeight: number,
    colorDepth: number,
    pixelDepth: number,
    dpr: number,
    orientation: text(50).nullable(),
  }),
  viewport: z.object({
    width: number,
    height: number,
    visualWidth: optionalNumber,
    visualHeight: optionalNumber,
  }),
  formats: z.object({ date: text(240), number: text(100), calendar: text(60) }),
  webgl: z.object({
    renderer: text(1200),
    vendor: text(240),
    version: text(240),
    maxTextureSize: number,
    maxVertexAttribs: number,
  }),
  webgpu: z.object({
    info: z
      .object({ vendor: text(), architecture: text(), device: text(), description: text(600) })
      .nullable(),
    features: z.array(text(100)).max(24),
    limits: z.object({ maxTextureDimension2D: number, maxBufferSize: number }),
  }),
  media: z.object({ av1: text(20), h264: text(20), vp9: text(20), hevc: text(20), opus: text(20) }),
  storage: z.object({ quota: optionalNumber, usage: optionalNumber }),
  privacy: z.object({
    cookieEnabled: boolean,
    dnt: text(20).nullable().optional(),
    gpc: boolean.nullable(),
  }),
  permissions: z.object({
    geolocation: z.enum(['granted', 'denied', 'prompt', 'unsupported']),
    camera: z.enum(['granted', 'denied', 'prompt', 'unsupported']),
    microphone: z.enum(['granted', 'denied', 'prompt', 'unsupported']),
  }),
};
const safeFactIds = new Set([
  'timezone',
  'cpu',
  'memory',
  'input',
  'preferences',
  'capabilities',
  'connection',
]);
export function redactObservation(raw: Observation): Observation {
  const o = ObservationSchema.parse(raw);
  if (o.value == null) return structuredClone(o);
  if (o.sensitivity === 'ordinary') {
    if (safeFactIds.has(o.probeId)) {
      const result = SafeFact.safeParse({ id: o.probeId, value: o.value });
      if (result.success) return { ...o, value: result.data.value };
    } else if (persistedValues[o.probeId]) {
      const result = persistedValues[o.probeId].safeParse(o.value);
      if (result.success) return { ...o, value: result.data };
    }
  }
  return { ...o, value: undefined, reasonCode: 'omitted_on_restore' };
}
const persistFinding = (f: Finding, observations: Observation[]): Finding => {
  const parsed = ClaimConfidenceSchema.safeParse(f.confidence);
  const available = new Set(
    observations.filter((o) => hasUsableValue(o, o.probeId)).map((o) => o.id),
  );
  const retained = parsed.success ? parsed.data.evidenceIds.filter((id) => available.has(id)) : [];
  return {
    id: f.id,
    assessment: f.assessment,
    strength: f.strength,
    evidenceIds: [...f.evidenceIds],
    ruleVersion: f.ruleVersion,
    claimKey: f.claimKey,
    ...(parsed.success
      ? {
          confidence:
            retained.length === parsed.data.evidenceIds.length
              ? parsed.data
              : makeConfidence('unknown', retained, [confidenceCopy.redacted]),
        }
      : {}),
  };
};
const redactedNarrativeScenes = new Set([
  'identity',
  'hardware',
  'network',
  'geolocation',
  'camera',
  'microphone',
  'summary',
  'permissions_summary',
  'profile',
  'recommendations',
]);
const persistHistory = (b: HistoryBlock, context: ComposeContext): HistoryBlock => {
  const observations = b.observations.map(redactObservation);
  // These chapters now interpret sensitive values in prose. Removing only the
  // raw observation would leave precision, camera settings or network geography
  // in the text. Recompose from this block's redacted evidence, never live state.
  const map = Object.fromEntries(observations.map((o) => [o.probeId, o]));
  const framing = summaryFraming(b);
  const safe = redactedNarrativeScenes.has(b.scene)
    ? compose(b.scene as SceneId, map, evaluate(map), framing, context)
    : undefined;
  const narrationFallback = safe
    ? framing
      ? ('restored' as const)
      : safe.narrationFallback
    : b.narrationFallback;
  return {
    id: b.id,
    scene: b.scene,
    observations,
    findings: (b.findings ?? [])
      .filter((finding) => finding.id !== 'locationComparison')
      .map((finding) => persistFinding(finding, observations)),
    lines: safe ? [...safe.lines] : [...(b.lines ?? [])],
    guessTopics: safe ? safe.guessTopics : normalizeRejected(b.guessTopics),
    narrationSource: safe ? 'template' : b.narrationSource,
    snapshotId: b.snapshotId,
    durationMs: b.durationMs,
    ...(narrationFallback ? { narrationFallback } : {}),
    ...(b.restored === undefined ? {} : { restored: b.restored }),
  };
};
export function checkpointSession(s: Session): Session {
  const observations = Object.fromEntries(
    Object.entries(s.observations).map(([k, v]) => [k, redactObservation(v)]),
  );
  const aiStages: Partial<Record<AiInput['stage'], AiStageReference>> = {};
  for (const key of AI_STAGES) {
    const ref = s.aiStages?.[key];
    if (ref)
      aiStages[key] = {
        operationId: ref.operationId,
        jobId: ref.jobId,
        status: ref.status,
        ...(ref.observationId ? { observationId: ref.observationId } : {}),
      };
  }
  return {
    id: s.id,
    epoch: s.epoch,
    createdAt: s.createdAt,
    expiresAt: s.expiresAt,
    stage: s.stage,
    localIndex: s.localIndex,
    mode: s.mode,
    history: s.history.map((block) =>
      persistHistory(block, {
        mode: s.mode,
        seed: s.seed,
        aiEverSent: s.aiEverSent,
        rejectedGuesses: normalizeRejected(s.rejectedGuesses),
      }),
    ),
    observations,
    findings: (s.findings ?? [])
      .filter((finding) => finding.id !== 'locationComparison')
      .map((finding) => persistFinding(finding, Object.values(observations))),
    checkpointEnabled: s.checkpointEnabled,
    networkConsent: s.networkConsent,
    aiEverSent: s.aiEverSent,
    ...(s.rejectedGuesses ? { rejectedGuesses: normalizeRejected(s.rejectedGuesses) } : {}),
    aiJob: s.aiJob ? { id: s.aiJob.id, stage: s.aiJob.stage } : undefined,
    aiSessionId: s.aiSessionId,
    aiAdmissionOperationId: s.aiAdmissionOperationId,
    // Raw values and their derived analysis have the same retention boundary.
    // Otherwise a restored, unplayed chapter could reinsert stripped facts.
    aiNarration: s.aiNarration
      ? NarrationSchema.parse({
          scenes: s.aiNarration.scenes
            .filter(
              (scene) =>
                !['geolocation', 'camera', 'microphone', 'profile', 'recommendations'].includes(
                  scene.sceneId,
                ) &&
                (!redactedNarrativeScenes.has(scene.sceneId) ||
                  (isSafeAiNarration(scene.intro) && isSafeAiNarration(scene.outro))),
            )
            .map((scene) => {
              if (!redactedNarrativeScenes.has(scene.sceneId)) return scene;
              const { analysis: _analysis, ...framingOnly } = scene;
              return framingOnly;
            }),
        })
      : undefined,
    aiStages: s.aiStages ? aiStages : undefined,
    aiDisclosureVersion: s.aiDisclosureVersion,
    consentReceipts: s.consentReceipts?.map((receipt) => ({
      scope: receipt.scope,
      accepted: receipt.accepted,
      policyVersion: receipt.policyVersion,
      sessionId: receipt.sessionId,
      recordedAt: receipt.recordedAt,
    })),
    contentVersion: s.contentVersion,
    ruleVersion: s.ruleVersion,
    locale: s.locale,
    permissionPending: s.permissionPending,
    cleanup: (s.cleanup ?? []).map((item) => ({
      resource: item.resource,
      status: item.status,
      expiresAt: item.expiresAt,
    })),
    closed: s.closed,
    seed: s.seed,
    viewport: {
      following: s.viewport?.following ?? true,
      anchorId: s.viewport?.anchorId,
      offsetPx: s.viewport?.offsetPx,
    },
    policyVersion: s.policyVersion,
  };
}
export function shareReport(s: Session, branding: Branding = displayBranding(defaultBranding, uiLocale)) {
  const x = checkpointSession(s);
  // The export is a separate, redacted view. Counts and current conclusions
  // must describe its retained evidence, without rewriting the live report.
  const findings = evaluate(x.observations);
  const history = x.history.map((block) => {
    if (block.scene !== 'summary' && block.scene !== 'permissions_summary')
      return { scene: block.scene, lines: block.lines, narrationSource: block.narrationSource };
    const observations = Object.fromEntries(block.observations.map((o) => [o.probeId, o]));
    const framing = summaryFraming(block);
    const fresh = compose(block.scene, observations, evaluate(observations), framing, {
      mode: x.mode,
      seed: x.seed,
      aiEverSent: x.aiEverSent,
      rejectedGuesses: normalizeRejected(x.rejectedGuesses),
    });
    return {
      scene: block.scene,
      lines: fresh.lines,
      narrationSource: 'template' as const,
      ...(framing ? { narrationFallback: 'restored' as const } : {}),
    };
  });
  return {
    application: branding.projectName,
    terminal: branding.terminalName,
    version: publicConfig.version,
    exportedAt: new Date().toISOString(),
    createdAt: new Date(s.createdAt).toISOString(),
    redacted: true,
    observations: x.observations,
    findings,
    history,
  };
}
