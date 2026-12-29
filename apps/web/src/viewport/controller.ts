export class ScrollController {
  following = true;
  private active = false;
  private requested = 0;
  private settleRequested = 0;
  private previous = 0;
  private programmatic = false;
  private resize: ResizeObserver;
  private inputUntil = 0;
  private inputPending = false;
  private heldFollowing?: boolean;
  private inputSettled?: ReturnType<typeof setTimeout>;
  private anchor?: { following: boolean; anchorId?: string; offsetPx?: number };
  onChange: ((following: boolean) => void) | undefined;
  private intent = (event: Event) => {
    const keyboard = event as KeyboardEvent,
      pointer = event as PointerEvent;
    if (
      ['wheel', 'touchmove'].includes(event.type) ||
      (event.type === 'keydown' &&
        ['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' '].includes(
          keyboard.key,
        )) ||
      (event.type === 'pointerdown' &&
        pointer.clientX >= this.element.getBoundingClientRect().right - 18)
    ) {
      this.heldFollowing = undefined;
      this.inputUntil = performance.now() + 1200;
      // Input wins over a queued follow/anchor correction, including the frame
      // immediately after a programmatic scroll. Its native scroll event must
      // be allowed to leave follow mode.
      cancelAnimationFrame(this.requested);
      this.requested = 0;
      cancelAnimationFrame(this.settleRequested);
      this.settleRequested = 0;
      this.programmatic = false;
      this.waitForInput();
    }
  };
  constructor(
    public element: HTMLElement,
    content: HTMLElement,
  ) {
    this.previous = element.scrollTop;
    this.resize = new ResizeObserver(() => this.output());
    this.resize.observe(content);
    // Height-only viewport changes do not necessarily resize the content.
    this.resize.observe(element);
    for (const event of ['wheel', 'touchmove', 'pointerdown', 'keydown'])
      element.addEventListener(event, this.intent, { passive: true });
  }
  private atBottom() {
    return this.element.scrollHeight - this.element.scrollTop - this.element.clientHeight <= 2;
  }
  scroll() {
    const e = this.element;
    const bottom = this.atBottom();
    if (!this.programmatic) {
      if (performance.now() < this.inputUntil) this.waitForInput();
      if (e.scrollTop < this.previous - 0.5 && performance.now() < this.inputUntil) this.set(false);
      else if (bottom && e.scrollTop > this.previous + 0.5 && performance.now() < this.inputUntil)
        this.set(true);
    }
    this.previous = e.scrollTop;
    if (!this.following) this.anchor = this.capture();
  }
  set(v: boolean) {
    if (this.following !== v) {
      this.following = v;
      this.onChange?.(v);
    }
    if (v) this.anchor = undefined;
  }
  inspect() {
    this.heldFollowing = undefined;
    this.finishInput();
    this.set(false);
    this.anchor = this.capture();
  }
  /** Freeze a progress control through pointerdown/focus/click without losing
   * the reader's previous follow choice. A native scroll cancels that choice. */
  holdOutput() {
    const following = this.heldFollowing ?? (this.following || this.atBottom());
    this.inspect();
    this.heldFollowing = following;
  }
  /** Start/finish output using the current choice. Never resume a stale choice
   * after a reader has scrolled while an asynchronous action was pending. */
  beginOutput() {
    const following =
      this.heldFollowing ?? (this.following || (!this.inputPending && this.atBottom()));
    this.heldFollowing = undefined;
    this.active = true;
    if (following === true) this.set(true);
    this.output();
  }
  output() {
    if (!this.active || this.requested || this.inputPending) return;
    this.requested = requestAnimationFrame(() => {
      this.requested = 0;
      if (!this.active || this.inputPending) return;
      if (!this.following) {
        if (this.anchor) this.restore(this.anchor);
        return;
      }
      this.programmatic = true;
      this.element.scrollTop = this.element.scrollHeight;
      this.previous = this.element.scrollTop;
      this.settle();
    });
  }
  latest() {
    this.heldFollowing = undefined;
    this.finishInput();
    this.active = true;
    this.set(true);
    this.output();
  }
  /** Explicit inspection only. Appending a reply must use beginOutput/output. */
  read(id: string) {
    this.heldFollowing = undefined;
    this.finishInput();
    cancelAnimationFrame(this.requested);
    this.requested = 0;
    cancelAnimationFrame(this.settleRequested);
    this.settleRequested = 0;
    this.active = true;
    this.set(false);
    const target = [
      ...this.element.querySelectorAll<HTMLElement>('[data-reading], [data-block]'),
    ].find((element) => element.dataset.reading === id || element.dataset.block === id);
    if (target) {
      // Explicit reader navigation also moves keyboard/screen-reader position.
      // Resize restoration must not steal focus, so this belongs only in read().
      target.focus?.({ preventScroll: true });
      this.programmatic = true;
      this.element.scrollTop +=
        target.getBoundingClientRect().top - this.element.getBoundingClientRect().top - 16;
      this.previous = this.element.scrollTop;
      this.settle();
    }
    // Short output can clamp scrollTop before the requested inset is reached.
    // Keep that achieved position: future paragraphs must not slowly drag the
    // first paragraph upward just to satisfy an initially unreachable inset.
    this.anchor = target
      ? {
          following: false,
          anchorId: id,
          offsetPx: target.getBoundingClientRect().top - this.element.getBoundingClientRect().top,
        }
      : this.capture();
  }
  visible(id: string) {
    const block = [...this.element.querySelectorAll<HTMLElement>('[data-block]')].find(
      (element) => element.dataset.block === id,
    );
    if (!block) return false;
    const top = this.element.getBoundingClientRect().top;
    const bounds = block.getBoundingClientRect();
    return bounds.bottom > top && bounds.top < top + this.element.clientHeight;
  }
  capture() {
    const e = this.element;
    const top = e.getBoundingClientRect().top;
    const paragraphs = [...e.querySelectorAll<HTMLElement>('[data-reading]')].filter((b) =>
      /-(?:paragraph|finding)-\d+$/.test(b.dataset.reading ?? ''),
    );
    const visible = paragraphs.find((b) => {
      const bounds = b.getBoundingClientRect();
      return bounds.bottom > top + 5 && bounds.top < top + e.clientHeight;
    });
    const blocks = [...e.querySelectorAll<HTMLElement>('[data-block]')];
    const block =
      visible ?? blocks.find((b) => b.getBoundingClientRect().bottom > top + 5) ?? blocks.at(-1);
    return {
      following: this.following,
      anchorId: block?.dataset.reading ?? block?.dataset.block,
      offsetPx: block ? block.getBoundingClientRect().top - top : 0,
    };
  }
  restore(v: { following: boolean; anchorId?: string; offsetPx?: number }) {
    this.active = true;
    this.set(v.following);
    if (v.following) this.output();
    else if (v.anchorId) {
      const b = [
        ...this.element.querySelectorAll<HTMLElement>('[data-reading], [data-block]'),
      ].find((b) => (b.dataset.reading ?? b.dataset.block) === v.anchorId);
      if (b) {
        this.programmatic = true;
        this.element.scrollTop +=
          b.getBoundingClientRect().top -
          this.element.getBoundingClientRect().top -
          (v.offsetPx ?? 0);
        this.previous = this.element.scrollTop;
        this.anchor = v;
        this.settle();
      }
    }
  }
  reset() {
    this.heldFollowing = undefined;
    this.finishInput();
    this.active = false;
    cancelAnimationFrame(this.requested);
    this.requested = 0;
    cancelAnimationFrame(this.settleRequested);
    this.settleRequested = 0;
    this.programmatic = false;
    this.inputUntil = 0;
    this.set(true);
    this.element.scrollTop = 0;
    this.previous = 0;
  }
  destroy() {
    this.finishInput();
    this.active = false;
    this.resize.disconnect();
    cancelAnimationFrame(this.requested);
    cancelAnimationFrame(this.settleRequested);
    for (const event of ['wheel', 'touchmove', 'pointerdown', 'keydown'])
      this.element.removeEventListener(event, this.intent);
  }
  private settle() {
    cancelAnimationFrame(this.settleRequested);
    this.settleRequested = requestAnimationFrame(() => {
      this.settleRequested = 0;
      this.programmatic = false;
    });
  }
  private waitForInput() {
    this.inputPending = true;
    clearTimeout(this.inputSettled);
    this.inputSettled = setTimeout(() => {
      this.inputPending = false;
      // A native smooth scroll may have moved since the last scroll event.
      // Rebase on the user's current position, never the pre-input anchor.
      if (!this.following) this.anchor = this.capture();
      this.output();
    }, 120);
  }
  private finishInput() {
    clearTimeout(this.inputSettled);
    this.inputPending = false;
    this.inputUntil = 0;
  }
}
