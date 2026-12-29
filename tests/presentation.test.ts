import test from 'node:test';
import assert from 'node:assert/strict';
import { get } from 'svelte/store';
import { Presenter } from '../apps/web/src/player/presentation';

function clock() {
  const originals = new Map(
    ['performance', 'document', 'setInterval', 'clearInterval'].map((key) => [
      key,
      Object.getOwnPropertyDescriptor(globalThis, key),
    ]),
  );
  let now = 0;
  let tick: (() => void) | undefined;
  const document = Object.assign(new EventTarget(), { hidden: false });
  Object.defineProperties(globalThis, {
    performance: { configurable: true, value: { now: () => now } },
    document: { configurable: true, value: document },
    setInterval: {
      configurable: true,
      value: (callback: () => void) => {
        tick = callback;
        return 1;
      },
    },
    clearInterval: {
      configurable: true,
      value: () => {
        tick = undefined;
      },
    },
  });
  return {
    advance(milliseconds: number, run = true) {
      now += milliseconds;
      if (run) tick?.();
    },
    visibility(hidden: boolean) {
      document.hidden = hidden;
      document.dispatchEvent(new Event('visibilitychange'));
    },
    get running() {
      return !!tick;
    },
    cleanup() {
      for (const [key, descriptor] of originals) {
        if (descriptor) Object.defineProperty(globalThis, key, descriptor);
        else Reflect.deleteProperty(globalThis, key);
      }
    },
  };
}

test('reading older output pauses animation and resumes without consuming paused time', () => {
  const c = clock();
  const p = new Presenter();
  try {
    p.play('block', 'observe --local', 3, 100);
    c.advance(120);
    const before = get(p.store);
    p.paused = true;
    c.advance(30000);
    assert.deepEqual(get(p.store), before);
    // A throttled timer need not run again between pause and resume.
    c.advance(30000, false);
    p.paused = false;
    c.advance(24);
    assert.equal(get(p.store).phase, 'typing');
    assert.ok(get(p.store).commandChars >= before.commandChars);
    assert.ok(get(p.store).commandChars < 'observe --local'.length);
  } finally {
    p.stop();
    c.cleanup();
  }
});

test('a background page frozen between visibility events does not fast-forward on return', () => {
  const c = clock();
  const p = new Presenter();
  try {
    p.play('block', 'observe --local', 3, 100);
    c.advance(120);
    const before = get(p.store);
    c.visibility(true);
    c.advance(60000, false);
    assert.deepEqual(get(p.store), before);
    c.visibility(false);
    c.advance(24);
    assert.equal(get(p.store).phase, 'typing');
    assert.ok(get(p.store).commandChars < 'observe --local'.length);
  } finally {
    p.stop();
    c.cleanup();
  }
});

test('explicit fast-forward completes only the current presentation while paused', () => {
  const c = clock();
  const p = new Presenter();
  try {
    p.play('block', 'observe --local', 3, 100);
    p.paused = true;
    p.skip();
    assert.deepEqual(get(p.store), {
      blockId: 'block',
      phase: 'ready',
      commandChars: 15,
      rows: 3,
      textChars: 100,
    });
    assert.equal(c.running, false);
    p.restore();
    c.visibility(true);
    c.advance(60000);
    c.visibility(false);
    assert.equal(get(p.store).blockId, '');
    assert.equal(get(p.store).phase, 'ready');
    assert.equal(c.running, false);
  } finally {
    p.stop();
    c.cleanup();
  }
});

test('table output stops at a reader gate and interpretation reveals whole paragraphs then cards', () => {
  const c = clock();
  const p = new Presenter();
  const paragraphs = ['First complete paragraph.', 'Second complete paragraph.'];
  try {
    p.play('block', 'observe --local', 3, paragraphs.join('\n\n').length, false, {
      paragraphs,
      findings: 2,
    });
    c.advance(5000);
    assert.equal(get(p.store).phase, 'reading');
    assert.equal(get(p.store).textChars, 0);
    assert.equal(get(p.store).findings, 0);
    assert.equal(c.running, false);
    c.advance(60000);
    assert.equal(get(p.store).phase, 'reading');
    p.continue();
    assert.equal(get(p.store).textChars, paragraphs[0].length);
    c.advance(300);
    assert.equal(get(p.store).textChars, paragraphs[0].length);
    assert.equal(get(p.store).findings, 0);
    c.advance(120);
    assert.equal(get(p.store).textChars, paragraphs.join('\n\n').length);
    assert.equal(get(p.store).findings, 0);
    assert.equal(get(p.store).phase, 'more');
    c.advance(60000);
    assert.equal(get(p.store).findings, 0);
    p.continue();
    assert.equal(get(p.store).findings, 1);
    c.advance(360);
    assert.equal(get(p.store).findings, 2);
    assert.equal(get(p.store).phase, 'ready');
  } finally {
    p.stop();
    c.cleanup();
  }
});

