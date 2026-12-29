import { writable, get } from 'svelte/store';
import { english } from '../../../../packages/config/locale';
import { publicConfig } from '../../../../packages/config/public';
export interface Presentation {
  blockId: string;
  phase: 'typing' | 'results' | 'reading' | 'dialogue' | 'more' | 'ready';
  commandChars: number;
  rows: number;
  textChars: number;
  findings?: number;
  page?: number;
  pages?: number;
  paragraphStart?: number;
  findingStart?: number;
}
interface ReadingSequence {
  paragraphs: string[];
  findings: number;
}
interface ReadingPage {
  start: number;
  end: number;
  findingStart: number;
  findingEnd: number;
}

/** Keep sentences intact; long paragraphs get their own page. */
export function readingPages(sequence: ReadingSequence): ReadingPage[] {
  const pages: ReadingPage[] = [];
  // Latin prose uses roughly twice as many characters per line.
  const maxChars = publicConfig.readingMaxChars * (english ? 1.8 : 1);
  let start = 0,
    size = 0;
  sequence.paragraphs.forEach((paragraph, index) => {
    if (
      index > start &&
      (index - start >= publicConfig.readingMaxParagraphs || size + paragraph.length > maxChars)
    ) {
      pages.push({ start, end: index, findingStart: 0, findingEnd: 0 });
      start = index;
      size = 0;
    }
    size += paragraph.length;
  });
  const end = sequence.paragraphs.length;
  if (end) pages.push({ start, end, findingStart: 0, findingEnd: 0 });
  for (let index = 0; index < sequence.findings; index += publicConfig.readingMaxFindings)
    pages.push({
      start: end,
      end,
      findingStart: index,
      findingEnd: Math.min(sequence.findings, index + publicConfig.readingMaxFindings),
    });
  return pages.length ? pages : [{ start: 0, end: 0, findingStart: 0, findingEnd: 0 }];
}
export class Presenter {
  store = writable<Presentation>({
    blockId: '',
    phase: 'ready',
    commandChars: 0,
    rows: 0,
    textChars: 0,
  });
  private timer?: ReturnType<typeof setInterval>;
  private elapsed = 0;
  private last = 0;
  private command = '';
  private rowCount = 0;
  private textLength = 0;
  private sequence?: ReadingSequence;
  private pages: ReadingPage[] = [];
  private page = -1;
  private fast = false;
  private isPaused = false;
  private visibilityChanged = () => {
    this.last = performance.now();
  };
  get paused() {
    return this.isPaused;
  }
  set paused(value: boolean) {
    if (value !== this.isPaused) this.last = performance.now();
    this.isPaused = value;
  }
  play(
    id: string,
    command: string,
    rows: number,
    textLength: number,
    fast = false,
    sequence?: ReadingSequence,
  ) {
    this.stop();
    this.command = command;
    this.rowCount = rows;
    this.textLength = textLength;
    this.sequence = sequence;
    this.pages = sequence ? readingPages(sequence) : [];
    this.page = -1;
    this.fast = fast;
    this.elapsed = 0;
    this.store.set({
      blockId: id,
      phase: 'typing',
      commandChars: 0,
      rows: 0,
      textChars: 0,
      ...(sequence ? { findings: 0, page: 0, pages: this.pages.length } : {}),
    });
    if (fast) this.skip();
    else this.run();
  }
  private run() {
    this.last = performance.now();
    if (typeof document !== 'undefined')
      document.addEventListener('visibilitychange', this.visibilityChanged);
    this.timer = setInterval(() => this.tick(), 24);
  }
  private tick() {
    const now = performance.now();
    const delta = now - this.last;
    this.last = now;
    if (this.paused || (typeof document !== 'undefined' && document.hidden)) return;
    this.elapsed += delta;
    const s = get(this.store);
    // Whole paragraphs and cards appear once. Their existing text never grows,
    // rewraps or shifts while the reader is looking at it.
    if (this.sequence && s.phase === 'dialogue') {
      const paragraphs = this.sequence.paragraphs;
      const page = this.pages[this.page];
      const count = Math.min(page.end, page.start + 1 + Math.floor(this.elapsed / 420));
      const textChars = paragraphs.slice(0, count).join('\n\n').length;
      const findings = Math.min(
        page.findingEnd,
        page.findingStart + 1 + Math.floor(this.elapsed / 360),
      );
      if (count === page.end && findings === page.findingEnd) this.skip();
      else this.store.set({ ...s, textChars, findings });
      return;
    }
    const commandTime = Math.min(800, this.command.length * publicConfig.commandMs + 80);
    const rowInterval = this.sequence ? 120 : 30;
    const rowTime = this.rowCount * rowInterval + publicConfig.transitionMs;
    const textTime = this.textLength * publicConfig.phraseMs;
    if (this.elapsed < commandTime) {
      const proportion = this.elapsed / commandTime;
      const pause = this.command.indexOf(' --') / this.command.length;
      let f = proportion;
      if (proportion > pause && proportion < pause + 0.08) f = pause;
      this.store.set({
        ...s,
        commandChars: Math.min(this.command.length, Math.floor(f * this.command.length)),
      });
    } else if (this.elapsed < commandTime + rowTime) {
      this.store.set({
        ...s,
        phase: 'results',
        commandChars: this.command.length,
        rows: Math.min(this.rowCount, Math.ceil((this.elapsed - commandTime) / rowInterval)),
      });
    } else if (this.sequence) this.skip();
    else if (this.elapsed < commandTime + rowTime + textTime) {
      this.store.set({
        ...s,
        phase: 'dialogue',
        commandChars: this.command.length,
        rows: this.rowCount,
        textChars: Math.floor((this.elapsed - commandTime - rowTime) / publicConfig.phraseMs),
      });
    } else this.skip();
  }
  /** Reveal the current segment; never cross a reader's explicit continue gate. */
  skip(all = false) {
    const state = get(this.store);
    if (state.phase === 'ready') return;
    if (!all && this.sequence && state.phase === 'more') return;
    this.stop();
    const reading = !all && this.sequence && ['typing', 'results', 'reading'].includes(state.phase);
    if (!all && this.sequence && !reading && this.page >= 0) {
      const page = this.pages[this.page];
      this.store.update((s) => ({
        ...s,
        phase: this.page + 1 < this.pages.length ? 'more' : 'ready',
        textChars: this.sequence!.paragraphs.slice(0, page.end).join('\n\n').length,
        findings: page.findingEnd,
      }));
      return;
    }
    this.store.update((s) => ({
      ...s,
      phase: reading ? 'reading' : 'ready',
      commandChars: this.command.length,
      rows: this.rowCount,
      textChars: reading ? 0 : this.textLength,
      ...(this.sequence ? { findings: reading ? 0 : this.sequence.findings } : {}),
    }));
  }
  continue(fast = this.fast) {
    if (!['reading', 'more'].includes(get(this.store).phase) || !this.sequence) return;
    this.page++;
    const page = this.pages[this.page];
    if (!page) return;
    this.elapsed = 0;
    this.store.update((s) => ({
      ...s,
      phase: 'dialogue',
      page: this.page + 1,
      pages: this.pages.length,
      paragraphStart: page.start < page.end ? page.start : undefined,
      findingStart: page.start === page.end ? page.findingStart : undefined,
      textChars: this.sequence!.paragraphs.slice(0, Math.min(page.start + 1, page.end)).join('\n\n')
        .length,
      findings: page.start === page.end ? Math.min(page.findingStart + 1, page.findingEnd) : 0,
    }));
    if (fast) this.skip();
    else this.run();
  }
  restore() {
    this.stop();
    this.sequence = undefined;
    this.pages = [];
    this.page = -1;
    this.store.set({ blockId: '', phase: 'ready', commandChars: 0, rows: 0, textChars: 0 });
  }
  stop() {
    clearInterval(this.timer);
    this.timer = undefined;
    if (typeof document !== 'undefined')
      document.removeEventListener('visibilitychange', this.visibilityChanged);
  }
}
