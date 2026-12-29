import { english } from '../config/locale';
import type { ObservationMap } from '../contracts';
import { hasUsableValue } from './observations';
import { systemFamily, systemConflict } from './identity-signals';
import copyZh from '../../content/locales/zh-CN/scenes/device-assessment.json';
import copyEn from '../../content/locales/en/scenes/device-assessment.json';
const copy = english ? copyEn : copyZh;

const valid = (o: ObservationMap, key: string) =>
  hasUsableValue(o[key], key) && Number.isFinite(Date.parse(o[key].observedAt));
export function sameDeviceSample(o: ObservationMap, keys: string[]) {
  return (
    keys.every((k) => valid(o, k)) &&
    keys.every((k) => o[k].snapshotId === o[keys[0]].snapshotId) &&
    Math.max(...keys.map((k) => Date.parse(o[k].observedAt))) -
      Math.min(...keys.map((k) => Date.parse(o[k].observedAt))) <=
      5000
  );
}
/** Distinguish declarations from hypotheses. Never promote GPU/touch guesses
 * into the self-reported platform fact sent to the model. */
export function deviceAssessment(o: ObservationMap) {
  const get = (key: string): any => (valid(o, key) ? o[key].value : undefined);
  const ua = get('ua');
  if (typeof ua !== 'string') return undefined;
  const hints = sameDeviceSample(o, ['ua', 'uaHints']) ? get('uaHints') : undefined;
  const declared = systemFamily(ua, '');
  const hinted = typeof hints?.platform === 'string' ? systemFamily('', hints.platform) : undefined;
  const compatible = declared === 'Linux' && ['Android', 'ChromeOS'].includes(hinted ?? '');
  const family = compatible || !declared || declared === 'Other' ? (hinted ?? declared) : declared;
  if (systemConflict(o))
    return {
      family: undefined,
      shape: undefined,
      kind: 'conflict',
      lines: [] as string[],
      hypothesis: false,
    };
  const hasInput = sameDeviceSample(o, ['ua', 'input']);
  const input = hasInput ? get('input') : undefined;
  const touch =
    Number.isInteger(input?.touchPoints) && input.touchPoints > 0 && input.touchPoints <= 100;
  const touchFirst =
    touch && input.coarse === true && input.fine === false && input.hover === false;
  const mixed = touch && (input.fine === true || input.hover === true);
  const large = ['screen', 'viewport'].some(
    (key) =>
      sameDeviceSample(o, ['ua', 'input', key]) && Math.min(get(key).width, get(key).height) >= 600,
  );
  const gpu = sameDeviceSample(o, ['ua', 'input', 'webgl']) ? get('webgl')?.renderer : '';
  const mobileGpu = typeof gpu === 'string' && /Adreno|Mali|PowerVR/i.test(gpu);
  const chrome = /(?:Chrome|CriOS|EdgA|SamsungBrowser)\//.test(ua);
  const declaredTablet = Array.isArray(hints?.formFactors) && hints.formFactors.includes('Tablet');
  const lines: string[] = [];
  let kind = 'declared',
    shape: 'phone' | 'tablet' | undefined,
    hypothesis = false;
  if (family === 'Android') {
    if (declaredTablet && touch) shape = 'tablet';
    else if (/Android.*Mobile/.test(ua) && touch) shape = 'phone';
    else if (touch && (declaredTablet || (large && !/Mobile/.test(ua)))) shape = 'tablet';
    if (compatible) {
      kind = 'androidHints';
      lines.push(copy.androidHints);
    } else if (sameDeviceSample(o, ['ua', 'platform']) && /Linux/i.test(get('platform'))) {
      kind = 'androidLinux';
      lines.push(copy.androidLinux);
    }
    if (shape === 'tablet')
      lines.push(declaredTablet ? copy.androidTabletHint : copy.androidTablet);
    else if (!/Mobile/.test(ua) && touch && !large) lines.push(copy.androidUnresolvedShape);
    if (mixed) lines.push(copy.androidPointer);
  } else if (family === 'ChromeOS') {
    kind = 'chromeOS';
    lines.push(copy.chromeOS);
    if (touch) lines.push(copy.chromeOSTouch);
  } else if (
    family === 'macOS' &&
    /Macintosh/.test(ua) &&
    touchFirst &&
    input.touchPoints >= 2 &&
    /Safari\//.test(ua) &&
    !/Chrome|Chromium|Edg|OPR/.test(ua)
  ) {
    kind = 'ipadDesktop';
    shape = 'tablet';
    hypothesis = true;
    lines.push(copy.ipadDesktop);
  } else if (family === 'Linux' && chrome && touchFirst && mobileGpu) {
    kind = large ? 'linuxAndroidTablet' : 'linuxAndroidMobile';
    if (large) shape = 'tablet';
    hypothesis = true;
    lines.push(large ? copy.linuxAndroidTablet : copy.linuxAndroidMobile);
  } else if (family === 'Linux' && touchFirst) {
    kind = 'linuxTouch';
    lines.push(copy.linuxTouch);
  } else if (family === 'Windows' && mixed) {
    kind = 'windowsHybrid';
    hypothesis = true;
    lines.push(copy.windowsHybrid);
  } else if (family === 'Linux' && mixed) {
    kind = 'linuxHybrid';
    lines.push(copy.linuxHybrid);
  }
  return { family, shape, kind, lines, hypothesis };
}
