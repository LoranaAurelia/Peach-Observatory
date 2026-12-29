import test from 'node:test';
import assert from 'node:assert/strict';
import { get } from 'svelte/store';
import { indexedDB } from 'fake-indexeddb';
import {
  GUESS_TOPICS,
  newId,
  type Session,
  type Narration,
  type GuessTopic,
} from '../packages/contracts';
import { compose } from '../packages/story/composer';
import { evaluate } from '../packages/rules';
import {
  guessTopics,
  blockGuessTopics,
  normalizeRejected,
  guessCopy,
  guessReply,
} from '../packages/story/guess-feedback';
import { checkpointSession, shareReport } from '../packages/story/privacy';
import { restoreHistoryCopy } from '../apps/web/src/recovery/history-copy';
import { CheckpointRepository } from '../apps/web/src/recovery/repository';
import { SessionController } from '../apps/web/src/session';
import { copyReviewFixtures } from './copy-review-fixtures';
import { copyMatrixCaseById } from './copy-matrix-catalog';
import { sessionLifetime } from './session-lifetime';
import { readPresentation } from './read-presentation';

const phone = () => structuredClone(copyReviewFixtures.phone.observations);
const fixture = (): Session => {
  const observations = phone();
  return {
    id: newId(),
    epoch: 1,
    ...sessionLifetime(),
    stage: 'network_gate',
    localIndex: 4,
    mode: 'standard',
    observations,
    findings: evaluate(observations),
    history: [compose('display', observations, evaluate(observations))],
    checkpointEnabled: false,
    networkConsent: false,
    aiEverSent: false,
    cleanup: [],
    closed: false,
    seed: 1,
    viewport: { following: true },
  };
};
const engine = () => {
  const e = new SessionController();
  e.store.update((s) => ({ ...s, initialized: true, session: fixture(), fast: true }));
  return e;
};

test('guess choices come from usable evidence; skipped or failed chapters never advertise a guess', () => {
  const o = phone();
  assert.ok(guessTopics('display', o, evaluate(o)).includes('device'));
  assert.ok(
    guessTopics('display', o, evaluate(o)).includes('display'),
    'zero-priority preference guesses still offer correction',
  );
  assert.ok(guessTopics('locale', o, evaluate(o)).includes('locale'));
  assert.ok(guessTopics('hardware', o, evaluate(o)).includes('graphics'));
  for (const scene of [
    'identity',
    'display',
    'locale',
    'hardware',
    'privacy',
    'network',
    'geolocation',
    'camera',
    'microphone',
    'summary',
  ])
    assert.deepEqual(guessTopics(scene, {}, []), [], scene);
  const failed = Object.fromEntries(
    Object.entries(o).map(([key, row]) => [key, { ...row, status: 'error' as const }]),
  );
  assert.deepEqual(guessTopics('summary', failed, []), []);
  const block = compose('display', o, evaluate(o));
  delete block.guessTopics;
  assert.ok(
    blockGuessTopics(block).includes('device'),
    'legacy chapter derives choices from retained evidence',
  );
  assert.deepEqual(normalizeRejected(['device', 'secret payload', 'device', 'locale']), [
    'device',
    'locale',
  ]);
  assert.deepEqual(normalizeRejected('device'), []);
});

test('main interpretation keeps a concrete guess and reasons; ordinary alternatives live in the reply', () => {
  const o = phone();
  const text = compose('display', o, evaluate(o)).lines.join('');
  assert.match(text, /用手机打开的吧/);
  assert.match(text, /窗口窄，又能触屏.*移动版/);
  assert.doesNotMatch(text, /设备模拟|远程桌面|也可能让咱猜错/);
  assert.match(guessCopy.topics.device.lines.join(''), /设备模拟.*远程桌面/);
  assert.match(compose('locale', o, evaluate(o)).lines.join(''), /常用中文吧？/);
  assert.equal(evaluate(o).find((f) => f.id === 'chineseLocale')?.confidence?.level, 'possible');
  for (const topic of GUESS_TOPICS) {
    const lines = guessCopy.topics[topic].lines;
    assert.equal(lines.length, 2);
    assert.ok(lines.every((line) => line.trim().length > 20));
    assert.doesNotMatch(lines.join(''), /\{\w+\}|undefined|综上所述|值得注意|作为AI|我认为|我们/);
  }
});

