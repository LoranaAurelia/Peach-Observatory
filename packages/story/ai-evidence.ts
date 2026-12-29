import type { AiInput } from '../contracts';
import semanticsZh from '../../content/locales/zh-CN/findings/fact-semantics.json';
import semanticsEn from '../../content/locales/en/findings/fact-semantics.json';
import definitionsEn from '../../content/locales/en/findings/rules.json';
import definitions from '../../content/locales/zh-CN/findings/rules.json';

const sceneFacts: Record<string, readonly string[]> = {
  identity: ['platform', 'browserFamily', 'capabilities'],
  display: ['platform', 'viewport', 'input', 'preferences', 'localInsights'],
  locale: ['languages', 'timezone'],
  hardware: ['cpu', 'memory', 'graphicsClass', 'graphicsFamily', 'capabilities', 'localInsights'],
  privacy: [
    'platform',
    'browserFamily',
    'graphicsClass',
    'graphicsFamily',
    'languages',
    'timezone',
    'cpu',
    'memory',
    'input',
    'preferences',
    'capabilities',
    'connection',
    'localInsights',
  ],
  network: [
    'timezone',
    'languages',
    'connection',
    'networkSummary',
    'providerNetwork',
    'networkRoutes',
  ],
  geolocation: ['permissionSummary', 'geolocationEvidence'],
  camera: ['permissionSummary', 'cameraEvidence'],
  microphone: ['permissionSummary', 'microphoneEvidence'],
  permissions_summary: ['permissionSummary'],
};
const findingScenes: Record<string, readonly string[]> = {
  likelyPhone: ['display'],
  likelyTablet: ['display'],
  desktopInput: ['display'],
  chineseLocale: ['locale'],
  networkLocale: ['network'],
  desktopMobile: ['identity', 'display', 'hardware', 'privacy'],
  workerMismatch: ['identity', 'privacy'],
  canvasVaries: ['hardware', 'privacy'],
  canvasStable: ['hardware', 'privacy'],
  privacySignal: ['privacy'],
  memoryRounded: ['hardware', 'privacy'],
  networkClass: ['privacy', 'network'],
  limited: ['identity', 'display', 'locale', 'hardware', 'privacy'],
  noConflict: ['privacy'],
  insufficientEvidence: ['privacy'],
  networkTimezone: ['network'],
  publicRouteMismatch: ['network'],
  publicRouteFork: ['network'],
  providerProxySignal: ['network'],
  providerHostingSignal: ['network'],
  providerMobileSignal: ['network'],
  networkGeoConflict: ['network'],
  regionalRoutesDiffer: ['network'],
  dualStackReachable: ['network'],
};
export function sceneReferenceScope(input: AiInput, scene: string) {
  return {
    factRefs: input.facts
      .map((fact) => fact.id)
      .filter(
        (id) =>
          ['summary', 'profile', 'recommendations'].includes(scene) ||
          sceneFacts[scene]?.includes(id),
      ),
    findingRefs: input.findingIds.filter(
      (id) =>
        ['summary', 'profile', 'recommendations'].includes(scene) ||
        findingScenes[id]?.includes(scene),
    ),
  };
}
export function buildAiEvidence(input: AiInput) {
  const semantics: Record<AiInput['facts'][number]['id'], string> =
    input.locale === 'en' ? semanticsEn : semanticsZh;
  const rules = input.locale === 'en' ? definitionsEn : definitions;
  return {
    referenceScope: Object.fromEntries(
      input.sceneIds.map((scene) => [scene, sceneReferenceScope(input, scene)]),
    ),
    factSemantics: Object.fromEntries(input.facts.map((fact) => [fact.id, semantics[fact.id]])),
    // These definitions come from shipped content, never client-supplied prose.
    findingDetails: input.findingIds.map((id) => ({ id, ...rules[id] })),
  };
}
export function findingDefinition(id: string): string {
  const definition = (definitions as Record<string, { body: string; alternatives: string[] }>)[id];
  return definition ? [definition.body, ...definition.alternatives].join(' ') : '';
}
