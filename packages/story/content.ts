import { english, formatPhrase } from '../config/locale';
import profileAnalysisZh from '../../content/locales/zh-CN/scenes/profile-analysis.json';
import profileAnalysisEn from '../../content/locales/en/scenes/profile-analysis.json';
import variantsZh from '../../content/locales/zh-CN/scenes/variants.json';
import variantsEn from '../../content/locales/en/scenes/variants.json';
import controlsZh from '../../content/locales/zh-CN/ui/controls.json';
import controlsEn from '../../content/locales/en/ui/controls.json';
import navZh from '../../content/locales/zh-CN/ui/navigation.json';
import navEn from '../../content/locales/en/ui/navigation.json';
import helpZh from '../../content/locales/zh-CN/ui/help.json';
import helpEn from '../../content/locales/en/ui/help.json';
import bootZh from '../../content/locales/zh-CN/system/boot.json';
import bootEn from '../../content/locales/en/system/boot.json';
import taskZh from '../../content/locales/zh-CN/system/task-status.json';
import taskEn from '../../content/locales/en/system/task-status.json';
import cleanupZh from '../../content/locales/zh-CN/system/cleanup.json';
import cleanupEn from '../../content/locales/en/system/cleanup.json';
import runtimeConfigZh from '../../content/locales/zh-CN/system/runtime.json';
import runtimeConfigEn from '../../content/locales/en/system/runtime.json';
import recoveryZh from '../../content/locales/zh-CN/session/recovery.json';
import recoveryEn from '../../content/locales/en/session/recovery.json';
import localZh from '../../content/locales/zh-CN/consent/local.json';
import localEn from '../../content/locales/en/consent/local.json';
import networkZh from '../../content/locales/zh-CN/consent/network.json';
import networkEn from '../../content/locales/en/consent/network.json';
import aiZh from '../../content/locales/zh-CN/consent/ai.json';
import aiEn from '../../content/locales/en/consent/ai.json';
import deliveryZh from '../../content/locales/zh-CN/consent/delivery.json';
import deliveryEn from '../../content/locales/en/consent/delivery.json';
import permissionsZh from '../../content/locales/zh-CN/consent/permissions.json';
import permissionsEn from '../../content/locales/en/consent/permissions.json';
import errorsZh from '../../content/locales/zh-CN/security/errors.json';
import errorsEn from '../../content/locales/en/security/errors.json';
import detailsZh from '../../content/locales/zh-CN/details/probes.json';
import detailsEn from '../../content/locales/en/details/probes.json';
import findingsZh from '../../content/locales/zh-CN/findings/rules.json';
import findingsEn from '../../content/locales/en/findings/rules.json';
import commands from '../../content/commands/registry.json';
import chapters from '../../content/scenes/chapters.json';
import identityZh from '../../content/locales/zh-CN/scenes/identity.json';
import identityEn from '../../content/locales/en/scenes/identity.json';
import displayZh from '../../content/locales/zh-CN/scenes/display.json';
import displayEn from '../../content/locales/en/scenes/display.json';
import localeZh from '../../content/locales/zh-CN/scenes/locale.json';
import localeEn from '../../content/locales/en/scenes/locale.json';
import hardwareZh from '../../content/locales/zh-CN/scenes/hardware.json';
import hardwareEn from '../../content/locales/en/scenes/hardware.json';
import privacyZh from '../../content/locales/zh-CN/scenes/privacy.json';
import privacyEn from '../../content/locales/en/scenes/privacy.json';
import networkSceneZh from '../../content/locales/zh-CN/scenes/network.json';
import networkSceneEn from '../../content/locales/en/scenes/network.json';
import geolocationZh from '../../content/locales/zh-CN/scenes/geolocation.json';
import geolocationEn from '../../content/locales/en/scenes/geolocation.json';
import cameraZh from '../../content/locales/zh-CN/scenes/camera.json';
import cameraEn from '../../content/locales/en/scenes/camera.json';
import microphoneZh from '../../content/locales/zh-CN/scenes/microphone.json';
import microphoneEn from '../../content/locales/en/scenes/microphone.json';
import summaryZh from '../../content/locales/zh-CN/scenes/summary.json';
import summaryEn from '../../content/locales/en/scenes/summary.json';
import permissionsSummaryZh from '../../content/locales/zh-CN/scenes/permissions_summary.json';
import permissionsSummaryEn from '../../content/locales/en/scenes/permissions_summary.json';
import permissionResultsZh from '../../content/locales/zh-CN/scenes/permission-results.json';
import permissionResultsEn from '../../content/locales/en/scenes/permission-results.json';
const profileAnalysis = english ? profileAnalysisEn : profileAnalysisZh;
const variants = english ? variantsEn : variantsZh;
const controls = english ? controlsEn : controlsZh;
const nav = english ? navEn : navZh;
const help = english ? helpEn : helpZh;
const boot = english ? bootEn : bootZh;
const task = english ? taskEn : taskZh;
const cleanup = english ? cleanupEn : cleanupZh;
const runtimeConfig = english ? runtimeConfigEn : runtimeConfigZh;
const recovery = english ? recoveryEn : recoveryZh;
const local = english ? localEn : localZh;
const network = english ? networkEn : networkZh;
const ai = english ? aiEn : aiZh;
const delivery = english ? deliveryEn : deliveryZh;
const permissions = english ? permissionsEn : permissionsZh;
const errors = english ? errorsEn : errorsZh;
const details = english ? detailsEn : detailsZh;
const findings = english ? findingsEn : findingsZh;
const identity = english ? identityEn : identityZh;
const display = english ? displayEn : displayZh;
const locale = english ? localeEn : localeZh;
const hardware = english ? hardwareEn : hardwareZh;
const privacy = english ? privacyEn : privacyZh;
const networkScene = english ? networkSceneEn : networkSceneZh;
const geolocation = english ? geolocationEn : geolocationZh;
const camera = english ? cameraEn : cameraZh;
const microphone = english ? microphoneEn : microphoneZh;
const summary = english ? summaryEn : summaryZh;
const permissionsSummary = english ? permissionsSummaryEn : permissionsSummaryZh;
const permissionResults = english ? permissionResultsEn : permissionResultsZh;
export const content = {
  profileAnalysis,
  variants,
  controls,
  nav,
  help,
  boot,
  task,
  cleanup,
  runtimeConfig,
  recovery,
  local,
  network,
  ai,
  delivery,
  permissions,
  permissionResults,
  errors,
  details,
  findings,
  commands,
  chapters,
  scenes: {
    identity,
    display,
    locale,
    hardware,
    privacy,
    network: networkScene,
    geolocation,
    camera,
    microphone,
    summary,
    permissions_summary: permissionsSummary,
  },
};
export type SceneId = keyof typeof content.scenes;
export function interpolate(t: string, v: Record<string, unknown>) {
  const rendered = formatPhrase(t, v, '—');
  return english ? rendered.trimEnd() : rendered;
}
