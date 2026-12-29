import { uiLocale, english } from '../config/locale';
import type { ObservationMap } from '../contracts';
import type { NetworkSignals } from './network-analysis';
import { publicAddress } from '../network/address';
import { hasUsableValue } from './observations';
import { languageLabel } from './language-label';
import { timezoneLabel } from './timezone-label';
import copyZh from '../../content/locales/zh-CN/scenes/network-context.json';
import copyEn from '../../content/locales/en/scenes/network-context.json';
const copy = english ? copyEn : copyZh;
const fill = (s: string, values: Record<string, string | number>) =>
  s.replace(/\{(\w+)\}/g, (_, key) => String(values[key] ?? ''));
const sameTime = (a?: string, b?: string, limit = 30000) =>
  !!a &&
  !!b &&
  Number.isFinite(Date.parse(a)) &&
  Number.isFinite(Date.parse(b)) &&
  Math.abs(Date.parse(a) - Date.parse(b)) <= limit;
const regionNames = new Intl.DisplayNames([uiLocale], { type: 'region' });
const countries = new Map<string, string>();
for (const locale of ['en', 'zh-CN']) {
  const names = new Intl.DisplayNames([locale], { type: 'region' });
  for (let a = 65; a <= 90; a++)
    for (let b = 65; b <= 90; b++) {
      const code = String.fromCharCode(a, b),
        name = names.of(code);
      if (name && name !== code) {
        countries.set(name.toLowerCase(), code);
        countries.set(code.toLowerCase(), code);
      }
    }
}
countries.set('中国大陆', 'CN');
countries.set('mainland china', 'CN');
countries.set("people's republic of china", 'CN');
export function countryCode(value: string) {
  return countries.get(value.trim().toLowerCase());
}
export function countryLabel(value: string) {
  const code = countries.get(value.trim().toLowerCase());
  return code ? (regionNames.of(code) ?? value) : value;
}
function zoneCountry(zone: string): string | undefined {
  if (zone.startsWith('Australia/')) return 'AU';
  return (copy.zoneCountries as Record<string, string>)[zone];
}

/** Local-only joins. Countries describe observed exits, never the locations of
 * test servers. Repeated requests are not treated as independent databases. */
