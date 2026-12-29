// Hold progress controls without changing the reader's follow choice. Other
// controls are explicit inspection; they keep the current reading position.
export function inspectTerminalInteraction(
  target: EventTarget | null,
  inspect: () => void,
  holdOutput?: () => void,
) {
  const element = target as Element | null;
  const control = element?.closest?.(
    'button, a, input, select, textarea, summary, [role="button"]',
  );
  if (!control) return;
  if (holdOutput && element?.closest?.('[data-output-control]')) holdOutput();
  else inspect();
}
