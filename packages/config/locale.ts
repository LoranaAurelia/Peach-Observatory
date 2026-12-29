import { publicConfig } from './public';
import type { Branding } from './branding';
import zh from '../../content/locales/zh-CN/ui/language.json';
import en from '../../content/locales/en/ui/language.json';

export type UiLocale = 'zh-CN' | 'en';
const preferenceKey = 'peach-observatory.language';

export function resolveLocale(search: string, stored: string | null, fallback: UiLocale): UiLocale {
  for (const value of [new URLSearchParams(search).get('lang'), stored]) {
    if (value === 'en' || value === 'zh-CN') return value;
  }
  return fallback;
}

function pageLocale(): UiLocale {
  // Never use navigator.languages as a display preference. It's evidence.
  // Servers use explicit per-request selection for the AI prompt and evidence.
  if (typeof window === 'undefined') return 'zh-CN';
  let stored = null;
  try {
    stored = window.localStorage.getItem(preferenceKey);
  } catch {
    /* URL still works. */
  }
  return resolveLocale(window.location?.search ?? '', stored, publicConfig.locale);
}

// One language per document keeps a running story and its tasks consistent.
export const uiLocale = pageLocale();
export const english = uiLocale === 'en';
export const language = english ? en : zh;
export const sentenceGap = english ? ' ' : '';
export const labelSeparator = english ? ': ' : '：';
export function needsOriginalLanguage(save: { locale?: string; mode: string }) {
  return save.mode === 'ai' && (save.locale === 'en' ? 'en' : 'zh-CN') !== uiLocale;
}

export function switchLanguage() {
  const next = english ? 'zh-CN' : 'en';
  const target = new URL(window.location.href);
  target.searchParams.set('lang', next);
  try {
    window.localStorage.setItem(preferenceKey, next);
  } catch {
    /* URL still works. */
  }
  window.location.replace(target.href);
}

export function displayBranding(brand: Branding, locale: UiLocale): Branding {
  if (locale !== 'en') return brand;
  const translated = { ...brand };
  for (const key of Object.keys(zh.brand) as (keyof typeof zh.brand)[]) {
    if (brand[key] === zh.brand[key]) translated[key] = en.brand[key];
  }
  return translated;
}

// {key} inserts a value. {key|singular|plural} selects an English noun.
// Only catalogue text is parsed. Raw values are never processed as templates.
export function formatPhrase(template: string, values: Record<string, unknown> = {}, missing = '') {
  return template.replace(/\{(\w+)(?:\|([^{}|]+)\|([^{}|]+))?\}/g, (_, key, one, many) =>
    one === undefined ? String(values[key] ?? missing) : Number(values[key]) === 1 ? one : many,
  );
}
