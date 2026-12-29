import { formatPhrase, english } from '../config/locale';
import type { ObservationMap } from '../contracts';
import { hasUsableValue, hasValidProbeValue, isReadableValue } from './observations';
import copyZh from '../../content/locales/zh-CN/scenes/local-analysis.json';
import copyEn from '../../content/locales/en/scenes/local-analysis.json';
const copy = english ? copyEn : copyZh;

type Scene = 'identity' | 'display' | 'hardware' | 'privacy';
export interface LocalProfileInsight {
  id: string;
  text: string;
  priority: number;
  evidenceKeys: string[];
}
interface Insight extends LocalProfileInsight {
  scene: Scene;
}
const record = (value: unknown): Record<string, any> =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, any>) : {};
const number = (value: unknown, max = Number.MAX_SAFE_INTEGER): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= max;
const positive = (value: unknown, max?: number): value is number => number(value, max) && value > 0;
const digest = (value: unknown): value is string =>
  typeof value === 'string' && /^[a-f0-9]{64}$/i.test(value);
const format = formatPhrase;
const knownCodecs = ['av1', 'h264', 'vp9', 'hevc', 'opus'] as const;
const knownFonts = ['Arial', 'Times New Roman', 'Georgia', 'Verdana', 'Courier New', 'Noto Sans'];
const knownPermissions = ['geolocation', 'camera', 'microphone'] as const;
function system(value: unknown): string | undefined {
  if (!isReadableValue(value)) return undefined;
  return /android/i.test(value)
    ? 'Android'
    : /iPhone|iPad|iOS/i.test(value)
      ? 'iOS'
      : /Windows|Win32|Win64/i.test(value)
        ? 'Windows'
        : /Macintosh|macOS|MacIntel/i.test(value)
          ? 'macOS'
          : /Linux|X11/i.test(value)
            ? 'Linux'
            : undefined;
}
function evidence(observations: ObservationMap) {
  const usable = (key: string) =>
    hasUsableValue(observations[key], key) &&
    Number.isFinite(Date.parse(observations[key].observedAt));
  const value = (key: string): any => (usable(key) ? observations[key].value : undefined);
  const comparable = (keys: string[]) =>
    keys.every(usable) &&
    keys.every((key) => observations[key].snapshotId === observations[keys[0]].snapshotId) &&
    Math.max(...keys.map((key) => Date.parse(observations[key].observedAt))) -
      Math.min(...keys.map((key) => Date.parse(observations[key].observedAt))) <=
      5000;
  return { usable, value, comparable };
}

/** Coarse summaries of actual usable samples. No raw UA/model/GPU strings,
 * hashes, font names/widths or device labels cross this boundary.
 */
