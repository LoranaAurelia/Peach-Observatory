import { z } from 'zod';
import { publicAddress } from './address';
import { normalizeNetworkCoordinates } from './coordinates';
import { ipQueryFlags } from './classification';

const text = z
  .string()
  .trim()
  .min(1)
  .max(160)
  .refine((value) => !/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/.test(value));
const timezone = z
  .string()
  .max(80)
  .refine((value) => {
    try {
      new Intl.DateTimeFormat('en', { timeZone: value });
      return true;
    } catch {
      return false;
    }
  });
export const NetworkIntelligenceSchema = z
  .object({
    provider: z.literal('ipquery'),
    status: z.enum(['ok', 'unavailable', 'timeout', 'cancelled', 'error', 'rate_limited']),
    queriedAt: z.iso.datetime(),
    reasonCode: z
      .enum([
        'non_public_address',
        'request_failed',
        'response_invalid',
        'response_too_large',
        'provider_quota',
        'deadline',
        'cancelled',
      ])
      .optional(),
    ip: z
      .string()
      .max(64)
      .refine((value) => !!publicAddress(value))
      .optional(),
    family: z.union([z.literal(4), z.literal(6)]).optional(),
    asn: z.number().int().min(1).max(4294967295).optional(),
    isp: text.optional(),
    organization: text.optional(),
    country: z
      .string()
      .regex(/^[A-Z]{2}$/)
      .optional(),
    countryName: text.optional(),
    region: text.optional(),
    city: text.optional(),
    timezone: timezone.optional(),
    // Approximate IP-database centroid; neither field is device GPS.
    latitude: z.number().min(-90).max(90).optional(),
    longitude: z.number().min(-180).max(180).optional(),
    isMobile: z.boolean().optional(),
    isDatacenter: z.boolean().optional(),
    isVpn: z.boolean().optional(),
    isProxy: z.boolean().optional(),
    isTor: z.boolean().optional(),
    riskScore: z.number().int().min(0).max(100).optional(),
  })
  .strict()
  .refine(
    (value) =>
      (value.latitude === undefined && value.longitude === undefined) ||
      !!normalizeNetworkCoordinates(value.latitude, value.longitude),
    'Network coordinates must be a complete valid approximate pair',
  );
export type NetworkIntelligence = z.infer<typeof NetworkIntelligenceSchema>;

const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};

/** Keep only documented fields. An absent classification stays absent: a false
 * flag is not residential evidence, and a score is never a probability. */
export function normalizeIpQuery(
  value: unknown,
  expectedIp: string,
  queriedAt: string,
): NetworkIntelligence | undefined {
  const raw = record(value),
    ip = publicAddress(raw.ip),
    expected = publicAddress(expectedIp);
  if (!ip || !expected || ip.address !== expected.address) return undefined;
  const isp = record(raw.isp),
    location = record(raw.location),
    risk = record(raw.risk);
  const out: NetworkIntelligence = {
    provider: 'ipquery',
    status: 'ok',
    queriedAt,
    ip: ip.address,
    family: ip.family,
  };
  const asn =
    typeof isp.asn === 'string' && /^AS[1-9]\d{0,9}$/.test(isp.asn)
      ? Number(isp.asn.slice(2))
      : undefined;
  if (asn && asn <= 4294967295) out.asn = asn;
  for (const [key, candidate] of [
    ['isp', isp.isp],
    ['organization', isp.org],
    ['countryName', location.country],
    ['region', location.state],
    ['city', location.city],
  ] as const) {
    const parsed = text.safeParse(candidate);
    if (parsed.success) out[key] = parsed.data;
  }
  if (typeof location.country_code === 'string' && /^[A-Z]{2}$/.test(location.country_code))
    out.country = location.country_code;
  const zone = timezone.safeParse(location.timezone);
  if (zone.success) out.timezone = zone.data;
  // Official IPQuery fields: location.latitude and location.longitude.
  // Missing, invalid and zero-placeholder data never become a location claim.
  Object.assign(out, normalizeNetworkCoordinates(location.latitude, location.longitude));
  for (const [key, rawKey] of ipQueryFlags)
    if (typeof risk[rawKey] === 'boolean') out[key] = risk[rawKey];
  if (
    typeof risk.risk_score === 'number' &&
    Number.isInteger(risk.risk_score) &&
    risk.risk_score >= 0 &&
    risk.risk_score <= 100
  )
    out.riskScore = risk.risk_score;
  return NetworkIntelligenceSchema.parse(out);
}
