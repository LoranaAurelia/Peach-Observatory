import { english } from '../config/locale';
import type { ObservationMap } from '../contracts';
import { makeConfidence, type ClaimConfidence } from '../rules/confidence';
import { publicAddress } from '../network/address';
import { normalizeNetworkCoordinates } from '../network/coordinates';
import { hasUsableValue } from './observations';
import { networkSignals } from './network-analysis';
import copyZh from '../../content/locales/zh-CN/scenes/location-comparison.json';
import copyEn from '../../content/locales/en/scenes/location-comparison.json';

export const LOCATION_COMPARISON_MAX_AGE_MS = 5 * 60 * 1000;
const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
const time = (value: unknown) =>
  typeof value === 'string' && Number.isFinite(Date.parse(value)) ? Date.parse(value) : undefined;
const positive = (value: unknown, max: number): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value > 0 && value <= max;
const fill = (template: string, values: Record<string, string | number>) =>
  template.replace(/\{(\w+)\}/g, (_, key) => String(values[key] ?? ''));
const rounded = (value: number) =>
  value < 1 ? String(Math.round(value * 100) / 100) : String(Math.round(value));

import { haversineKm } from './geo-distance';
import { locationOrigin } from './location-origin';
const copy = english ? copyEn : copyZh;
export { haversineKm } from './geo-distance';

interface NetworkPosition {
  latitude: number;
  longitude: number;
  source: string;
  radiusKm?: number;
  country?: string;
}
export interface LocationComparison {
  lines: string[];
  confidence: ClaimConfidence;
  distanceKm?: number;
  minSeparationKm?: number;
  sourceHint?: string;
}

/** GPS remains local. Source IPs, timestamps and provenance must match before
 * comparing; independent stages may have different snapshot IDs. */
