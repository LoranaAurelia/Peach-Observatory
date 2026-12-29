import type { AiInput } from '../contracts';

const habit =
  /习惯.{0,20}中文|中文.{0,20}习惯|(?:平时|日常).{0,12}(?:用|看|读)中文|(?:常用|常看|常读)中文|用中文.{0,6}(?:比较多|更多)/;
const tentative = /可能|或许|也许|大概|似乎|看起来|咱猜|猜测|推测|更像|像是|吧\s*$/;
const certain = /肯定|一定|确认|确定|必然|必定|显然|明显|毫无疑问|大概率|很可能|应该/;
// Only a complete limitation clause is exempt. Negation in another clause
// must not shelter an affirmative habit claim later in the paragraph.
const limitation =
  /^(?:(?:仅凭|单凭)?(?:这(?:些)?(?:设置|记录|线索)?|浏览器(?:的)?(?:语言|中文)(?:设置)?|中文(?:设置)?)?)?(?:也|并)?(?:不能|无法|不足以)(?:据此)?(?:判断|确认|确定|证明|推断)(?:你(?:的)?)?(?:(?:平时|日常)是否(?:常)?用中文|是否习惯(?:使用)?中文|(?:日常|语言|用语|中文使用)习惯)$/;

/** A preferred UI language supports a tentative language-habit guess by itself.
 * Timezone is a separate setting, not a prerequisite for speaking Chinese.
 * facts/findingRefs must already be restricted to the paragraph's citations. */
export function languageHabitIssue(
  text: string,
  facts: AiInput['facts'],
  findingRefs: readonly string[],
): 'LANGUAGE_RULE_MISSING' | 'LANGUAGE_CERTAINTY' | undefined {
  const languages = facts.find((fact) => fact.id === 'languages');
  const preferredChinese =
    languages?.id === 'languages' && /^zh(?:-|$)/i.test(languages.value[0] ?? '');
  const combination = findingRefs.some((id) => ['chineseLocale', 'networkLocale'].includes(id));
  const supported = preferredChinese || (!languages && combination);
  for (const part of text.split(/[。！？；，,\n]|但是|不过|然而|但|而是|而且|其实/)) {
    const clause = part.trim();
    if (!habit.test(clause) || limitation.test(clause)) continue;
    if (!supported) return 'LANGUAGE_RULE_MISSING';
    if (certain.test(clause) || !tentative.test(clause)) return 'LANGUAGE_CERTAINTY';
  }
}
