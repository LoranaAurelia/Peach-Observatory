import { z } from 'zod';
import { isStunUrl } from '../network/stun';
import { NetworkProviderIdsSchema } from '../network/providers';
import { BrandingSchema, defaultBranding } from '../config/branding';
import type { ClaimConfidence } from '../rules/confidence';
export const Status = z.enum([
  'ok',
  'partial',
  'unsupported',
  'unavailable',
  'not_allowed',
  'timeout',
  'error',
  'cancelled',
  'skipped',
]);
export const Scope = z.enum([
  'client_local',
  'network_observation',
  'permission.geolocation',
  'permission.camera',
  'permission.microphone',
]);
export const ObservationSchema = z.object({
  id: z.string().max(80),
  probeId: z.string().max(40),
  scope: Scope,
  status: Status,
  value: z.unknown().optional(),
  source: z.string().max(240),
  observedAt: z.string(),
  durationMs: z.number().nonnegative(),
  snapshotId: z.string(),
  semantics: z.enum(['reported', 'measured', 'estimated']),
  sensitivity: z.enum(['ordinary', 'identifying', 'sensitive']),
  reasonCode: z.string().max(80).optional(),
});
export type Observation = z.infer<typeof ObservationSchema>;
export type ObservationMap = Record<string, Observation>;
export type Assessment = 'consistent' | 'unusual' | 'mismatch' | 'inconclusive';
export interface Finding {
  id: string;
  assessment: Assessment;
  strength: 'weak' | 'moderate' | 'strong';
  evidenceIds: string[];
  ruleVersion: string;
  claimKey: string;
  confidence?: ClaimConfidence;
}
export const PERMISSIONS = ['geolocation', 'camera', 'microphone'] as const;
export type PermissionKind = (typeof PERMISSIONS)[number];
export type Stage =
  | 'entry'
  | 'local'
  | 'network_gate'
  | 'network'
  | 'permissions'
  | 'summary'
  | 'review';
export const GUESS_TOPICS = [
  'device',
  'display',
  'locale',
  'graphics',
  'network',
  'location',
  'camera',
  'microphone',
  'privacy',
] as const;
export type GuessTopic = (typeof GUESS_TOPICS)[number];
export interface HistoryBlock {
  id: string;
  scene: string;
  observations: Observation[];
  findings: Finding[];
  lines: string[];
  /** Presentation only. Recomputed with the report after checkpoint redaction. */
  reportRows?: number[];
  guessTopics?: GuessTopic[];
  narrationSource: 'template' | 'ai';
  narrationFallback?:
    | 'legacy'
    | 'invalid'
    | 'no_evidence'
    | 'unavailable'
    | 'restored'
    | 'feedback';
  snapshotId: string;
  durationMs: number;
  restored?: boolean;
  profileNarration?: Narration;
}
export interface CleanupItem {
  resource: string;
  status:
    | 'not_created'
    | 'confirmed_deleted'
    | 'retained_until'
    | 'external_policy'
    | 'unconfirmed'
    | 'failed';
  expiresAt?: number;
}
export interface ConsentReceipt {
  scope:
    | 'client_local'
    | 'network_observation'
    | 'ai_narration'
    | 'local_checkpoint'
    | 'ai_session_recovery'
    | 'geolocation_lookup'
    | `permission.${PermissionKind}`;
  accepted: boolean;
  policyVersion: string;
  sessionId: string;
  recordedAt: number;
}
export interface AiStageReference {
  observationId?: string;
  operationId: string;
  jobId?: string;
  status: 'prepared' | 'submitted' | 'accepted' | 'fallback' | 'uncertain';
}
export interface Session {
  id: string;
  epoch: number;
  createdAt: number;
  expiresAt: number;
  stage: Stage;
  localIndex: number;
  mode: 'standard' | 'ai';
  history: HistoryBlock[];
  observations: ObservationMap;
  findings: Finding[];
  checkpointEnabled: boolean;
  networkConsent: boolean;
  aiEverSent: boolean;
  rejectedGuesses?: GuessTopic[];
  aiDisclosureVersion?: string;
  aiJob?: { id: string; stage: string };
  aiSessionId?: string;
  aiAdmissionOperationId?: string;
  aiNarration?: Narration;
  aiStages?: Partial<Record<AiInput['stage'], AiStageReference>>;
  consentReceipts?: ConsentReceipt[];
  contentVersion?: string;
  ruleVersion?: string;
  locale?: string;
  permissionPending?: PermissionKind;
  cleanup: CleanupItem[];
  closed: boolean;
  seed: number;
  viewport: { following: boolean; anchorId?: string; offsetPx?: number };
  policyVersion?: string;
}
// Independent from an operator's policy date: new model-bound data categories
// require a fresh explicit consent, even if an older server config is retained.
export const AI_FACTS_VERSION = '2026-11-08-permission-profile-v2';
export const AI_STAGES = [
  'local',
  'network',
  'geolocation',
  'camera',
  'microphone',
  'permissions',
  'summary',
] as const;
export const isPermissionAiStage = (stage: string): stage is PermissionKind =>
  (PERMISSIONS as readonly string[]).includes(stage);