test('feedback is local, leaves observations intact, and removes a rejected guess from future summary', async () => {
  const e = engine();
  const original = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => {
    calls++;
    throw Error('feedback must not request anything');
  };
  try {
    const before = structuredClone(get(e.store).session!);
    assert.equal(e.rejectGuess(before.history[0].id, 'device'), true);
    assert.deepEqual(get(e.store).session!.observations, before.observations);
    assert.deepEqual(get(e.store).session!.history, before.history);
    assert.deepEqual(get(e.store).session!.rejectedGuesses, ['device']);
    await e.finish();
    readPresentation(e.presenter);
    const final = get(e.store).session!.history.at(-1)!;
    assert.equal(final.scene, 'summary');
    assert.match(final.lines.join(''), /设备和浏览器这项你说没猜中/);
    assert.doesNotMatch(final.lines.join(''), /咱猜你在用一部|Android 手机|用的是 Chrome/);
    assert.equal(calls, 0);
  } finally {
    globalThis.fetch = original;
    e.destroy();
  }
});

test('correction and undo rebuild the existing summary without changing chapter identity or earlier evidence', async () => {
  const e = engine();
  try {
    await e.finish();
    readPresentation(e.presenter);
    const before = structuredClone(get(e.store).session!);
    const summary = before.history.at(-1)!;
    assert.equal(e.rejectGuess(summary.id, 'device'), true);
    const current = get(e.store).session!.history.at(-1)!;
    assert.equal(current.id, summary.id);
    assert.equal(current.snapshotId, summary.snapshotId);
    assert.deepEqual(current.observations, summary.observations);
    assert.deepEqual(get(e.store).session!.history[0], before.history[0]);
    assert.equal(e.rejectGuess(summary.id, 'device', false), true);
    assert.match(
      get(e.store).session!.history.at(-1)!.lines.join(''),
      /咱猜你用的是一部 Android 手机/,
    );
    assert.deepEqual(get(e.store).session!.rejectedGuesses, []);
  } finally {
    e.destroy();
  }
});

test('unread, busy, closed, read-only and unrelated feedback cannot mutate the session', () => {
  const e = engine();
  const id = get(e.store).session!.history[0].id;
  try {
    assert.equal(e.rejectGuess(id, 'network'), false);
    assert.equal(e.rejectGuess('other', 'device'), false);
    e.store.update((s) => ({ ...s, busy: 'network' }));
    assert.equal(e.rejectGuess(id, 'device'), false);
    e.store.update((s) => ({ ...s, busy: null, readOnly: true }));
    assert.equal(e.rejectGuess(id, 'device'), false);
    e.store.update((s) => ({ ...s, readOnly: false, session: { ...s.session!, closed: true } }));
    assert.equal(e.rejectGuess(id, 'device'), false);
    e.store.update((s) => ({ ...s, session: { ...s.session!, closed: false } }));
    e.presenter.play(id, 'test', 1, 6, true, { paragraphs: ['先看这段。'], findings: 0 });
    assert.equal(e.rejectGuess(id, 'device'), false);
    assert.equal(get(e.store).session!.rejectedGuesses, undefined);
  } finally {
    e.destroy();
  }
});

const narration = (): Narration => ({
  scenes: [
    {
      sceneId: 'summary',
      intro: '好，咱来交卷。',
      outro: '你来核对看看。',
      factRefs: ['viewport', 'input', 'languages', 'timezone'],
      findingRefs: ['likelyPhone', 'chineseLocale'],
      analysis: [
        {
          text: '咱猜你用的是手机：小窗口、触控和移动浏览器声明对上了。',
          factRefs: ['viewport', 'input'],
          findingRefs: ['likelyPhone'],
        },
        {
          text: '你可能更习惯读中文，设备时钟也设在东八区。',
          factRefs: ['languages', 'timezone'],
          findingRefs: ['chineseLocale'],
        },
      ],
    },
  ],
});

