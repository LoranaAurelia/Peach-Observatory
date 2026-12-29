import { NetworkRoutesSchema } from '../network/route-evidence';
import type { Observation } from '../contracts';
import { publicAddress } from '../network/address';

const permissionKeys = ['geolocation', 'camera', 'microphone'] as const;

const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
export const isFiniteNumber = (value: unknown, min = 0): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value >= min;
const positive = (value: unknown): value is number => isFiniteNumber(value) && value > 0;

// Browser values are untrusted, and saved records may retain a status without a value.
// Only readable strings enter sentences; objects, placeholders and control characters do not.
export const isReadableValue = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.trim().length > 0 &&
  value.length <= 512 &&
  value.replace(/[\s\p{Default_Ignorable_Code_Point}]/gu, '').length > 0 &&
  !/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]|\{[^{}]*\}|\[object Object\]|\b(?:undefined|null|NaN|Infinity)\b/.test(
    value,
  );
const hasBoolean = (value: Record<string, unknown>, keys: string[]) =>
  keys.some((key) => typeof value[key] === 'boolean');
const hasNumber = (value: Record<string, unknown>, keys: string[]) =>
  keys.some((key) => isFiniteNumber(value[key]));
const hasText = (value: Record<string, unknown>, keys: string[]) =>
  keys.some((key) => isReadableValue(value[key]));

