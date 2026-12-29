import { uiLocale, english } from '../../../../packages/config/locale';
import type { Session } from '../../../../packages/contracts';
import { compose, isReadableNarration } from '../../../../packages/story/composer';
import { isRenderableNarration } from '../../../../packages/story/narration';
import { content, type SceneId } from '../../../../packages/story/content';
import { evaluate, RULE_VERSION } from '../../../../packages/rules';
import { summaryFraming } from '../../../../packages/story/recovery-framing';

// Keep the original evidence, chapter IDs and scroll anchors. Updating copy is
// a local rendering migration: it must never trigger probes or paid generation.
export function restoreHistoryCopy(session: Session) {
  let updated = false;
  const languageChanged = (session.locale ?? 'zh-CN') !== uiLocale;
  const rulesChanged = languageChanged || session.ruleVersion !== RULE_VERSION;
  const history = session.history.map((block) => {
    // Current accepted AI text survives wording warnings across refreshes.
    // Sensitive-data redaction is handled separately by checkpoint persistence.
    const hasAiFraming =
      block.narrationSource === 'ai' ||
      block.narrationFallback === 'legacy' ||
      block.narrationFallback === 'restored';
    const framingSafe = !hasAiFraming || block.lines.every((line) => isRenderableNarration(line));
    const current =
      session.contentVersion === content.boot.version &&
      framingSafe &&
      block.lines.length > 0 &&
      block.lines.every((line) =>
        hasAiFraming || english ? isRenderableNarration(line) : isReadableNarration(line),
      );
    // These reports describe what is readable now. Checkpoint redaction changes
    // that count even when the prose and rule versions have not changed.
    const liveCounts = block.scene === 'summary' || block.scene === 'permissions_summary';
    if (current && !rulesChanged && !liveCounts) return { ...block, restored: true };
    updated = true;
    const observations = Object.fromEntries(block.observations.map((o) => [o.probeId, o]));
    const findings = rulesChanged || liveCounts ? evaluate(observations) : block.findings;
    const framing = languageChanged ? undefined : summaryFraming(block);
    const fresh = compose(block.scene as SceneId, observations, findings, framing, {
      mode: session.mode,
      seed: session.seed,
      aiEverSent: session.aiEverSent,
      rejectedGuesses: session.rejectedGuesses,
    });
    return {
      ...block,
      profileNarration: undefined,
      lines: fresh.lines,
      reportRows: fresh.reportRows,
      guessTopics: fresh.guessTopics,
      findings: fresh.findings,
      narrationSource: 'template' as const,
      narrationFallback: framing ? ('restored' as const) : fresh.narrationFallback,
      restored: true,
    };
  });
  return { history, updated };
}
