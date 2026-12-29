import { readFileSync } from 'node:fs';
import { isIP } from 'node:net';
import { z } from 'zod';
import { isStunUrl } from '../network/stun';
import { NETWORK_PROVIDER_IDS, NetworkProviderIdsSchema } from '../network/providers';
const originSchema = z.url().refine((value) => {
  try {
    const url = new URL(value);
    return ['http:', 'https:'].includes(url.protocol) && url.origin === value;
  } catch {
    return false;
  }
}, 'Expected an HTTP(S) origin without path, credentials, query or fragment');
const proxySchema = z.string().refine((value) => {
  const [ip, prefix, extra] = value.split('/');
  const family = isIP(ip);
  if (!family || extra !== undefined) return false;
  if (prefix === undefined) return true;
  // A catch-all proxy would let visitors choose their observed source address.
  return (
    /^\d{1,3}$/.test(prefix) && Number(prefix) > 0 && Number(prefix) <= (family === 4 ? 32 : 128)
  );
}, 'Expected an explicit IP or non-zero CIDR prefix');
export const serverSchema = z
  .object({
    aiEnabled: z.boolean(),
    aiStartupCheck: z.boolean().default(true),
    aiStartupTimeoutMs: z.number().int().min(1000).max(60000).default(10000),
    provider: z
      .string()
      .refine((value) => value === 'OpenAI', 'Only the OpenAI provider adapter is installed'),
    endpoint: z.url(),
    model: z.string().max(160),
    reasoningEffort: z
      .enum(['auto', 'none', 'low', 'medium', 'high', 'xhigh', 'max'])
      .default('auto'),
    policyUrl: z.url().refine((value) => new URL(value).protocol === 'https:'),
    policyVersion: z.string().min(1).max(32),
    sessionMaxAgeSeconds: z.number().int().positive().max(86400),
    upstreamTimeoutMs: z.number().int().min(100).max(120000),
    maxCalls: z.number().int().min(1).max(32),
    maxOutputTokens: z.number().int().min(100).max(8000),
    maxInputBytes: z.number().int().min(100).max(24576),
    inputPricePerMillion: z.number().min(0),
    outputPricePerMillion: z.number().min(0),
    maxStageUsd: z.number().positive(),
    maxSessionUsd: z.number().positive(),
    dailyBudgetUsd: z.number().nonnegative(),
    maxConcurrent: z.number().int().min(1).max(20),
    geoDatabasePath: z.string(),
    webrtcStunUrls: z
      .array(z.string().refine(isStunUrl, 'Expected a STUN URL without credentials, path or query'))
      .max(3)
      .default(['stun:stun.l.google.com:19302']),
    networkProviders: NetworkProviderIdsSchema.default([...NETWORK_PROVIDER_IDS]),
  })
  .strict();
export const securitySchema = z
  .object({
    quotaWindowSeconds: z.number().int().min(60).max(86400),
    reservationSeconds: z.number().int().min(30).max(1800),
    challengeSeconds: z.number().int().min(30).max(900),
    admissionSeconds: z.number().int().min(60).max(3600),
    verificationCost: z.number().int().min(1000).max(100000),
    maxRequestsPerMinute: z.number().int().min(4).max(120),
    cleanupSeconds: z.number().int().min(1).max(60),
    httpRequestTimeoutMs: z.number().int().min(1000).max(120000).default(30000),
    httpConnectionTimeoutMs: z.number().int().min(1000).max(120000).default(10000),
    trustedProxies: z.array(proxySchema).max(32),
    allowedOrigins: z.array(originSchema).max(16),
    originAuthRequired: z.boolean().default(false),
    deliveryProvider: z
      .object({
        name: z.string().trim().min(1).max(80),
        policyUrl: z.url().refine((value) => {
          try {
            const url = new URL(value);
            return url.protocol === 'https:' && !url.username && !url.password;
          } catch {
            return false;
          }
        }, 'Expected an HTTPS policy URL without credentials'),
      })
      .strict()
      .nullable()
      .default(null),
    ipv6Prefix: z.literal(64),
    requiredForAi: z.literal(true),
  })
  .strict();
