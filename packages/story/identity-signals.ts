import type { ObservationMap } from '../contracts';
import { hasUsableValue, hasValidProbeValue } from './observations';

export type SystemFamily = 'Windows' | 'macOS' | 'iOS' | 'Android' | 'Linux' | 'ChromeOS' | 'Other';
const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
const valid = (o: ObservationMap, key: string) =>
  hasUsableValue(o[key], key) && Number.isFinite(Date.parse(o[key].observedAt));
const value = (o: ObservationMap, key: string) => (valid(o, key) ? o[key].value : undefined);
const sameSample = (o: ObservationMap, keys: string[]) =>
  keys.every((key) => valid(o, key)) &&
  keys.every((key) => o[key].snapshotId === o[keys[0]].snapshotId) &&
  Math.max(...keys.map((key) => Date.parse(o[key].observedAt))) -
    Math.min(...keys.map((key) => Date.parse(o[key].observedAt))) <=
    5000;

export function systemFamily(ua: string, platform: string): SystemFamily | undefined {
  if (/iPhone|iPad|iPod/i.test(ua)) return 'iOS';
  if (/Android/i.test(ua)) return 'Android';
  if (/Windows NT/i.test(ua)) return 'Windows';
  if (/Macintosh/i.test(ua)) return 'macOS';
  if (/CrOS/i.test(ua)) return 'ChromeOS';
  if (/Linux|X11/i.test(ua)) return 'Linux';
  if (!platform) return ua ? 'Other' : undefined;
  if (/win/i.test(platform)) return 'Windows';
  if (/iphone|ipad|ipod|\bios\b/i.test(platform)) return 'iOS';
  if (/android/i.test(platform)) return 'Android';
  if (/mac/i.test(platform)) return 'macOS';
  if (/Chrome\s?OS|CrOS/i.test(platform)) return 'ChromeOS';
  if (/linux/i.test(platform)) return 'Linux';
  return 'Other';
}
export function systemConflict(o: ObservationMap) {
  const ua = value(o, 'ua'),
    hints = record(value(o, 'uaHints')),
    worker = record(value(o, 'worker'));
  const known = (family: SystemFamily | undefined) =>
    family && family !== 'Other' ? family : undefined;
  const uaSystem = known(systemFamily(typeof ua === 'string' ? ua : '', ''));
  const different = (
    first: SystemFamily | undefined,
    second: SystemFamily | undefined,
    source: 'hints' | 'worker',
  ) =>
    first &&
    second &&
    first !== second &&
    !(source === 'hints' && first === 'Linux' && ['Android', 'ChromeOS'].includes(second))
      ? { first, second, source }
      : undefined;
  if (sameSample(o, ['ua', 'uaHints'])) {
    const conflict = different(
      uaSystem,
      known(systemFamily('', typeof hints.platform === 'string' ? hints.platform : '')),
      'hints',
    );
    if (conflict) return conflict;
  }
  if (sameSample(o, ['ua', 'worker'])) {
    const conflict = different(
      uaSystem,
      known(systemFamily(typeof worker.userAgent === 'string' ? worker.userAgent : '', '')),
      'worker',
    );
    if (conflict) return conflict;
  }
  if (sameSample(o, ['platform', 'worker'])) {
    const platform = value(o, 'platform');
    // Compare equivalent declarations. Android UA plus Linux compatibility
    // platform is normal and must not become a contradictory system identity.
    return different(
      known(systemFamily('', typeof platform === 'string' ? platform : '')),
      known(systemFamily('', typeof worker.platform === 'string' ? worker.platform : '')),
      'worker',
    );
  }
  return undefined;
}

/** The identity chapter also compares equivalent UA and CPU declarations.
 * A global agreement card must not ignore contradictions already shown there. */
export function hasDeclarationConflict(o: ObservationMap): boolean {
  if (systemConflict(o)) return true;
  const worker = record(value(o, 'worker'));
  return (
    [
      ['ua', 'userAgent'],
      ['cpu', 'hardwareConcurrency'],
    ] as const
  ).some(
    ([key, field]) =>
      sameSample(o, [key, 'worker']) &&
      hasValidProbeValue(key, worker[field]) &&
      JSON.stringify(value(o, key)) !== JSON.stringify(worker[field]),
  );
}
