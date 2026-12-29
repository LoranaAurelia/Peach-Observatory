import { NarrationSchema, type HistoryBlock, type Narration } from '../contracts';
import { isSafeAiNarration } from './narration';

/** Summaries must recount retained evidence after redaction. Their accepted,
 * fact-free opening and ending can survive without retaining the old analysis. */
export function summaryFraming(block: HistoryBlock): Narration | undefined {
  if (
    !['summary', 'permissions_summary'].includes(block.scene) ||
    !(
      block.narrationSource === 'ai' ||
      ['legacy', 'restored'].includes(block.narrationFallback ?? '')
    ) ||
    block.lines.length < 2
  )
    return;
  const intro = block.lines[0],
    outro = block.lines.at(-1);
  if (!isSafeAiNarration(intro) || !isSafeAiNarration(outro)) return;
  const parsed = NarrationSchema.safeParse({
    scenes: [
      {
        sceneId: block.scene,
        intro,
        outro,
        factRefs: [],
        findingRefs: [],
      },
    ],
  });
  return parsed.success ? parsed.data : undefined;
}