export type ServerConfig = z.infer<typeof serverSchema>;
export type SecurityConfig = z.infer<typeof securitySchema>;
export function resolveReasoningEffort(
  config: Pick<ServerConfig, 'model' | 'reasoningEffort'>,
): Exclude<ServerConfig['reasoningEffort'], 'auto'> | undefined {
  // This adapter's default is verified for the exact Luna model only. Other
  // models retain provider defaults unless the operator explicitly configures it.
  if (config.reasoningEffort !== 'auto') return config.reasoningEffort;
  return config.model === 'gpt-6-luna' ? 'none' : undefined;
}
export function validateOriginToken(required: boolean, token: string | undefined) {
  if (required && (!token || !/^[A-Za-z0-9._~-]{32,256}$/.test(token)))
    throw new Error(
      'Origin authentication requires AIRISU_ORIGIN_TOKEN (32–256 URL-safe characters)',
    );
}
export function validateRelationships(server: ServerConfig, security: SecurityConfig) {
  if (
    security.challengeSeconds > server.sessionMaxAgeSeconds ||
    security.admissionSeconds > server.sessionMaxAgeSeconds ||
    security.reservationSeconds > server.sessionMaxAgeSeconds ||
    security.reservationSeconds > security.quotaWindowSeconds
  )
    throw new Error('Invalid lifetime relationship');
  if (server.maxStageUsd > server.maxSessionUsd)
    throw new Error('Stage budget exceeds session budget');
  if (server.aiEnabled && server.maxStageUsd > server.dailyBudgetUsd)
    throw new Error('Stage budget exceeds daily budget');
  if (server.aiEnabled) {
    const url = new URL(server.endpoint);
    // Only the declared provider is implemented; do not silently route data elsewhere.
    if (url.href !== 'https://api.openai.com/v1/responses')
      throw new Error('Only the declared OpenAI Responses endpoint is supported');
  }
}
export function loadConfig(root = process.cwd(), env: NodeJS.ProcessEnv = process.env) {
  const serverRaw = JSON.parse(readFileSync(`${root}/config/server.json`, 'utf8'));
  const securityRaw = JSON.parse(readFileSync(`${root}/config/security.json`, 'utf8'));
  if (env.AIRISU_MODEL) serverRaw.model = env.AIRISU_MODEL.trim();
  if (env.AIRISU_AI_ENABLED) {
    if (!['true', 'false'].includes(env.AIRISU_AI_ENABLED))
      throw new Error('AIRISU_AI_ENABLED must be true or false');
    serverRaw.aiEnabled = env.AIRISU_AI_ENABLED === 'true';
  }
  if (env.AIRISU_ORIGIN) securityRaw.allowedOrigins = [env.AIRISU_ORIGIN];
  // Environment overrides go through the same validation as file configuration.
  const server = serverSchema.parse(serverRaw);
  const security = securitySchema.parse(securityRaw);
  validateOriginToken(security.originAuthRequired, env.AIRISU_ORIGIN_TOKEN);
  if (server.aiEnabled) {
    const missing = [
      !server.model.trim() && 'AIRISU_MODEL / config.server.model',
      !env.OPENAI_API_KEY?.trim() && 'OPENAI_API_KEY',
      (!env.AIRISU_HMAC_SECRET || env.AIRISU_HMAC_SECRET.length < 32) &&
        'AIRISU_HMAC_SECRET (at least 32 characters)',
      server.dailyBudgetUsd <= 0 && 'dailyBudgetUsd (> 0)',
      server.inputPricePerMillion <= 0 && 'inputPricePerMillion (> 0)',
      server.outputPricePerMillion <= 0 && 'outputPricePerMillion (> 0)',
    ].filter(Boolean);
    if (missing.length) throw new Error('AI configuration incomplete: ' + missing.join(', '));
  }
  if (env.AIRISU_PREVIOUS_HMAC_SECRET && env.AIRISU_PREVIOUS_HMAC_SECRET.length < 32)
    throw new Error('Previous signing secret is too short');
  validateRelationships(server, security);
  return { server, security };
}
