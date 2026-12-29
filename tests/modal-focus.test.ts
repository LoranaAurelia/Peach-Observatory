import test from 'node:test';
import assert from 'node:assert/strict';
import { restoreDialogFocus } from '../apps/web/src/components/modal-focus';

function harness() {
  const frames = new Map<number, FrameRequestCallback>();
  const timers = new Map<number, () => void>();
  let next = 1;
  let notifyMutation = () => {};
  let observing = false;
  const view = {
    requestAnimationFrame(callback: FrameRequestCallback) { const id = next++; frames.set(id, callback); return id; },
    cancelAnimationFrame(id: number) { frames.delete(id); },
    setTimeout(callback: () => void) { const id = next++; timers.set(id, callback); return id; },
    clearTimeout(id: number) { timers.delete(id); },
    MutationObserver: class {
      constructor(callback: () => void) { notifyMutation = () => { if (observing) callback(); }; }
      observe() { observing = true; }
      disconnect() { observing = false; }
    },
  };
  const body = {};
  const heading = {};
  const doc = Object.assign(new EventTarget(), { body, documentElement: {}, activeElement: heading, defaultView: view });
  let focusCalls = 0;
  const trigger = {
    isConnected: true,
    disabled: false,
    inert: false,
    visible: true,
    matches() { return this.disabled; },
    closest() { return this.inert ? {} : null; },
    getClientRects() { return this.visible ? [{}] : []; },
    focus(options: FocusOptions) {
      assert.equal(options.preventScroll, true);
      focusCalls++;
      doc.activeElement = this;
      doc.dispatchEvent(new Event('focusin'));
    },
  };
  const dialog = { ownerDocument: doc, contains: (element: unknown) => element === heading };
  const flush = () => { const callbacks = [...frames.values()]; frames.clear(); callbacks.forEach((callback) => callback(0)); };
  const start = () => restoreDialogFocus(trigger as unknown as HTMLElement, dialog as unknown as HTMLDialogElement);
  return {
    doc, trigger, start, flush,
    mutate: () => notifyMutation(),
    expire: () => { const callbacks = [...timers.values()]; timers.clear(); callbacks.forEach((callback) => callback()); },
    get focusCalls() { return focusCalls; },
    get pending() { return observing || frames.size > 0 || timers.size > 0; },
  };
}

test('modal close waits through the trigger transition gate and restores focus once enabled', () => {
  const h = harness();
  h.start();
  // Svelte applies the gate after dialog.close(), in the same closing render.
  h.trigger.disabled = true;
  h.doc.activeElement = h.doc.body;
  h.mutate();
  h.flush();
  assert.equal(h.focusCalls, 0);
  assert.equal(h.pending, true);
  h.trigger.disabled = false;
  h.mutate();
  h.flush();
  assert.equal(h.doc.activeElement, h.trigger);
  assert.equal(h.focusCalls, 1);
  assert.equal(h.pending, false);
});

test('an enabled trigger is restored after the closing render', () => {
  const h = harness();
  h.start();
  assert.equal(h.focusCalls, 0);
  h.flush();
  assert.equal(h.doc.activeElement, h.trigger);
  assert.equal(h.pending, false);
});

for (const intent of ['focusin', 'pointerdown', 'keydown']) {
  test(`pending focus restoration respects later ${intent} intent`, () => {
    const h = harness();
    h.trigger.disabled = true;
    h.start();
    h.flush();
    if (intent === 'focusin') h.doc.activeElement = {};
    else h.doc.activeElement = h.doc.body;
    h.doc.dispatchEvent(new Event(intent));
    h.trigger.disabled = false;
    h.mutate();
    h.flush();
    assert.equal(h.focusCalls, 0);
    assert.equal(h.pending, false);
  });
}

test('a removed trigger or already focused replacement is never reclaimed', () => {
  for (const change of ['removed', 'other-focus']) {
    const h = harness();
    h.start();
    if (change === 'removed') h.trigger.isConnected = false;
    else h.doc.activeElement = {};
    h.flush();
    assert.equal(h.focusCalls, 0);
    assert.equal(h.pending, false);
  }
});

test('a permanently disabled or hidden trigger has a bounded restoration lifetime', () => {
  for (const state of ['disabled', 'inert', 'hidden']) {
    const h = harness();
    h.trigger.disabled = state === 'disabled';
    h.trigger.inert = state === 'inert';
    h.trigger.visible = state !== 'hidden';
    h.start();
    h.flush();
    assert.equal(h.focusCalls, 0);
    assert.equal(h.pending, true);
    h.expire();
    assert.equal(h.pending, false);
    h.trigger.disabled = false;
    h.trigger.inert = false;
    h.trigger.visible = true;
    h.mutate();
    h.flush();
    assert.equal(h.focusCalls, 0);
  }
});
