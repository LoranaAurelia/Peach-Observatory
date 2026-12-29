import { uiLocale, english, sentenceGap } from '../config/locale';
import { networkContext, countryLabel } from './network-context';
import { classificationState } from '../network/classification';
import type { Observation, ObservationMap } from '../contracts';
import { publicAddress, isAddressLiteral, isPrivateOrLoopback } from '../network/address';
import { NetworkIntelligenceSchema, type NetworkIntelligence } from '../network/intelligence';
import { NetworkRoutesSchema, type NetworkRoute } from '../network/route-evidence';
import { networkProviders } from '../network/providers';
import { hasUsableValue, networkGeography, isReadableValue } from './observations';
import copyZh from '../../content/locales/zh-CN/scenes/network-analysis.json';
import copyEn from '../../content/locales/en/scenes/network-analysis.json';
const copy = english ? copyEn : copyZh;
const obj = (x: unknown): Record<string, unknown> =>
  x && typeof x === 'object' && !Array.isArray(x) ? (x as Record<string, unknown>) : {};
const time = (value: unknown) =>
  typeof value === 'string' && Number.isFinite(Date.parse(value)) ? Date.parse(value) : undefined;
const nearby = (a: unknown, b: unknown, max = 30_000) =>
  time(a) !== undefined && time(b) !== undefined && Math.abs(time(a)! - time(b)!) <= max;
const active = (o: Observation | undefined, key: string) =>
  hasUsableValue(o, key) && time(o?.observedAt) !== undefined;
const fill = (text: string, values: Record<string, unknown>) =>
  text.replace(/\{(\w+)\}/g, (_, key) => String(values[key] ?? ''));
const countryName = (country?: string) => {
  if (!country) return '';
  try {
    return new Intl.DisplayNames([uiLocale], { type: 'region' }).of(country) || country;
  } catch {
    return country;
  }
};
function offset(zone: string, at: string) {
  try {
    return new Intl.DateTimeFormat('en', { timeZone: zone, timeZoneName: 'longOffset' })
      .formatToParts(new Date(at))
      .find((p) => p.type === 'timeZoneName')?.value;
  } catch {
    return undefined;
  }
}
export interface NetworkSignals {
  privateIngress: boolean;
  localGeo: { country?: string; timezone?: string };
  ipquery?: NetworkIntelligence;
  providerAttempt?: NetworkIntelligence['status'];
  providerRejected?: boolean;
  geo: { country?: string; timezone?: string; source?: 'local MMDB' | 'IPQuery' };
  geoConflict: boolean;
  timezoneMismatch: boolean;
  localeMismatch: boolean;
  routes: {
    attempted: number;
    successful: number;
    failed: number;
    ipv4: boolean;
    ipv6: boolean;
    differs: boolean;
    comparable: number;
  };
  routeRows: NetworkRoute[];
  regionNames: string[];
  domesticRouteSplit: boolean;
  httpRouteComparable: boolean;
  dualStack: boolean;
  rtcMismatch: boolean;
  rtcFork: boolean;
}
/** Normalize only evidence from a real successful result for the same public
 * address and a nearby sampling time. Provider labels are never converted to
 * physical residence, and endpoint region names never become IP geolocation.
 */
