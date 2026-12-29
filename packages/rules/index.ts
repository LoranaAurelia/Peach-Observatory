import { english } from '../config/locale';
import { deviceAssessment } from '../story/device-assessment';
import type { Finding, ObservationMap } from '../contracts';
import { publicAddress } from '../network/address';
import { networkSignals } from '../story/network-analysis';
import { hasDeclarationConflict } from '../story/identity-signals';
import { locationComparison, LOCATION_COMPARISON_MAX_AGE_MS } from '../story/location-comparison';
import { attachConfidence, type ConfidenceLevel } from './confidence';
import confidenceCopyZh from '../../content/locales/zh-CN/findings/rule-confidence.json';
import confidenceCopyEn from '../../content/locales/en/findings/rule-confidence.json';
import {
  hasUsableValue,
  hasValidProbeValue,
  isReadableValue,
  isFiniteNumber,
} from '../story/observations';
const confidenceCopy = english ? confidenceCopyEn : confidenceCopyZh;
export const RULE_VERSION = '10';
export const ruleRegistry = {
  locationComparison: {
    dependencies: ['geolocation', 'network', 'networkRoutes'],
    maxAgeMs: LOCATION_COMPARISON_MAX_AGE_MS,
  },
  regionalRoutesDiffer: { dependencies: ['network', 'networkRoutes'], maxAgeMs: 30_000 },
  dualStackReachable: { dependencies: ['networkRoutes'], maxAgeMs: 30_000 },
  providerProxySignal: { dependencies: ['network'], maxAgeMs: 30_000 },
  providerHostingSignal: { dependencies: ['network'], maxAgeMs: 30_000 },
  providerMobileSignal: { dependencies: ['network'], maxAgeMs: 30_000 },
  networkGeoConflict: { dependencies: ['network'], maxAgeMs: 30_000 },
  publicRouteMismatch: { dependencies: ['network', 'webrtc'], maxAgeMs: 30_000 },
  publicRouteFork: { dependencies: ['network', 'webrtc'], maxAgeMs: 30_000 },
  likelyPhone: { dependencies: ['ua', 'input', 'viewport'], maxAgeMs: 5000 },
  likelyTablet: { dependencies: ['ua', 'input', 'viewport'], maxAgeMs: 5000 },
  desktopInput: { dependencies: ['ua', 'input', 'viewport'], maxAgeMs: 5000 },
  chineseLocale: { dependencies: ['languages', 'timezone'], maxAgeMs: 5000 },
  networkLocale: { dependencies: ['languages', 'timezone', 'network'], maxAgeMs: 30 * 60 * 1000 },
  desktopMobile: { dependencies: ['ua', 'webgl', 'input'], maxAgeMs: 5000 },
  workerMismatch: { dependencies: ['platform', 'languages', 'worker'], maxAgeMs: 5000 },
  canvasStable: { dependencies: ['canvas'], maxAgeMs: 5000 },
  canvasVaries: { dependencies: ['canvas'], maxAgeMs: 5000 },
  privacySignal: { dependencies: ['privacy'] },
  memoryRounded: { dependencies: ['memory'] },
  networkClass: { dependencies: ['connection'] },
  networkTimezone: { dependencies: ['timezone', 'network'], maxAgeMs: 30 * 60 * 1000 },
  limited: { dependencies: [] },
  insufficientEvidence: { dependencies: [] },
  noConflict: { dependencies: [] },
} as const;
export type RuleId = keyof typeof ruleRegistry;
const validTime = (value: string) => Number.isFinite(Date.parse(value));
function offsetAt(zone: string, at: string): string | undefined {
  try {
    return new Intl.DateTimeFormat('en', { timeZone: zone, timeZoneName: 'longOffset' })
      .formatToParts(new Date(at))
      .find((p) => p.type === 'timeZoneName')?.value;
  } catch {
    return undefined;
  }
}
export function evaluate(o: ObservationMap): Finding[] {
  const out: Finding[] = [];
  const usable = (k: string) => hasUsableValue(o[k], k) && validTime(o[k].observedAt);
  const value = (k: string): any => (usable(k) ? o[k].value : undefined);
  const add = (
    id: RuleId,
    assessment: Finding['assessment'],
    strength: Finding['strength'],
    keys: string[],
  ) =>
    out.push({
      id,
      assessment,
      strength,
      evidenceIds: [...new Set(keys.filter((k) => o[k]).map((k) => o[k].id))],
      ruleVersion: RULE_VERSION,
      claimKey: id,
    });
  const comparable = (keys: string[], maxAgeMs = 5000, sameSnapshot = true) => {
    if (!keys.every(usable)) return false;
    const rows = keys.map((k) => o[k]);
    return (
      rows.every((x) => validTime(x.observedAt)) &&
      (!sameSnapshot || rows.every((x) => x.snapshotId === rows[0].snapshotId)) &&
      Math.max(...rows.map((x) => Date.parse(x.observedAt))) -
        Math.min(...rows.map((x) => Date.parse(x.observedAt))) <=
        maxAgeMs
    );
  };
  const compared = new Set<string>();
  const ua = value('ua'),
    gpu = value('webgl'),
    input = value('input'),
    worker = value('worker');
  const viewport = value('viewport');
  if (
    comparable(['ua', 'input', 'viewport']) &&
    isReadableValue(ua) &&
    isFiniteNumber(input?.touchPoints) &&
    input.touchPoints <= 100 &&
    Number.isInteger(input.touchPoints)
  ) {
    const touch = input.touchPoints > 0 && input.coarse === true;
    const assessment = deviceAssessment(o);
    const phone = /iPhone|Android.*Mobile/i.test(ua);
    const tablet =
      /iPad/i.test(ua) ||
      (/Android/i.test(ua) && !/Mobile/i.test(ua)) ||
      assessment?.shape === 'tablet';
    const compact = Math.min(viewport.width, viewport.height) <= 600;
    if (touch && phone && compact && assessment?.shape !== 'tablet')
      add('likelyPhone', 'consistent', 'moderate', ['ua', 'input', 'viewport']);
    else if (touch && tablet && (!compact || /iPad/i.test(ua) || assessment?.shape === 'tablet'))
      add('likelyTablet', 'consistent', 'moderate', [
        'ua',
        'input',
        'viewport',
        ...(assessment?.shape === 'tablet' && comparable(['ua', 'uaHints']) ? ['uaHints'] : []),
        ...(assessment?.kind === 'linuxAndroidTablet' ? ['webgl'] : []),
        ...(assessment?.kind === 'ipadDesktop'
          ? []
          : comparable(['ua', 'input', 'screen'])
            ? ['screen']
            : []),
      ]);
    else if (
      /X11|Windows NT|Macintosh/.test(ua) &&
      !/Mobile|iPhone|iPad|Android/i.test(ua) &&
      input.touchPoints === 0 &&
      input.fine === true &&
      input.hover === true &&
      viewport.width >= 900
    )
      add('desktopInput', 'consistent', 'moderate', ['ua', 'input', 'viewport']);
  }
  if (
    comparable(['ua', 'webgl', 'input']) &&
    isReadableValue(ua) &&
    isReadableValue(gpu?.renderer) &&
    isFiniteNumber(input?.touchPoints) &&
    input.touchPoints <= 100 &&
    Number.isInteger(input.touchPoints)
  ) {
    ['ua', 'webgl', 'input'].forEach((k) => compared.add(k));
    if (
      deviceAssessment(o)?.family !== 'ChromeOS' &&
      /X11|Windows NT|Macintosh/.test(ua) &&
      /Adreno|Mali|PowerVR/i.test(gpu.renderer) &&
      input.touchPoints > 0
    )
      add('desktopMobile', 'unusual', 'moderate', ['ua', 'webgl', 'input']);
  }
  const platform = value('platform'),
    languages = value('languages');
  const workerFields: string[] = [];
  const different: string[] = [];
  if (
    comparable(['platform', 'worker']) &&
    isReadableValue(platform) &&
    isReadableValue(worker?.platform)
  ) {
    workerFields.push('platform', 'worker');
    if (worker.platform !== platform) different.push('platform', 'worker');
  }
  if (
    comparable(['languages', 'worker']) &&
    hasValidProbeValue('languages', languages) &&
    hasValidProbeValue('languages', worker?.languages)
  ) {
    workerFields.push('languages', 'worker');
    if (JSON.stringify(worker.languages) !== JSON.stringify(languages))
      different.push('languages', 'worker');
  }
  workerFields.forEach((k) => compared.add(k));
  if (different.length) add('workerMismatch', 'mismatch', 'strong', different);
  const canvas = value('canvas');
  if (comparable(['canvas']) && isReadableValue(canvas?.first) && isReadableValue(canvas?.second)) {
    compared.add('canvas');
    add(
      canvas.first === canvas.second ? 'canvasStable' : 'canvasVaries',
      canvas.first === canvas.second ? 'consistent' : 'unusual',
      'moderate',
      ['canvas'],
    );
  }
  const privacy = value('privacy');
  if (privacy?.gpc === true || privacy?.dnt === '1' || privacy?.dnt === 'yes')
    add('privacySignal', 'consistent', 'strong', ['privacy']);
  if (hasValidProbeValue('memory', value('memory')))
    add('memoryRounded', 'inconclusive', 'strong', ['memory']);
  if (['slow-2g', '2g', '3g', '4g'].includes(value('connection')?.effectiveType))
    add('networkClass', 'inconclusive', 'strong', ['connection']);
  const network = value('network'),
    timezone = value('timezone'),
    signals = networkSignals(o),
    geo = signals.geo;
  const chinese = hasValidProbeValue('languages', languages) && /^zh(?:-|$)/i.test(languages[0]);
  const eastEight =
    hasValidProbeValue('timezone', timezone) &&
    validTime(o.timezone?.observedAt) &&
    offsetAt(timezone, o.timezone.observedAt) === 'GMT+08:00';
  if (chinese && eastEight && comparable(['languages', 'timezone'])) {
    add('chineseLocale', 'consistent', 'moderate', ['languages', 'timezone']);
    ['languages', 'timezone'].forEach((k) => compared.add(k));
  }
  if (
    comparable(['timezone', 'network'], ruleRegistry.networkTimezone.maxAgeMs, false) &&
    hasValidProbeValue('timezone', timezone) &&
    geo.timezone
  ) {
    const localOffset = offsetAt(timezone, o.network.observedAt);
    const networkOffset = offsetAt(geo.timezone, o.network.observedAt);
    if (localOffset && networkOffset) {
      ['timezone', 'network'].forEach((k) => compared.add(k));
      if (localOffset !== networkOffset) {
        if (
          chinese &&
          eastEight &&
          geo.country &&
          comparable(['languages', 'timezone']) &&
          comparable(
            ['languages', 'timezone', 'network'],
            ruleRegistry.networkLocale.maxAgeMs,
            false,
          )
        )
          add('networkLocale', 'unusual', 'weak', ['languages', 'timezone', 'network']);
        else add('networkTimezone', 'unusual', 'weak', ['timezone', 'network']);
      }
    }
  }
  if (out.some((f) => ['likelyPhone', 'likelyTablet', 'desktopInput'].includes(f.id)))
    ['ua', 'input', 'viewport'].forEach((k) => compared.add(k));
  const webrtc = value('webrtc');
  if (comparable(['network', 'webrtc'], 30_000, false)) {
    const http = publicAddress(network?.ip);
    const candidates: Array<{ address: string; family: 4 | 6 }> = Array.isArray(
      webrtc?.publicCandidates,
    )
      ? webrtc.publicCandidates.flatMap((candidate: any) => {
          // Host candidates may only describe an interface. STUN server-reflexive
          // candidates are evidence of the address seen by a remote observer.
          const address =
            candidate?.type === 'srflx' ? publicAddress(candidate.address) : undefined;
          return address && address.family === candidate.family ? [address] : [];
        })
      : [];
    const comparableCandidates = candidates.filter(
      (candidate) => candidate.family === http?.family,
    );
    if (http && comparableCandidates.length) {
      ['network', 'webrtc'].forEach((k) => compared.add(k));
      const differs = comparableCandidates.some((candidate) => candidate.address !== http.address);
      if (differs)
        add(
          comparableCandidates.some((candidate) => candidate.address === http.address)
            ? 'publicRouteFork'
            : 'publicRouteMismatch',
          'mismatch',
          'strong',
          ['network', 'webrtc'],
        );
    }
  }
  if (signals.routes.differs) {
    add(
      'regionalRoutesDiffer',
      'mismatch',
      'strong',
      signals.httpRouteComparable ? ['network', 'networkRoutes'] : ['networkRoutes'],
    );
    if (signals.domesticRouteSplit) out[out.length - 1].claimKey = 'regionalDomesticSplit';
  }
  if (signals.dualStack) add('dualStackReachable', 'consistent', 'strong', ['networkRoutes']);
  if (signals.routes.comparable || signals.dualStack)
    (signals.httpRouteComparable ? ['network', 'networkRoutes'] : ['networkRoutes']).forEach((k) =>
      compared.add(k),
    );
  if (signals.geoConflict) add('networkGeoConflict', 'mismatch', 'strong', ['network']);
  const provider = signals.ipquery;
  if (provider?.isVpn === true || provider?.isProxy === true || provider?.isTor === true)
    add('providerProxySignal', 'unusual', 'moderate', ['network']);
  if (provider?.isDatacenter === true)
    add('providerHostingSignal', 'consistent', 'moderate', ['network']);
  if (provider?.isMobile === true)
    add('providerMobileSignal', 'consistent', 'moderate', ['network']);
  const location = locationComparison(o);
  if (location) {
    const level = location.confidence.level;
    const suffix = location.sourceHint
      ? 'Origin'
      : level === 'conditional'
        ? 'Conditional'
        : level === 'possible'
          ? 'Possible'
          : level === 'conflict'
            ? 'Conflict'
            : 'Unknown';
    out.push({
      id: 'locationComparison',
      assessment:
        level === 'conflict'
          ? 'mismatch'
          : level === 'conditional' || level === 'possible'
            ? 'unusual'
            : 'inconclusive',
      strength: level === 'conflict' ? 'strong' : level === 'conditional' ? 'moderate' : 'weak',
      evidenceIds: [...location.confidence.evidenceIds],
      ruleVersion: RULE_VERSION,
      claimKey: `locationComparison${suffix}`,
      confidence: location.confidence,
    });
  }
  const missing = Object.keys(o).filter((k) => !usable(k));
  if (missing.length) add('limited', 'inconclusive', 'strong', missing.slice(0, 8));
  const declarationConflict = hasDeclarationConflict(o);
  if (!compared.size && !declarationConflict)
    add('insufficientEvidence', 'inconclusive', 'strong', Object.keys(o).slice(0, 8));
  else if (
    !declarationConflict &&
    !out.some((x) => x.assessment === 'mismatch' || x.assessment === 'unusual')
  )
    add('noConflict', 'consistent', 'weak', [...compared]);
  const order = [
    'locationComparison',
    'publicRouteMismatch',
    'publicRouteFork',
    'regionalRoutesDiffer',
    'networkGeoConflict',
    'providerProxySignal',
    'providerHostingSignal',
    'providerMobileSignal',
    'dualStackReachable',
    'networkLocale',
    'networkTimezone',
    'workerMismatch',
    'desktopMobile',
    'likelyPhone',
    'likelyTablet',
    'desktopInput',
    'chineseLocale',
    'canvasVaries',
    'privacySignal',
    'canvasStable',
    'memoryRounded',
    'networkClass',
    'limited',
    'noConflict',
    'insufficientEvidence',
  ];
  const confidence: Partial<Record<RuleId, [ConfidenceLevel, keyof typeof confidenceCopy]>> = {
    likelyPhone: ['likely', 'device'],
    likelyTablet: ['likely', 'device'],
    desktopInput: ['likely', 'device'],
    desktopMobile: ['likely', 'desktopMobile'],
    chineseLocale: ['possible', 'locale'],
    networkLocale: ['possible', 'geoRoute'],
    networkTimezone: ['possible', 'geoRoute'],
    publicRouteMismatch: ['likely', 'rtcRoute'],
    publicRouteFork: ['likely', 'rtcRoute'],
    regionalRoutesDiffer: ['likely', 'echoRoute'],
    providerProxySignal: ['conditional', 'provider'],
    providerHostingSignal: ['conditional', 'provider'],
    providerMobileSignal: ['conditional', 'provider'],
    workerMismatch: ['conflict', 'worker'],
    networkGeoConflict: ['conflict', 'geoConflict'],
    noConflict: ['conditional', 'noConflict'],
    limited: ['unknown', 'unknown'],
    insufficientEvidence: ['unknown', 'unknown'],
  };
  return out
    .sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id))
    .map((finding) => {
      if (finding.confidence) return finding;
      const [level, group] = confidence[finding.id as RuleId] ?? ['observed', 'observed'];
      const details = confidenceCopy[group];
      return attachConfidence(finding, level, details.conditions, details.counterEvidence);
    });
}
