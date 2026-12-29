import { formatPhrase, english, sentenceGap } from '../config/locale';
import { deviceAssessment } from './device-assessment';
import type { ObservationMap } from '../contracts';
import { evaluate } from '../rules';
import { systemFamily, systemConflict, type SystemFamily } from './identity-signals';
import { networkSignals, networkSummary } from './network-analysis';
import { localInsights } from './local-analysis';
import { graphicsModel } from './graphics-model';
import { locationComparison } from './location-comparison';
import { geolocationPlaceLines, hasVirtualCameraLabel } from './permission-analysis';
import { hasUsableValue, isReadableValue } from './observations';
import copyZh from '../../content/locales/zh-CN/scenes/profile-analysis.json';
import copyEn from '../../content/locales/en/scenes/profile-analysis.json';
import { languageLabel } from './language-label';
import { timezoneLabel } from './timezone-label';
const copy = english ? copyEn : copyZh;

type BrowserFamily =
  | 'Chrome'
  | 'Edge'
  | 'Firefox'
  | 'Safari'
  | 'Opera'
  | 'Samsung Internet'
  | 'Other';
type GraphicsFamily = keyof typeof copy.graphics;
export interface CoarseProfileFacts {
  browserFamily?: BrowserFamily;
  systemFamily?: SystemFamily;
  graphicsClass?: 'mobile' | 'desktop' | 'software' | 'other';
  graphicsFamily?:
    | 'adreno'
    | 'mali'
    | 'powervr'
    | 'tegra'
    | 'nvidia'
    | 'amd'
    | 'intel'
    | 'apple'
    | 'software'
    | 'other';
}
const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
const validTime = (value: unknown): value is string =>
  typeof value === 'string' && Number.isFinite(Date.parse(value));
const valid = (o: ObservationMap, key: string) =>
  hasUsableValue(o[key], key) && validTime(o[key]?.observedAt);
const value = (o: ObservationMap, key: string) => (valid(o, key) ? o[key].value : undefined);
const render = formatPhrase;
const sameSample = (o: ObservationMap, keys: string[]) =>
  keys.every((key) => valid(o, key)) &&
  keys.every((key) => o[key].snapshotId === o[keys[0]].snapshotId) &&
  Math.max(...keys.map((key) => Date.parse(o[key].observedAt))) -
    Math.min(...keys.map((key) => Date.parse(o[key].observedAt))) <=
    5000;

