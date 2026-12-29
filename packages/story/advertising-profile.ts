import { formatPhrase, uiLocale, english, sentenceGap } from '../config/locale';
import type { ObservationMap } from '../contracts';
import { evaluate } from '../rules';
import { hasUsableValue, isReadableValue } from './observations';
import { coarseProfileFacts } from './profile-analysis';
import { networkSignals } from './network-analysis';
import { networkContext } from './network-context';
import { deviceAssessment } from './device-assessment';
import { graphicsModel } from './graphics-model';
import advertisingCopyZh from '../../content/locales/zh-CN/scenes/advertising-profile.json';
import advertisingCopyEn from '../../content/locales/en/scenes/advertising-profile.json';
const advertisingCopy = english ? advertisingCopyEn : advertisingCopyZh;
export { advertisingCopy };
export interface AdvertisingOptions {
  hardware: boolean;
  locale: boolean;
  network: boolean;
}
export interface AdvertisingTag {
  id: string;
  title: string;
  evidence: string;
  reason: string;
  caveat: string;
}
export interface AdvertisingRecommendation {
  id: string;
  title: string;
  body: string;
}
export interface AdvertisingProfile {
  tags: AdvertisingTag[];
  recommendations: AdvertisingRecommendation[];
  summary: string;
}
const fill = formatPhrase;
const rec = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
const at = (value: unknown) =>
  typeof value === 'string' && Number.isFinite(Date.parse(value)) ? Date.parse(value) : undefined;
const valid = (o: ObservationMap, key: string) =>
  hasUsableValue(o[key], key) && at(o[key]?.observedAt) !== undefined;
const together = (o: ObservationMap, keys: string[]) =>
  keys.every((k) => valid(o, k) && o[k].snapshotId === o[keys[0]].snapshotId) &&
  Math.max(...keys.map((k) => at(o[k].observedAt)!)) -
    Math.min(...keys.map((k) => at(o[k].observedAt)!)) <=
    5000;