export function networkSignals(o: ObservationMap): NetworkSignals {
  const net = active(o.network, 'network') ? obj(o.network.value) : {};
  const http = publicAddress(net.ip),
    privateIngress = isPrivateOrLoopback(net.ip);
  const localRecord = obj(net.geo);
  // Older records may omit metadata, but an explicit source or timestamp must
  // agree with this local lookup. Do not let a stale/foreign label manufacture
  // a geography conflict when the distance comparison has already rejected it.
  const localGeo =
    !http ||
    (localRecord.source !== undefined && localRecord.source !== 'local MMDB') ||
    (localRecord.queriedAt !== undefined && !nearby(localRecord.queriedAt, o.network?.observedAt))
      ? {}
      : networkGeography(net);
  let ipquery: NetworkIntelligence | undefined,
    providerAttempt: NetworkSignals['providerAttempt'],
    providerRejected = false;
  const candidates = Array.isArray(net.intelligence) ? net.intelligence : [];
  const ipqueryRows = candidates.filter((candidate) => obj(candidate).provider === 'ipquery');
  if (ipqueryRows.length > 1) {
    providerRejected = true;
    providerAttempt = 'error';
  }
  if (ipqueryRows.length === 1)
    for (const candidate of ipqueryRows) {
      const parsed = NetworkIntelligenceSchema.safeParse(candidate);
      if (!parsed.success) continue;
      const row = parsed.data;
      providerAttempt = row.status;
      const providerIp = publicAddress(row.ip);
      if (
        row.status === 'ok' &&
        http &&
        providerIp?.address === http.address &&
        providerIp.family === row.family &&
        nearby(row.queriedAt, o.network?.observedAt)
      )
        ipquery = row;
      else if (row.status === 'ok') providerRejected = true;
    }
  const localOffset =
    localGeo.timezone && o.network ? offset(localGeo.timezone, o.network.observedAt) : undefined;
  const remoteOffset =
    ipquery?.timezone && o.network ? offset(ipquery.timezone, o.network.observedAt) : undefined;
  const geoConflict =
    !!ipquery &&
    ((!!localGeo.country && !!ipquery.country && localGeo.country !== ipquery.country) ||
      (!!localOffset && !!remoteOffset && localOffset !== remoteOffset));
  const geo: NetworkSignals['geo'] = geoConflict
    ? {}
    : Object.keys(localGeo).length
      ? { ...localGeo, source: 'local MMDB' }
      : ipquery && (ipquery.country || ipquery.timezone)
        ? {
            ...(ipquery.country ? { country: ipquery.country } : {}),
            ...(ipquery.timezone ? { timezone: ipquery.timezone } : {}),
            source: 'IPQuery',
          }
        : {};
  const zone = active(o.timezone, 'timezone') ? (o.timezone.value as string) : undefined;
  const browserOffset = zone && o.network ? offset(zone, o.network.observedAt) : undefined;
  const exitOffset =
    geo.timezone && o.network ? offset(geo.timezone, o.network.observedAt) : undefined;
  const timezoneMismatch = !!(
    browserOffset &&
    exitOffset &&
    browserOffset !== exitOffset &&
    nearby(o.timezone?.observedAt, o.network?.observedAt, 30 * 60 * 1000)
  );
  const languages = active(o.languages, 'languages') ? (o.languages.value as string[]) : undefined;
  const localeMismatch =
    timezoneMismatch &&
    !!geo.country &&
    !!languages &&
    /^zh(?:-|$)/i.test(languages[0]) &&
    browserOffset === 'GMT+08:00' &&
    o.languages.snapshotId === o.timezone.snapshotId &&
    nearby(o.languages.observedAt, o.timezone.observedAt, 5000);
  const routeValue = active(o.networkRoutes, 'networkRoutes')
    ? NetworkRoutesSchema.safeParse(o.networkRoutes.value)
    : undefined;
  const routeRows = routeValue?.success ? routeValue.data.results : [];
  const successes = routeRows.filter(
    (r) => r.status === 'ok' && nearby(r.observedAt, o.networkRoutes?.observedAt),
  );
  const echo4 = successes.some((r) => r.providerId === 'echo-v4' && r.family === 4),
    echo6 = successes.some((r) => r.providerId === 'echo-v6' && r.family === 6);
  let differs = false,
    comparable = 0,
    httpRouteComparable = false;
  for (let a = 0; a < successes.length; a++) {
    const current = successes[a],
      address = publicAddress(current.address)!;
    if (
      http &&
      http.family === address.family &&
      nearby(current.observedAt, o.network?.observedAt)
    ) {
      comparable++;
      httpRouteComparable = true;
      if (http.address !== address.address) differs = true;
    }
    for (let b = a + 1; b < successes.length; b++) {
      const other = successes[b],
        second = publicAddress(other.address)!;
      if (address.family === second.family && nearby(current.observedAt, other.observedAt)) {
        comparable++;
        if (address.address !== second.address) differs = true;
      }
    }
  }
  const domesticRouteSplit = successes
    .filter((row) => String(row.providerId) === 'route-cn')
    .some((domestic) =>
      successes.some(
        (overseas) =>
          ['route-de', 'route-us', 'route-sg'].includes(overseas.providerId) &&
          domestic.family === overseas.family &&
          nearby(domestic.observedAt, overseas.observedAt) &&
          publicAddress(domestic.address)!.address !== publicAddress(overseas.address)!.address,
      ),
    );
  let rtcMismatch = false,
    rtcFork = false;
  if (http && active(o.webrtc, 'webrtc') && nearby(o.network?.observedAt, o.webrtc?.observedAt)) {
    const rtc = obj(o.webrtc.value);
    const addresses = (Array.isArray(rtc.publicCandidates) ? rtc.publicCandidates : []).flatMap(
      (c) => {
        const candidate = obj(c),
          ip = candidate.type === 'srflx' ? publicAddress(candidate.address) : undefined;
        return ip && ip.family === http.family ? [ip.address] : [];
      },
    );
    if (addresses.some((a) => a !== http.address)) {
      rtcFork = addresses.includes(http.address);
      rtcMismatch = !rtcFork;
    }
  }
  return {
    privateIngress,
    localGeo,
    ipquery,
    providerAttempt,
    providerRejected,
    geo,
    geoConflict,
    timezoneMismatch,
    localeMismatch,
    domesticRouteSplit,
    httpRouteComparable,
    dualStack:
      echo4 &&
      echo6 &&
      nearby(
        successes.find((r) => r.providerId === 'echo-v4')?.observedAt,
        successes.find((r) => r.providerId === 'echo-v6')?.observedAt,
      ),
    routes: {
      attempted: routeRows.length,
      successful: successes.length,
      failed: routeRows.filter((r) => r.status !== 'ok').length,
      ipv4: echo4,
      ipv6: echo6,
      differs,
      comparable,
    },
    routeRows,
    regionNames: successes
      .map((r) => networkProviders[r.providerId])
      .flatMap((p) => ('regionLabel' in p ? [p.regionLabel] : [])),
    rtcMismatch,
    rtcFork,
  };
}

