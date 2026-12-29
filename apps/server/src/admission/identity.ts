import { createHmac, createHash, randomBytes } from 'node:crypto';
import ipaddr from 'ipaddr.js';
export const randomToken = () => randomBytes(32).toString('base64url');
export const tokenHash = (t: string) => createHash('sha256').update(t).digest('hex');
export const keyed = (key: string, data: string) =>
  createHmac('sha256', key).update(data).digest('hex');
export function ipPrefix(ip: string) {
  try {
    const a = ipaddr.process(ip);
    if (a.kind() === 'ipv6') {
      const bytes = a.toByteArray();
      bytes.fill(0, 8);
      return ipaddr.fromByteArray(bytes).toNormalizedString() + '/64';
    }
    return a.toString();
  } catch {
    return 'unknown';
  }
}
export class ServiceError extends Error {
  constructor(
    public code: string,
    public status = 400,
    public extra: Record<string, unknown> = {},
  ) {
    super(code);
  }
}
