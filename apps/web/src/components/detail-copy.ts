import type { Observation } from '../../../../packages/contracts';
import { redactObservation } from '../../../../packages/story/privacy';

export const maskObservation = (observation: Observation): Observation => {
  const safe = redactObservation(observation);
  return observation.value !== undefined && safe.value === undefined
    ? { ...safe, reasonCode: 'masked_in_view' }
    : safe;
};

export const maskedObservationText = (observations: Observation[]) =>
  JSON.stringify(observations.map(maskObservation), null, 2);

function copySelection(text: string, doc: Document): boolean {
  if (!doc.body || typeof doc.execCommand !== 'function') return false;
  const focus = doc.activeElement as HTMLElement | null;
  const input = focus as HTMLInputElement | HTMLTextAreaElement | null;
  const inputSelection = typeof input?.selectionStart === 'number'
    ? { start: input.selectionStart, end: input.selectionEnd!, direction: input.selectionDirection ?? undefined }
    : undefined;
  const selection = doc.getSelection();
  const ranges = selection ? Array.from({ length: selection.rangeCount }, (_, i) => selection.getRangeAt(i).cloneRange()) : [];
  const view = doc.defaultView;
  const scroll = view ? { x: view.scrollX, y: view.scrollY } : undefined;
  const area = doc.createElement('textarea');
  area.value = text;
  area.readOnly = true;
  area.tabIndex = -1;
  area.setAttribute('aria-hidden', 'true');
  area.style.cssText = 'position:fixed;top:0;left:0;width:1px;height:1px;padding:0;border:0;opacity:0;pointer-events:none';
  try {
    doc.body.append(area);
    area.focus({ preventScroll: true });
    area.select();
    return doc.execCommand('copy') === true;
  } catch {
    return false;
  } finally {
    area.remove();
    // The temporary selection is synchronous; restore the user's current focus
    // and selection, including a selection inside an input rather than the page.
    try {
      if (focus?.isConnected) focus.focus({ preventScroll: true });
      if (inputSelection && input?.isConnected)
        input.setSelectionRange(inputSelection.start, inputSelection.end, inputSelection.direction);
      if (selection) {
        selection.removeAllRanges();
        for (const range of ranges) selection.addRange(range);
      }
      if (scroll && view && (view.scrollX !== scroll.x || view.scrollY !== scroll.y))
        view.scrollTo(scroll.x, scroll.y);
    } catch {
      // Selection restoration must not turn a completed copy into a failure.
    }
  }
}

export async function copyText(text: string, doc: Document = document, signal?: AbortSignal): Promise<boolean> {
  if (signal?.aborted) return false;
  try {
    const clipboard = doc.defaultView?.navigator.clipboard;
    if (typeof clipboard?.writeText === 'function') {
      await clipboard.writeText(text);
      return true;
    }
  } catch {
    // A browser may expose the API but deny access; try its user-gesture path.
  }
  // Without Clipboard API this runs before the first await, retaining the click.
  // A rejected old request must not start another write after its view closes.
  if (signal?.aborted) return false;
  return copySelection(text, doc);
}

export type CopyStatus = 'idle' | 'pending' | 'copied' | 'failed';

export class CopyFeedback {
  private generation = 0;
  private pending = false;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private aborter: AbortController | undefined;
  constructor(
    private report: (status: CopyStatus) => void,
    private write: (text: string, signal: AbortSignal) => Promise<boolean> = (text, signal) => copyText(text, document, signal),
  ) {}

  reset() {
    this.generation++;
    this.pending = false;
    this.aborter?.abort();
    clearTimeout(this.timer);
    this.report('idle');
  }

  async copy(text: string) {
    if (this.pending) return;
    const generation = ++this.generation;
    const aborter = new AbortController();
    this.aborter = aborter;
    this.pending = true;
    clearTimeout(this.timer);
    this.report('pending');
    let copied = false;
    try { copied = await this.write(text, aborter.signal); } catch { /* Report failure below. */ }
    if (generation !== this.generation) return;
    this.pending = false;
    this.report(copied ? 'copied' : 'failed');
    this.timer = setTimeout(() => {
      if (generation === this.generation) this.report('idle');
    }, 2000);
  }
}