export function localInsightFacts(observations: ObservationMap) {
  const { value } = evidence(observations);
  const out: {
    screen?: { dprBand: 'standard' | 'dense'; orientation: 'landscape' | 'portrait' | 'unknown' };
    canvas?: 'stable' | 'varied';
    audio?: { sampleRate?: number; digestAvailable: true };
    fonts?: { tested: number; differentFromBaseline: number };
    storage?: { quotaGiB: number; usagePercent?: number };
    media?: { probably: (typeof knownCodecs)[number][]; maybe: (typeof knownCodecs)[number][] };
    graphics?: { adapterAvailable: boolean; featureCount?: number };
    permissionStates?: { granted: number; prompt: number; denied: number; unsupported: number };
  } = {};
  const screen = record(value('screen'));
  if (positive(screen.dpr, 16))
    out.screen = {
      dprBand: screen.dpr >= 2 ? 'dense' : 'standard',
      orientation: /^landscape-(?:primary|secondary)$/.test(screen.orientation)
        ? 'landscape'
        : /^portrait-(?:primary|secondary)$/.test(screen.orientation)
          ? 'portrait'
          : 'unknown',
    };
  const canvas = record(value('canvas'));
  if (digest(canvas.first) && digest(canvas.second))
    out.canvas = canvas.first === canvas.second ? 'stable' : 'varied';
  const audio = record(value('audio'));
  if (digest(audio.hash))
    out.audio = {
      digestAvailable: true,
      ...(positive(audio.sampleRate, 384000) && Number.isInteger(audio.sampleRate)
        ? { sampleRate: audio.sampleRate }
        : {}),
    };
  const fonts = record(value('fonts'));
  if (
    positive(fonts.baseline) &&
    Array.isArray(fonts.measurements) &&
    fonts.measurements.length > 0 &&
    fonts.measurements.length <= 6 &&
    fonts.measurements.every(
      (item: unknown) => knownFonts.includes(record(item).name) && positive(record(item).width),
    ) &&
    new Set(fonts.measurements.map((item: any) => item.name)).size === fonts.measurements.length
  ) {
    out.fonts = {
      tested: fonts.measurements.length,
      differentFromBaseline: fonts.measurements.filter(
        (item: any) => Math.abs(item.width - fonts.baseline) > 0.1,
      ).length,
    };
  }
  const storage = record(value('storage'));
  if (positive(storage.quota)) {
    const quotaGiB = Number((storage.quota / 2 ** 30).toPrecision(3));
    out.storage = {
      quotaGiB,
      ...(number(storage.usage) && storage.usage <= storage.quota
        ? { usagePercent: Math.round((storage.usage / storage.quota) * 100) }
        : {}),
    };
  }
  const media = record(value('media'));
  if (knownCodecs.some((key) => ['probably', 'maybe', ''].includes(media[key])))
    out.media = {
      probably: knownCodecs.filter((key) => media[key] === 'probably'),
      maybe: knownCodecs.filter((key) => media[key] === 'maybe'),
    };
  const gpu = record(value('webgpu'));
  if (value('webgpu'))
    out.graphics = {
      adapterAvailable: true,
      ...(Array.isArray(gpu.features) && gpu.features.every(isReadableValue)
        ? { featureCount: Math.min(gpu.features.length, 24) }
        : {}),
    };
  const permissions = record(value('permissions'));
  if (
    knownPermissions.some((key) =>
      ['granted', 'prompt', 'denied', 'unsupported'].includes(permissions[key]),
    )
  )
    out.permissionStates = { granted: 0, prompt: 0, denied: 0, unsupported: 0 };
  if (out.permissionStates)
    for (const key of knownPermissions) {
      const state = permissions[key];
      if (['granted', 'prompt', 'denied', 'unsupported'].includes(state))
        out.permissionStates[state as keyof typeof out.permissionStates]++;
    }
  return out;
}

