import { uiLocale, english, sentenceGap } from '../config/locale';
import { locationComparison } from './location-comparison';
import { networkContext } from './network-context';
import { networkSignals } from './network-analysis';
import { graphicsModel } from './graphics-model';
import { deviceAssessment } from './device-assessment';
import { newId, SafeFact, PERMISSIONS, NarrationSchema, isPermissionAiStage } from '../contracts';
import type { ObservationMap, Finding, HistoryBlock, Narration, AiInput } from '../contracts';
import { content, interpolate, type SceneId } from './content';
import {
  hasUsableValue,
  networkGeography,
  isReadableValue as readable,
  isFiniteNumber as number,
} from './observations';
import {
  isRenderableNarration,
  validSceneReferences,
  sceneAnalysisContractIssue,
} from './narration';
import { coarseProfileFacts, profileAnalysis } from './profile-analysis';
import { aiNetworkFacts } from './ai-network-facts';
import permissionCopyZh from '../../content/locales/zh-CN/scenes/permission-analysis.json';
import permissionCopyEn from '../../content/locales/en/scenes/permission-analysis.json';
import { aiPermissionFacts } from './ai-permission-facts';
import { advertisingProfile } from './advertising-profile';
import { localInsightFacts, localInsights, localProfileInsights } from './local-analysis';
import { alternativeLanguage, languageLabel } from './language-label';
import { timezoneLabel } from './timezone-label';
import { networkAnalysis } from './network-analysis';
import { evaluate } from '../rules';
import { isPrivateOrLoopback } from '../network/address';
import { geolocationPlaceLines, permissionAnalysis } from './permission-analysis';
import { systemConflict } from './identity-signals';
import {
  guessTopics,
  normalizeRejected,
  feedbackLine,
  touchesRejectedGuess,
} from './guess-feedback';
import type { GuessTopic } from '../contracts';
const permissionCopy = english ? permissionCopyEn : permissionCopyZh;
export { isReadableNarration } from './narration';
export interface ComposeContext {
  mode?: 'standard' | 'ai';
  seed?: number;
  aiEverSent?: boolean;
  rejectedGuesses?: GuessTopic[];
}
const usable = (o: ObservationMap, key: string) => hasUsableValue(o[key], key);
function variantIndex(scene: string, seed: number, count: number) {
  let hash = seed >>> 0;
  for (const c of scene) hash = Math.imul(hash ^ c.charCodeAt(0), 16777619) >>> 0;
  return hash % count;
}
export function compose(
  scene: SceneId,
  o: ObservationMap,
  findings: Finding[],
  ai?: Narration,
  context: ComposeContext = {},
): HistoryBlock {
  const chapter = content.chapters.find((c) => c.id === scene);
  const observations = (
    chapter
      ? chapter.keys
      : scene === 'summary'
        ? Object.keys(o)
        : scene === 'permissions_summary'
          ? [...PERMISSIONS]
          : scene === 'network'
            ? ['network', 'webrtc', 'networkRoutes']
            : [scene]
  )
    .map((k) => o[k])
    .filter(Boolean);
  const v = (k: string): any => (usable(o, k) ? o[k].value : undefined);
  const scopedFindings =
    scene === 'privacy' || scene === 'summary'
      ? findings
      : findings.filter((f) => f.evidenceIds.some((id) => observations.some((x) => x.id === id)));
  const finding =
    scopedFindings.find((f) => f.assessment === 'mismatch') ||
    scopedFindings.find((f) => f.assessment === 'unusual') ||
    scopedFindings.find((f) =>
      ['likelyPhone', 'likelyTablet', 'desktopInput', 'chineseLocale'].includes(f.id),
    ) ||
    scopedFindings.find((f) => f.id === 'noConflict') ||
    scopedFindings.find((f) => f.id === 'insufficientEvidence') ||
    scopedFindings[0];
  const copy = content.variants;
  // Recheck combination hypotheses against the values actually present. A saved
  // finding is not permission to reconstruct evidence omitted from a report.
  const verifiedFindings = evaluate(o);
  const hasFinding = (id: string) => verifiedFindings.some((f) => f.id === id);
  const body = (id: string) => (content.findings as Record<string, { body: string }>)[id].body;
  const permissionAttempts = PERMISSIONS.filter(
    (k) => o[k]?.probeId === k && o[k].status !== 'skipped',
  );
  const attempted = permissionAttempts.length;
  const completed = PERMISSIONS.filter((k) => usable(o, k)).length;
  const permissionCounts = { attempted, completed, unattempted: PERMISSIONS.length - attempted };
  const completedWithoutValues =
    attempted > completed &&
    permissionAttempts.every((kind) => ['ok', 'partial'].includes(o[kind].status));
  const recordedPermissionSummary = completedWithoutValues
    ? [
        interpolate(copy.permissionsCompletedRecord, permissionCounts),
        completed > 0
          ? interpolate(copy.permissionsCurrentReadable, permissionCounts)
          : copy.permissionsNoCurrentReadings,
        ...(permissionCounts.unattempted
          ? [interpolate(copy.permissionsUnattempted, permissionCounts)]
          : []),
        permissionAttempts.some((kind) => o[kind].reasonCode === 'omitted_on_restore')
          ? copy.permissionsOmittedResults
          : copy.permissionsUnreadableResults,
      ].join(sentenceGap)
    : '';
  const platform = v('platform');
  const viewport = v('viewport');
  const input = v('input');
  const language = v('languages')?.[0];
  const timezone = v('timezone');
  const gpu = v('webgl')?.renderer;
  const model = graphicsModel(gpu);
  const languageName = readable(language) ? languageLabel(language) : '';
  const localeComparable =
    usable(o, 'languages') &&
    usable(o, 'timezone') &&
    o.languages.snapshotId === o.timezone.snapshotId &&
    Number.isFinite(Date.parse(o.languages.observedAt)) &&
    Number.isFinite(Date.parse(o.timezone.observedAt)) &&
    Math.abs(Date.parse(o.languages.observedAt) - Date.parse(o.timezone.observedAt)) <= 5000;
  const localeInsight = hasFinding('chineseLocale')
    ? body('chineseLocale')
    : languageName
      ? interpolate(localeComparable ? copy.localePreference : copy.languagePreference, {
          languageName,
          timezoneName: readable(timezone) ? timezoneLabel(timezone, o.timezone.observedAt) : '',
        })
      : copy.localeUncombined;
  const ua = v('ua');
  const system =
    typeof ua !== 'string'
      ? undefined
      : /iPhone|iPad/i.test(ua)
        ? 'iOS / iPadOS'
        : /Android/i.test(ua)
          ? 'Android'
          : /Windows NT/i.test(ua)
            ? 'Windows'
            : /Macintosh/i.test(ua)
              ? 'macOS'
              : /Linux|X11/i.test(ua)
                ? 'Linux'
                : undefined;
  const browser =
    typeof ua !== 'string'
      ? undefined
      : /Edg(?:e|A|iOS)?\//.test(ua)
        ? 'Edge'
        : /SamsungBrowser\//.test(ua)
          ? 'Samsung Internet'
          : /OPR\//.test(ua)
            ? 'Opera'
            : /(?:Chrome|CriOS)\//.test(ua)
              ? copy.chromeLabel
              : /(?:Firefox|FxiOS)\//.test(ua)
                ? 'Firefox'
                : /Version\/.+Safari\//.test(ua)
                  ? 'Safari'
                  : undefined;
  const identityLine = systemConflict(o)
    ? browser
      ? interpolate(copy.identityConflictedBrowser, { browser })
      : copy.identityConflicted
    : system
      ? interpolate(browser ? copy.identityObserved : copy.identitySystemOnly, { system, browser })
      : copy.identityUnknown;
  const inputLine =
    !number(input?.touchPoints) || !Number.isInteger(input.touchPoints)
      ? input
        ? copy.inputPartial
        : copy.inputUnknown
      : input.touchPoints > 0
        ? copy.touchPresent
        : copy.touchAbsent;
  const deviceFinding = ['likelyPhone', 'likelyTablet', 'desktopInput', 'desktopMobile'].find(
    hasFinding,
  );
  const preferences = v('preferences');
  const preferencesLine = !preferences
    ? copy.preferencesUnknown
    : [
        typeof preferences.dark === 'boolean'
          ? preferences.dark
            ? copy.preferencesDark
            : copy.preferencesLight
          : copy.preferencesObserved,
        preferences.reducedMotion === true ? copy.preferencesReducedMotion : '',
      ]
        .filter(Boolean)
        .join(' ');
  const cpu = v('cpu'),
    memory = v('memory');
  const hardwareInsight = !readable(gpu)
    ? copy.gpuUnknown
    : /SwiftShader|llvmpipe|Software Rasterizer/i.test(gpu)
      ? copy.hardwareSoftware
      : /Tegra/i.test(gpu)
        ? copy.hardwareTegra
        : /Adreno|Mali|PowerVR/i.test(gpu)
          ? copy.hardwareMobile
          : /NVIDIA|GeForce|Radeon|Intel.*(?:HD|UHD|Iris|Arc)/i.test(gpu)
            ? copy.hardwareDesktop
            : copy.hardwareUnknown;
  const hardwareCapacityLine = interpolate(
    cpu && memory
      ? copy.hardwareCapacity
      : cpu
        ? copy.hardwareCpu
        : memory
          ? copy.hardwareMemory
          : copy.hardwareCapacityUnknown,
    { cpu, memory },
  );
  const privateIngress = isPrivateOrLoopback(v('network')?.ip);
  const geo = privateIngress ? {} : networkGeography(v('network'));
  let country = geo.country;
  if (country) {
    try {
      country = new Intl.DisplayNames([uiLocale], { type: 'region' }).of(country) || country;
    } catch {
      /* Keep a valid ISO code if region names are unavailable. */
    }
  }
  const networkVars = { country, timezone, networkTimezone: geo.timezone };
  const networkInsight = hasFinding('publicRouteMismatch')
    ? body('publicRouteMismatch')
    : hasFinding('publicRouteFork')
      ? body('publicRouteFork')
      : privateIngress
        ? copy.networkPrivateIngress
        : !v('network')
          ? copy.networkMissing
          : hasFinding('networkLocale')
            ? interpolate(copy.networkLocaleObserved, networkVars)
            : hasFinding('networkTimezone')
              ? interpolate(copy.networkTimezoneObserved, networkVars)
              : !geo.country && !geo.timezone
                ? copy.networkGeoUnknown
                : copy.networkNoComparison;
  const networkLocationLine =
    privateIngress || !v('network')
      ? copy.networkLocationUnavailable
      : interpolate(
          country
            ? geo.timezone
              ? copy.networkCountryTimezone
              : copy.networkCountry
            : geo.timezone
              ? copy.networkTimezoneOnly
              : copy.networkBoundary,
          networkVars,
        );
  const vars = {
    identityLine,
    displayInsight: deviceFinding ? body(deviceFinding) : inputLine,
    localeInsight,
    hardwareInsight,
    hardwareCapacityLine,
    networkInsight,
    networkLocationLine,
    networkBoundaryLine: o.webrtc ? copy.networkWebrtcBoundary : copy.networkBoundary,
    platformLine: readable(platform)
      ? interpolate(copy.platformObserved, { platform: platform.trim() })
      : copy.platformUnknown,
    viewportLine: viewport
      ? interpolate(copy.viewportObserved, { viewport: `${viewport.width} × ${viewport.height}` })
      : copy.viewportUnknown,
    inputLine,
    preferencesLine,
    languageLine: readable(language)
      ? interpolate(copy.languageObserved, { language })
      : copy.languageUnknown,
    timezoneLine: readable(timezone)
      ? interpolate(copy.timezoneObserved, { timezone })
      : copy.timezoneUnknown,
    gpuLine: !readable(gpu)
      ? copy.gpuUnknown
      : model
        ? interpolate(copy.gpuModel, { model })
        : gpu.length > 46 || /^ANGLE\s*\(/i.test(gpu)
          ? copy.gpuLong
          : interpolate(copy.gpuObserved, { gpu: gpu.trim() }),
    findingLine: finding
      ? ((content.findings as Record<string, { body: string }>)[finding.claimKey]?.body ??
        copy.inconclusive)
      : copy.inconclusive,
    permissionLine: usable(o, scene)
      ? o[scene]?.status === 'partial'
        ? copy.permissionPartial
        : copy.permissionComplete
      : ['ok', 'partial'].includes(o[scene]?.status)
        ? copy.permissionNoValue
        : interpolate(copy.permissionMissing, {
            status: (content.task as Record<string, string>)[o[scene]?.status] || copy.unfinished,
          }),
    count: Object.keys(o).length,
    available: Object.keys(o).filter((key) => usable(o, key)).length,
    dataBoundary:
      context.mode === 'ai'
        ? copy.aiBoundary
        : context.aiEverSent
          ? copy.priorAiBoundary
          : copy.localBoundary,
    networkMissing: copy.networkMissing,
    networkFindingLine: scopedFindings.some((f) => f.id === 'networkTimezone')
      ? content.findings.networkTimezone.body
      : copy.networkNoComparison,
    permissionsSummary:
      attempted === 0
        ? copy.summaryNoPermissions
        : completedWithoutValues
          ? recordedPermissionSummary
          : interpolate(
              completed === attempted
                ? attempted === PERMISSIONS.length
                  ? copy.permissionsAllReadableSummary
                  : copy.permissionsReadableSummary
                : attempted === PERMISSIONS.length
                  ? completed > 0
                    ? copy.permissionsAllSummary
                    : copy.permissionsAllNoReadable
                  : completed > 0
                    ? copy.permissionsSummary
                    : copy.permissionsNoneReadable,
              permissionCounts,
            ),
  };
  const s = content.scenes[scene] as {
    lead: string;
    lines: string[];
    leadVariants?: string[];
    missing?: { lead: string; lines: string[] };
  };
  const missing = !!s.missing && !observations.some((x) => usable(o, x.probeId));
  const branch = missing ? s.missing! : s;
  const leads = [branch.lead, ...(!missing ? (s.leadVariants ?? []) : [])];
  const lead =
    scene === 'permissions_summary' && (completed === 0 || completedWithoutValues)
      ? attempted === 0
        ? copy.permissionsNoneLead
        : completedWithoutValues
          ? copy.permissionsRecordedLead
          : copy.permissionsFailedLead
      : leads[variantIndex(scene, context.seed ?? 0, leads.length)];
  const permissionLines = permissionAnalysis(scene, o);
  if (permissionLines.length && o[scene]?.status === 'partial')
    permissionLines.unshift(copy.permissionPartial);
  let baseLines = branch.lines.map((t) => interpolate(t, vars));
  const assessed = scene === 'identity' ? deviceAssessment(o) : undefined;
  let localLines = !missing
    ? localInsights(o)
        .filter((insight) => insight.scene === scene)
        .filter(
          (insight) =>
            scene !== 'identity' ||
            !system ||
            !['hintsAligned', 'workerAligned'].includes(insight.id),
        )
        .filter(
          (insight) =>
            !assessed?.lines.length || !['hintsAligned', 'hintsDifferent'].includes(insight.id),
        )
        .map((insight) => insight.text)
    : [];
  // The table retains the compatibility platform and original locale tags.
  // Once the spoken conclusion explains them, do not read them out a second time.
  if (scene === 'identity' && !missing) {
    if (system) baseLines = [identityLine];
    else if (localLines.length) baseLines = readable(platform) ? [vars.platformLine] : [];
  }
  if (scene === 'locale' && !missing) {
    baseLines = languageName ? [localeInsight] : [vars.timezoneLine];
    const next = alternativeLanguage(v('languages') ?? []);
    if (next) baseLines.push(interpolate(copy.languageAlternative, { first: languageName, next }));
    else if (languageName && localeComparable && !hasFinding('chineseLocale'))
      baseLines.push(copy.localeClock);
  }
  if (scene === 'hardware' && !missing) {
    // The detailed local analysis owns capacity readings. Do not repeat the
    // same missing renderer or CPU/memory explanation in generic framing.
    baseLines = readable(gpu)
      ? [model ? vars.gpuLine : vars.gpuLine + sentenceGap + hardwareInsight]
      : localLines.length
        ? []
        : [copy.gpuUnknown];
    if (readable(gpu) && hardwareInsight === copy.hardwareSoftware) {
      const duplicate = localProfileInsights(o).find(
        (insight) => insight.id === 'softwareGraphics',
      )?.text;
      localLines = localLines.filter((line) => line !== duplicate);
    }
    if (!localLines.length && !readable(gpu)) baseLines.push(copy.hardwareRemainingLine);
  }
  // Detailed display analysis already explains preferences; repeating the same
  // setting in the framing creates two consecutive versions of one observation.
  if (scene === 'display' && !missing) {
    const observed = [
      ...(deviceFinding || number(input?.touchPoints) ? [vars.displayInsight] : []),
      // The device guess already explains the window clue. Its exact dimensions
      // remain in the observations table; speak them when they are the finding.
      ...(viewport && !deviceFinding ? [vars.viewportLine] : []),
    ];
    baseLines = observed.length || localLines.length ? observed : baseLines;
  }
  if (scene === 'permissions_summary' && attempted === 0)
    baseLines = [vars.permissionsSummary, copy.permissionsNoneBoundary];
  // The findings cards retain the full cross-check. When this chapter has its
  // own privacy analysis, do not replay the device guess from the display scene.
  if (scene === 'privacy' && localLines.length) baseLines = [vars.dataBoundary];
  const factualLines = permissionLines.length
    ? permissionLines
    : scene === 'network' && !missing
      ? networkAnalysis(o)
      : scene === 'privacy' && localLines.length
        ? [...localLines, ...baseLines]
        : [...baseLines, ...localLines];
  // A real discovery is the opening. Keep framing for absent results and reviews,
  // where it explains the status or separates the recap from earlier chapters.
  if (assessed?.lines.length) {
    factualLines.splice(
      0,
      factualLines.length,
      ...(['androidLinux', 'declared'].includes(assessed.kind) ? [identityLine] : []),
      ...assessed.lines,
      ...localLines,
    );
  }
  const directStart = !missing && scene !== 'summary' && scene !== 'permissions_summary';
  let lines = directStart ? factualLines : [lead, ...factualLines];
  const parsedAi = NarrationSchema.safeParse(ai);
  const proposedAi = parsedAi.success
    ? parsedAi.data.scenes.find((x) => x.sceneId === scene)
    : undefined;
  const aiStage: AiInput['stage'] =
    scene === 'summary'
      ? 'summary'
      : scene === 'network'
        ? 'network'
        : isPermissionAiStage(scene)
          ? scene
          : scene === 'permissions_summary'
            ? 'permissions'
            : 'local';
  // References must still exist in the current report. Do not re-run prose
  // heuristics here: server quality warnings must not become a UI fallback.
  const aiInput = summarizeForAi(o, findings, aiStage, [scene], 'composition');
  const framing =
    proposedAi &&
    isRenderableNarration(proposedAi.intro, true) &&
    isRenderableNarration(proposedAi.outro, true) &&
    validSceneReferences(proposedAi, aiInput)
      ? proposedAi
      : undefined;
  let a = framing && !sceneAnalysisContractIssue(framing, aiInput) ? framing : undefined;
  const rejected = normalizeRejected(context.rejectedGuesses);
  let feedbackFallback = false;
  if (a && scene === 'summary' && rejected.length) {
    const kept =
      a.analysis?.filter((paragraph) => !touchesRejectedGuess(paragraph, rejected)) ?? [];
    feedbackFallback = !kept.length;
    a = kept.length ? { ...a, analysis: kept } : undefined;
  }
  const directPermission = PERMISSIONS.some((kind) => kind === scene);
  let narrationFallback: HistoryBlock['narrationFallback'];
  if (proposedAi || context.mode === 'ai') {
    if (!proposedAi) narrationFallback = 'unavailable';
    else if (!framing) narrationFallback = 'invalid';
    else if (framing.analysis === undefined) narrationFallback = 'legacy';
    else if (!framing.analysis.length)
      narrationFallback =
        aiInput.facts.length || aiInput.findingIds.length ? 'unavailable' : 'no_evidence';
    else if (!a)
      narrationFallback =
        aiInput.facts.length || aiInput.findingIds.length ? 'invalid' : 'no_evidence';
  }
  if (feedbackFallback) narrationFallback = 'feedback';
  // An old transitions-only result may preserve its readable framing, but must
  // never receive the "AI analysis" source label for a fixed-template body.
  if (framing && !missing)
    lines = [framing.intro.trim(), ...factualLines, framing.outro.trim()].filter(Boolean);
  if (a) {
    const programLines = directPermission
      ? scene === 'geolocation'
        ? geolocationPlaceLines(o)
        : usable(o, scene) && (o[scene]?.value as any)?.tracksStopped === true
          ? [permissionCopy.mediaStopped]
          : []
      : scene === 'identity'
        ? localInsights(o)
            .filter((row) =>
              ['windows11Hints', 'windows10Hints', 'windowsArmHints', 'macArmHints'].includes(
                row.id,
              ),
            )
            .map((row) => row.text)
        : scene === 'privacy'
          ? [vars.dataBoundary]
          : scene === 'permissions_summary'
            ? factualLines
            : scene === 'network'
              ? missing
                ? factualLines
                : [factualLines.at(-1)!]
              : scene === 'summary'
                ? // Place names remain local-only, even when the surrounding
                  // interpretation came from AI. Never add them to its input.
                  [
                    interpolate(branch.lines[0], vars),
                    ...(rejected.includes('location') ? [] : geolocationPlaceLines(o)),
                  ]
                : [];
    lines = [
      a.intro.trim(),
      ...a.analysis!.map((paragraph) => paragraph.text.trim()),
      ...programLines,
      a.outro.trim(),
    ].filter(Boolean);
  }
  let reportRows: number[] | undefined;
  if (scene === 'summary') {
    // Give the visitor the actual guess first; counts belong with the closing
    // record, after the conclusions they came here to read.
    if (!a && !missing) {
      const profile = profileAnalysis(o, rejected);
      if (!profile.length && rejected.length) lines[0] = copy.summaryAllRetracted;
      lines.splice(1, 0, ...profile);
    }
    if (rejected.length) lines.splice(1, 0, feedbackLine(rejected));
    const status = [
      ...(vars.available > 0 && vars.count > vars.available
        ? [interpolate(copy.summaryUnknown, { missing: vars.count - vars.available })]
        : []),
      completedWithoutValues
        ? recordedPermissionSummary
        : attempted === PERMISSIONS.length
          ? completed === attempted
            ? copy.permissionsAllReadableSummary
            : copy.summaryPermissionsAll
          : attempted > 0
            ? interpolate(
                completed === attempted
                  ? copy.summaryPermissionsReadable
                  : completed
                    ? copy.summaryPermissions
                    : copy.summaryPermissionsNone,
                permissionCounts,
              )
            : copy.summaryNoPermissions,
    ];
    if (!o.network || o.network.status === 'skipped') status.push(copy.summaryNetworkSkipped);
    lines.splice(lines.length - 1, 0, ...status);
    // The counts and cleanup notice are generated by the terminal. Locate
    // only those exact lines; never match substrings of the narrator's prose.
    const generated = new Set([...baseLines, ...status]);
    reportRows = lines.flatMap((text, index) => (generated.has(text) ? [index] : []));
  }
  // A failed request never implies that a native prompt opened or a device was read.
  // Restored successful experiments retain their completion status, not their raw value.
  const permissionFallback = PERMISSIONS.some((kind) => kind === scene) && !usable(o, scene);
  if (permissionFallback && !a) {
    const observation = o[scene];
    const omitted = observation?.reasonCode === 'omitted_on_restore';
    const resultCopy = content.permissionResults;
    const explanation = !observation
      ? resultCopy.unattempted
      : ((resultCopy.reasons as Record<string, string>)[observation.reasonCode ?? ''] ??
        (resultCopy.statuses as Record<string, string>)[observation.status] ??
        resultCopy.unknown);
    lines = omitted
      ? [copy.permissionRestoredComplete, resultCopy.restored]
      : observation
        ? [vars.permissionLine, explanation]
        : [explanation];
    if (
      !omitted &&
      ['camera', 'microphone'].includes(scene) &&
      ['cancelled', 'timeout'].includes(observation?.status)
    )
      lines.push(content.permissions.cancel);
  }
  const snapshots = new Set(observations.map((x) => x.snapshotId));
  return {
    id: newId(),
    scene,
    observations,
    findings: scopedFindings,
    lines,
    ...(reportRows ? { reportRows } : {}),
    guessTopics: normalizeRejected([
      ...guessTopics(scene, o, verifiedFindings),
      ...(scene === 'summary' ? rejected : []),
    ]),
    narrationSource: a ? 'ai' : 'template',
    ...(scene === 'summary' && parsedAi.success && !rejected.length
      ? {
          profileNarration: {
            scenes: parsedAi.data.scenes.filter(
              (candidate) =>
                ['profile', 'recommendations'].includes(candidate.sceneId) &&
                isRenderableNarration(candidate.intro, true) &&
                isRenderableNarration(candidate.outro, true) &&
                !sceneAnalysisContractIssue(
                  candidate,
                  summarizeForAi(
                    o,
                    findings,
                    'summary',
                    [candidate.sceneId as 'profile' | 'recommendations'],
                    'composition',
                  ),
                ),
            ),
          },
        }
      : {}),
    ...(narrationFallback ? { narrationFallback } : {}),
    snapshotId: snapshots.size === 1 ? observations[0].snapshotId : newId(),
    durationMs: Math.max(0, ...observations.map((x) => x.durationMs)),
  };
}
export function summarizeForAi(
  o: ObservationMap,
  findings: Finding[],
  stage: AiInput['stage'],
  sceneIds: AiInput['sceneIds'],
  policyVersion: string,
): AiInput {
  const facts: AiInput['facts'] = [];
  const put = (id: string, value: unknown) => {
    const fact = SafeFact.safeParse({ id, value });
    if (fact.success) facts.push(fact.data);
  };
  const val = (id: string) => (usable(o, id) ? o[id].value : undefined);
  if (stage === 'local' || stage === 'summary') {
    const coarse = coarseProfileFacts(o);
    if (coarse.systemFamily) put('platform', coarse.systemFamily);
    put('browserFamily', coarse.browserFamily);
    put('graphicsClass', coarse.graphicsClass);
    put('graphicsFamily', coarse.graphicsFamily);
    put('localInsights', localInsightFacts(o));
    const languages = val('languages');
    if (Array.isArray(languages)) put('languages', languages.slice(0, 8));
    for (const id of [
      'timezone',
      'cpu',
      'memory',
      'input',
      'preferences',
      'capabilities',
      'connection',
      'viewport',
    ])
      put(id, val(id));
  }
  if (stage === 'network' || stage === 'summary') {
    if (stage === 'network') {
      put('timezone', val('timezone'));
      const languages = val('languages');
      if (Array.isArray(languages)) put('languages', languages.slice(0, 8));
    }
    facts.push(...aiNetworkFacts(o));
  }
  if (isPermissionAiStage(stage) || stage === 'permissions' || stage === 'summary')
    put(
      'permissionSummary',
      Object.fromEntries(
        PERMISSIONS.filter(
          (k) => o[k]?.probeId === k && (!isPermissionAiStage(stage) || k === stage),
        ).map((k) => [k, o[k].status]),
      ),
    );
  if (isPermissionAiStage(stage)) facts.push(...aiPermissionFacts(o, stage));
  if (stage === 'summary') {
    const profile = advertisingProfile(o);
    put('profileHints', {
      tags: profile.tags.map((t) => t.id),
      recommendations: profile.recommendations.map((t) => t.id),
    });
  }
  const networkFindings = [
    'networkClass',
    'networkTimezone',
    'networkLocale',
    'publicRouteMismatch',
    'publicRouteFork',
    'providerProxySignal',
    'providerHostingSignal',
    'providerMobileSignal',
    'networkGeoConflict',
    'regionalRoutesDiffer',
    'dualStackReachable',
  ];
  return {
    stage,
    ...(english ? { locale: 'en' as const } : {}),
    ...(isPermissionAiStage(stage) && o[stage] ? { observationId: o[stage].id } : {}),
    operationId: newId(),
    facts,
    findingIds: findings
      .filter((f) => f.id !== 'locationComparison')
      .filter(
        (f) =>
          stage === 'summary' ||
          (stage === 'network'
            ? networkFindings.includes(f.id)
            : stage === 'permissions' || isPermissionAiStage(stage)
              ? false
              : !networkFindings.filter((id) => id !== 'networkClass').includes(f.id)),
      )
      .map((f) => f.id) as AiInput['findingIds'],
    sceneIds,
    policyVersion,
  };
}
