import { english } from '../config/locale';
import { networkContext } from './network-context';
import { networkSignals } from './network-analysis';
import {
  GUESS_TOPICS,
  type GuessTopic,
  type ObservationMap,
  type Finding,
  type HistoryBlock,
} from '../contracts';
import { hasUsableValue } from './observations';
import { coarseProfileFacts } from './profile-analysis';
import { localInsights } from './local-analysis';
import copyZh from '../../content/locales/zh-CN/scenes/guess-replies.json';
import copyEn from '../../content/locales/en/scenes/guess-replies.json';
const copy = english ? copyEn : copyZh;

export const guessCopy = copy;
export function normalizeRejected(value: unknown): GuessTopic[] {
  return Array.isArray(value) ? GUESS_TOPICS.filter((topic) => value.includes(topic)) : [];
}
/** Which guesses were eligible in this chapter, from evidence, never from prose
 * matching. Only allowlisted topic IDs enter a checkpoint, never free text. */
export function guessTopics(scene: string, o: ObservationMap, findings: Finding[]): GuessTopic[] {
  const valid = (key: string) => hasUsableValue(o[key], key);
  const facts = coarseProfileFacts(o);
  const ids = new Set(findings.map((f) => f.id));
  const insights = new Set(localInsights(o).map((item) => item.id));
  const all = scene === 'summary';
  const topics: GuessTopic[] = [];
  if (
    (all || ['identity', 'display'].includes(scene)) &&
    ((facts.systemFamily && facts.systemFamily !== 'Other') ||
      (facts.browserFamily && facts.browserFamily !== 'Other') ||
      ['likelyPhone', 'likelyTablet', 'desktopInput', 'desktopMobile'].some((id) => ids.has(id)) ||
      insights.has('modelDeclared'))
  )
    topics.push('device');
  if (
    (all || scene === 'display') &&
    ['partialWindow', 'hybridInput', 'quietPreferences', 'darkPreference'].some((id) =>
      insights.has(id),
    )
  )
    topics.push('display');
  if ((all || scene === 'locale') && valid('languages')) topics.push('locale');
  if ((all || scene === 'hardware') && facts.graphicsFamily && facts.graphicsFamily !== 'other')
    topics.push('graphics');
  if (
    (all || scene === 'network') &&
    (valid('network') || valid('networkRoutes')) &&
    [
      'publicRouteMismatch',
      'publicRouteFork',
      'regionalRoutesDiffer',
      'networkLocale',
      'networkTimezone',
      'providerProxySignal',
      'providerHostingSignal',
      'providerMobileSignal',
    ].some((id) => ids.has(id))
  )
    topics.push('network');
  if (
    (all || scene === 'network') &&
    !topics.includes('network') &&
    networkContext(o, networkSignals(o)).hypothesis
  )
    topics.push('network');
  if ((all || scene === 'geolocation') && valid('geolocation')) topics.push('location');
  for (const kind of ['camera', 'microphone'] as const)
    if ((all || scene === kind) && valid(kind)) {
      const tracks = (o[kind].value as any)?.tracks;
      if (
        Array.isArray(tracks) &&
        tracks.some(
          (track) =>
            track.kind === (kind === 'camera' ? 'video' : 'audio') &&
            (track.label ||
              (kind === 'camera' ? track.settings?.facingMode : track.settings?.channelCount)),
        )
      )
        topics.push(kind);
    }
  if (
    (all || ['privacy', 'hardware'].includes(scene)) &&
    ['workerMismatch', 'canvasVaries'].some((id) => ids.has(id))
  )
    topics.push('privacy');
  return topics;
}
export function blockGuessTopics(block: HistoryBlock): GuessTopic[] {
  return block.guessTopics
    ? normalizeRejected(block.guessTopics)
    : guessTopics(
        block.scene,
        Object.fromEntries(block.observations.map((o) => [o.probeId, o])),
        block.findings,
      );
}
export function feedbackLine(topics: GuessTopic[]): string {
  const names = normalizeRejected(topics)
    .map((topic) => copy.topics[topic].label)
    .join(english ? ', ' : '、');
  return (topics.length === 1 ? copy.summaryOne : copy.summary).replace('{topics}', names);
}

/** Classify the validated references, not the model's wording. A mixed paragraph
 * is withheld as a whole when any of its cited subjects was challenged. */
export function touchesRejectedGuess(
  paragraph: { factRefs: string[]; findingRefs: string[] },
  rejected: GuessTopic[],
) {
  const patterns: Record<GuessTopic, RegExp> = {
    device:
      /platform|browser|input|viewport|localInsights|Phone|Tablet|desktop|worker|system|model/i,
    display: /input|viewport|screen|preferences|localInsights|Phone|Tablet|desktop/i,
    locale: /language|timezone|locale|chinese|preferences/i,
    graphics: /graphics|webgl|gpu|cpu|memory|localInsights|desktopMobile/i,
    network: /network|route|rtc|provider|ingress|ip|locationComparison|timezone/i,
    location: /location|permissionSummary/i,
    camera: /camera|permissionSummary/i,
    microphone: /microphone|permissionSummary/i,
    privacy: /privacy|canvas|worker|localInsights/i,
  };
  return rejected.some((topic) =>
    [...paragraph.factRefs, ...paragraph.findingRefs].some((ref) => patterns[topic].test(ref)),
  );
}

/** Alternatives follow the evidence that actually led to this guess. A clock
 * mismatch must not be retold as an observed multi-exit connection. */
export function guessReply(topic: GuessTopic, block: HistoryBlock): string[] {
  if (topic !== 'network') return copy.topics[topic].lines;
  const ids = new Set(block.findings.map((f) => f.id));
  if (['publicRouteMismatch', 'publicRouteFork'].some((id) => ids.has(id)))
    return copy.networkReplies.rtc;
  if (ids.has('regionalRoutesDiffer')) return copy.networkReplies.route;
  if (['networkLocale', 'networkTimezone'].some((id) => ids.has(id)))
    return copy.networkReplies.locale;
  if (
    ['providerProxySignal', 'providerHostingSignal', 'providerMobileSignal'].some((id) =>
      ids.has(id),
    )
  )
    return copy.networkReplies.provider;
  return copy.topics.network.lines;
}