test('fast output and repeated skip preserve the explicit table-to-interpretation gate', () => {
  const p = new Presenter();
  try {
    p.play('block', 'observe --local', 3, 12, true, { paragraphs: ['full content'], findings: 2 });
    assert.equal(get(p.store).phase, 'reading');
    assert.equal(get(p.store).textChars, 0);
    p.skip();
    assert.equal(get(p.store).phase, 'reading');
    p.continue();
    assert.equal(get(p.store).phase, 'more');
    assert.equal(get(p.store).textChars, 12);
    p.skip();
    assert.equal(get(p.store).phase, 'more');
    assert.equal(get(p.store).findings, 0);
    p.continue();
    assert.equal(get(p.store).phase, 'ready');
    assert.equal(get(p.store).findings, 2);
  } finally {
    p.stop();
  }
});

test('long chapters stop between readable portions and resume at the new paragraph', () => {
  const c = clock(),
    p = new Presenter();
  const paragraphs = ['甲'.repeat(90), '乙'.repeat(90), '丙'.repeat(90), '丁'.repeat(90)];
  const text = paragraphs.join('\n\n');
  try {
    p.play('long', 'observe', 2, text.length, false, { paragraphs, findings: 0 });
    p.skip();
    p.continue();
    // Duplicate events during the current animation cannot advance the page.
    p.continue();
    c.advance(5000);
    assert.equal(get(p.store).phase, 'more');
    assert.equal(text.slice(0, get(p.store).textChars), paragraphs.slice(0, 2).join('\n\n'));
    assert.equal(get(p.store).page, 1);
    assert.equal(get(p.store).pages, 2);
    c.visibility(true);
    c.advance(60000);
    c.visibility(false);
    p.skip();
    assert.equal(get(p.store).phase, 'more');
    assert.equal(c.running, false);
    p.continue();
    assert.equal(get(p.store).paragraphStart, 2);
    assert.equal(get(p.store).textChars, paragraphs.slice(0, 3).join('\n\n').length);
    c.advance(5000);
    assert.equal(get(p.store).phase, 'ready');
    assert.equal(get(p.store).textChars, text.length);
  } finally {
    p.stop();
    c.cleanup();
  }
});

test('short paragraphs still pause after three, and an oversized sentence remains intact', () => {
  const p = new Presenter();
  const paragraphs = ['第一句。', '第二句。', '第三句。', '长'.repeat(350), '最后一句。'];
  const text = paragraphs.join('\n\n');
  try {
    p.play('long', '', 0, text.length, true, { paragraphs, findings: 0 });
    p.continue();
    assert.equal(get(p.store).phase, 'more');
    assert.equal(get(p.store).textChars, paragraphs.slice(0, 3).join('\n\n').length);
    p.continue();
    assert.equal(get(p.store).phase, 'more');
    assert.equal(get(p.store).paragraphStart, 3);
    assert.equal(get(p.store).textChars, paragraphs.slice(0, 4).join('\n\n').length);
    p.continue();
    assert.equal(get(p.store).phase, 'ready');
    assert.equal(get(p.store).textChars, text.length);
  } finally {
    p.stop();
  }
});

test('finding cards have separate pauses and never appear as a complete stack', () => {
  const p = new Presenter();
  try {
    p.play('cards', '', 0, 3, true, { paragraphs: ['读完了'], findings: 5 });
    p.continue();
    assert.equal(get(p.store).findings, 0);
    for (const [start, count, phase] of [
      [0, 2, 'more'],
      [2, 4, 'more'],
      [4, 5, 'ready'],
    ] as const) {
      p.continue();
      assert.equal(get(p.store).findingStart, start);
      assert.equal(get(p.store).findings, count);
      assert.equal(get(p.store).phase, phase);
    }
  } finally {
    p.stop();
  }
});

test('explicit chapter expansion is complete and cannot be rewound by fast mode', () => {
  const p = new Presenter();
  const paragraphs = Array.from({ length: 8 }, (_, i) => `第 ${i} 段`);
  const text = paragraphs.join('\n\n');
  try {
    p.play('expand', '', 0, text.length, true, { paragraphs, findings: 6 });
    p.continue();
    assert.equal(get(p.store).phase, 'more');
    p.skip(true);
    const full = get(p.store);
    assert.equal(full.phase, 'ready');
    assert.equal(full.textChars, text.length);
    assert.equal(full.findings, 6);
    p.skip();
    p.continue();
    assert.deepEqual(get(p.store), full);
    p.restore();
    p.play('new', '', 0, 2, true, { paragraphs: ['新章'], findings: 0 });
    p.continue();
    assert.equal(get(p.store).phase, 'ready');
    assert.equal(get(p.store).textChars, 2);
    assert.equal(get(p.store).paragraphStart, 0);
  } finally {
    p.stop();
  }
});