export function hasValidProbeValue(key: string, value: unknown): boolean {
  const r = record(value);
  switch (key) {
    case 'ua':
    case 'platform':
      return isReadableValue(value);
    case 'timezone': {
      if (!isReadableValue(value) || value.length > 80) return false;
      try {
        new Intl.DateTimeFormat('en', { timeZone: value });
        return true;
      } catch {
        return false;
      }
    }
    case 'languages':
      return (
        Array.isArray(value) &&
        value.length > 0 &&
        value.length <= 64 &&
        value.every(
          (language) =>
            typeof language === 'string' &&
            /^[A-Za-z]{2,8}(?:-[A-Za-z0-9]{1,8}){0,4}$/.test(language),
        )
      );
    case 'cpu':
      return isFiniteNumber(value, 1) && value <= 1024 && Number.isInteger(value);
    case 'memory':
      return isFiniteNumber(value, 0.1) && value <= 256;
    case 'uaHints':
      return (
        hasText(r, ['architecture', 'bitness', 'platform', 'platformVersion', 'model']) ||
        (Array.isArray(r.fullVersionList) &&
          r.fullVersionList.some((entry) => hasText(record(entry), ['brand', 'version'])))
      );
    case 'worker':
      return (
        hasText(r, ['platform', 'userAgent']) ||
        hasValidProbeValue('languages', r.languages) ||
        hasValidProbeValue('cpu', r.hardwareConcurrency)
      );
    case 'capabilities':
      return hasBoolean(r, [
        'webAssembly',
        'webCodecs',
        'webTransport',
        'webGPU',
        'serviceWorker',
        'secureContext',
      ]);
    case 'screen':
    case 'viewport':
      return positive(r.width) && positive(r.height);
    case 'input':
      return (
        (isFiniteNumber(r.touchPoints) && Number.isInteger(r.touchPoints)) ||
        hasBoolean(r, ['coarse', 'fine', 'hover'])
      );
    case 'preferences':
      return hasBoolean(r, ['dark', 'reducedMotion', 'highContrast', 'forcedColors', 'p3', 'hdr']);
    case 'formats':
      return hasText(r, ['date', 'number', 'calendar']);
    case 'webgl':
      return (
        hasText(r, ['renderer', 'vendor', 'version']) ||
        hasNumber(r, ['maxTextureSize', 'maxVertexAttribs'])
      );
    case 'webgpu':
      return (
        hasText(record(r.info), ['vendor', 'architecture', 'device', 'description']) ||
        hasNumber(record(r.limits), ['maxTextureDimension2D', 'maxBufferSize']) ||
        (Array.isArray(r.features) &&
          r.features.length > 0 &&
          r.features.every(
            (feature) =>
              isReadableValue(feature) && /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(feature),
          ))
      );
    case 'media':
      return ['av1', 'h264', 'vp9', 'hevc', 'opus'].some((k) =>
        ['', 'maybe', 'probably'].includes(r[k] as string),
      );
    case 'canvas':
      return hasText(r, ['first', 'second']);
    case 'audio':
      return isFiniteNumber(r.sampleRate, 1) || isReadableValue(r.hash);
    case 'fonts':
      return (
        isFiniteNumber(r.baseline) ||
        (Array.isArray(r.measurements) &&
          r.measurements.some((entry) => isFiniteNumber(record(entry).width)))
      );
    case 'storage':
      return hasNumber(r, ['quota', 'usage']);
    case 'privacy':
      return (
        hasBoolean(r, ['cookieEnabled', 'gpc']) || ['1', '0', 'yes', 'no'].includes(r.dnt as string)
      );
    case 'permissions':
      return permissionKeys.some((k) => ['granted', 'denied', 'prompt'].includes(r[k] as string));
    case 'connection':
      return (
        ['slow-2g', '2g', '3g', '4g'].includes(r.effectiveType as string) ||
        hasNumber(r, ['rtt', 'downlink']) ||
        typeof r.saveData === 'boolean'
      );
    case 'network':
      return (
        r.family === 4 ||
        r.family === 6 ||
        isReadableValue(r.ip) ||
        Object.keys(networkGeography(value)).length > 0
      );
    case 'networkRoutes':
      return NetworkRoutesSchema.safeParse(value).success;
    case 'webrtc':
      return (
        r.stunConfigured === true &&
        ['complete', 'timeout'].includes(r.gathering as string) &&
        Array.isArray(r.publicCandidates) &&
        r.publicCandidates.length <= 16 &&
        r.publicCandidates.every((candidate) => {
          const item = record(candidate),
            parsed = publicAddress(item.address);
          return (
            !!parsed &&
            parsed.family === item.family &&
            ['host', 'srflx'].includes(item.type as string) &&
            ['udp', 'tcp'].includes(item.protocol as string)
          );
        }) &&
        ['private', 'mdns'].every((key) => {
          const count = record(r.hiddenCandidates)[key];
          return isFiniteNumber(count) && Number.isInteger(count) && count <= 64;
        })
      );
    case 'geolocation':
      return (
        isFiniteNumber(r.latitude, -90) &&
        r.latitude <= 90 &&
        isFiniteNumber(r.longitude, -180) &&
        r.longitude <= 180
      );
    case 'camera':
    case 'microphone':
      return (
        r.tracksStopped === true &&
        Array.isArray(r.tracks) &&
        r.tracks.some((track) => record(track).kind === (key === 'camera' ? 'video' : 'audio'))
      );
    default:
      return false;
  }
}

/** One availability boundary for narrative branches, counts and result previews. */
export function hasUsableValue(
  observation: Observation | undefined,
  expectedProbeId = observation?.probeId,
): boolean {
  return (
    !!observation &&
    ['ok', 'partial'].includes(observation.status) &&
    observation.probeId === expectedProbeId &&
    observation.reasonCode !== 'omitted_on_restore' &&
    hasValidProbeValue(observation.probeId, observation.value)
  );
}

/** A matching database record may contain only ASN data, without a location. */
export function networkGeography(value: unknown): { country?: string; timezone?: string } {
  const geo = record(record(value).geo);
  if (geo.status !== 'ok') return {};
  const country =
    typeof geo.country === 'string' && /^[A-Z]{2}$/.test(geo.country) ? geo.country : undefined;
  const timezone = hasValidProbeValue('timezone', geo.timezone)
    ? (geo.timezone as string)
    : undefined;
  return { ...(country ? { country } : {}), ...(timezone ? { timezone } : {}) };
}
