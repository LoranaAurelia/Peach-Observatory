import { english, sentenceGap } from '../config/locale';
import type { ObservationMap } from '../contracts';
import copyZh from '../../content/locales/zh-CN/scenes/permission-analysis.json';
import copyEn from '../../content/locales/en/scenes/permission-analysis.json';
import locationCopyZh from '../../content/locales/zh-CN/scenes/location-comparison.json';
import locationCopyEn from '../../content/locales/en/scenes/location-comparison.json';
import { hasUsableValue, isReadableValue } from './observations';
import { locationComparison } from './location-comparison';
import { locationOrigin } from './location-origin';
import { boundGeolocationPlace } from '../network/geolocation-place';
const copy = english ? copyEn : copyZh;
const locationCopy = english ? locationCopyEn : locationCopyZh;

const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
const positive = (value: unknown, max: number): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value > 0 && value <= max;
const format = (template: string, values: Record<string, string | number>) =>
  template.replace(/\{(\w+)\}/g, (_, key) => String(values[key] ?? ''));
const decimal = (value: number) => String(value < 0.01 ? value : Math.round(value * 100) / 100);
function phoneContext(scene: string, observations: ObservationMap): boolean {
  const keys = [scene, 'ua', 'input'];
  if (!keys.every((key) => hasUsableValue(observations[key], key))) return false;
  const times = keys.map((key) => Date.parse(observations[key].observedAt));
  if (
    !times.every(Number.isFinite) ||
    Math.max(...times) - Math.min(...times) > 30 * 60 * 1000 ||
    observations.ua.snapshotId !== observations.input.snapshotId ||
    Math.abs(times[1] - times[2]) > 5000
  )
    return false;
  const ua = observations.ua.value,
    input = record(observations.input.value);
  return (
    isReadableValue(ua) &&
    (/iPhone/i.test(ua) || (/Android/i.test(ua) && /Mobile/i.test(ua))) &&
    typeof input.touchPoints === 'number' &&
    Number.isInteger(input.touchPoints) &&
    input.touchPoints > 0 &&
    input.touchPoints <= 100 &&
    input.coarse === true
  );
}

/** A label hint, not proof of the physical source. Reuse the same validated
 * result when the final summary needs to retain the virtual-camera caveat. */
export function hasVirtualCameraLabel(observations: ObservationMap): boolean {
  if (!hasUsableValue(observations.camera, 'camera')) return false;
  const value = record(observations.camera.value);
  const tracks = Array.isArray(value.tracks) ? value.tracks : [];
  const track = tracks.map(record).find((item) => item.kind === 'video');
  const label = isReadableValue(track?.label) ? track.label : '';
  return /\b(?:OBS(?:[ -](?:Virtual(?:[ -]Camera)?|Camera))?|Virtual[ -]?(?:Camera|Cam)|ManyCam|XSplit|Snap Camera|NVIDIA Broadcast)\b|虚拟摄像头/i.test(
    label,
  );
}

/** Returned place names describe the reported point, not a home address. */
export function geolocationPlaceLines(observations: ObservationMap): string[] {
  if (!hasUsableValue(observations.geolocation, 'geolocation')) return [];
  const value = record(observations.geolocation.value);
  const place = boundGeolocationPlace(value);
  if (!place) return [];
  const fine = positive(value.accuracy, 2000);
  const names = [
    ...new Set(
      [
        place.country,
        ...(fine
          ? [
              place.region,
              place.city,
              ...place.administrative.filter((item) => item.level >= 5).map((item) => item.name),
              place.locality,
            ]
          : positive(value.accuracy, 5000)
            ? [place.region, place.city]
            : place.country
              ? []
              : [place.city ?? place.region]),
      ].filter((name): name is string => !!name),
    ),
  ].slice(0, 6);
  const c = copy.geolocation;
  const accurate = positive(value.accuracy, 2000);
  return [format(accurate ? c.place : c.placeCoarse, { place: names.join(' · ') })];
}

/** A local interpretation of the returned permission result, never a model guess.
 * Coordinates/place names and derived settings are sensitive: checkpoint/export
 * must regenerate these scenes after redaction.
 */