/** Explain the metadata already returned with regional IP echoes. No second
 * lookup, endpoint-location substitution or home/business classification. */
export function regionalMetadataAnalysis(o: ObservationMap, signals = networkSignals(o)): string[] {
  const groups = new Map<string, { endpoints: string[]; fields: string[]; addresses: string[] }>();
  const readableLabel = (value: unknown) =>
    isReadableValue(value) ? (value.length > 96 ? value.slice(0, 96) + '…' : value) : undefined;
  for (const row of signals.routeRows) {
    if (
      row.status !== 'ok' ||
      !row.metadata ||
      row.metadata.source !== 'ipapi.is' ||
      !['route-de', 'route-us', 'route-sg'].includes(row.providerId) ||
      !nearby(row.observedAt, o.networkRoutes?.observedAt)
    )
      continue;
    const p = networkProviders[row.providerId];
    if (!('regionLabel' in p)) continue;
    const m = row.metadata;
    const organization = readableLabel(m.organization),
      company = readableLabel(m.company),
      country = readableLabel(m.countryName);
    const fields = [
      m.asn ? fill(copy.regionalAsn, { asn: m.asn }) : '',
      organization ? fill(copy.regionalOrganization, { organization }) : '',
      company && company !== organization ? fill(copy.regionalCompany, { company }) : '',
      country ? fill(copy.regionalCountry, { country: countryLabel(country) }) : '',
      m.timezone ? fill(copy.regionalTimezone, { timezone: m.timezone }) : '',
    ].filter(Boolean);
    if (!fields.length) continue;
    const key = JSON.stringify(fields),
      group = groups.get(key) ?? { endpoints: [], fields, addresses: [] };
    group.endpoints.push(english ? p.regionLabel : `${p.regionLabel}观测点`);
    group.addresses.push(publicAddress(row.address)!.address);
    groups.set(key, group);
  }
  if (!groups.size) return [];
  const rows = [...groups.values()];
  const records = rows.map((group) =>
    fill(copy.regionalRecord, {
      endpoints: group.endpoints.join(english ? ', ' : '、'),
      fields: group.fields.join(english ? ', ' : '，'),
    }),
  );
  const observations = rows.reduce((count, group) => count + group.endpoints.length, 0);
  const summary = fill(
    groups.size > 1
      ? copy.regionalDifferent
      : observations > 1
        ? copy.regionalAgreed
        : copy.regionalOne,
    { records: records.join(english ? ' · ' : '；') },
  );
  const sameAddress = new Set(rows.flatMap((group) => group.addresses)).size === 1;
  const interpretation =
    groups.size > 1 && sameAddress
      ? copy.regionalSameIpConflict
      : groups.size > 1 && signals.routes.differs
        ? copy.regionalRouteSupport
        : '';
  // Different networks get separate paragraphs so mobile readers can compare
  // them without one long list pushing the conclusion out of view.
  return [
    ...(groups.size > 1
      ? [copy.regionalDifferentLead, ...records.map((entry) => entry + (english ? '.' : '。'))]
      : [summary]),
    ...(interpretation ? [interpretation] : []),
  ];
}

