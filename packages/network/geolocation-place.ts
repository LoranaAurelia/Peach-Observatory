import { z } from 'zod';

export const locationPlaceProvider = {
  name: 'BigDataCloud',
  endpoint: 'https://api.bigdatacloud.net/data/reverse-geocode-client',
  docsUrl: 'https://www.bigdatacloud.com/docs/free-api/free-reverse-geocode-to-city-api',
  privacyUrl: 'https://www.bigdatacloud.com/privacy-and-cookie-policy',
} as const;

const name = z
  .string()
  .trim()
  .min(1)
  .max(160)
  .refine(
    (value) =>
      value.replace(/[\s\p{Default_Ignorable_Code_Point}]/gu, '').length > 0 &&
      !/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069<>]|\{[^{}]*\}|\[object Object\]|\b(?:undefined|null|NaN|Infinity)\b/.test(
        value,
      ),
  );
const latitude = z.number().finite().min(-90).max(90);
const longitude = z.number().finite().min(-180).max(180);
export const GeolocationPlaceSchema = z
  .object({
    status: z.literal('ok'),
    provider: z.literal('BigDataCloud'),
    latitude,
    longitude,
    country: name.optional(),
    region: name.optional(),
    city: name.optional(),
    locality: name.optional(),
    administrative: z.array(z.object({ name, level: z.number().int().min(1).max(12) })).max(12),
  })
  .refine(
    (value) =>
      !!(
        value.country ||
        value.region ||
        value.city ||
        value.locality ||
        value.administrative.length
      ),
  );
export type GeolocationPlace = z.infer<typeof GeolocationPlaceSchema>;

export function sameCoordinates(
  a: { latitude: number; longitude: number },
  b: { latitude: number; longitude: number },
) {
  return (
    Math.abs(a.latitude - b.latitude) <= 0.00001 && Math.abs(a.longitude - b.longitude) <= 0.00001
  );
}

/** Only documented locality fields are accepted. No IP fallback, POI guessing,
 * arbitrary provider text, response URLs or HTML enter the report. */
export function parseGeolocationPlace(
  raw: unknown,
  coordinates: { latitude: number; longitude: number },
): GeolocationPlace | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return;
  const value = raw as Record<string, unknown>;
  if (!['coordinates', 'reverseGeocoding'].includes(String(value.lookupSource))) return;
  if (!latitude.safeParse(value.latitude).success || !longitude.safeParse(value.longitude).success)
    return;
  if (!sameCoordinates(value as typeof coordinates, coordinates)) return;
  const text = (value: unknown) => {
    const parsed = name.safeParse(value);
    return parsed.success ? parsed.data : undefined;
  };
  const localityInfo =
    value.localityInfo && typeof value.localityInfo === 'object'
      ? (value.localityInfo as Record<string, unknown>)
      : {};
  const administrative = Array.isArray(localityInfo.administrative)
    ? localityInfo.administrative
        .slice(0, 32)
        .flatMap((entry) => {
          if (!entry || typeof entry !== 'object') return [];
          const label = text(entry.name);
          return label &&
            Number.isInteger(entry.adminLevel) &&
            entry.adminLevel >= 1 &&
            entry.adminLevel <= 12
            ? [{ name: label, level: entry.adminLevel as number }]
            : [];
        })
        .sort((a, b) => a.level - b.level)
        .slice(0, 12)
    : [];
  const result = GeolocationPlaceSchema.safeParse({
    status: 'ok',
    provider: 'BigDataCloud',
    ...coordinates,
    country: text(value.countryName),
    region: text(value.principalSubdivision),
    city: text(value.city),
    locality: text(value.locality),
    administrative,
  });
  return result.success ? result.data : undefined;
}

export function boundGeolocationPlace(
  value: Record<string, unknown>,
): GeolocationPlace | undefined {
  const parsed = GeolocationPlaceSchema.safeParse(value.place);
  if (
    !parsed.success ||
    !latitude.safeParse(value.latitude).success ||
    !longitude.safeParse(value.longitude).success
  )
    return;
  return sameCoordinates(parsed.data, value as { latitude: number; longitude: number })
    ? parsed.data
    : undefined;
}