const fact = <I extends string, S extends z.ZodType>(id: I, value: S) =>
  z.object({ id: z.literal(id), value }).strict();
const providerLabel = z
  .string()
  .trim()
  .min(1)
  .max(160)
  .regex(/^[\p{L}\p{N} .,&()/'’_+\-]+$/u)
  .refine((value) => !/忽略|指令|提示词|\b(?:instruction|prompt|ignore|assistant)\b/i.test(value));
export const SafeFact = z.discriminatedUnion('id', [
  fact(
    'networkSummary',
    z
      .object({
        status: Status,
        family: z.union([z.literal(4), z.literal(6)]).optional(),
        geoAvailable: z.boolean(),
        country: z
          .string()
          .regex(/^[A-Z]{2}$/)
          .optional(),
        geoSource: z.enum(['local MMDB', 'IPQuery']).optional(),
        geoConflict: z.boolean().optional(),
        timezone: z
          .string()
          .max(80)
          .refine((s) => {
            try {
              new Intl.DateTimeFormat('en', { timeZone: s });
              return true;
            } catch {
              return false;
            }
          })
          .optional(),
      })
      .strict(),
  ),
  fact(
    'providerNetwork',
    z
      .object({
        source: z.literal('IPQuery'),
        status: z.enum(['ok', 'unavailable', 'timeout', 'cancelled', 'error', 'rate_limited']),
        asn: z.number().int().min(1).max(4294967295).optional(),
        isp: providerLabel.optional(),
        organization: providerLabel.optional(),
        country: z
          .string()
          .regex(/^[A-Z]{2}$/)
          .optional(),
        timezone: z
          .string()
          .max(80)
          .refine((value) => {
            try {
              new Intl.DateTimeFormat('en', { timeZone: value });
              return true;
            } catch {
              return false;
            }
          })
          .optional(),
        flags: z
          .object({
            mobile: z.boolean().optional(),
            datacenter: z.boolean().optional(),
            vpn: z.boolean().optional(),
            proxy: z.boolean().optional(),
            tor: z.boolean().optional(),
          })
          .strict()
          .optional(),
        riskScore: z.number().int().min(0).max(100).optional(),
      })
      .strict()
      .refine(
        (value) =>
          value.status === 'ok' ||
          Object.keys(value).every((key) => key === 'source' || key === 'status'),
      ),
  ),
  fact(
    'networkRoutes',
    z
      .object({
        attempted: z.number().int().min(0).max(16),
        successful: z.number().int().min(0).max(16),
        failed: z.number().int().min(0).max(16),
        comparable: z.number().int().min(0).max(32),
        ipv4: z.boolean(),
        ipv6: z.boolean(),
        differs: z.boolean(),
      })
      .strict()
      .refine((value) => value.successful + value.failed <= value.attempted),
  ),
  fact(
    'permissionSummary',
    z
      .object({
        geolocation: Status.optional(),
        camera: Status.optional(),
        microphone: Status.optional(),
      })
      .strict()
      .refine((value) => Object.keys(value).length > 0),
  ),

  fact(
    'geolocationEvidence',
    z
      .object({
        accuracyM: z.number().finite().min(0).max(40_000_000).optional(),
        originHint: z.enum(['ip-coordinate', 'ip-region', 'coarse', 'unknown']),
        distanceKm: z.number().finite().min(0).max(40_000).optional(),
        minSeparationKm: z.number().finite().min(0).max(40_000).optional(),
      })
      .strict(),
  ),
  fact(
    'cameraEvidence',
    z
      .object({
        tracks: z
          .array(
            z
              .object({
                width: z.number().finite().positive().max(65536).optional(),
                height: z.number().finite().positive().max(65536).optional(),
                frameRate: z.number().finite().positive().max(1000).optional(),
                facingMode: z.enum(['user', 'environment', 'left', 'right']).optional(),
                deviceClass: z.enum(['virtual', 'usb', 'bluetooth', 'unspecified']),
                labelAvailable: z.boolean(),
              })
              .strict(),
          )
          .max(8),
      })
      .strict(),
  ),
  fact(
    'microphoneEvidence',
    z
      .object({
        tracks: z
          .array(
            z
              .object({
                sampleRate: z.number().finite().positive().max(768000).optional(),
                channelCount: z.number().int().positive().max(64).optional(),
                echoCancellation: z.boolean().optional(),
                noiseSuppression: z.boolean().optional(),
                deviceClass: z.enum(['virtual', 'usb', 'bluetooth', 'unspecified']),
                labelAvailable: z.boolean(),
              })
              .strict(),
          )
          .max(8),
      })
      .strict(),
  ),
  fact(
    'profileHints',
    z
      .object({
        tags: z
          .array(
            z.enum([
              'premium',
              'software',
              'mobile',
              'tablet',
              'pc',
              'chinese',
              'network',
              'regional',
              'crossRegion',
            ]),
          )
          .max(16),
        recommendations: z
          .array(
            z.enum([
              'software',
              'premiumHardware',
              'premiumAccessories',
              'tablet',
              'mobile',
              'pc',
              'chinese',
              'network',
              'regional',
              'generic',
              'explore',
              'crossRegion',
            ]),
          )
          .max(16),
      })
      .strict(),
  ),

  fact('platform', z.enum(['Windows', 'macOS', 'iOS', 'Android', 'Linux', 'ChromeOS', 'Other'])),
  fact(
    'browserFamily',
    z.enum(['Chrome', 'Edge', 'Firefox', 'Safari', 'Opera', 'Samsung Internet', 'Other']),
  ),
  fact('graphicsClass', z.enum(['mobile', 'desktop', 'software', 'other'])),
  fact(
    'graphicsFamily',
    z.enum([
      'adreno',
      'mali',
      'powervr',
      'tegra',
      'nvidia',
      'amd',
      'intel',
      'apple',
      'software',
      'other',
    ]),
  ),
  fact('languages', z.array(z.string().regex(/^[A-Za-z]{2,8}(?:-[A-Za-z0-9]{1,8}){0,4}$/)).max(8)),
  fact(
    'timezone',
    z
      .string()
      .max(80)
      .refine((s) => {
        try {
          new Intl.DateTimeFormat('en', { timeZone: s });
          return true;
        } catch {
          return false;
        }
      }),
  ),
  fact('cpu', z.number().int().min(1).max(1024)),
  fact('memory', z.number().min(0.1).max(256)),
  fact(
    'viewport',
    z
      .object({
        width: z.number().positive().max(100000),
        height: z.number().positive().max(100000),
      })
      .strict(),
  ),
  fact(
    'localInsights',
    z
      .object({
        screen: z
          .object({
            dprBand: z.enum(['standard', 'dense']),
            orientation: z.enum(['landscape', 'portrait', 'unknown']),
          })
          .strict()
          .optional(),
        canvas: z.enum(['stable', 'varied']).optional(),
        audio: z
          .object({
            sampleRate: z.number().positive().max(384000).optional(),
            digestAvailable: z.literal(true),
          })
          .strict()
          .optional(),
        fonts: z
          .object({
            tested: z.number().int().min(0).max(6),
            differentFromBaseline: z.number().int().min(0).max(6),
          })
          .strict()
          .refine((value) => value.differentFromBaseline <= value.tested)
          .optional(),
        storage: z
          .object({
            quotaGiB: z.number().positive().max(100000000),
            usagePercent: z.number().int().min(0).max(100).optional(),
          })
          .strict()
          .optional(),
        media: z
          .object({
            probably: z.array(z.enum(['av1', 'h264', 'vp9', 'hevc', 'opus'])).max(5),
            maybe: z.array(z.enum(['av1', 'h264', 'vp9', 'hevc', 'opus'])).max(5),
          })
          .strict()
          .optional(),
        graphics: z
          .object({
            adapterAvailable: z.boolean(),
            featureCount: z.number().int().min(0).max(1024).optional(),
          })
          .strict()
          .optional(),
        permissionStates: z
          .object({
            granted: z.number().int().min(0).max(3),
            prompt: z.number().int().min(0).max(3),
            denied: z.number().int().min(0).max(3),
            unsupported: z.number().int().min(0).max(3),
          })
          .strict()
          .refine((value) => Object.values(value).reduce((a, b) => a + b, 0) <= 3)
          .optional(),
      })
      .strict()
      .refine((value) => Object.keys(value).length > 0),
  ),
  fact(
    'input',
    z
      .object({
        touchPoints: z.number().int().min(0).max(100),
        coarse: z.boolean(),
        fine: z.boolean(),
        hover: z.boolean(),
      })
      .strict(),
  ),
  fact(
    'preferences',
    z
      .object({
        dark: z.boolean(),
        reducedMotion: z.boolean(),
        highContrast: z.boolean(),
        forcedColors: z.boolean(),
        p3: z.boolean(),
        hdr: z.boolean(),
      })
      .strict(),
  ),
  fact(
    'capabilities',
    z
      .object({
        webAssembly: z.boolean(),
        webCodecs: z.boolean(),
        webTransport: z.boolean(),
        webGPU: z.boolean(),
        serviceWorker: z.boolean(),
        secureContext: z.boolean(),
      })
      .strict(),
  ),
  fact(
    'connection',
    z
      .object({
        effectiveType: z.enum(['slow-2g', '2g', '3g', '4g']),
        rtt: z.number().min(0).max(100000),
        downlink: z.number().min(0).max(100000),
        saveData: z.boolean(),
      })
      .strict(),
  ),
]);
export const AiStageInput = z
  .object({
    locale: z.enum(['zh-CN', 'en']).optional(),
    stage: z.enum(AI_STAGES),
    observationId: z.string().uuid().optional(),
    operationId: z.string().uuid(),
    expectedSessionId: z.string().uuid().optional(),
    facts: z.array(SafeFact).max(32),
    findingIds: z
      .array(
        z.enum([
          'regionalRoutesDiffer',
          'dualStackReachable',
          'providerProxySignal',
          'providerHostingSignal',
          'providerMobileSignal',
          'networkGeoConflict',
          'publicRouteMismatch',
          'publicRouteFork',
          'likelyPhone',
          'likelyTablet',
          'desktopInput',
          'chineseLocale',
          'networkLocale',
          'desktopMobile',
          'workerMismatch',
          'canvasVaries',
          'canvasStable',
          'privacySignal',
          'memoryRounded',
          'networkClass',
          'limited',
          'noConflict',
          'insufficientEvidence',
          'networkTimezone',
        ]),
      )
      .max(64),
    sceneIds: z
      .array(
        z.enum([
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
          'profile',
          'recommendations',
        ]),
      )
      .max(10),
    policyVersion: z.string().max(32),
  })
  .strict();
export type AiInput = z.infer<typeof AiStageInput>;
export const AnalysisParagraphSchema = z
  .object({
    text: z.string().min(1).max(1200),
    factRefs: z.array(z.string().max(40)).max(12),
    findingRefs: z.array(z.string().max(40)).max(12),
  })
  .strict();
export const NarrationSceneSchema = z
  .object({
    sceneId: z.string().max(30),
    intro: z.string().max(300),
    outro: z.string().max(300),
    factRefs: z.array(z.string().max(40)).max(16),
    findingRefs: z.array(z.string().max(40)).max(16),
    // Optional only for old saved results. New provider responses require this field.
    analysis: z.array(AnalysisParagraphSchema).max(6).optional(),
  })
  .strict();
export const NarrationSchema = z
  .object({
    scenes: z.array(NarrationSceneSchema).max(16),
  })
  .strict();
export type Narration = z.infer<typeof NarrationSchema>;
export const ProviderNarrationSchema = z
  .object({
    scenes: z
      .array(NarrationSceneSchema.extend({ analysis: z.array(AnalysisParagraphSchema).max(6) }))
      .max(10),
  })
  .strict();
export const DeliveryProviderSchema = z
  .object({
    name: z.string().trim().min(1).max(80),
    policyUrl: z
      .string()
      .url()
      .refine((url) => {
        try {
          const parsed = new URL(url);
          return parsed.protocol === 'https:' && !parsed.username && !parsed.password;
        } catch {
          return false;
        }
      }),
  })
  .strict();
export type DeliveryProvider = z.infer<typeof DeliveryProviderSchema>;
export const PublicRuntimeSchema = z
  .object({
    branding: BrandingSchema.default(defaultBranding),
    networkAvailable: z.boolean(),
    webrtcStunUrls: z.array(z.string().refine(isStunUrl)).max(3).default([]),
    networkProviders: NetworkProviderIdsSchema.default([]),
    aiEnabled: z.boolean(),
    provider: z.string().min(1).max(80),
    policyUrl: z
      .string()
      .url()
      .refine((url) => new URL(url).protocol === 'https:'),
    policyVersion: z.string().min(1).max(32),
    quotaWindowSeconds: z.number().int().min(1).max(86400),
    sessionMaxAgeSeconds: z.number().int().min(1).max(86400),
    deliveryProvider: DeliveryProviderSchema.nullable().default(null),
  })
  .strict();
export type PublicRuntime = z.infer<typeof PublicRuntimeSchema>;
export const ConsentSchema = z
  .object({ policyVersion: z.string().max(32), accepted: z.literal(true) })
  .strict();
export function cleanText(value: unknown, max = 600): string {
  return String(value ?? '')
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, '')
    .slice(0, max);
}

// getRandomValues remains available on local HTTP previews; no weak random fallback.
export function newId(): string {
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 15) | 64;
  bytes[8] = (bytes[8] & 63) | 128;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