export function localInsights(observations: ObservationMap): Insight[] {
  const { value, comparable } = evidence(observations),
    facts = localInsightFacts(observations),
    rows: Insight[] = [];
  const add = (
    scene: Scene,
    id: Exclude<keyof typeof copy, 'connectionQualities'>,
    keys: string[],
    priority = 0,
    values: Record<string, string | number> = {},
  ) => rows.push({ scene, id, text: format(copy[id], values), evidenceKeys: keys, priority });
  const hints = record(value('uaHints')),
    uaSystem = system(value('ua')),
    hintSystem = system(hints.platform);
  if (
    comparable(['ua', 'uaHints']) &&
    uaSystem &&
    hintSystem &&
    !(uaSystem === 'Linux' && hintSystem === 'Android')
  )
    add(
      'identity',
      uaSystem === hintSystem ? 'hintsAligned' : 'hintsDifferent',
      ['ua', 'uaHints'],
      uaSystem === hintSystem ? 0 : 85,
      { system: uaSystem, uaSystem, hintSystem },
    );
  if (
    comparable(['ua', 'uaHints']) &&
    uaSystem === 'Windows' &&
    hintSystem === 'Windows' &&
    typeof hints.platformVersion === 'string' &&
    /^\d{1,3}\.\d+\.\d+$/.test(hints.platformVersion)
  ) {
    const major = Number(hints.platformVersion.split('.')[0]);
    if (major >= 13) add('identity', 'windows11Hints', ['ua', 'uaHints']);
    else if (major >= 1 && major <= 10) add('identity', 'windows10Hints', ['ua', 'uaHints']);
  }
  if (
    comparable(['ua', 'uaHints']) &&
    uaSystem === hintSystem &&
    hints.architecture === 'arm' &&
    hints.bitness === '64'
  ) {
    if (uaSystem === 'Windows') add('identity', 'windowsArmHints', ['ua', 'uaHints']);
    if (uaSystem === 'macOS') add('identity', 'macArmHints', ['ua', 'uaHints']);
  }
  const hintDetails = [
    ['32', '64'].includes(hints.bitness) ? format(copy.bits, { count: hints.bitness }) : '',
    hints.architecture === 'arm'
      ? copy.architectureArm
      : hints.architecture === 'x86'
        ? copy.architectureX86
        : '',
  ].filter(Boolean);
  if (
    hintDetails.length &&
    !(
      comparable(['ua', 'uaHints']) &&
      uaSystem === hintSystem &&
      ['Windows', 'macOS'].includes(uaSystem ?? '') &&
      hints.architecture === 'arm' &&
      hints.bitness === '64'
    )
  )
    add('identity', 'hintsDetail', ['uaHints'], 0, {
      details: hintDetails.join(english ? ', ' : '、'),
    });
  // The live page may quote a browser-reported model. This is not a brand/model
  // lookup, and localInsightFacts deliberately never forwards the string to AI.
  if (isReadableValue(hints.model) && hints.model.trim().length <= 96)
    add('identity', 'modelDeclared', ['uaHints'], 60, { model: hints.model.trim() });
  const worker = record(value('worker')),
    compared: string[] = [],
    different: string[] = [],
    workerKeys = ['worker'];
  for (const [key, field, label] of [
    ['platform', 'platform', 'fieldPlatform'],
    ['languages', 'languages', 'fieldLanguages'],
    ['ua', 'userAgent', 'fieldUa'],
    ['cpu', 'hardwareConcurrency', 'fieldCpu'],
  ] as const) {
    if (!comparable([key, 'worker']) || !hasValidProbeValue(key, worker[field])) continue;
    compared.push(key);
    workerKeys.push(key);
    if (JSON.stringify(value(key)) !== JSON.stringify(worker[field])) different.push(copy[label]);
  }
  if (different.length)
    add('identity', 'workerDifferent', workerKeys, 0, {
      fields: different.join(english ? ', ' : '、'),
    });
  else if (compared.length >= 2)
    add('identity', 'workerAligned', workerKeys, 0, { count: compared.length });
  const capabilities = record(value('capabilities'));
  const available = (
    ['webAssembly', 'webCodecs', 'webGPU', 'webTransport', 'serviceWorker'] as const
  ).filter((key) => capabilities[key] === true);
  if (available.length)
    add('identity', 'capabilities', ['capabilities'], 15, {
      example: copy[available[0]],
    });

  const screen = record(value('screen')),
    viewport = record(value('viewport')),
    input = record(value('input')),
    preferences = record(value('preferences'));
  if (facts.screen)
    add(
      'display',
      facts.screen.dprBand === 'dense' ? 'denseScreen' : 'normalScreen',
      ['screen'],
      facts.screen.dprBand === 'dense' ? 45 : 0,
      { dpr: screen.dpr },
    );
  if (
    comparable(['screen', 'viewport']) &&
    viewport.width < screen.width * 0.8 &&
    viewport.height < screen.height * 0.85
  )
    add('display', 'partialWindow', ['screen', 'viewport'], 55);
  if (
    positive(input.touchPoints, 100) &&
    Number.isInteger(input.touchPoints) &&
    input.fine === true &&
    input.hover === true
  )
    add('display', 'hybridInput', ['input'], 60);
  if (preferences.p3 === true && preferences.hdr === true)
    add('display', 'hdrP3', ['preferences'], 65);
  else if (preferences.p3 === true) add('display', 'p3', ['preferences'], 40);
  else if (preferences.hdr === true) add('display', 'hdr', ['preferences'], 45);
  if (preferences.reducedMotion === true)
    add(
      'display',
      preferences.dark === true ? 'quietPreferences' : 'reducedMotion',
      ['preferences'],
      25,
    );
  else if (preferences.dark === true) add('display', 'darkPreference', ['preferences'], 0);
  const readability = [
    preferences.forcedColors === true ? copy.forcedColors : '',
    preferences.highContrast === true ? copy.highContrast : '',
  ].filter(Boolean);
  if (readability.length)
    add('display', 'readabilityPreferences', ['preferences'], 35, {
      preferences: readability.join(english ? ', ' : '、'),
    });

  const cpu = value('cpu'),
    memory = value('memory');
  if (comparable(['cpu', 'memory']))
    add(
      'hardware',
      cpu >= 8 && memory >= 4 ? 'resources' : 'modestResources',
      ['cpu', 'memory'],
      0,
      { cpu, memory },
    );
  else {
    if (cpu !== undefined) add('hardware', 'cpuOnly', ['cpu'], 0, { cpu });
    if (memory !== undefined) add('hardware', 'memoryOnly', ['memory'], 0, { memory });
  }
  const renderer = record(value('webgl')).renderer;
  if (
    isReadableValue(renderer) &&
    /swiftshader|llvmpipe|software rasterizer|softpipe/i.test(renderer)
  )
    add('hardware', 'softwareGraphics', ['webgl'], 80);
  if (facts.graphics?.adapterAvailable)
    add('hardware', 'adapterResponded', ['webgpu'], 30, {
      features:
        facts.graphics.featureCount === undefined
          ? ''
          : format(copy.adapterFeatures, { count: facts.graphics.featureCount }),
    });
  if (facts.media) {
    if (facts.media.probably.length)
      add('hardware', 'mediaProbably', ['media'], 30, {
        formats: facts.media.probably.map((key) => copy[key]).join(english ? ', ' : '、'),
        maybe: facts.media.maybe.length
          ? format(copy.mediaMaybeSuffix, {
              formats: facts.media.maybe.map((key) => copy[key]).join(english ? ', ' : '、'),
            })
          : '',
      });
    else if (facts.media.maybe.length)
      add('hardware', 'mediaMaybe', ['media'], 15, {
        formats: facts.media.maybe.map((key) => copy[key]).join(english ? ', ' : '、'),
      });
    else if (knownCodecs.every((key) => record(value('media'))[key] === ''))
      add('hardware', 'mediaNone', ['media'], 20);
  }
  if (facts.canvas)
    add('hardware', facts.canvas === 'stable' ? 'canvasStable' : 'canvasVaried', ['canvas'], 0);
  const audio = record(value('audio'));
  if (facts.audio)
    add('hardware', 'audioDigest', ['audio'], 20, {
      rate: facts.audio.sampleRate
        ? format(copy.audioRateSuffix, { rate: facts.audio.sampleRate })
        : '',
    });
  else if (positive(audio.sampleRate, 384000) && Number.isInteger(audio.sampleRate))
    add('hardware', 'audioRate', ['audio'], 0, { rate: audio.sampleRate });
  if (facts.fonts)
    add(
      'hardware',
      facts.fonts.differentFromBaseline ? 'fontDifference' : 'fontSame',
      ['fonts'],
      15,
      { tested: facts.fonts.tested, different: facts.fonts.differentFromBaseline },
    );
  if (facts.storage) {
    const storage = record(value('storage'));
    const exponent =
      storage.quota >= 2 ** 30
        ? 3
        : storage.quota >= 2 ** 20
          ? 2
          : storage.quota >= 2 ** 10
            ? 1
            : 0;
    const quota = Number((storage.quota / 1024 ** exponent).toPrecision(3));
    const used =
      storage.usage > 0 && storage.usage / storage.quota < 0.01
        ? copy.storageUsedTiny
        : format(copy.storageUsed, { percent: facts.storage.usagePercent ?? 0 });
    add(
      'hardware',
      facts.storage.usagePercent === undefined ? 'storageQuota' : 'storageRoom',
      ['storage'],
      10,
      { quota, unit: ['B', 'KiB', 'MiB', 'GiB'][exponent], used },
    );
  } else if (record(value('storage')).quota === 0) add('hardware', 'storageZero', ['storage'], 35);

  const privacy = record(value('privacy'));
  const signals = [
    privacy.gpc === true ? copy.gpc : '',
    ['1', 'yes'].includes(privacy.dnt) ? copy.dnt : '',
  ].filter(Boolean);
  if (signals.length)
    add('privacy', 'privacyIntent', ['privacy'], 0, {
      signals: signals.join(english ? ', ' : '、'),
    });
  if (privacy.cookieEnabled === false) add('privacy', 'cookieOff', ['privacy'], 30);
  else if (privacy.cookieEnabled === true) add('privacy', 'cookieOn', ['privacy'], 0);
  if (facts.permissionStates) {
    const counts = facts.permissionStates;
    if (counts.granted) add('privacy', 'permissionsGranted', ['permissions'], 40, counts);
    else if (counts.denied)
      add(
        'privacy',
        counts.prompt ? 'permissionsDeniedPrompt' : 'permissionsDenied',
        ['permissions'],
        20,
        counts,
      );
    else if (counts.prompt) add('privacy', 'permissionsPrompt', ['permissions'], 0, counts);
    else if (counts.unsupported) add('privacy', 'permissionsUnsupported', ['permissions']);
  }
  const connection = record(value('connection'));
  if (connection.saveData === true) add('privacy', 'saveData', ['connection'], 30);
  if (['slow-2g', '2g', '3g', '4g'].includes(connection.effectiveType)) {
    const type = connection.effectiveType;
    if (type === '4g') add('privacy', 'connectionFast', ['connection']);
    else
      add('privacy', 'connection', ['connection'], 0, {
        quality: copy.connectionQualities[type as keyof typeof copy.connectionQualities],
      });
  }
  return rows;
}

export function localAnalysis(scene: string, observations: ObservationMap): string[] {
  return localInsights(observations)
    .filter((row) => row.scene === scene)
    .map((row) => row.text);
}
export function localProfileInsights(observations: ObservationMap): LocalProfileInsight[] {
  return localInsights(observations)
    .filter((row) => row.priority > 0)
    .map(({ scene, ...row }) => row);
}
