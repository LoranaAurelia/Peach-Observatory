import test from 'node:test';
import assert from 'node:assert/strict';
import { ScrollController } from '../apps/web/src/viewport/controller';
import { inspectTerminalInteraction } from '../apps/web/src/viewport/interaction';

function harness() {
  let next = 1;
  const frames = new Map<number, FrameRequestCallback>();
  const resizeCallbacks: { callback: () => void; targets: Set<unknown> }[] = [];
  const listeners = new Map<string, (event: Event) => void>();
  Object.assign(globalThis, {
    requestAnimationFrame: (callback: FrameRequestCallback) => {
      const id = next++;
      frames.set(id, callback);
      return id;
    },
    cancelAnimationFrame: (id: number) => frames.delete(id),
    ResizeObserver: class {
      entry: { callback: () => void; targets: Set<unknown> };
      constructor(callback: () => void) {
        this.entry = { callback, targets: new Set() };
        resizeCallbacks.push(this.entry);
      }
      observe(target: unknown) {
        this.entry.targets.add(target);
      }
      disconnect() {
        this.entry.targets.clear();
      }
    },
  });
  let top = 0;
  let height = 1600;
  let viewportHeight = 500;
  const blocks = [
    { id: 'first', y: 0 },
    { id: 'second', y: 650 },
  ];
  const element = {
    get scrollTop() {
      return top;
    },
    set scrollTop(value: number) {
      top = Math.max(0, Math.min(value, height - viewportHeight));
    },
    get scrollHeight() {
      return height;
    },
    get clientHeight() {
      return viewportHeight;
    },
    getBoundingClientRect: () => ({ top: 100, right: 800 }),
    addEventListener(type: string, listener: (event: Event) => void) {
      listeners.set(type, listener);
    },
    removeEventListener(type: string) {
      listeners.delete(type);
    },
    querySelectorAll: () =>
      blocks.map((block) => ({
        dataset: { block: block.id },
        getBoundingClientRect: () => ({ top: 100 + block.y - top, bottom: 700 + block.y - top }),
      })),
  };
  const content = {};
  const scroll = new ScrollController(element as unknown as HTMLElement, content as HTMLElement);
  const flush = () => {
    const queued = [...frames.values()];
    frames.clear();
    queued.forEach((callback) => callback(0));
  };
  const resize = (target: unknown = content) =>
    resizeCallbacks.forEach((entry) => {
      if (entry.targets.has(target)) entry.callback();
    });
  return {
    scroll,
    element,
    blocks,
    flush,
    resize,
    grow: (pixels: number) => {
      height += pixels;
    },
    viewport: (pixels: number) => {
      viewportHeight = pixels;
      resize(element);
    },
    input: (type: string, props = {}) =>
      listeners.get(type)?.(Object.assign(new Event(type), props)),
  };
}

test('reading anchor survives content resize without jumping to newest output', () => {
  const h = harness();
  h.scroll.restore({ following: false, anchorId: 'second', offsetPx: -30 });
  assert.equal(h.element.scrollTop, 680);
  h.blocks[1].y += 160;
  h.grow(160);
  h.resize();
  h.flush();
  assert.equal(h.element.scrollTop, 840);
  assert.equal(h.scroll.capture().anchorId, 'second');
  assert.equal(h.scroll.capture().offsetPx, -30);
  assert.equal(h.scroll.following, false);
  h.scroll.destroy();
});

test('clearing a session cancels queued follow-to-bottom output', () => {
  const h = harness();
  h.scroll.latest();
  h.scroll.reset();
  h.flush();
  assert.equal(h.element.scrollTop, 0);
  h.scroll.destroy();
});

test('multiple output events coalesce and explicit LATEST resumes follow', () => {
  const h = harness();
  h.scroll.restore({ following: false, anchorId: 'second', offsetPx: 0 });
  h.scroll.latest();
  h.resize();
  h.resize();
  h.flush();
  assert.equal(h.scroll.following, true);
  assert.equal(h.element.scrollTop, 1100);
  h.scroll.destroy();
});

test('height-only viewport changes retain follow mode at the latest output', () => {
  const h = harness();
  h.scroll.latest();
  h.flush();
  assert.equal(h.element.scrollTop, 1100);
  h.viewport(300);
  h.flush();
  assert.equal(h.element.scrollTop, 1300);
  assert.equal(h.scroll.following, true);
  h.scroll.destroy();
});

test('user scrolling immediately after auto-follow is not mistaken for programmatic motion', () => {
  const h = harness();
  h.scroll.latest();
  h.flush();
  h.input('wheel', { deltaY: -200 });
  h.element.scrollTop = 900;
  h.scroll.scroll();
  assert.equal(h.scroll.following, false);
  h.grow(200);
  h.resize();
  h.flush();
  assert.equal(h.element.scrollTop, 900);
  h.scroll.destroy();
});