test('validated AI summary keeps unrelated paragraphs and withholds disputed references as a whole', () => {
  const o = phone(),
    f = evaluate(o),
    ai = narration();
  const normal = compose('summary', o, f, ai, { mode: 'ai' });
  assert.equal(normal.narrationSource, 'ai');
  const corrected = compose('summary', o, f, ai, { mode: 'ai', rejectedGuesses: ['device'] });
  assert.equal(corrected.narrationSource, 'ai');
  assert.ok(!corrected.lines.includes(ai.scenes[0].analysis![0].text));
  assert.ok(corrected.lines.includes(ai.scenes[0].analysis![1].text));
  const all = compose('summary', o, f, ai, { mode: 'ai', rejectedGuesses: ['device', 'locale'] });
  assert.equal(all.narrationSource, 'template');
  assert.equal(all.narrationFallback, 'feedback');
  assert.doesNotMatch(all.lines.join(''), /咱猜你用的是手机|用手机打开的吧|你可能更习惯读中文/);
});

test('feedback survives checkpoint, current-version recovery and redacted export', async () => {
  Object.defineProperty(globalThis, 'indexedDB', { configurable: true, value: indexedDB });
  const s = fixture();
  s.rejectedGuesses = ['device', 'locale'];
  s.stage = 'summary';
  s.checkpointEnabled = true;
  s.history.push(
    compose('summary', s.observations, s.findings, undefined, {
      rejectedGuesses: s.rejectedGuesses,
    }),
  );
  const checkpoint = checkpointSession(s);
  assert.deepEqual(checkpoint.rejectedGuesses, s.rejectedGuesses);
  const r = new CheckpointRepository();
  await r.open();
  try {
    assert.ok(await r.claim(s, true));
    assert.ok(await r.write(s));
    const saved = await r.load();
    assert.equal(saved.status, 'candidate');
    if (saved.status !== 'candidate') return;
    assert.deepEqual(saved.session.rejectedGuesses, ['device', 'locale']);
    for (const blocks of [
      saved.session.history,
      restoreHistoryCopy(saved.session).history,
      shareReport(saved.session).history,
    ]) {
      const text = blocks.at(-1)!.lines.join('');
      assert.match(text, /你说没猜中/);
      assert.doesNotMatch(text, /咱猜你在用一部|你可能更习惯中文/);
    }
  } finally {
    r.close();
  }
});

test('each rejected subject is independently retractable, including multiple corrections', () => {
  for (const topic of GUESS_TOPICS) {
    for (const fixture of Object.values(copyReviewFixtures)) {
      const o = fixture.observations,
        f = evaluate(o);
      if (!guessTopics('summary', o, f).includes(topic)) continue;
      const block = compose('summary', o, f, undefined, { rejectedGuesses: [topic] });
      assert.match(block.lines[1], /这项你说没猜中/);
      assert.deepEqual(block.observations, Object.values(o));
      assert.ok(block.lines.every((line) => line.trim()));
    }
  }
  const o = phone(),
    topics: GuessTopic[] = ['device', 'display', 'locale', 'graphics'];
  const all = compose('summary', o, evaluate(o), undefined, { rejectedGuesses: topics });
  assert.match(all.lines[1], /这几项，你说没猜中/);
  assert.doesNotMatch(all.lines.slice(2).join(''), /Android|Chrome|Adreno|更习惯中文|偏好深色/);
});

test('network correction explains the evidence actually available, never fabricating WebRTC for HTTP-only results', () => {
  const observations = structuredClone(copyReviewFixtures.routes.observations);
  let block = compose('network', observations, evaluate(observations));
  assert.deepEqual(guessReply('network', block), guessCopy.networkReplies.rtc);
  delete observations.webrtc;
  block = compose('network', observations, evaluate(observations));
  assert.deepEqual(guessReply('network', block), guessCopy.networkReplies.route);
  assert.doesNotMatch(guessReply('network', block).join(''), /WebRTC/);
  delete observations.networkRoutes;
  block = compose('network', observations, evaluate(observations));
  assert.deepEqual(guessReply('network', block), guessCopy.networkReplies.locale);
  assert.doesNotMatch(guessReply('network', block).join(''), /这次不同的公网地址/);
  delete observations.languages;
  delete observations.timezone;
  block = compose('network', observations, evaluate(observations));
  assert.deepEqual(guessReply('network', block), guessCopy.networkReplies.provider);
});

