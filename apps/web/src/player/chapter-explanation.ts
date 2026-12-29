import { english, sentenceGap } from '../../../../packages/config/locale';
import type { HistoryBlock } from '../../../../packages/contracts';
import { content } from '../../../../packages/story/content';
import { hasUsableValue } from '../../../../packages/story/observations';
import { label } from '../format';
import copyZh from '../../../../content/locales/zh-CN/ui/chapter-explanations.json';
import copyEn from '../../../../content/locales/en/ui/chapter-explanations.json';
const copy = english ? copyEn : copyZh;

export const explanationCopy = copy;

const normalized = (text: string) =>
  text
    .normalize('NFKC')
    .replace(/[\p{P}\p{Z}\s]/gu, '')
    .toLowerCase();

/** Display-only deduplication. This never validates, rewrites or rejects AI narration. */
export function additionalExplanation(text: string, narration: string[]) {
  const sentences = (value: string) =>
    english
      ? value.split(/(?<=[.!?])\s+|\n+/u)
      : (value.match(/[^。！？!?；;\n]+[。！？!?；;]?/gu) ?? []);
  const said = narration
    .flatMap((line) => [line, ...sentences(line)])
    .map(normalized)
    .filter(Boolean);
  return sentences(text)
    .filter((sentence) => {
      const candidate = normalized(sentence);
      return (
        candidate &&
        !said.some(
          (line) =>
            line.includes(candidate) ||
            (line.length >= 16 &&
              candidate.includes(line) &&
              line.length / candidate.length >= 0.8),
        )
      );
    })
    .join(sentenceGap);
}

/** A follow-up belongs only to this block. It explains how its fields were read,
 * not the preceding/following stages, and never replays generated conclusions. */
export function chapterExplanation(block: HistoryBlock) {
  const usable = block.observations.filter((item) => hasUsableValue(item));
  const report = copy.reports[block.scene as keyof typeof copy.reports];
  const chapter = content.chapters.find((item) => item.id === block.scene);
  const keys: readonly string[] =
    chapter?.keys ??
    (block.scene === 'network' ? ['network', 'webrtc', 'networkRoutes'] : [block.scene]);
  const scoped = usable.filter((item) => keys.includes(item.probeId));
  const seen = new Set<string>();
  const sections =
    usable.length && report
      ? report.map((text, index) => ({ id: `method-${index}`, title: '', text }))
      : scoped.flatMap((item) => {
          const text = copy.how[item.probeId as keyof typeof copy.how];
          if (!text || seen.has(item.probeId)) return [];
          seen.add(item.probeId);
          return [{ id: item.probeId, title: label(item.probeId), text }];
        });
  const additional = sections
    .map((section) => ({
      ...section,
      text: additionalExplanation(section.text, block.lines),
    }))
    .filter((section) => section.text);
  return {
    sections: additional,
    empty: additional.length
      ? ''
      : usable.length
        ? copy.covered
        : block.observations.some((item) => item.reasonCode === 'omitted_on_restore')
          ? copy.restored
          : block.observations.length
            ? copy.unavailable
            : copy.empty,
  };
}