export function networkContext(o: ObservationMap, s: NetworkSignals) {
  const known = new Map<string, { countries: Set<string>; requests: number; zones: Set<string> }>();
  let successful = 0;
  for (const row of s.routeRows) {
    if (row.status !== 'ok' || !sameTime(row.observedAt, o.networkRoutes?.observedAt)) continue;
    successful++;
    if (row.metadata?.source !== 'ipapi.is') continue;
    const ip = publicAddress(row.address);
    const country =
      row.metadata.countryName && countries.get(row.metadata.countryName.trim().toLowerCase());
    if (!ip || !country) continue;
    const group = known.get(ip.address) ?? {
      countries: new Set<string>(),
      requests: 0,
      zones: new Set<string>(),
    };
    group.countries.add(country);
    group.requests++;
    if (row.metadata.timezone) group.zones.add(row.metadata.timezone);
    known.set(ip.address, group);
  }
  // Cross-source disagreement about the same IP is a database conflict, not
  // evidence that the visitor took two routes. Never vote it into a majority.
  const rawNetwork = o.network?.value as { ip?: string } | undefined;
  const mainAddress = hasUsableValue(o.network, 'network')
    ? publicAddress(rawNetwork?.ip)
    : undefined;
  if (mainAddress && sameTime(o.network?.observedAt, o.networkRoutes?.observedAt)) {
    const mainGroup = known.get(mainAddress.address);
    if (mainGroup && s.geoConflict) mainGroup.countries.add('__conflict');
    else if (mainGroup && s.geo.country) mainGroup.countries.add(s.geo.country);
  }
  const counts = new Map<string, number>();
  let tagged = 0,
    exits = 0,
    conflicts = 0;
  for (const group of known.values()) {
    if (group.countries.size !== 1) {
      conflicts++;
      continue;
    }
    const country = [...group.countries][0];
    counts.set(country, (counts.get(country) ?? 0) + group.requests);
    tagged += group.requests;
    exits++;
  }
  const lines: string[] = [];
  const distribution = [...counts].sort((a, b) => b[1] - a[1]);
  let dominant =
    distribution[0] && distribution[0][1] > tagged / 2 ? distribution[0][0] : undefined;
  let sampledAt = o.networkRoutes?.observedAt;
  const fromRoutes = tagged > 0;
  if (tagged) {
    lines.push(
      fill(copy.distribution, {
        successful,
        tagged,
        groups: distribution
          .map(([c, n]) => fill(copy.group, { country: regionNames.of(c) ?? c, count: n }))
          .join(english ? ', ' : '，'),
      }),
    );
    if (exits === 1 && tagged > 1) lines.push(copy.sameExit);
  } else if (!conflicts && !s.geoConflict && s.geo.country) {
    dominant = s.geo.country;
    sampledAt = o.network?.observedAt;
  }
  if (conflicts) lines.push(copy.conflict);
  const zone =
    hasUsableValue(o.timezone, 'timezone') &&
    typeof o.timezone.value === 'string' &&
    sameTime(o.timezone.observedAt, sampledAt, 1800000)
      ? o.timezone.value
      : undefined;
  const languages =
    zone &&
    hasUsableValue(o.languages, 'languages') &&
    o.languages.snapshotId === o.timezone.snapshotId &&
    sameTime(o.languages.observedAt, o.timezone.observedAt, 5000) &&
    Array.isArray(o.languages.value)
      ? (o.languages.value as string[])
      : [];
  const zh = /^zh(?:-|$)/i.test(languages[0] ?? '');
  const deviceCountry = zone ? zoneCountry(zone) : undefined;
  const values = {
    routeSubject: fromRoutes ? copy.routesSubject : copy.routeSubject,
    coverage: tagged > 1 ? (distribution[0]?.[1] === tagged ? copy.all : copy.most) : '',
    language: languageLabel(languages[0] ?? 'und'),
    zone: zone ? timezoneLabel(zone, o.timezone.observedAt) : '',
    country: dominant ? (regionNames.of(dominant) ?? dominant) : '',
  };
  let hypothesis = false,
    kind = 'distribution';
  const interpretations: string[] = [];
  if (zone && dominant && deviceCountry && deviceCountry !== dominant) {
    hypothesis = true;
    kind =
      zh && dominant === 'CN'
        ? 'returnChina'
        : zh && deviceCountry === 'CN'
          ? 'outboundChina'
          : 'differentRegion';
    const hasRouteEvidence = s.domesticRouteSplit || s.rtcMismatch || s.rtcFork || s.routes.differs;
    const line =
      kind === 'returnChina'
        ? copy.returnChina
        : kind === 'outboundChina'
          ? hasRouteEvidence
            ? copy.outboundWithRoute
            : copy.outboundChina
          : hasRouteEvidence
            ? copy.differentWithRoute
            : copy.differentRegion;
    interpretations.push(fill(line, values));
  } else if (zone && deviceCountry && distribution.length > 1) {
    hypothesis = s.routes.differs;
    kind = 'mixed';
    interpretations.push(fill(s.routes.differs ? copy.mixed : copy.mixedLabels, values));
  } else if (zone && zh && dominant === deviceCountry && deviceCountry !== 'CN') {
    kind = 'chineseOverseasSettings';
    interpretations.push(fill(copy.chineseOverseasSettings, values));
  } else if (zone && languages.length && dominant) {
    kind = 'joined';
    interpretations.push(fill(copy.joined, values));
  }
  // The network scene describes the concrete route difference immediately afterwards.
  if (
    hypothesis &&
    fromRoutes &&
    s.geo.country &&
    s.geo.country !== dominant &&
    !s.geoConflict &&
    sameTime(o.network?.observedAt, sampledAt)
  )
    interpretations.push(
      fill(copy.mainDifferent, { country: regionNames.of(s.geo.country) ?? s.geo.country }),
    );
  return {
    lines: [...interpretations, ...lines],
    observationLines: lines,
    summary: interpretations[0] ?? '',
    hypothesis,
    kind,
    tagged,
    successful,
    exits,
    conflicts,
    distribution,
  };
}
