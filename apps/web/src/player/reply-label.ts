import { english } from '../../../../packages/config/locale';
import repliesZh from '../../../../content/locales/zh-CN/ui/reading-replies.json';
import repliesEn from '../../../../content/locales/en/ui/reading-replies.json';
const replies = english ? repliesEn : repliesZh;

/** A session's random seed gives variety without rerender, focus or timing
 * changes swapping the words under the reader's pointer. Adjacent pages rotate. */
export function replyLabel(
  scene: string,
  phase: 'reading' | 'more' | 'permissionRead' | 'explain',
  page: number,
  seed: number,
  blockId: string,
) {
  const report = ['summary', 'permissions_summary'].includes(scene);
  const group =
    phase === 'explain'
      ? 'explain'
      : phase === 'permissionRead'
        ? 'permissionRead'
        : phase === 'reading'
          ? report
            ? 'report'
            : 'interpret'
          : report
            ? 'reportMore'
            : 'more';
  let hash = seed >>> 0;
  for (const char of blockId + group) hash = Math.imul(hash ^ char.charCodeAt(0), 16777619) >>> 0;
  const choices =
    group === 'explain'
      ? (replies.explain[scene as keyof typeof replies.explain] ?? replies.explain.default)
      : replies[group];
  return choices[((hash % choices.length) + Math.max(0, page)) % choices.length];
}