test('user intent cancels an already queued follow-to-bottom frame', () => {
  const h = harness();
  h.scroll.latest();
  h.flush();
  h.grow(300);
  h.resize();
  h.input('keydown', { key: 'PageUp' });
  h.element.scrollTop = 800;
  h.scroll.scroll();
  h.flush();
  assert.equal(h.element.scrollTop, 800);
  assert.equal(h.scroll.following, false);
  h.scroll.destroy();
});

test('an inline detail opening and closing preserves a paused reading anchor', () => {
  const h = harness();
  h.scroll.restore({ following: false, anchorId: 'second', offsetPx: -30 });
  h.blocks[1].y += 240;
  h.grow(240);
  h.resize();
  h.flush();
  assert.equal(h.scroll.capture().offsetPx, -30);
  h.blocks[1].y -= 240;
  h.grow(-240);
  h.resize();
  h.flush();
  assert.equal(h.element.scrollTop, 680);
  assert.equal(h.scroll.following, false);
  h.scroll.destroy();
});

test('resize callbacks cannot restore the old anchor during a native Home scroll', async () => {
  const h = harness();
  h.scroll.restore({ following: false, anchorId: 'second', offsetPx: -30 });
  h.flush();
  h.input('keydown', { key: 'Home' });
  // Native motion can precede delivery of its scroll event.
  h.element.scrollTop = 500;
  h.resize();
  h.flush();
  assert.equal(h.element.scrollTop, 500);
  h.element.scrollTop = 200;
  h.scroll.scroll();
  h.resize();
  h.flush();
  assert.equal(h.element.scrollTop, 200);
  h.element.scrollTop = 0;
  h.scroll.scroll();
  await new Promise((resolve) => setTimeout(resolve, 160));
  h.flush();
  assert.equal(h.element.scrollTop, 0);
  assert.equal(h.scroll.following, false);
  h.scroll.destroy();
});

test('explicit inspection preserves its anchor even immediately after scrolling', () => {
  const h = harness();
  h.scroll.latest();
  h.flush();
  h.input('touchmove');
  h.element.scrollTop = 400;
  h.scroll.scroll();
  h.scroll.inspect();
  for (const block of h.blocks) block.y += 60;
  h.grow(60);
  h.resize();
  h.flush();
  assert.equal(h.element.scrollTop, 460);
  assert.equal(h.scroll.following, false);
  h.scroll.destroy();
});

test('interacting with a terminal control prevents queued resize follow from moving its click target', () => {
  const h = harness();
  h.scroll.latest();
  h.flush();
  h.flush();
  h.resize();
  // Focus or scrollIntoView can reveal a historical control without a wheel
  // event. Its pointerdown/focusin must win before the eventual click handler.
  h.element.scrollTop = 100;
  h.scroll.scroll();
  inspectTerminalInteraction({ closest: () => ({}) } as unknown as EventTarget, () =>
    h.scroll.inspect(),
  );
  h.flush();
  assert.equal(h.element.scrollTop, 100);
  assert.equal(h.scroll.following, false);
  // An action which advances the story still explicitly resumes following.
  h.scroll.latest();
  h.flush();
  assert.equal(h.element.scrollTop, 1100);
  assert.equal(h.scroll.following, true);
  h.scroll.destroy();
});

test('newly requested content is aligned at its beginning and growth does not chase its end', () => {
  const h = harness();
  h.scroll.latest();
  h.flush();
  h.scroll.read('second');
  assert.equal(h.element.scrollTop, 634);
  h.flush();
  h.grow(1500);
  h.resize();
  h.flush();
  assert.equal(h.element.scrollTop, 634);
  assert.equal(h.scroll.capture().anchorId, 'second');
  assert.equal(h.scroll.following, false);
  assert.equal(h.scroll.visible('second'), true);
  h.scroll.destroy();
});

test('a clamped short section holds its achieved position when later paragraphs arrive', () => {
  const h = harness();
  h.blocks[1].y = 1450;
  h.scroll.read('second');
  assert.equal(
    h.element.scrollTop,
    1100,
    'the short initial output cannot reach the requested inset',
  );
  h.flush();
  h.grow(1000);
  h.resize();
  h.flush();
  assert.equal(
    h.element.scrollTop,
    1100,
    'growing output must not pull the first paragraph upward',
  );
  h.scroll.destroy();
});

test('manually reaching the bottom resumes following after reading an earlier message', async () => {
  const h = harness();
  h.scroll.read('second');
  h.flush();
  h.input('touchmove');
  h.element.scrollTop = 1100;
  h.scroll.scroll();
  assert.equal(h.scroll.following, true);
  await new Promise((resolve) => setTimeout(resolve, 140));
  h.flush();
  h.grow(600);
  h.resize();
  h.flush();
  assert.equal(h.element.scrollTop, 1700);
  h.scroll.destroy();
});

test('explicit continue resumes following and later manual upward input interrupts it', () => {
  const h = harness();
  h.scroll.inspect();
  h.scroll.latest();
  h.flush();
  assert.equal(h.scroll.following, true);
  assert.equal(h.element.scrollTop, 1100);
  h.grow(350);
  h.resize();
  h.flush();
  assert.equal(h.element.scrollTop, 1450);
  h.input('wheel', { deltaY: -200 });
  h.element.scrollTop = 1000;
  h.scroll.scroll();
  h.grow(300);
  h.resize();
  h.flush();
  assert.equal(h.scroll.following, false);
  assert.equal(h.element.scrollTop, 1000);
  h.scroll.destroy();
});

