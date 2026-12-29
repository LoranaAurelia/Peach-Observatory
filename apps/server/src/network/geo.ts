import { Reader, type CityResponse, type AsnResponse } from 'maxmind';
import { readFileSync } from 'node:fs';
import { cleanText } from '../../../../packages/contracts';
import { normalizeNetworkCoordinates } from '../../../../packages/network/coordinates';

export function normalizeLocalGeoResult(
  r: CityResponse & AsnResponse,
  database: { type: string; buildEpoch: Date },
) {
  const radius = r.location?.accuracy_radius;
  return {
    status: 'ok',
    source: 'local MMDB',
    database,
    queriedAt: new Date().toISOString(),
    country: r.country?.iso_code,
    region: r.subdivisions?.[0]?.iso_code,
    city: cleanText(r.city?.names?.en, 80) || undefined,
    asn: r.autonomous_system_number,
    organization: cleanText(r.autonomous_system_organization, 120) || undefined,
    ...(normalizeNetworkCoordinates(r.location?.latitude, r.location?.longitude) ?? {}),
    // Preserve a valid database radius in kilometres, without inventing one
    // for IPQuery or treating an absent radius as zero uncertainty.
    accuracyRadiusKm:
      typeof radius === 'number' && Number.isFinite(radius) && radius > 0 && radius <= 20040
        ? radius
        : undefined,
    timezone: cleanText(r.location?.time_zone, 80) || undefined,
    meaning: 'coarse_network_location_not_device_location',
  };
}
export function localGeo(path: string) {
  if (!path) return () => ({ status: 'unavailable', reason: 'local_database_not_configured' });
  // No visitor IP leaves the process. Database provisioning is an operator action.
  const reader = new Reader<CityResponse | AsnResponse>(readFileSync(path));
  const database = {
    type: cleanText(reader.metadata.databaseType, 100),
    buildEpoch: reader.metadata.buildEpoch,
  };
  return (ip: string) => {
    try {
      const result = reader.get(ip);
      if (!result) return { status: 'unavailable', reason: 'no_database_record' };
      return normalizeLocalGeoResult(result as CityResponse & AsnResponse, database);
    } catch {
      return { status: 'unavailable', reason: 'lookup_failed' };
    }
  };
}
