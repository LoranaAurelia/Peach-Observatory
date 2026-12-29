import { z } from 'zod';
import { publicAddress } from './address';

const label = z
  .string()
  .trim()
  .min(1)
  .max(160)
  .refine((value) => !/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/.test(value));
const timezone = z
  .string()
  .min(1)
  .max(80)
  .refine((value) => {
    try {
      new Intl.DateTimeFormat('en', { timeZone: value });
      return true;
    } catch {
      return false;
    }
  });

/** Anonymous ipapi.is metadata is a flat, smaller contract than the keyed API.
 * All names are untrusted source labels, not statements about the visitor. */
export const RouteMetadataSchema = z
  .object({
    source: z.literal('ipapi.is'),
    asn: z.number().int().min(1).max(4294967295).optional(),
    organization: label.optional(),
    company: label.optional(),
    countryName: label.optional(),
    region: label.optional(),
    city: label.optional(),
    timezone: timezone.optional(),
  })
  .strict();
export type RouteMetadata = z.infer<typeof RouteMetadataSchema>;

/** Parse only the documented keyless fields of an already received response.
 * No additional requests, keys, paid flags, guessed country codes or ISP types.
 * See https://ipapi.is/developers.html#without-a-key and /free-tier.html. */
export function normalizeIpapiMetadata(
  value: unknown,
  expectedAddress: string,
): RouteMetadata | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const raw = value as Record<string, unknown>;
  const actual = publicAddress(raw.ip),
    expected = publicAddress(expectedAddress);
  if (!actual || !expected || actual.address !== expected.address || raw.is_bogon === true)
    return undefined;
  const result: RouteMetadata = { source: 'ipapi.is' };
  for (const [key, candidate] of [
    ['company', raw.company],
    ['countryName', raw.country],
    ['region', raw.region],
    ['city', raw.city],
  ] as const) {
    const parsed = label.safeParse(candidate);
    if (parsed.success) result[key] = parsed.data;
  }
  const asn =
    typeof raw.asn === 'string' && raw.asn.length <= 200
      ? /^AS([1-9]\d{0,9})(?: +(.+))?$/.exec(raw.asn)
      : null;
  if (asn && Number(asn[1]) <= 4294967295) {
    result.asn = Number(asn[1]);
    const organization = label.safeParse(asn[2]);
    if (organization.success) result.organization = organization.data;
  }
  const zone = timezone.safeParse(raw.timezone);
  if (zone.success) result.timezone = zone.data;
  // A successful IP echo can have no usable ownership/location metadata.
  return Object.keys(result).length > 1 ? RouteMetadataSchema.parse(result) : undefined;
}
