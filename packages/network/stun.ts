import { isAddressLiteral, publicAddress } from './address';

/** STUN discovery only: no TURN relay, credentials, paths, query or fragments. */
export function isStunUrl(value: string): boolean {
  if (typeof value !== 'string' || value.length > 300) return false;
  const match =
    /^(stun|stuns):((?:\[[0-9a-fA-F:]+\])|(?:[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?))(?::([0-9]{1,5}))?$/.exec(
      value,
    );
  if (!match) return false;
  const [, , host, port] = match;
  if (port !== undefined && (Number(port) < 1 || Number(port) > 65535)) return false;
  if (
    !host.startsWith('[') &&
    (host.length > 253 ||
      host
        .split('.')
        .some(
          (label) => !label || label.length > 63 || label.startsWith('-') || label.endsWith('-'),
        ))
  )
    return false;
  try {
    // A hierarchical URL validates IPv6 brackets/addresses and numeric IPv4
    // forms without resolving DNS or contacting the configured endpoint.
    const parsed = new URL(`https://${host}${port === undefined ? '' : `:${port}`}`);
    const normalizedHost = parsed.hostname.replace(/^\[|\]$/g, '').toLowerCase();
    const originalHost = host.replace(/^\[|\]$/g, '');
    if (isAddressLiteral(normalizedHost)) return !!publicAddress(originalHost);
    return (
      normalizedHost.includes('.') &&
      !normalizedHost.endsWith('.local') &&
      !normalizedHost.endsWith('.localhost') &&
      normalizedHost !== 'localhost' &&
      !normalizedHost.endsWith('.home.arpa') &&
      normalizedHost !== 'home.arpa' &&
      !parsed.username &&
      !parsed.password
    );
  } catch {
    return false;
  }
}

export function validateStunUrls(value: unknown): string[] | undefined {
  if (!Array.isArray(value) || value.length > 3 || !value.every(isStunUrl)) return undefined;
  return [...value];
}
