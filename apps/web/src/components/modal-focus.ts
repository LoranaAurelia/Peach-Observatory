// The caller can briefly disable the trigger as part of its transition gate.
// Wait for that gate, but abandon restoration as soon as the user moves on.
export function restoreDialogFocus(
  trigger: HTMLElement | null,
  closedDialog: HTMLDialogElement,
  maxWaitMs = 2500,
): () => void {
  const doc = closedDialog.ownerDocument;
  const view = doc.defaultView;
  if (!trigger?.isConnected || !view) return () => {};

  let stopped = false;
  let frame = 0;
  let timeout = 0;
  const hasOtherFocus = () => {
    const active = doc.activeElement;
    return active !== null && active !== doc.body && active !== doc.documentElement &&
      active !== trigger && !closedDialog.contains(active);
  };
  const stop = () => {
    if (stopped) return;
    stopped = true;
    observer.disconnect();
    view.cancelAnimationFrame(frame);
    view.clearTimeout(timeout);
    doc.removeEventListener('focusin', onFocus, true);
    doc.removeEventListener('pointerdown', stop, true);
    doc.removeEventListener('keydown', stop, true);
  };
  const onFocus = () => { if (hasOtherFocus()) stop(); };
  const attempt = () => {
    frame = 0;
    if (stopped) return;
    if (!trigger.isConnected || hasOtherFocus()) return stop();
    if (trigger.matches(':disabled') || trigger.closest('[inert]') || !trigger.getClientRects().length) return;
    trigger.focus({ preventScroll: true });
    if (doc.activeElement === trigger) stop();
  };
  const schedule = () => {
    if (!stopped && !frame) frame = view.requestAnimationFrame(attempt);
  };
  const observer = new view.MutationObserver(schedule);
  observer.observe(doc.documentElement, {
    subtree: true,
    childList: true,
    attributes: true,
    attributeFilter: ['disabled', 'inert', 'hidden', 'class', 'style'],
  });
  doc.addEventListener('focusin', onFocus, true);
  doc.addEventListener('pointerdown', stop, true);
  doc.addEventListener('keydown', stop, true);
  timeout = view.setTimeout(stop, maxWaitMs);
  // Allow the closing render and its anti-double-click gate to settle first.
  schedule();
  return stop;
}