export function networkProfileAnalysis(
  o: ObservationMap,
  options: { includeRouteInventory?: boolean; suppressLocaleInference?: boolean } = {},
): string[] {
  const s = networkSignals(o),
    lines: string[] = [];
  const route = s.domesticRouteSplit
    ? copy.domesticRouteSplit
    : s.rtcMismatch
      ? copy.rtcMismatch
      : s.rtcFork
        ? copy.rtcFork
        : s.routes.differs
          ? copy.routesDiffer
          : undefined;
  const context = networkContext(o, s);
  lines.push(...(options.suppressLocaleInference ? context.observationLines : context.lines));
  if (route) lines.push(route);
  if (s.domesticRouteSplit && (s.rtcMismatch || s.rtcFork))
    lines.push(s.rtcMismatch ? copy.rtcMismatchSupport : copy.rtcForkSupport);
  if (s.routes.attempted && options.includeRouteInventory !== false) {
    const regions = s.regionNames.length
      ? fill(s.regionNames.length === 1 ? copy.regionSingle : copy.regions, {
          regions: english
            ? new Intl.ListFormat('en').format(s.regionNames)
            : s.regionNames.join('、'),
        })
      : '';
    const countLine = !s.routes.successful
      ? s.routes.attempted === 1
        ? copy.routeZeroSingle
        : copy.routeNone
      : s.routes.successful < s.routes.attempted
        ? copy.routeCount
        : s.routes.successful === 1
          ? copy.routeSingle
          : copy.routeAll;
    const detail = context.tagged
      ? ''
      : fill(countLine, {
          success: s.routes.successful,
          total: s.routes.attempted,
          regions,
        });
    const family = s.dualStack
      ? copy.dualStack
      : s.routeRows.some((r) => r.providerId === 'echo-v6' && r.status !== 'ok')
        ? copy.ipv6Failed
        : '';
    const routeDetail = [
      detail.trimEnd(),
      family,
      !context.tagged && s.routes.comparable > 0 && !s.routes.differs ? copy.routesAgree : '',
    ]
      .filter(Boolean)
      .join(sentenceGap);
    if (routeDetail) lines.push(routeDetail);
  }
  if (
    options.includeRouteInventory !== false &&
    (!context.tagged ||
      s.routeRows.some(
        (row) => row.metadata?.asn || row.metadata?.company || row.metadata?.organization,
      ))
  )
    lines.push(...regionalMetadataAnalysis(o, s));
  if (s.privateIngress) lines.push(copy.privateIngress);
  else if (s.geoConflict)
    lines.push(
      fill(copy.geoConflict, {
        localCountry: countryName(s.localGeo.country) || copy.noCountry,
        localZone: s.localGeo.timezone || copy.noTimezone,
        providerCountry: countryName(s.ipquery?.country) || copy.noCountry,
        providerZone: s.ipquery?.timezone || copy.noTimezone,
      }),
    );
  else if (s.geo.country || s.geo.timezone) {
    const attribution = fill(
      s.geo.country ? (s.geo.timezone ? copy.geo : copy.geoCountry) : copy.geoTimezone,
      {
        source: s.geo.source === 'local MMDB' ? copy.localSource : s.geo.source,
        country: s.geo.country ? countryName(s.geo.country) : copy.noCountry,
        zone: s.geo.timezone || copy.noTimezone,
      },
    );
    const allowLocaleInference =
      !route && !context.summary && options.suppressLocaleInference !== true;
    const inference =
      allowLocaleInference && s.localeMismatch
        ? fill(copy.localeRoute, { timezone: o.timezone.value })
        : allowLocaleInference && s.timezoneMismatch
          ? fill(copy.timezoneRoute, { timezone: o.timezone.value })
          : s.geo.country
            ? copy.geoBoundary
            : copy.geoTimezoneBoundary;
    lines.push(
      allowLocaleInference && (s.localeMismatch || s.timezoneMismatch)
        ? [inference, attribution].filter(Boolean).join(sentenceGap)
        : [attribution, inference].filter(Boolean).join(sentenceGap),
    );
  } else if (active(o.network, 'network'))
    lines.push(isAddressLiteral(obj(o.network.value).ip) ? copy.noGeo : copy.networkUnknown);
  if (s.ipquery) {
    const p = s.ipquery;
    const classificationStatus = classificationState(p);
    const flags = [
      p.isVpn === true ? copy.vpn : '',
      p.isProxy === true ? copy.proxy : '',
      p.isTor === true ? copy.tor : '',
    ].filter(Boolean);
    let classification = flags.length
      ? fill(copy.proxyLabels, { labels: flags.join(english ? ', ' : '、') })
      : p.isDatacenter === true
        ? copy.hosting
        : p.isMobile === true
          ? copy.mobile
          : classificationStatus.state === 'all_negative'
            ? copy.flagsNegative
            : classificationStatus.state === 'partial'
              ? fill(copy.flagsPartial, {
                  negative: classificationStatus.negative
                    .map(([key]) => copy.classificationLabels[key])
                    .join(english ? ', ' : '、'),
                  missing: classificationStatus.missing
                    .map(([key]) => copy.classificationLabels[key])
                    .join(english ? ', ' : '、'),
                })
              : copy.flagsMissing;
    if (flags.length && p.isDatacenter === true) classification += sentenceGap + copy.proxyHosting;
    if (p.isMobile === true && (flags.length || p.isDatacenter === true))
      classification += sentenceGap + (flags.length ? copy.proxyMobile : copy.hostingMobile);
    const operator = [
      p.asn ? `AS${p.asn}` : '',
      isReadableValue(p.organization) ? p.organization : '',
      isReadableValue(p.isp) && p.isp !== p.organization ? p.isp : '',
    ]
      .filter(Boolean)
      .join(' / ');
    lines.push(classification);
    const attribution = operator
      ? [fill(copy.operator, { operator }), copy.providerCaveat].filter(Boolean).join(sentenceGap)
      : '';
    const score = typeof p.riskScore === 'number' ? fill(copy.score, { score: p.riskScore }) : '';
    if (attribution && score && attribution.length + score.length > 200)
      lines.push(attribution, score);
    else if (attribution || score)
      lines.push([attribution, score].filter(Boolean).join(sentenceGap));
  } else if (s.providerAttempt)
    lines.push(
      s.providerRejected
        ? copy.providerRejected
        : fill(copy.providerFailed, { status: copy.status[s.providerAttempt] }),
    );
  return lines;
}
/** The closing uses the strongest route clue once; per-provider detail and
 * caveats remain in the network chapter instead of being replayed wholesale. */
