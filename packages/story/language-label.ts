import { uiLocale, english } from '../config/locale';
import namesZh from '../../content/locales/zh-CN/scenes/language-names.json';
import namesEn from '../../content/locales/en/scenes/language-names.json';
const names = english ? namesEn : namesZh;

// Spoken copy names the language, not the territory on the preference tag.
// The observation table and evidence still keep the full, original tag.
export function languageLabel(tag: string): string {
  const base = tag.split('-')[0].toLowerCase();
  const name = Object.hasOwn(names, base) ? (names as Record<string, string>)[base] : undefined;
  if (name) return name;
  try {
    return new Intl.DisplayNames([uiLocale], { type: 'language' }).of(base) || tag;
  } catch {
    return tag;
  }
}

// Only narrate familiar language names. Regional/script variants of a
// language are one spoken choice. Leave the full order in the raw list.
export function alternativeLanguage(tags: readonly string[]): string | undefined {
  const first = tags[0]?.split('-')[0].toLowerCase();
  if (!first || !Object.hasOwn(names, first)) return;
  for (const tag of tags.slice(1)) {
    const base = tag.split('-')[0].toLowerCase();
    if (base !== first && Object.hasOwn(names, base))
      return (names as Record<string, string>)[base];
  }
}