function browserFamily(ua: string): BrowserFamily {
  // Chromium-derived browsers include Chrome in their UA; their own marker wins.
  if (/Edg(?:e|A|iOS)?\//.test(ua)) return 'Edge';
  if (/SamsungBrowser\//.test(ua)) return 'Samsung Internet';
  if (/(?:OPR|OPiOS|Opera)\//.test(ua)) return 'Opera';
  if (/(?:Firefox|FxiOS)\//.test(ua)) return 'Firefox';
  if (/(?:Chrome|CriOS)\//.test(ua)) return 'Chrome';
  if (/Version\/.+Safari\//.test(ua)) return 'Safari';
  return 'Other';
}
function graphicsFamily(renderer: unknown): GraphicsFamily | undefined {
  if (!isReadableValue(renderer)) return undefined;
  if (/SwiftShader|llvmpipe|Software Rasterizer/i.test(renderer)) return 'software';
  if (/Adreno/i.test(renderer)) return 'qualcomm';
  if (/Mali/i.test(renderer)) return 'arm';
  if (/PowerVR/i.test(renderer)) return 'powervr';
  if (/Tegra/i.test(renderer)) return 'tegra';
  if (/NVIDIA|GeForce/i.test(renderer)) return 'nvidia';
  if (/Radeon/i.test(renderer)) return 'amd';
  if (/Intel/i.test(renderer)) return 'intel';
  if (/Apple/i.test(renderer)) return 'apple';
  return 'other';
}
export function coarseProfileFacts(o: ObservationMap): CoarseProfileFacts {
  const ua = value(o, 'ua'),
    platform = value(o, 'platform');
  // navigator.platform is a compatibility token. Android commonly reports
  // Linux; after raw UA redaction that token must not become a Linux device.
  const system =
    typeof ua === 'string'
      ? (deviceAssessment(o)?.family ??
        systemFamily(ua, typeof platform === 'string' ? platform : ''))
      : undefined;
  const graphics = graphicsFamily(record(value(o, 'webgl')).renderer);
  return {
    ...(typeof ua === 'string' ? { browserFamily: browserFamily(ua) } : {}),
    ...(system && !systemConflict(o) ? { systemFamily: system } : {}),
    ...(graphics
      ? {
          graphicsFamily:
            graphics === 'qualcomm' ? 'adreno' : graphics === 'arm' ? 'mali' : graphics,
          graphicsClass:
            graphics === 'software'
              ? 'software'
              : ['qualcomm', 'arm', 'powervr', 'tegra'].includes(graphics)
                ? 'mobile'
                : ['nvidia', 'amd', 'intel'].includes(graphics)
                  ? 'desktop'
                  : 'other',
        }
      : {}),
  };
}

/** A joined, local-only hypothesis. Never copies raw UA, IP, coordinates or media
 * labels into prose. Explicit browser model/place labels remain local and are
 * removed with their source evidence on recovery/export. Joined clues must be sampled
 * within its rule's time window; redacted recovery cannot reconstruct an identity.
 */
export function profileAnalysis(o: ObservationMap, rejected: readonly string[] = []): string[] {
  const findings = evaluate(o),
    has = (id: string) => findings.some((f) => f.id === id);
  const coarse = coarseProfileFacts(o);
  const conflict = systemConflict(o);
  const graphics = rejected.includes('graphics')
    ? undefined
    : graphicsFamily(record(value(o, 'webgl')).renderer);
  const graphicsName = graphics ? copy.graphicsNames[graphics] : '';
  const graphicsSummary = render(copy.device.graphicsOnly, {
    graphics: !english && /^[A-Za-z0-9]/.test(graphicsName) ? ` ${graphicsName}` : graphicsName,
  });
  const device = rejected.includes('device')
    ? undefined
    : has('desktopMobile') && !rejected.includes('graphics')
      ? 'desktopMobile'
      : has('likelyPhone')
        ? 'phone'
        : has('likelyTablet')
          ? 'tablet'
          : has('desktopInput')
            ? 'desktop'
            : undefined;
  const core = device === 'desktopMobile' ? ['ua', 'input', 'webgl'] : ['ua', 'input', 'viewport'];
  const system =
    coarse.systemFamily && coarse.systemFamily !== 'Other'
      ? english
        ? ` running ${coarse.systemFamily}`
        : ` ${coarse.systemFamily} `
      : '';
  const browser =
    coarse.browserFamily && coarse.browserFamily !== 'Other'
      ? copy.browser[coarse.browserFamily]
      : undefined;
  const assessment = deviceAssessment(
    rejected.includes('graphics')
      ? Object.fromEntries(Object.entries(o).filter(([key]) => key !== 'webgl'))
      : o,
  );
  const detailedDevice =
    assessment &&
    !['conflict'].includes(assessment.kind) &&
    !(assessment.kind === 'androidLinux' && assessment.lines.length === 1) &&
    assessment.lines.length;
  const lines: string[] = [];
  if (rejected.includes('device')) {
    // A visitor's correction does not alter the recorded fields, but it does
    // stop those fields being replayed as an accepted personal conclusion.
  } else if (detailedDevice) {
    lines.push(...assessment!.lines);
    if (graphics && sameSample(o, ['ua', 'input', 'webgl'])) {
      const model = graphicsModel(record(value(o, 'webgl')).renderer);
      lines[lines.length - 1] +=
        sentenceGap + (model ? render(copy.graphicsModel, { model }) : copy.graphics[graphics]);
    }
  } else if (device) {
    const model = graphicsModel(record(value(o, 'webgl')).renderer);
    const graphicsClause =
      graphics && sameSample(o, [...new Set([...core, 'webgl'])])
        ? model
          ? render(copy.graphicsModel, { model })
          : copy.graphics[graphics]
        : '';
    lines.push(
      render(
        device === 'desktopMobile' ? copy.device.desktopMobileConclusion : copy.device.conclusion,
        {
          device: render(copy.device[device], { system }),
          browser: browser ? render(copy.device.browser, { browser }) : copy.device.unknownBrowser,
          graphics: graphicsClause,
          evidence:
            device === 'desktopMobile'
              ? copy.device.desktopMobileEvidence
              : device === 'phone'
                ? copy.device.phoneEvidence
                : device === 'tablet'
                  ? copy.device.tabletEvidence
                  : copy.device.desktopEvidence,
        },
      ),
    );
  } else if (coarse.systemFamily && coarse.systemFamily !== 'Other') {
    lines.push(
      render(browser ? copy.device.identityWithBrowser : copy.device.identityOnly, {
        system: coarse.systemFamily,
        browser: browser ?? '',
      }),
    );
  } else if (browser) lines.push(render(copy.device.browserOnly, { browser }));
  else if (graphics) lines.push(graphicsSummary);
  if (conflict && !rejected.includes('device'))
    lines.push(
      render(
        rejected.includes('privacy')
          ? copy.systemConflictObserved
          : conflict.source === 'hints'
            ? copy.systemConflictHints
            : copy.systemConflictWorker,
        conflict,
      ),
    );
  // A valid software renderer remains informative even when no device class fits.
  if (
    !device &&
    !rejected.includes('device') &&
    graphics &&
    graphics !== 'other' &&
    (browser || (coarse.systemFamily && coarse.systemFamily !== 'Other')) &&
    valid(o, 'ua') &&
    sameSample(o, ['ua', 'webgl'])
  )
    lines[0] += sentenceGap + graphicsSummary;

  const languages = value(o, 'languages') as string[] | undefined;
  if (
    !rejected.includes('display') &&
    !rejected.includes('device') &&
    device === 'desktop' &&
    sameSample(o, ['input', 'viewport'])
  ) {
    const viewport = record(value(o, 'viewport')),
      input = record(value(o, 'input'));
    if (
      typeof viewport.width === 'number' &&
      viewport.width >= 1600 &&
      typeof viewport.height === 'number' &&
      input.fine === true &&
      input.hover === true
    )
      lines.push(
        render(copy.workspace, {
          width: viewport.width,
          height: viewport.height,
          touch:
            typeof input.touchPoints === 'number' && input.touchPoints > 0
              ? copy.workspaceTouch
              : '',
        }),
      );
  }
  const timezone = value(o, 'timezone');
  const languageName = languages?.[0] ? languageLabel(languages[0]) : '';
  let habits = rejected.includes('locale')
    ? ''
    : has('chineseLocale')
      ? copy.locale
      : sameSample(o, ['languages', 'timezone'])
        ? render(copy.localeOnly, {
            languageName,
            timezoneName: timezoneLabel(String(timezone), o.timezone.observedAt),
          })
        : languageName
          ? render(copy.languageOnly, { languageName })
          : '';
  if (
    habits &&
    !rejected.includes('display') &&
    sameSample(o, ['languages', 'timezone', 'preferences'])
  ) {
    const preferences = record(value(o, 'preferences'));
    // Carry the invitation through the same-sample display preferences.
    // Never imply a colour or a motion setting that was not reported.
    if (preferences.dark === true)
      habits +=
        sentenceGap + (preferences.reducedMotion === true ? copy.darkStillCard : copy.darkCard);
    else if (preferences.reducedMotion === true) habits += sentenceGap + copy.stillCard;
  }
  const comparison =
    valid(o, 'geolocation') && !rejected.includes('location') ? locationComparison(o) : undefined;
  const route = rejected.includes('network')
    ? undefined
    : networkSummary(
        o,
        comparison?.distanceKm !== undefined &&
          comparison.distanceKm < 100 &&
          comparison.minSeparationKm === 0,
      );
  // Keep a joined narrative rather than replaying every chapter. Detailed
  // endpoint/flag status paragraphs remain in the network chapter.
  if (habits) lines.push(habits);
  if (route) lines.push(route);
  else if (!rejected.includes('network') && (o.network || o.networkRoutes))
    lines.push(copy.networkMissing);

  const extra: string[] = [];
  if (!rejected.includes('privacy') && has('workerMismatch') && !conflict)
    extra.push(copy.workerMismatch);
  if (!rejected.includes('privacy') && has('canvasVaries')) extra.push(copy.canvasVaries);
  // Stable rendering and pixel-ratio explanations already had their chapters.
  // Only contradictions or an actual declared model add to the final portrait.
  const supplements = localInsights(o)
    .filter(
      (x) =>
        [
          'modelDeclared',
          'windows11Hints',
          'windows10Hints',
          'windowsArmHints',
          'macArmHints',
        ].includes(x.id) &&
        !rejected.includes('device') &&
        !conflict,
    )
    .sort((a, b) => b.priority - a.priority)
    .slice(0, 3);
  // Supplement the conclusion with a few distinct observations. Joining every
  // hardware/display detail made this a dense replay of the earlier chapters.
  if (extra.length) lines.push(extra.join(sentenceGap));
  lines.push(...supplements.map((x) => x.text));
  const permissions: string[] = [];
  if (valid(o, 'geolocation') && !rejected.includes('location')) {
    const place = geolocationPlaceLines(o);
    permissions.push(...(place.length ? place : [copy.location]));
    if (!rejected.includes('network') && comparison?.sourceHint) {
      permissions.push(...comparison.lines.slice(0, 2));
    } else if (!rejected.includes('network') && comparison?.distanceKm !== undefined) {
      const distance = comparison.lines[0];
      const conclusion =
        comparison.confidence.level === 'conditional'
          ? copy.locationFar
          : comparison.confidence.level === 'possible'
            ? copy.locationPossible
            : copy.locationNear;
      permissions[permissions.length - 1] += sentenceGap + distance + sentenceGap + conclusion;
    } else if (
      !rejected.includes('network') &&
      comparison?.confidence.level === 'conflict' &&
      !(route && networkSignals(o).geoConflict)
    )
      permissions[permissions.length - 1] += sentenceGap + comparison.lines[0];
  }
  const camera = valid(o, 'camera') && !rejected.includes('camera'),
    microphone = valid(o, 'microphone') && !rejected.includes('microphone');
  if (camera && hasVirtualCameraLabel(o)) {
    const softwareNearby =
      graphics === 'software' &&
      Math.abs(Date.parse(o.camera.observedAt) - Date.parse(o.webgl.observedAt)) <= 30 * 60 * 1000;
    permissions.push(softwareNearby ? copy.softwareVirtualCamera : copy.virtualCamera);
    if (microphone) permissions.push(copy.microphone);
  } else if (camera || microphone)
    permissions.push(
      camera && microphone ? copy.mediaBoth : camera ? copy.camera : copy.microphone,
    );
  lines.push(...permissions);
  // A missing device classification is not the opening of an otherwise useful
  // portrait. Keep the unknown explanation only when there is nothing to tell.
  if (!lines.length && !rejected.length) lines.push(copy.device.unknown);

  const meaningful =
    Number(!rejected.includes('device') && (!!device || !!browser || !!graphics)) +
    Number(!!habits) +
    Number(!!route) +
    Number(extra.length > 0 || supplements.length > 0) +
    Number(permissions.length > 0);
  const privacy = record(value(o, 'privacy'));
  const privacySignals = [privacy.gpc === true ? 'GPC' : '', privacy.dnt === '1' ? 'DNT' : '']
    .filter(Boolean)
    .join(english ? ', ' : '、');
  if (meaningful >= 2)
    lines.push(
      // Network paragraphs already explain the limits of their own claims.
      [
        !route && (device || browser || graphics) ? copy.localCaveat : '',
        has('privacySignal') && privacySignals
          ? render(copy.privacySummary, { signals: privacySignals })
          : '',
        device ? copy.warning : copy.partialWarning,
      ]
        .filter(Boolean)
        .join(sentenceGap),
    );
  else if (lines.length || !rejected.length) lines.push(copy.limitedWarning);
  return english ? lines.map((line) => line.trim()) : lines;
}