export function networkSummary(o: ObservationMap, suppressLocaleInference = false): string {
  const s = networkSignals(o),
    c = copy.summary;
  if (s.privateIngress) return copy.privateIngress;
  const route = s.domesticRouteSplit
    ? c.domestic
    : s.rtcMismatch
      ? c.rtc
      : s.rtcFork
        ? c.fork
        : s.routes.differs
          ? c.routes
          : '';
  const context = suppressLocaleInference ? undefined : networkContext(o, s);
  // Don't lead a short report with the same guess twice. Keep the
  // distinct return-route hypothesis, the country and its attribution.
  const parts = [route && context?.kind !== 'returnChina' ? '' : (context?.summary ?? ''), route];
  if (s.geoConflict)
    parts.push(
      fill(copy.geoConflict, {
        localCountry: countryName(s.localGeo.country) || copy.noCountry,
        localZone: s.localGeo.timezone || copy.noTimezone,
        providerCountry: countryName(s.ipquery?.country) || copy.noCountry,
        providerZone: s.ipquery?.timezone || copy.noTimezone,
      }),
    );
  else {
    if (!route && !context?.summary && !suppressLocaleInference)
      parts.push(s.localeMismatch ? c.weak : s.timezoneMismatch ? c.timezone : '');
    if (s.geo.country)
      parts.push(
        fill(c.country, {
          country: countryName(s.geo.country),
          source: s.geo.source === 'local MMDB' ? copy.localSource : s.geo.source,
        }),
      );
    else if (s.geo.timezone) parts.push(fill(c.zone, { zone: s.geo.timezone }));
    else if (active(o.network, 'network'))
      parts.push(isAddressLiteral(obj(o.network.value).ip) ? copy.noGeo : copy.networkUnknown);
  }
  if (s.ipquery) {
    const p = s.ipquery;
    const operator = [p.asn ? `AS${p.asn}` : '', p.isp || p.organization || '']
      .filter(Boolean)
      .join(' / ');
    if (operator) parts.push(fill(c.operator, { operator }));
    const labels = [
      p.isVpn ? copy.vpn : '',
      p.isProxy ? copy.proxy : '',
      p.isTor ? copy.tor : '',
    ].filter(Boolean);
    if (labels.length) parts.push(fill(c.proxy, { labels: labels.join(english ? ', ' : '、') }));
  }
  return parts.filter(Boolean).join(sentenceGap);
}

export function networkAnalysis(o: ObservationMap): string[] {
  const lines = networkProfileAnalysis(o);
  if (!lines.length) lines.push(copy.networkUnknown);
  const entries = obj(o.network?.value).intelligence;
  const external = Array.isArray(entries) && entries.length > 0;
  const skippedNonPublic =
    Array.isArray(entries) &&
    entries.some((entry) => obj(entry).reasonCode === 'non_public_address');
  const signals = networkSignals(o);
  const boundaries = [
    external && active(o.network, 'network')
      ? skippedNonPublic
        ? copy.providerNoPublicBoundary
        : copy.ipqueryBoundary
      : signals.localGeo.country || signals.localGeo.timezone
        ? copy.localBoundary
        : '',
    signals.routes.attempted ? copy.routesBoundary : '',
    active(o.webrtc, 'webrtc') ? copy.rtcBoundary : '',
  ].filter(Boolean);
  // Preserve a final program-owned boundary for AI composition without claiming
  // a database or STUN request ran merely because a failed record exists.
  lines.push(boundaries.length ? boundaries.join(sentenceGap) : copy.unavailableBoundary);
  return lines;
}