test('late accepted AI summary cannot revive a retracted device guess', () => {
  const e = engine();
  try {
    const s = get(e.store).session!;
    const summary = compose('summary', s.observations, s.findings, undefined, {
      mode: 'ai',
      rejectedGuesses: ['device'],
    });
    e.store.update((v) => ({
      ...v,
      session: {
        ...s,
        stage: 'summary',
        mode: 'ai',
        history: [summary],
        rejectedGuesses: ['device'],
      },
    }));
    (e as unknown as { mergeNarration: (n: Narration, recover: boolean) => void }).mergeNarration(
      narration(),
      true,
    );
    const updated = get(e.store).session!.history[0];
    assert.equal(updated.id, summary.id);
    assert.equal(updated.narrationSource, 'ai');
    assert.ok(!updated.lines.includes(narration().scenes[0].analysis![0].text));
    assert.match(updated.lines.join(''), /你可能更习惯读中文/);
    assert.match(updated.lines.join(''), /这项你说没猜中/);
  } finally {
    e.destroy();
  }
});

test('a retracted privacy interpretation keeps the conflict but drops the guessed cause', () => {
  const o = phone();
  o.worker = {
    ...o.platform,
    id: 'worker',
    probeId: 'worker',
    value: { platform: 'Win32', languages: ['en-US'] },
  };
  const block = compose('summary', o, evaluate(o), undefined, { rejectedGuesses: ['privacy'] });
  assert.doesNotMatch(block.lines.join(''), /咱猜兼容或隐私处理|咱怀疑兼容或隐私处理/);
});

test('rejecting a graphics interpretation also removes the device guess that depended on it', () => {
  const { observations: o } = copyMatrixCaseById(
    'desktop-mobile__zh-shanghai__no-consent__none__live',
  );
  assert.match(compose('summary', o, evaluate(o)).lines.join(''), /可能在用 Android 的桌面版浏览/);
  const after = compose('summary', o, evaluate(o), undefined, { rejectedGuesses: ['graphics'] });
  assert.doesNotMatch(after.lines.join(''), /Android 的桌面版浏览|Adreno/);
});

test('a rejected position cannot continue overriding the independent weak timezone comparison', () => {
  const { observations: o } = copyMatrixCaseById('edge__location-overlap');
  assert.doesNotMatch(compose('summary', o, evaluate(o)).lines.join(''), /你可能用(?:了|了通往海外的)代理/);
  const after = compose('summary', o, evaluate(o), undefined, { rejectedGuesses: ['location'] });
  assert.match(after.lines.join(''), /你可能用(?:了|了通往海外的)代理/);
  assert.doesNotMatch(after.lines.join(''), /相距约|定位已经给出/);
});

test('a fully retracted portrait does not end by claiming it still found a supported profile', () => {
  for (const observations of [phone(), { languages: phone().languages }]) {
    const before = structuredClone(observations);
    const findings = evaluate(observations);
    const topics = guessTopics('summary', observations, findings);
    const block = compose('summary', observations, findings, undefined, {
      rejectedGuesses: topics,
    });
    assert.match(block.lines[0], /这次没猜中/);
    assert.doesNotMatch(
      block.lines.join(''),
      /看看咱猜得对不对|这次咱能看出的就这些|理由都在前面|关键的设备信息/,
    );
    assert.match(block.lines[1], /你说没猜中/);
    assert.deepEqual(observations, before);
  }
  const observations = phone();
  const partial = compose('summary', observations, evaluate(observations), undefined, {
    rejectedGuesses: ['locale'],
  });
  assert.doesNotMatch(partial.lines[0], /这次没猜中/);
  assert.match(partial.lines.join(''), /Android 手机/);
});
