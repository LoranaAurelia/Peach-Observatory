import { uiLocale, english } from '../../../packages/config/locale';
import messagesZh from '../../../content/locales/zh-CN/ui/format.json';
import messagesEn from '../../../content/locales/en/ui/format.json';
import { content, interpolate } from '../../../packages/story/content';
import { hasUsableValue, isReadableValue } from '../../../packages/story/observations';
import type { Observation } from '../../../packages/contracts';
const messages = english ? messagesEn : messagesZh;
const record = (value: unknown): Record<string, any> =>
  value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, any>)
    : {};
const text = (value: unknown): string => (isReadableValue(value) ? value.trim() : '');
const finite = (value: unknown, minimum = 0): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value >= minimum;
const positive = (value: unknown): value is number => finite(value) && value > 0;
const count = (value: unknown): value is number => finite(value) && Number.isInteger(value);
const join = (values: string[]) => values.filter(Boolean).join(' · ') || messages.detailsAvailable;
export const statusLabel = (o: Observation) =>
  o.reasonCode === 'omitted_on_restore'
    ? content.task.omitted
    : ['ok', 'partial'].includes(o.status) && !hasUsableValue(o)
      ? content.task.noResult
      : (content.task as Record<string, string>)[o.status] || content.task.unknown;
export const label = (id: string) => (content.details as any)[id]?.label || messages.unknownField;
export function formatQuotaWindow(seconds: number): string {
  if (!positive(seconds)) return messages.unavailable;
  return seconds % 60 === 0
    ? interpolate(messages.durationMinutes, { count: seconds / 60 })
    : interpolate(messages.durationSeconds, { count: seconds });
}
export function formatDuration(seconds: number): string {
  return positive(seconds) && seconds % 3600 === 0
    ? interpolate(messages.durationHours, { count: seconds / 3600 })
    : formatQuotaWindow(seconds);
}
export function preview(o: Observation): string {
  if (o.reasonCode === 'omitted_on_restore' || !['ok', 'partial'].includes(o.status))
    return statusLabel(o);
  if (!hasUsableValue(o)) return messages.unavailable;
  const value = o.value,
    v = record(value);
  if (value === undefined || value === null) return messages.unavailable;
  const format = (key: keyof typeof messages, fields: Record<string, unknown> = {}) =>
    interpolate(messages[key], fields);
  switch (o.probeId) {
    case 'ua':
      return (
        text(value)
          .replace(/^Mozilla\/5\.0 /, '')
          .slice(0, 100) || messages.detailsAvailable
      );
    case 'platform':
    case 'timezone':
      return text(value) || messages.detailsAvailable;
    case 'uaHints':
      return join([text(v.platform), text(v.architecture), text(v.bitness)]);
    case 'worker':
      return text(v.platform) || messages.detailsAvailable;
    case 'screen':
      return positive(v.width) && positive(v.height)
        ? positive(v.dpr)
          ? format('screen', v)
          : format('viewport', v)
        : messages.detailsAvailable;
    case 'viewport':
      return positive(v.width) && positive(v.height)
        ? format('viewport', v)
        : messages.detailsAvailable;
    case 'input':
      return count(v.touchPoints)
        ? format('input', {
            count: v.touchPoints,
            pointer:
              v.fine === true
                ? messages.finePointer
                : v.coarse === true
                  ? messages.coarsePointer
                  : v.fine === false && v.coarse === false
                    ? messages.noPointer
                    : messages.unknownPointer,
          })
        : messages.detailsAvailable;
    case 'preferences':
      return typeof v.dark === 'boolean' || typeof v.reducedMotion === 'boolean'
        ? format('preferences', {
            scheme:
              v.dark === true
                ? messages.dark
                : v.dark === false
                  ? messages.light
                  : messages.unknownScheme,
            motion:
              v.reducedMotion === true
                ? messages.reducedMotion
                : v.reducedMotion === false
                  ? messages.standardMotion
                  : messages.unknownMotion,
          })
        : messages.detailsAvailable;
    case 'languages':
      return Array.isArray(value)
        ? value.map(text).filter(Boolean).join(' / ') || messages.detailsAvailable
        : messages.detailsAvailable;
    case 'cpu':
      return count(value) && value > 0
        ? format('cpu', { count: value })
        : messages.detailsAvailable;
    case 'memory':
      return positive(value) ? format('memory', { count: value }) : messages.detailsAvailable;
    case 'webgl':
      return text(v.renderer) || messages.detailsAvailable;
    case 'webgpu':
      return (
        text(record(v.info).description) ||
        text(record(v.info).vendor) ||
        (Array.isArray(v.features)
          ? format('features', { count: v.features.filter((x) => text(x)).length })
          : messages.detailsAvailable)
      );
    case 'canvas':
      return !text(v.first) || !text(v.second)
        ? messages.detailsAvailable
        : v.first === v.second
          ? messages.canvasStable
          : messages.canvasDifferent;
    case 'audio':
      return positive(v.sampleRate)
        ? format(text(v.hash) ? 'audio' : 'audioRate', { rate: v.sampleRate })
        : messages.detailsAvailable;
    case 'fonts':
      return Array.isArray(v.measurements) &&
        v.measurements.length &&
        v.measurements.every((m: unknown) => text(record(m).name) && positive(record(m).width))
        ? format('fonts', { count: v.measurements.length })
        : messages.detailsAvailable;
    case 'storage': {
      if (!finite(v.quota)) return messages.detailsAvailable;
      const exponent =
        v.quota >= 1024 ** 3 || v.quota === 0
          ? 3
          : v.quota >= 1024 ** 2
            ? 2
            : v.quota >= 1024
              ? 1
              : 0;
      return format('storage', {
        count: (v.quota / 1024 ** exponent).toFixed(exponent ? 1 : 0),
        unit: ['B', 'KiB', 'MiB', 'GiB'][exponent],
      });
    }
    case 'network':
      return [4, 6].includes(v.family) && text(v.ip)
        ? format('network', { family: v.family, ip: maskIp(v.ip) })
        : messages.detailsAvailable;
    case 'webrtc': {
      const addresses = [
        ...new Set(
          (v.publicCandidates as Array<{ address: string }>).map((candidate) => candidate.address),
        ),
      ];
      return addresses.length
        ? format('webrtcPublic', {
            count: addresses.length,
            addresses: addresses.slice(0, 2).map(maskIp).join(' / '),
          })
        : messages.webrtcNoPublic;
    }
    case 'networkRoutes': {
      const results = Array.isArray(v.results) ? v.results : [];
      const addresses = [
        ...new Set(
          results
            .filter((item) => item?.status === 'ok' && text(item.address))
            .map((item) => String(item.address)),
        ),
      ];
      return addresses.length
        ? format('networkRoutes', {
            count: addresses.length,
            addresses: addresses.slice(0, 2).map(maskIp).join(' / '),
          })
        : messages.networkRoutesMissing;
    }
    case 'geolocation': {
      if (!finite(v.accuracy)) return messages.detailsAvailable;
      // Keep sub-metre readings visible and never round a reported radius down.
      const rounded = Math.ceil(v.accuracy * 100) / 100;
      return format('geolocation', { accuracy: Number.isFinite(rounded) ? rounded : v.accuracy });
    }
    case 'camera':
    case 'microphone':
      return Array.isArray(v.tracks) &&
        v.tracks.length &&
        v.tracks.every((t: unknown) => ['audio', 'video'].includes(record(t).kind))
        ? format(v.tracksStopped === true ? 'media' : 'mediaUnconfirmed', {
            count: v.tracks.length,
          })
        : messages.detailsAvailable;
    case 'capabilities': {
      const interfaces = ['webAssembly', 'webCodecs', 'webTransport', 'webGPU', 'serviceWorker'];
      const known = interfaces.filter((key) => typeof v[key] === 'boolean');
      return join([
        known.length
          ? format(known.length === interfaces.length ? 'capabilities' : 'capabilitiesPartial', {
              count: known.filter((key) => v[key] === true).length,
            })
          : '',
        v.secureContext === true
          ? messages.secureContext
          : v.secureContext === false
            ? messages.insecureContext
            : '',
      ]);
    }
    case 'formats':
      return join([text(v.date), text(v.number), text(v.calendar)]);
    case 'media':
      return Object.values(v).some((x) => ['', 'maybe', 'probably'].includes(x as string))
        ? format('mediaFormats', {
            count: Object.values(v).filter((x) => ['maybe', 'probably'].includes(x as string))
              .length,
          })
        : messages.detailsAvailable;
    case 'privacy':
      return join([
        v.cookieEnabled === true
          ? messages.cookieEnabled
          : v.cookieEnabled === false
            ? messages.cookieDisabled
            : '',
        v.gpc === true ? messages.gpcEnabled : v.gpc === false ? messages.gpcDisabled : '',
        v.dnt === '1' || v.dnt === 'yes'
          ? messages.dntEnabled
          : v.dnt === '0' || v.dnt === 'no'
            ? messages.dntDisabled
            : '',
      ]);
    case 'permissions': {
      const states = ['geolocation', 'camera', 'microphone'].map((key) => v[key]);
      const known = states.filter((state) => ['granted', 'prompt', 'denied'].includes(state));
      if (!known.length) return messages.detailsAvailable;
      const rendered = format('permissionStates', {
        granted: known.filter((x) => x === 'granted').length,
        prompt: known.filter((x) => x === 'prompt').length,
        denied: known.filter((x) => x === 'denied').length,
      });
      return known.length === states.length
        ? rendered
        : format('permissionStatesPartial', { states: rendered });
    }
    case 'connection':
      return join([
        text(v.effectiveType) ? format('connectionClass', { value: text(v.effectiveType) }) : '',
        finite(v.rtt) ? format('connectionRtt', { value: v.rtt }) : '',
        finite(v.downlink) ? format('connectionDownlink', { value: v.downlink }) : '',
      ]);
    default:
      return text(value).slice(0, 180) || messages.detailsAvailable;
  }
}
export function observedTime(value: string): string {
  const time = new Date(value);
  return Number.isFinite(time.getTime()) ? time.toLocaleString(uiLocale) : messages.unknownTime;
}
export function maskIp(value: string) {
  if (typeof value !== 'string' || !value) return '—';
  return value.includes(':')
    ? value.split(':').slice(0, 2).join(':') + '::…'
    : value.split('.').slice(0, 2).join('.') + '.*.*';
}
export function syntax(json: string) {
  const pattern =
    /("(?:\\.|[^"\\])*"\s*:|"(?:\\.|[^"\\])*"|\b(?:true|false|null)\b|-?\b\d+(?:\.\d+)?\b)/g;
  return json
    .split(pattern)
    .filter(Boolean)
    .map((text) => ({
      text,
      kind: /^".*:\s*$/.test(text)
        ? 'key'
        : text.startsWith('"')
          ? 'string'
          : /^(true|false|null)$/.test(text)
            ? 'literal'
            : /^-?\d/.test(text)
              ? 'number'
              : 'plain',
    }));
}
