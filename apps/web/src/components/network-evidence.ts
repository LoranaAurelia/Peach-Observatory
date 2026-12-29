import { english } from '../../../../packages/config/locale';
import type { Observation } from '../../../../packages/contracts';
import { isReadableValue, hasUsableValue } from '../../../../packages/story/observations';
import { publicAddress, isAddressLiteral } from '../../../../packages/network/address';
import { networkSignals } from '../../../../packages/story/network-analysis';
import {
  NetworkIntelligenceSchema,
  type NetworkIntelligence,
} from '../../../../packages/network/intelligence';
import { NetworkRoutesSchema } from '../../../../packages/network/route-evidence';
import { networkProviders } from '../../../../packages/network/providers';
import { ipQueryNetworkKind } from '../../../../packages/network/classification';
import { maskIp, observedTime } from '../format';
import copyZh from '../../../../content/locales/zh-CN/scenes/network-evidence.json';
import copyEn from '../../../../content/locales/en/scenes/network-evidence.json';
const copy = english ? copyEn : copyZh;
export { copy as networkEvidenceCopy };
export interface NetworkEvidenceCard {
  id: string;
  title: string;
  source: string;
  status: string;
  endpoint?: string;
  rows: { label: string; value: string }[];
  note?: string;
  overview?: { label: string; value: string }[];
}
const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
const readable = (value: unknown) =>
  isReadableValue(value) && value.length <= 160 ? value.trim() : undefined;
const asn = (value: unknown) =>
  typeof value === 'number' && Number.isInteger(value) && value > 0 && value <= 4294967295
    ? `AS${value}`
    : undefined;
const flag = (value: unknown) =>
  value === true ? copy.flagYes : value === false ? copy.flagNo : copy.unknown;
const status = (value: string) => (copy.statuses as Record<string, string>)[value] ?? copy.unknown;

/** Build already-masked display data: default markup never contains hidden raw
 * addresses in titles, attributes, JSON or text. Revealing is a local UI choice. */