// A missed tag does not mean the browser returned no data. Limit the empty-state
// check to the selected groups; unrelated permission results are not ad inputs.
const groupEvidenceKeys: Record<keyof AdvertisingOptions, readonly string[]> = {
  hardware: [
    'ua',
    'platform',
    'uaHints',
    'input',
    'viewport',
    'screen',
    'cpu',
    'memory',
    'webgl',
    'webgpu',
  ],
  locale: ['languages', 'timezone', 'preferences', 'formats'],
  network: ['network', 'webrtc', 'networkRoutes'],
};
// These are explicit marketing-simulation rules, not a price database or a claim
// about income. No prices, purchase histories or external requests are used.
const premiumMarkers: Array<[RegExp, string]> = [
  [
    /\bRTX\s*(?:30|40|50)(?:80|90)(?:\s*Ti)?\b/i,
    english ? 'high-end NVIDIA GeForce RTX' : 'NVIDIA GeForce RTX 高性能',
  ],
  [
    /\bRadeon\s*(?:RX\s*)?(?:6900|6950|7900)\s*(?:XT|XTX)?\b/i,
    english ? 'high-end AMD Radeon' : 'AMD Radeon 高性能',
  ],
];
export function advertisingProfile(
  o: ObservationMap,
  enabled: AdvertisingOptions = { hardware: true, locale: true, network: true },
): AdvertisingProfile {
  const tags: AdvertisingTag[] = [],
    recs: AdvertisingRecommendation[] = [];
  const add = (id: keyof typeof advertisingCopy.tags, vars: Record<string, unknown> = {}) => {
    const c = advertisingCopy.tags[id];
    tags.push({
      id,
      title: fill(c.title, vars),
      evidence: fill(c.evidence, vars),
      reason: fill(c.reason, vars),
      caveat: fill(c.caveat, vars),
    });
  };
  const recommend = (id: keyof typeof advertisingCopy.recommendations) => {
    if (!recs.some((r) => r.id === id)) recs.push({ id, ...advertisingCopy.recommendations[id] });
  };
  const coarse = coarseProfileFacts(o);
  const findings = evaluate(o);
  const device = deviceAssessment(o);
  if (enabled.hardware) {
    const gpu = valid(o, 'webgl') ? rec(o.webgl.value).renderer : undefined;
    const marker = isReadableValue(gpu)
      ? premiumMarkers.find(([pattern]) => pattern.test(gpu))
      : undefined;
    if (coarse.graphicsClass === 'software') {
      add('software');
      recommend('software');
    } else if (marker) {
      const capacity = together(o, ['webgl', 'cpu', 'memory'])
        ? fill(advertisingCopy.capacity, { cpu: o.cpu.value, memory: o.memory.value })
        : '';
      const model =
        marker[0]
          .exec(gpu as string)?.[0]
          .replace(/\s+/g, ' ')
          .toUpperCase() || marker[1];
      add('premium', { family: marker[1], model, capacity });
      recommend('premiumHardware');
      recommend('premiumAccessories');
    } else if (device?.shape === 'tablet' || findings.some((f) => f.id === 'likelyTablet')) {
      add('tablet', {
        evidence: device?.lines.join(sentenceGap) || advertisingCopy.tabletEvidence,
      });
      recommend('tablet');
    } else if (device?.shape === 'phone' || findings.some((f) => f.id === 'likelyPhone')) {
      add('mobile');
      recommend('mobile');
    } else if (coarse.graphicsClass === 'desktop') {
      const family =
        coarse.graphicsFamily === 'nvidia'
          ? 'NVIDIA'
          : coarse.graphicsFamily === 'amd'
            ? 'AMD'
            : 'Intel';
      add('pc', { family, model: graphicsModel(gpu) || family });
      recommend('pc');
    }
  }
  if (enabled.locale && valid(o, 'languages')) {
    const languages = o.languages.value as string[];
    if (/^zh(?:-|$)/i.test(languages[0])) {
      const timezone = together(o, ['languages', 'timezone'])
        ? fill(advertisingCopy.timezone, { timezone: o.timezone.value })
        : '';
      add('chinese', { language: languages[0], timezone });
      recommend('chinese');
    }
  }
  if (enabled.network) {
    const n = networkSignals(o);
    if (n.rtcMismatch || n.rtcFork || n.routes.differs) {
      add('network', { evidence: advertisingCopy.networkEvidence.route });
      recommend('network');
    } else if (
      n.ipquery &&
      (n.ipquery.isVpn === true || n.ipquery.isProxy === true || n.ipquery.isTor === true)
    ) {
      add('network', { evidence: advertisingCopy.networkEvidence.provider });
      recommend('network');
    }
    if (n.geo.country) {
      let country = n.geo.country;
      try {
        country = new Intl.DisplayNames([uiLocale], { type: 'region' }).of(country) || country;
      } catch {
        /*ISO fallback*/
      }
      add('regional', {
        country,
        source:
          n.geo.source === 'local MMDB'
            ? advertisingCopy.sources.localDatabase
            : advertisingCopy.sources.ipquery,
      });
      recommend('regional');
    }
  }
  if (!tags.length) {
    recommend('generic');
    recommend('explore');
  }
  const chinese = tags.some((tag) => tag.id === 'chinese');
  const gpu =
    enabled.hardware && valid(o, 'webgl') && coarse.graphicsClass !== 'software'
      ? rec(o.webgl.value).renderer
      : undefined;
  const model = graphicsModel(gpu);
  for (const item of recs) {
    if (['pc', 'premiumHardware'].includes(item.id) && model) {
      item.title = fill(
        chinese && together(o, ['webgl', 'languages'])
          ? advertisingCopy.combinations.chineseModelTitle
          : advertisingCopy.combinations.modelTitle,
        { model },
      );
      item.body = fill(advertisingCopy.combinations.modelReason, { model });
    } else if (chinese && ['pc', 'premiumHardware'].includes(item.id)) {
      item.title = advertisingCopy.combinations.chineseHardware;
      item.body = advertisingCopy.combinations.chineseHardwareReason;
    } else if (item.id === 'mobile' && ['Android', 'iOS'].includes(coarse.systemFamily ?? '')) {
      item.title = fill(advertisingCopy.combinations.mobileTitle, { system: coarse.systemFamily });
    }
  }
  if (enabled.network && enabled.locale && chinese) {
    const context = networkContext(o, networkSignals(o));
    const networkTag = tags.find((tag) => tag.id === 'network');
    if (networkTag && context.summary) networkTag.evidence = context.summary;
    if (['returnChina', 'outboundChina', 'differentRegion', 'mixed'].includes(context.kind)) {
      add('crossRegion', { evidence: context.summary });
      recommend('crossRegion');
    }
  }
  const selectedGroups = (Object.keys(groupEvidenceKeys) as Array<keyof AdvertisingOptions>).filter(
    (key) => enabled[key],
  );
  const hasSelectedEvidence = selectedGroups.some((group) =>
    groupEvidenceKeys[group].some((key) => valid(o, key)),
  );
  const summary = !tags.length
    ? !selectedGroups.length
      ? advertisingCopy.summaries.disabled
      : hasSelectedEvidence
        ? advertisingCopy.summaries.generic
        : advertisingCopy.summaries.unavailable
    : tags.some((t) => t.id === 'premium')
      ? advertisingCopy.summaries.premium
      : tags.some((t) => t.id === 'software')
        ? advertisingCopy.summaries.software
        : fill(advertisingCopy.summaries.combined, { count: tags.length });
  return { tags, recommendations: recs, summary };
}