export function permissionAnalysis(scene: string, observations: ObservationMap): string[] {
  if (
    !['geolocation', 'camera', 'microphone'].includes(scene) ||
    !hasUsableValue(observations[scene], scene)
  )
    return [];
  const value = record(observations[scene].value);
  if (scene === 'geolocation') {
    const c = copy.geolocation;
    const accuracy = value.accuracy;
    const scale =
      typeof accuracy === 'number' && accuracy <= 30
        ? c.scales.building
        : typeof accuracy === 'number' && accuracy <= 200
          ? c.scales.street
          : typeof accuracy === 'number' && accuracy <= 2000
            ? c.scales.district
            : typeof accuracy === 'number' && accuracy <= 20000
              ? c.scales.city
              : c.scales.region;
    const placeLines = geolocationPlaceLines(observations);
    const placeStatus = record(value.place).status;
    const coordinates = format(c.coordinates, {
      latitude: Number(value.latitude).toFixed(6),
      longitude: Number(value.longitude).toFixed(6),
    });
    const accuracyLine = positive(accuracy, 40_000_000)
      ? format(accuracy >= 5000 ? c.coarse : c.precise, {
          scale,
          accuracy:
            accuracy < 0.01
              ? c.tinyAccuracy
              : accuracy >= 1000
                ? format(c.accuracyKilometres, { accuracy: decimal(accuracy / 1000) })
                : format(c.accuracy, { accuracy: decimal(accuracy) }),
        })
      : c.withoutAccuracy;
    const comparison = locationComparison(observations);
    // The detailed comparison stays available to the rule engine. Reading a
    // location should not require a paragraph about every unavailable input.
    const comparisonLines =
      comparison &&
      (comparison.sourceHint ||
        comparison.distanceKm !== undefined ||
        comparison.confidence.level === 'conflict')
        ? comparison.sourceHint
          ? comparison.lines
          : comparison.lines.filter(
              (line, index) =>
                index === 0 ||
                [
                  locationCopy.farConditional,
                  locationCopy.farPossible,
                  locationCopy.farPossibleCoarse,
                  locationCopy.farPossibleSmallGap,
                  locationCopy.near,
                  locationCopy.overlapping,
                  locationCopy.conflictingSources,
                  locationCopy.proxySupported,
                ].includes(line),
            )
        : (locationOrigin(observations)?.lines ?? []);
    return [
      ...placeLines,
      [coordinates, accuracyLine].filter(Boolean).join(sentenceGap),
      ...(!placeLines.length
        ? [
            placeStatus === 'skipped' || placeStatus === undefined
              ? c.placeSkipped
              : placeStatus === 'cancelled'
                ? c.placeCancelled
                : placeStatus === 'timeout'
                  ? c.placeTimeout
                  : c.placeUnavailable,
          ]
        : []),
      // The named-place paragraph already states the location inference or its
      // precision limit. Without a place, only infer proximity with useful accuracy.
      ...(!placeLines.length && positive(accuracy, 2000) ? [c.caveat] : []),
      ...comparisonLines,
      record(value.place).queryStarted === true ? c.queryBoundary : c.boundary,
    ];
  }

  const tracks = Array.isArray(value.tracks) ? value.tracks : [];
  const track = tracks
    .map(record)
    .find((item) => item.kind === (scene === 'camera' ? 'video' : 'audio'));
  const settings = record(track?.settings);
  const label = isReadableValue(track?.label) ? track.label : '';
  if (scene === 'camera') {
    const c = copy.camera;
    const virtual = hasVirtualCameraLabel(observations);
    const mobile = phoneContext(scene, observations);
    const facing = virtual
      ? c.virtual
      : mobile && settings.facingMode === 'user'
        ? c.phoneUser
        : mobile && settings.facingMode === 'environment'
          ? c.phoneEnvironment
          : ['user', 'environment', 'left', 'right'].includes(String(settings.facingMode))
            ? c[settings.facingMode as 'user' | 'environment' | 'left' | 'right']
            : c.unknownFacing;
    const width =
      positive(settings.width, 65536) && Number.isInteger(settings.width)
        ? settings.width
        : undefined;
    const height =
      positive(settings.height, 65536) && Number.isInteger(settings.height)
        ? settings.height
        : undefined;
    const rate = positive(settings.frameRate, 10000) ? settings.frameRate : undefined;
    const dimensions =
      width && height
        ? format(c.resolution, {
            width,
            height,
            orientation: width > height ? c.landscape : width < height ? c.portrait : c.square,
            rate: rate ? format(c.rateSuffix, { rate: decimal(rate) }) : '',
          })
        : width
          ? format(c.widthOnly, { width })
          : height
            ? format(c.heightOnly, { height })
            : rate
              ? format(c.rateOnly, { rate: decimal(rate) })
              : c.noSettings;
    return [facing, dimensions, c.caveat];
  }

  const c = copy.microphone;
  const virtual =
    /\b(?:VB-Audio|Voicemeeter|BlackHole|Loopback|Stereo Mix|Monitor of|Virtual Audio|CABLE (?:Output|Input))\b|立体声混音|虚拟音频|回环/i.test(
      label,
    );
  const path = virtual
    ? c.virtual
    : /\bBluetooth\b|蓝牙/i.test(label)
      ? c.bluetooth
      : /\bUSB\b/i.test(label)
        ? c.usb
        : /\bHeadset\b|耳麦|耳机/i.test(label)
          ? c.headset
          : undefined;
  const channels =
    positive(settings.channelCount, 256) && Number.isInteger(settings.channelCount)
      ? settings.channelCount
      : undefined;
  const rate =
    positive(settings.sampleRate, 768000) && Number.isInteger(settings.sampleRate)
      ? settings.sampleRate
      : undefined;
  const processing = [
    typeof settings.echoCancellation === 'boolean'
      ? settings.echoCancellation
        ? c.echoOn
        : c.echoOff
      : undefined,
    typeof settings.noiseSuppression === 'boolean'
      ? settings.noiseSuppression
        ? c.noiseOn
        : c.noiseOff
      : undefined,
  ]
    .filter(Boolean)
    .join(english ? ', ' : '，');
  const speech =
    channels === 1 && (settings.echoCancellation === true || settings.noiseSuppression === true);
  const sample = rate ? format(c.sample, { rate }) : '';
  const lead = speech
    ? format(
        typeof settings.echoCancellation === 'boolean' &&
          typeof settings.noiseSuppression === 'boolean'
          ? c.speech
          : c.speechSingle,
        { channels: c.monoLabel, processing, sample },
      )
    : channels === 1
      ? format(c.mono, { sample })
      : channels === 2
        ? format(c.stereo, { sample })
        : channels
          ? format(c.multichannel, { channels, sample })
          : c.unknown;
  // Channel count and sample rate belong to the same spoken thought.
  // Keep a rate-only result useful without inventing the channel count.
  const detail = !rate ? c.rateUnknown : !channels ? format(c.rate, { rate }) : '';
  const settingsLine = [
    lead,
    detail,
    !speech && processing ? format(c.processing, { processing }) : '',
  ]
    .filter(Boolean)
    .join(sentenceGap);
  return [...(path ? [path] : []), settingsLine, c.caveat];
}