export function networkEvidence(
  observations: Observation[],
  reveal = false,
): NetworkEvidenceCard[] {
  const cards: NetworkEvidenceCard[] = [];
  const signals = networkSignals(
    Object.fromEntries(observations.map((observation) => [observation.probeId, observation])),
  );
  const network = observations.find((o) => o.probeId === 'network');
  const value = record(network?.value);
  const httpIp = typeof value.ip === 'string' && isAddressLiteral(value.ip) ? value.ip : undefined;
  const routesObservation = observations.find((o) => o.probeId === 'networkRoutes');
  const routes = NetworkRoutesSchema.safeParse(routesObservation?.value);
  const rtc = observations.find((o) => o.probeId === 'webrtc');
  const rtcValue = record(rtc?.value);
  const rtcCandidates = (Array.isArray(rtcValue.publicCandidates) ? rtcValue.publicCandidates : [])
    .slice(0, 16)
    .map((candidate) => publicAddress(record(candidate).address))
    .filter((candidate) => !!candidate);
  const providerAddresses = (Array.isArray(value.intelligence) ? value.intelligence : []).map(
    (item) => record(item).ip,
  );
  const rawRtcAddresses = (
    Array.isArray(rtcValue.publicCandidates) ? rtcValue.publicCandidates : []
  ).map((item) => record(item).address);
  const knownAddresses = [
    httpIp,
    ...providerAddresses,
    ...rawRtcAddresses,
    ...(routes.success ? routes.data.results.map((row) => row.address) : []),
    ...rtcCandidates.map((candidate) => candidate!.address),
  ]
    .filter(
      (address): address is string => typeof address === 'string' && isAddressLiteral(address),
    )
    .sort((a, b) => b.length - a.length);
  const text = (value: unknown) => {
    let safe = readable(value) ?? copy.unknown;
    if (!reveal) {
      // Provider names can themselves contain an address, including a mapped
      // or expanded spelling different from the normalized observation.
      safe = safe.replace(/[0-9a-f:.]+/gi, (token) => {
        const candidate = token.replace(/\.+$/, '');
        return isAddressLiteral(candidate)
          ? maskIp(publicAddress(candidate)?.address ?? candidate) + token.slice(candidate.length)
          : token;
      });
      for (const address of knownAddresses)
        safe = safe.split(address).join(maskIp(publicAddress(address)?.address ?? address));
    }
    return safe.replace(/…{2,}/g, '…');
  };
  const ip = (address: string | undefined) =>
    address ? (reveal ? address : maskIp(address)) : copy.unknown;
  const row = (label: string, value: unknown) => ({ label, value: text(value) });
  const locationRows = (geo: Record<string, unknown>) => [
    row(copy.country, geo.countryName ?? geo.country),
    row(copy.region, geo.region),
    row(copy.city, geo.city),
    row(copy.timezone, geo.timezone),
  ];
  if (network) {
    cards.push({
      id: 'http',
      title: copy.http,
      source: copy.httpSource,
      endpoint: copy.httpEndpoint,
      status:
        network.value === undefined && network.reasonCode === 'omitted_on_restore'
          ? copy.masked
          : status(network.status),
      rows: [
        row(copy.address, ip(httpIp)),
        row(
          copy.family,
          httpIp
            ? `IPv${publicAddress(httpIp)?.family ?? (httpIp.includes(':') ? 6 : 4)}`
            : undefined,
        ),
        row(copy.sampled, observedTime(network.observedAt)),
      ],
    });
    const geo = record(value.geo);
    if (geo.status === 'ok' && httpIp)
      cards.push({
        id: 'database',
        title: copy.database,
        source: 'local MMDB',
        status: status('ok'),
        rows: [
          row(copy.queryAddress, ip(httpIp)),
          row(copy.asn, asn(geo.asn)),
          row(copy.organization, geo.organization),
          ...locationRows(geo),
        ],
        note: copy.geographyNote,
      });
    for (const [index, raw] of (Array.isArray(value.intelligence) ? value.intelligence : [])
      .slice(0, 6)
      .entries()) {
      const parsed = NetworkIntelligenceSchema.safeParse(raw);
      if (!parsed.success) continue;
      const intelligence = parsed.data;
      // Share the narrator's acceptance boundary: successful observation, one
      // provider record, same public address/family and nearby query time.
      const accepted = intelligence.status === 'ok' && !!signals.ipquery;
      const data: Partial<NetworkIntelligence> = accepted ? signals.ipquery! : {};
      const exitFlags = [
        data.isVpn === true ? copy.exitTypes.vpn : '',
        data.isProxy === true ? copy.exitTypes.proxy : '',
        data.isTor === true ? copy.exitTypes.tor : '',
      ].filter(Boolean);
      cards.push({
        id: `ipquery-${index}`,
        title: copy.ipquery,
        source: 'IPQuery',
        endpoint: networkProviders.ipquery.endpoint,
        status:
          intelligence.status === 'ok' && !accepted ? status('error') : status(intelligence.status),
        ...(accepted
          ? {
              overview: [
                row(copy.networkType, copy.networkTypes[ipQueryNetworkKind(data)]),
                row(
                  copy.exitType,
                  exitFlags.length
                    ? exitFlags.join(english ? ', ' : '、')
                    : [data.isVpn, data.isProxy, data.isTor].every((v) => v === false)
                      ? copy.flagNo
                      : copy.incompleteFlags,
                ),
                row(
                  copy.networkOwner,
                  [asn(data.asn), readable(data.isp) || readable(data.organization)]
                    .filter(Boolean)
                    .join(' / '),
                ),
              ],
            }
          : {}),
        rows: [
          row(copy.networkType, accepted ? copy.networkTypes[ipQueryNetworkKind(data)] : undefined),
          row(copy.queryAddress, ip(accepted ? intelligence.ip : undefined)),
          row(copy.providerTime, observedTime(intelligence.queriedAt)),
          row(copy.asn, asn(data.asn)),
          row(copy.organization, data.organization),
          row(copy.isp, data.isp),
          ...locationRows(data),
          row(copy.mobile, flag(data.isMobile)),
          row(copy.hosting, flag(data.isDatacenter)),
          row(copy.vpn, flag(data.isVpn)),
          row(copy.proxy, flag(data.isProxy)),
          row(copy.tor, flag(data.isTor)),
          row(copy.residential, copy.residentialUnknown),
          row(
            copy.risk,
            data.riskScore === undefined
              ? undefined
              : copy.riskValue.replace('{score}', String(data.riskScore)),
          ),
        ],
        note: intelligence.status === 'ok' && !accepted ? copy.providerRejected : copy.flagsNote,
      });
    }
  }
  if (routesObservation) {
    if (routes.success) {
      for (const result of routes.data.results) {
        const provider = networkProviders[result.providerId];
        const metadata = result.metadata;
        cards.push({
          id: result.providerId,
          title: provider.name,
          source: ['route-de', 'route-us', 'route-sg'].includes(result.providerId)
            ? 'ipapi.is'
            : result.providerId.startsWith('echo-')
              ? 'ipify'
              : provider.name,
          endpoint: provider.endpoint,
          status: status(result.status),
          rows: [
            ...('regionLabel' in provider ? [row(copy.target, provider.regionLabel)] : []),
            row(copy.address, ip(result.address)),
            row(copy.family, result.family ? `IPv${result.family}` : undefined),
            row(copy.sampled, observedTime(result.observedAt)),
            ...(result.providerId.startsWith('route-')
              ? [
                  row(copy.asn, asn(metadata?.asn)),
                  row(copy.organization, metadata?.organization),
                  row(copy.company, metadata?.company),
                  ...locationRows(metadata ?? {}),
                ]
              : []),
          ],
          ...(metadata ? { note: copy.geographyNote } : {}),
        });
      }
    } else
      cards.push({
        id: 'routes',
        title: copy.routeFallback,
        source: copy.routeSource,
        status:
          routesObservation.reasonCode === 'omitted_on_restore'
            ? copy.masked
            : status(routesObservation.status),
        rows: [],
      });
  }
  if (rtc) {
    cards.push({
      id: 'webrtc',
      title: copy.rtc,
      source: copy.rtcSource,
      status: rtc.reasonCode === 'omitted_on_restore' ? copy.masked : status(rtc.status),
      rows: hasUsableValue(rtc)
        ? rtcCandidates.map((candidate, index) =>
            row(
              `${copy.rtcAddress} ${index + 1} · IPv${candidate!.family}`,
              ip(candidate!.address),
            ),
          )
        : [],
      ...(rtcCandidates.length ? {} : { note: copy.rtcNoAddress }),
    });
  }
  return cards;
}