test('asynchronous reply completion cannot resume following after the reader scrolled away', async () => {
  const h = harness();
  h.scroll.latest();
  h.flush();
  h.flush();
  h.scroll.holdOutput();
  h.scroll.holdOutput(); // focus after pointerdown keeps the original choice
  h.scroll.beginOutput();
  h.flush();
  assert.equal(h.scroll.following, true);
  h.input('touchmove');
  h.element.scrollTop = 700;
  h.scroll.scroll();
  h.grow(500);
  h.scroll.output();
  h.resize();
  h.flush();
  assert.equal(h.scroll.following, false);
  assert.equal(h.element.scrollTop, 700);
  await new Promise((resolve) => setTimeout(resolve, 140));
  h.flush();
  assert.equal(h.element.scrollTop, 700);
  h.scroll.destroy();
});

test('ordinary progress does not revive a paused position and current bottom remains sticky', () => {
  const h = harness();
  h.scroll.read('second');
  h.flush();
  h.scroll.holdOutput();
  h.scroll.beginOutput();
  h.grow(300);
  h.scroll.output();
  h.flush();
  assert.equal(h.scroll.following, false);
  assert.equal(h.element.scrollTop, 634);
  h.scroll.latest();
  h.flush();
  h.flush();
  h.scroll.inspect(); // e.g. a checkbox at the current bottom
  h.scroll.holdOutput();
  h.scroll.beginOutput();
  h.grow(200);
  h.resize();
  h.flush();
  assert.equal(h.scroll.following, true);
  assert.equal(h.element.scrollTop, 1600);
  h.scroll.destroy();
});

test('scroll intent between pressing a progress button and dispatching its action wins', () => {
  const h = harness();
  h.scroll.latest();
  h.flush();
  h.flush();
  h.scroll.holdOutput();
  h.input('wheel', { deltaY: -200 });
  h.element.scrollTop = 700;
  h.scroll.scroll();
  h.scroll.beginOutput();
  h.grow(400);
  h.resize();
  h.flush();
  assert.equal(h.scroll.following, false);
  assert.equal(h.element.scrollTop, 700);
  h.scroll.destroy();
});

test('being near the bottom is not enough to resume following', () => {
  const h = harness();
  h.scroll.latest();
  h.flush();
  h.flush();
  h.input('wheel', { deltaY: -40 });
  h.element.scrollTop = 1060;
  h.scroll.scroll();
  h.input('wheel', { deltaY: 10 });
  h.element.scrollTop = 1070;
  h.scroll.scroll();
  assert.equal(h.scroll.following, false);
  h.input('wheel', { deltaY: 30 });
  h.element.scrollTop = 1100;
  h.scroll.scroll();
  assert.equal(h.scroll.following, true);
  h.scroll.destroy();
});

test('paused reading tracks a visible paragraph when earlier content changes height', () => {
  const h = harness();
  let y = 900;
  const paragraph = {
    dataset: { reading: 'second-paragraph-1' },
    getBoundingClientRect: () => ({
      top: 100 + y - h.element.scrollTop,
      bottom: 250 + y - h.element.scrollTop,
    }),
  };
  const original = h.element.querySelectorAll;
  h.element.querySelectorAll = (() => [...original(), paragraph]) as any;
  h.scroll.latest();
  h.flush();
  h.flush();
  h.input('wheel', { deltaY: -150 });
  h.element.scrollTop = 950;
  h.scroll.scroll();
  h.scroll.inspect();
  assert.equal(h.scroll.capture().anchorId, 'second-paragraph-1');
  y += 160;
  h.grow(160);
  h.resize();
  h.flush();
  assert.equal(h.element.scrollTop, 1110);
  assert.equal(paragraph.getBoundingClientRect().top, 50);
  assert.equal(h.scroll.following, false);
  h.scroll.destroy();
});

test('progress control interception preserves a follow choice while details pause it', () => {
  const h = harness();
  h.scroll.latest();
  h.flush();
  h.flush();
  const progress = { closest: () => ({}) } as unknown as EventTarget;
  inspectTerminalInteraction(
    progress,
    () => h.scroll.inspect(),
    () => h.scroll.holdOutput(),
  );
  assert.equal(h.scroll.following, false, 'control stays still until click');
  h.scroll.beginOutput();
  h.flush();
  assert.equal(h.scroll.following, true);
  const detail = {
    closest: (selector: string) => (selector === '[data-output-control]' ? null : {}),
  } as unknown as EventTarget;
  inspectTerminalInteraction(
    detail,
    () => h.scroll.inspect(),
    () => h.scroll.holdOutput(),
  );
  assert.equal(h.scroll.following, false);
  h.scroll.destroy();
});
