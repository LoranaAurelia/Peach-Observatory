import ipaddr from 'ipaddr.js';

export interface PublicAddress {
  address: string;
  family: 4 | 6;
}

/** Canonical public unicast literals only. No DNS lookup or decimal/octal IPv4
 * shorthand: private, mDNS, reserved and transition addresses are not evidence
 * of an alternative public route. Mapped IPv4 is compared as IPv4.
 */
function parseLiteral(value: unknown): ipaddr.IPv4 | ipaddr.IPv6 | undefined {
  if (
    typeof value !== 'string' ||
    value.length > 64 ||
    value !== value.trim() ||
    /[%\s]/.test(value)
  )
    return undefined;
  const strictV4 = /^(?:0|[1-9]\d{0,2})(?:\.(?:0|[1-9]\d{0,2})){3}$/;
  if (!value.includes(':') && !strictV4.test(value)) return undefined;
  if (
    value.includes(':') &&
    value.includes('.') &&
    !strictV4.test(value.slice(value.lastIndexOf(':') + 1))
  )
    return undefined;
  try {
    let parsed = ipaddr.parse(value);
    if (parsed.kind() === 'ipv6' && (parsed as ipaddr.IPv6).isIPv4MappedAddress())
      parsed = (parsed as ipaddr.IPv6).toIPv4Address();
    return parsed;
  } catch {
    return undefined;
  }
}
export function isAddressLiteral(value: unknown): boolean {
  return !!parseLiteral(value);
}
export function isPrivateOrLoopback(value: unknown): boolean {
  const parsed = parseLiteral(value);
  return (
    !!parsed &&
    [
      'private',
      'loopback',
      'linkLocal',
      'uniqueLocal',
      'carrierGradeNat',
      'deprecatedSiteLocal',
    ].includes(parsed.range())
  );
}
export function publicAddress(value: unknown): PublicAddress | undefined {
  const parsed = parseLiteral(value);
  if (!parsed || parsed.range() !== 'unicast') return undefined;
  try {
    // Current global IPv6 unicast space; avoid treating unused address families
    // and IPv4-translation prefixes as public browser routes.
    if (parsed.kind() === 'ipv6' && !parsed.match(ipaddr.parse('2000::'), 3)) return undefined;
    return { address: parsed.toString(), family: parsed.kind() === 'ipv4' ? 4 : 6 };
  } catch {
    return undefined;
  }
}
