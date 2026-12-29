import type { NetworkIntelligence } from './intelligence';

export const ipQueryFlags = [
  ['isVpn', 'is_vpn'],
  ['isProxy', 'is_proxy'],
  ['isTor', 'is_tor'],
  ['isDatacenter', 'is_datacenter'],
  ['isMobile', 'is_mobile'],
] as const;

/** Access/infrastructure classification is separate from VPN labels and score.
 * Negative flags and the ASN owner cannot identify a subscriber's tariff. */
export function ipQueryNetworkKind(record: Partial<NetworkIntelligence>) {
  if (record.isDatacenter === true && record.isMobile === true) return 'hostingMobile';
  if (record.isDatacenter === true) return 'hosting';
  if (record.isMobile === true) return 'mobile';
  return 'unknown';
}

export function classificationState(record: Partial<NetworkIntelligence>) {
  const positive = ipQueryFlags.filter(([key]) => record[key] === true);
  const negative = ipQueryFlags.filter(([key]) => record[key] === false);
  const missing = ipQueryFlags.filter(([key]) => record[key] === undefined);
  return {
    positive,
    negative,
    missing,
    state: positive.length
      ? 'classified'
      : negative.length === ipQueryFlags.length
        ? 'all_negative'
        : negative.length
          ? 'partial'
          : 'missing',
  };
}
