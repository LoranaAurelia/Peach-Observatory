import { english } from '../config/locale';
import type { ObservationMap } from '../contracts';
import { publicAddress } from '../network/address';
import { boundGeolocationPlace } from '../network/geolocation-place';
import { normalizeNetworkCoordinates } from '../network/coordinates';
import { hasUsableValue } from './observations';
import { networkSignals } from './network-analysis';
import { countryCode, countryLabel } from './network-context';
import { haversineKm } from './geo-distance';
import copyZh from '../../content/locales/zh-CN/scenes/location-origin.json';
import copyEn from '../../content/locales/en/scenes/location-origin.json';
const copy = english ? copyEn : copyZh;

const fresh = (a: string | undefined, b: string | undefined, limit = 300_000) =>
  !!a &&
  !!b &&
  Number.isFinite(Date.parse(a)) &&
  Number.isFinite(Date.parse(b)) &&
  Math.abs(Date.parse(a) - Date.parse(b)) <= limit;
const fill = (s: string, values: Record<string, string>) =>
  s.replace(/\{(\w+)\}/g, (_, key) => values[key] ?? '');
type Exit = {
  ip: string;
  country?: string;
  city?: string;
  latitude?: number;
  longitude?: number;
  source: string;
  evidenceId: string;
};

/** Local inference from existing observations only. The browser API does not
 * identify its positioning provider. Never query a new address or send GPS. */
export function locationOrigin(
  o: ObservationMap,
):
  | { kind: 'ip-coordinate' | 'ip-region' | 'coarse'; lines: string[]; evidenceIds: string[] }
  | undefined {
  if (!hasUsableValue(o.geolocation, 'geolocation')) return;
  const fix = o.geolocation.value as {
    latitude: number;
    longitude: number;
    accuracy?: number;
    timestamp?: number;
  };
  if (typeof fix.accuracy !== 'number' || !Number.isFinite(fix.accuracy) || fix.accuracy < 5000)
    return;
  const base = { kind: 'coarse' as const, lines: [copy.coarse], evidenceIds: [o.geolocation.id] };
  if (
    !Number.isFinite(Date.parse(o.geolocation.observedAt)) ||
    (fix.timestamp !== undefined &&
      (!Number.isFinite(fix.timestamp) ||
        Math.abs(fix.timestamp - Date.parse(o.geolocation.observedAt)) > 60_000))
  )
    return base;
  // A continent-sized uncertainty circle matching an exit is not useful evidence.
  if (fix.accuracy > 50_000) return base;
  const place = boundGeolocationPlace(fix as unknown as Record<string, unknown>);
  const placeCountry = place?.country ? countryCode(place.country) : undefined;
  const signals = networkSignals(o);
  const exits: Exit[] = [];
  const net = hasUsableValue(o.network, 'network') ? (o.network.value as any) : undefined;
  const mainIp = publicAddress(net?.ip);
  if (mainIp && !signals.geoConflict && fresh(o.network?.observedAt, o.geolocation.observedAt)) {
    const geo = net?.geo;
    if (
      geo?.status === 'ok' &&
      geo.source === 'local MMDB' &&
      fresh(geo.queriedAt, o.network.observedAt, 30_000)
    )
      exits.push({
        ip: mainIp.address,
        country: geo.country,
        ...normalizeNetworkCoordinates(geo.latitude, geo.longitude),
        source: copy.sources.local,
        evidenceId: o.network.id,
      });
    const q = signals.ipquery;
    if (q)
      exits.push({
        ip: mainIp.address,
        country: q.country,
        city: q.city,
        ...normalizeNetworkCoordinates(q.latitude, q.longitude),
        source: copy.sources.ipquery,
        evidenceId: o.network.id,
      });
  }
  for (const row of signals.routeRows) {
    const ip = publicAddress(row.address);
    if (
      row.status !== 'ok' ||
      !ip ||
      row.metadata?.source !== 'ipapi.is' ||
      !fresh(row.observedAt, o.networkRoutes?.observedAt, 30_000) ||
      !fresh(row.observedAt, o.geolocation.observedAt) ||
      (signals.geoConflict && ip.address === mainIp?.address)
    )
      continue;
    exits.push({
      ip: ip.address,
      country: row.metadata.countryName ? countryCode(row.metadata.countryName) : undefined,
      city: row.metadata.city,
      source: copy.sources.route,
      evidenceId: o.networkRoutes.id,
    });
  }
  // Repeated observations of one IP do not strengthen the inference, and a
  // contradictory country for that IP disqualifies the group.
  const groups = new Map<string, Exit[]>();
  for (const exit of exits) groups.set(exit.ip, [...(groups.get(exit.ip) ?? []), exit]);
  const candidates = [...groups.values()]
    .filter((group) => new Set(group.flatMap((x) => (x.country ? [x.country] : []))).size <= 1)
    .filter(
      (group) =>
        !group.some((a) =>
          group.some((b) => {
            if (
              a.latitude === undefined ||
              a.longitude === undefined ||
              b.latitude === undefined ||
              b.longitude === undefined
            )
              return false;
            return (haversineKm(a.latitude, a.longitude, b.latitude, b.longitude) ?? 0) > 250;
          }),
        ),
    )
    .flat();
  const coordinate = candidates.find(
    (exit) =>
      exit.latitude !== undefined &&
      exit.longitude !== undefined &&
      haversineKm(fix.latitude, fix.longitude, exit.latitude, exit.longitude)! <=
        Math.min(fix.accuracy! / 1000, 25),
  );
  if (coordinate)
    return {
      kind: 'ip-coordinate',
      lines: [fill(copy.coordinate, { source: coordinate.source }), copy.explanation],
      evidenceIds: [...new Set([o.geolocation.id, coordinate.evidenceId])],
    };
  const matches = placeCountry ? candidates.filter((exit) => exit.country === placeCountry) : [];
  const cityMatch = matches.find(
    (exit) =>
      !!place?.city &&
      !!exit.city &&
      place.city.trim().toLowerCase() === exit.city.trim().toLowerCase(),
  );
  const match = cityMatch ?? matches[0];
  if (!match || !placeCountry) return base;
  const localised = ['SG', 'HK', 'MO'].includes(placeCountry) || !!cityMatch;
  return {
    kind: 'ip-region',
    lines: [
      fill(localised ? copy.region : copy.country, {
        country: countryLabel(placeCountry),
        source: match.source,
      }),
      copy.explanation,
    ],
    evidenceIds: [...new Set([o.geolocation.id, match.evidenceId])],
  };
}
