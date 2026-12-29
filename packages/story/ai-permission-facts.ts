import { SafeFact, type AiInput, type ObservationMap, type PermissionKind } from '../contracts';
import { hasUsableValue } from './observations';
import { locationComparison } from './location-comparison';
import { locationOrigin } from './location-origin';

const record = (v: unknown): Record<string, unknown> =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
const bounded = (v: unknown, max: number) =>
  typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= max ? v : undefined;
const deviceClass = (label: unknown) => {
  if (typeof label !== 'string') return 'unspecified';
  if (
    /virtual|OBS|VB-Audio|Voicemeeter|BlackHole|Loopback|Stereo Mix|CABLE (?:Output|Input)|虚拟|回环|立体声混音/i.test(
      label,
    )
  )
    return 'virtual';
  if (/\bUSB\b/i.test(label)) return 'usb';
  if (/Bluetooth|蓝牙/i.test(label)) return 'bluetooth';
  return 'unspecified';
};

/** Select fields before schema validation. Never serialize a raw permission value. */
export function aiPermissionFacts(o: ObservationMap, kind: PermissionKind): AiInput['facts'] {
  if (!hasUsableValue(o[kind], kind)) return [];
  const value = record(o[kind].value);
  let fact: unknown;
  if (kind === 'geolocation') {
    const comparison = locationComparison(o);
    fact = {
      id: 'geolocationEvidence',
      value: {
        accuracyM: bounded(value.accuracy, 40_000_000),
        originHint: locationOrigin(o)?.kind ?? 'unknown',
        distanceKm: bounded(comparison?.distanceKm, 40_000),
        minSeparationKm: bounded(comparison?.minSeparationKm, 40_000),
      },
    };
  } else {
    const tracks = (Array.isArray(value.tracks) ? value.tracks : [])
      .map(record)
      .filter((t) => t.kind === (kind === 'camera' ? 'video' : 'audio'))
      .slice(0, 8)
      .map((t) => {
        const s = record(t.settings);
        const base = {
          deviceClass: deviceClass(t.label),
          labelAvailable: typeof t.label === 'string' && !!t.label.trim(),
        };
        if (kind === 'camera')
          return {
            ...base,
            width: bounded(s.width, 65536) || undefined,
            height: bounded(s.height, 65536) || undefined,
            frameRate: bounded(s.frameRate, 1000) || undefined,
            facingMode: ['user', 'environment', 'left', 'right'].includes(String(s.facingMode))
              ? s.facingMode
              : undefined,
          };
        const channels = bounded(s.channelCount, 64);
        return {
          ...base,
          sampleRate: bounded(s.sampleRate, 768000) || undefined,
          channelCount: channels && Number.isInteger(channels) ? channels : undefined,
          echoCancellation:
            typeof s.echoCancellation === 'boolean' ? s.echoCancellation : undefined,
          noiseSuppression:
            typeof s.noiseSuppression === 'boolean' ? s.noiseSuppression : undefined,
        };
      });
    fact = { id: kind === 'camera' ? 'cameraEvidence' : 'microphoneEvidence', value: { tracks } };
  }
  const parsed = SafeFact.safeParse(fact);
  return parsed.success ? [parsed.data] : [];
}