export function locationComparison(observations: ObservationMap): LocationComparison | undefined {
  const positionObservation = observations.geolocation;
  if (!hasUsableValue(positionObservation, 'geolocation')) return undefined;
  const gps = record(positionObservation.value),
    networkObservation = observations.network;
  const unknown = (
    line: string,
    ids = [positionObservation.id],
    counterEvidence: string[] = [],
  ): LocationComparison => ({
    lines: [line],
    confidence: makeConfidence('unknown', ids, [], counterEvidence),
  });
  const origin = locationOrigin(observations);
  const originComparison = () =>
    origin && origin.kind !== 'coarse'
      ? {
          lines: origin.lines,
          sourceHint: origin.kind,
          confidence: makeConfidence('possible', origin.evidenceIds, [], []),
        }
      : undefined;
  if (!hasUsableValue(networkObservation, 'network'))
    return originComparison() ?? unknown(copy.noNetwork);
  const ids = [positionObservation.id, networkObservation.id];
  const gpsTime = time(positionObservation.observedAt),
    networkTime = time(networkObservation.observedAt);
  const reportedTime = gps.timestamp;
  if (
    gpsTime === undefined ||
    networkTime === undefined ||
    Math.abs(gpsTime - networkTime) > LOCATION_COMPARISON_MAX_AGE_MS ||
    (reportedTime !== undefined &&
      (typeof reportedTime !== 'number' ||
        !Number.isFinite(reportedTime) ||
        Math.abs(reportedTime - gpsTime) > 60_000))
  )
    return originComparison() ?? unknown(copy.stale, ids, [copy.counterEvidence.stale]);
  const net = record(networkObservation.value),
    http = publicAddress(net.ip);
  if (!http) return originComparison() ?? unknown(copy.noCoordinates, ids);
  const signals = networkSignals(observations);
  // Country/timezone disagreements are counterevidence even if only one source
  // supplies coordinates. Dropping the coordinate-less source would silently
  // cherry-pick the only computable distance into a strong location claim.
  if (signals.geoConflict)
    return (
      originComparison() ?? {
        lines: [copy.conflictingSources],
        confidence: makeConfidence(
          'conflict',
          ids,
          [copy.conditions.reported],
          [copy.counterEvidence.differentSources],
        ),
      }
    );
  const positions: NetworkPosition[] = [];
  const geo = record(net.geo),
    localCoordinates = normalizeNetworkCoordinates(geo.latitude, geo.longitude);
  const localTime = time(geo.queriedAt);
  if (
    geo.status === 'ok' &&
    geo.source === 'local MMDB' &&
    localCoordinates &&
    localTime !== undefined &&
    Math.abs(localTime - networkTime) <= 30_000
  ) {
    positions.push({
      ...localCoordinates,
      source: copy.sources.local,
      ...(positive(geo.accuracyRadiusKm, 20040) ? { radiusKm: geo.accuracyRadiusKm } : {}),
      ...(typeof geo.country === 'string' && /^[A-Z]{2}$/.test(geo.country)
        ? { country: geo.country }
        : {}),
    });
  }
  const item = signals.ipquery;
  if (item) {
    const sourceIp = publicAddress(item.ip),
      queriedAt = time(item.queriedAt);
    const coordinates = normalizeNetworkCoordinates(item.latitude, item.longitude);
    if (
      sourceIp?.address === http.address &&
      sourceIp.family === item.family &&
      coordinates &&
      queriedAt !== undefined &&
      Math.abs(queriedAt - networkTime) <= 30_000
    )
      positions.push({
        ...coordinates,
        source: copy.sources.ipquery,
        ...(item.country ? { country: item.country } : {}),
      });
  }
  if (!positions.length) return originComparison() ?? unknown(copy.noCoordinates, ids);
  for (let a = 0; a < positions.length; a++)
    for (let b = a + 1; b < positions.length; b++) {
      const first = positions[a],
        second = positions[b];
      const distance = haversineKm(
        first.latitude,
        first.longitude,
        second.latitude,
        second.longitude,
      )!;
      const conflictingCountries =
        !!first.country && !!second.country && first.country !== second.country;
      const allowance =
        (first.radiusKm ?? 0) +
        (second.radiusKm ?? 0) +
        (first.radiusKm === undefined || second.radiusKm === undefined ? 1000 : 0);
      if (conflictingCountries || distance > Math.max(250, allowance))
        return (
          originComparison() ?? {
            lines: [copy.conflictingSources],
            confidence: makeConfidence(
              'conflict',
              ids,
              [copy.conditions.reported],
              [copy.counterEvidence.differentSources],
            ),
          }
        );
    }
  const source = positions.find((item) => item.radiusKm !== undefined) ?? positions[0];
  const distanceKm = haversineKm(
    gps.latitude as number,
    gps.longitude as number,
    source.latitude,
    source.longitude,
  )!;
  const inferredOrigin = originComparison();
  if (inferredOrigin)
    return {
      ...inferredOrigin,
      distanceKm,
      lines: [
        ...inferredOrigin.lines,
        fill(copy.distance, { source: source.source, distance: rounded(distanceKm) }),
      ],
    };
  const gpsRadiusKm = positive(gps.accuracy, 40_000_000) ? gps.accuracy / 1000 : undefined;
  const bothRadii = gpsRadiusKm !== undefined && source.radiusKm !== undefined;
  const minSeparationKm = bothRadii
    ? Math.max(0, distanceKm - gpsRadiusKm - source.radiusKm!)
    : undefined;
  const conditions = [
    copy.conditions.reported,
    copy.conditions.fresh,
    copy.conditions.noSpoof,
    copy.conditions.database,
  ];
  const lines = [fill(copy.distance, { source: source.source, distance: rounded(distanceKm) })];
  if (bothRadii) {
    conditions.push(copy.conditions.estimatedRadii);
    if (minSeparationKm! > 0)
      lines.push(fill(copy.boundedDistance, { distance: rounded(minSeparationKm!) }));
  } else {
    if (gpsRadiusKm === undefined) {
      conditions.push(copy.conditions.unknownGps);
      lines.push(copy.missingGpsAccuracy);
    }
    if (source.radiusKm === undefined) {
      conditions.push(copy.conditions.unknownIp);
      lines.push(copy.missingIpAccuracy);
    }
  }
  // When both estimates include radii, the remaining separation already
  // accounts for a coarse device fix. A 150 km radius cannot explain a gap
  // of several thousand kilometres. The tighter device-radius prerequisite
  // is still needed when the IP source provides no radius to subtract.
  const farConditional =
    minSeparationKm !== undefined
      ? minSeparationKm >= 500
      : gpsRadiusKm !== undefined && gpsRadiusKm <= 50 && distanceKm - gpsRadiusKm >= 1000;
  const overlap = (gpsRadiusKm !== undefined && gpsRadiusKm >= distanceKm) || minSeparationKm === 0;
  let level: ClaimConfidence['level'];
  const counterEvidence: string[] = [];
  if (farConditional) {
    level = 'conditional';
    lines.push(copy.farConditional);
  } else if (overlap) {
    level = 'unknown';
    counterEvidence.push(copy.counterEvidence.overlap);
    lines.push(copy.overlapping);
  } else if (distanceKm >= 100) {
    level = 'possible';
    lines.push(
      !bothRadii
        ? copy.farPossible
        : gpsRadiusKm! > 50
          ? copy.farPossibleCoarse
          : copy.farPossibleSmallGap,
    );
  } else {
    level = 'unknown';
    counterEvidence.push(copy.counterEvidence.near);
    lines.push(copy.near);
  }
  const routeTime = time(observations.networkRoutes?.observedAt);
  const rtcSupports = signals.rtcMismatch || signals.rtcFork;
  const browserRoutesSupport =
    signals.routes.differs &&
    routeTime !== undefined &&
    Math.abs(routeTime - networkTime) <= 30_000;
  const routeSupports = rtcSupports || browserRoutesSupport;
  if (farConditional && rtcSupports) ids.push(observations.webrtc.id);
  if (farConditional && browserRoutesSupport) ids.push(observations.networkRoutes.id);
  if (farConditional && routeSupports) lines.push(copy.proxySupported);
  else if (level === 'conditional' || level === 'possible') lines.push(copy.proxyBoundary);
  return {
    lines,
    confidence: makeConfidence(level, ids, conditions, counterEvidence),
    distanceKm,
    ...(minSeparationKm !== undefined ? { minSeparationKm } : {}),
  };
}
