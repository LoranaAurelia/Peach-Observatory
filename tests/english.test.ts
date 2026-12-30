import assert from 'node:assert/strict';
import test from 'node:test';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import 'fake-indexeddb/auto';
import type { Session, AiInput } from '../packages/contracts';
import type { SceneId } from '../packages/story/content';

// Node runs each test file in its own process. Set the page language before
// loading the client modules, just as opening an English link would.
const url = new URL('https://example.invalid/?demo=1&lang=en#top');
let switched = '';
let preference = '';
Object.defineProperty(globalThis, 'window', {
  configurable: true,
  value: {
    location: {
      href: url.href,
      search: url.search,
      replace: (v: string) => {
        switched = v;
      },
    },
    localStorage: {
      getItem: () => null,
      setItem: (_key: string, value: string) => {
        preference = value;
      },
    },
  },
});
const {
  resolveLocale,
  uiLocale,
  displayBranding,
  needsOriginalLanguage,
  switchLanguage,
  formatPhrase,
} = await import('../packages/config/locale');
const { defaultBranding } = await import('../packages/config/branding');
const { content } = await import('../packages/story/content');
const { compose, summarizeForAi } = await import('../packages/story/composer');
const { AI_STAGES, AiStageInput, newId } = await import('../packages/contracts');
const { evaluate, RULE_VERSION } = await import('../packages/rules');
const { copyReviewFixtures } = await import('./copy-review-fixtures');
const { checkpointSession, shareReport } = await import('../packages/story/privacy');
const { restoreHistoryCopy } = await import('../apps/web/src/recovery/history-copy');
const { CheckpointRepository } = await import('../apps/web/src/recovery/repository');
const { advertisingProfile } = await import('../packages/story/advertising-profile');
const { assemblePrompt, validateNarration, narrationQualityIssues } = await import(
  '../apps/server/src/ai/provider'
);
const { buildAiEvidence } = await import('../packages/story/ai-evidence');

test('locale links override preferences, unsupported tags fall back and switching keeps URL state', () => {
  assert.equal(uiLocale, 'en');
  assert.equal(resolveLocale('?lang=en', 'zh-CN', 'zh-CN'), 'en');
  assert.equal(resolveLocale('?lang=zh-CN', 'en', 'en'), 'zh-CN');
  assert.equal(resolveLocale('?lang=de', 'en', 'zh-CN'), 'en');
  assert.equal(resolveLocale('', null, 'zh-CN'), 'zh-CN');
  assert.equal(resolveLocale('', null, 'en'), 'en');
  switchLanguage();
  assert.equal(preference, 'zh-CN');
  assert.equal(switched, 'https://example.invalid/?demo=1&lang=zh-CN#top');
  Object.defineProperty(window, 'localStorage', {
    configurable: true,
    get() {
      throw new Error('blocked');
    },
  });
  switched = '';
  switchLanguage();
  assert.equal(switched, 'https://example.invalid/?demo=1&lang=zh-CN#top');
});

test('only stock branding is translated, including page metadata', () => {
  const stock = displayBranding(defaultBranding, 'en');
  assert.equal(stock.projectName, 'Peach Observatory');
  assert.equal(stock.terminalCaption, 'Iris Terminal');
  assert.doesNotMatch(stock.description, /\p{Script=Han}/u);
  const custom = {
    ...defaultBranding,
    projectName: 'My site',
    terminalName: 'My term',
    pageTitle: 'My custom page',
  };
  assert.equal(displayBranding(custom, 'en').projectName, 'My site');
  assert.equal(displayBranding(custom, 'en').pageTitle, 'My custom page');
  assert.equal(displayBranding(custom, 'zh-CN'), custom);
});

test('English introductions, speaker labels and consent use the same observer name', () => {
  const name = 'Lorana Aurelia';
  assert.equal(content.nav.observer, name);
  assert.equal(content.boot.observer, name);
  assert.equal(content.nav.observerRole, 'OBSERVER');
  for (const line of [
    content.boot.welcome,
    content.nav.operatorTitle,
    content.help.intro,
    content.ai.description,
    displayBranding(defaultBranding, 'en').description,
  ]) {
    assert.ok(line.includes(name), line);
  }
});

test('catalogues agree on file names, keys, list positions and interpolation variables', () => {
  const dir = 'content/locales';
  const files = (lang: string) =>
    readdirSync(join(dir, lang), { recursive: true, encoding: 'utf8' })
      .filter((f) => f.endsWith('.json'))
      .sort();
  const en = files('en');
  assert.deepEqual(en, files('zh-CN'));
  const vars = (text: string) =>
    [...new Set([...text.matchAll(/\{(\w+)(?:\|[^{}]+)?\}/g)].map((m) => m[1]))].sort();
  function compare(a: unknown, b: unknown, path: string) {
    if (typeof a === 'string') {
      assert.equal(typeof b, 'string', path);
      const translated = String(b);
      assert.deepEqual(vars(a), vars(translated), path);
      assert.equal(!!a.trim(), !!translated.trim(), path);
      if (!path.startsWith('ui/language.json.switch'))
        assert.doesNotMatch(translated, /\p{Script=Han}/u, path);
      return;
    }
    if (a && typeof a === 'object') {
      assert.ok(b && typeof b === 'object', path);
      assert.equal(Array.isArray(a), Array.isArray(b), path);
      assert.deepEqual(Object.keys(a).sort(), Object.keys(b).sort(), path);
      for (const [key, v] of Object.entries(a))
        compare(v, (b as Record<string, unknown>)[key], path + '.' + key);
    } else assert.equal(a, b, path);
  }
  const load = (lang: string, file: string) =>
    JSON.parse(readFileSync(join(dir, lang, file), 'utf8'));
  for (const file of en) compare(load('zh-CN', file), load('en', file), file);
});

test('English story, feed and confidence text are complete while evidence keeps browser preferences', () => {
  const expected =
    /\p{Script=Han}|\{\w+(?:\|[^}]+)?\}|[.!?][A-Z]|\b1 (?:tags|observations|experiments|changes|logical processors)\b/u;
  for (const { observations } of Object.values(copyReviewFixtures)) {
    const findings = evaluate(observations);
    for (const scene of Object.keys(content.scenes) as SceneId[]) {
      const result = compose(scene, observations, findings);
      assert.ok(result.lines.length);
      assert.doesNotMatch(result.lines.join('\n'), expected, scene);
      assert.doesNotMatch(JSON.stringify(result.findings), expected);
    }
    assert.doesNotMatch(JSON.stringify(advertisingProfile(observations)), expected);
  }
  const phone = copyReviewFixtures.phone.observations;
  assert.match(compose('locale', phone, evaluate(phone)).lines.join(' '), /Chinese/);
  assert.deepEqual(
    summarizeForAi(phone, evaluate(phone), 'local', ['locale'], 'test').facts.find(
      (f) => f.id === 'languages',
    )?.value,
    phone.languages.value,
  );
  assert.equal(formatPhrase('{n} {n|tag|tags} {raw}', { n: 1, raw: '{n}' }), '1 tag {n}');
  assert.equal(formatPhrase('{n} {n|tag|tags}', { n: 2 }), '2 tags');
});

const scenes: Record<AiInput['stage'], AiInput['sceneIds']> = {
  local: ['identity', 'display', 'locale', 'hardware', 'privacy'],
  network: ['network'],
  camera: ['camera'],
  microphone: ['microphone'],
  geolocation: ['geolocation'],
  permissions: ['permissions_summary'],
  summary: ['summary', 'profile', 'recommendations'],
};
test('all seven AI stages select language per request and share the same evidence and reference limits', () => {
  const o = structuredClone(copyReviewFixtures.routes.observations);
  for (const record of Object.values(o)) record.id = newId();
  for (const stage of AI_STAGES) {
    const input = AiStageInput.parse(summarizeForAi(o, evaluate(o), stage, scenes[stage], 'test'));
    assert.equal(input.locale, 'en');
    const { locale, ...legacy } = input;
    const zh = AiStageInput.parse(legacy);
    const prompt = assemblePrompt(input);
    assert.ok(prompt.text.includes(`You are ${content.nav.observer},`));
    assert.doesNotMatch(prompt.text, /\p{Script=Han}|\{\{/u);
    assert.match(assemblePrompt(zh).text, /雪桃/);
    assert.equal(assemblePrompt(input).hash, prompt.hash);
    assert.deepEqual(buildAiEvidence(input).referenceScope, buildAiEvidence(zh).referenceScope);
    assert.doesNotMatch(JSON.stringify(buildAiEvidence(input)), /\p{Script=Han}/u);
    assert.doesNotMatch(JSON.stringify(input), /31\.23|121\.47|8\.8\.8\.8|Mozilla\//);
    assert.equal(AiStageInput.safeParse({ ...input, locale: 'fr' }).success, false);
  }
});

test('English AI paragraphs reach the player with proper references and without Mandarin quality warnings', () => {
  const o = copyReviewFixtures.phone.observations;
  const input = summarizeForAi(o, evaluate(o), 'local', ['display'], 'test');
  const text = 'Oh, a little window with room for a fingertip!';
  const scene = {
    sceneId: 'display',
    intro: 'Hang on.',
    outro: '',
    factRefs: ['viewport'],
    findingRefs: [],
    analysis: [{ text, factRefs: ['viewport'], findingRefs: [] }],
  };
  const answer = validateNarration({ scenes: [scene] }, input);
  assert.deepEqual(narrationQualityIssues(answer, input), []);
  const block = compose('display', o, evaluate(o), answer, { mode: 'ai' });
  assert.equal(block.narrationSource, 'ai');
  assert.ok(block.lines.includes(text));
  assert.throws(() =>
    validateNarration({ scenes: [{ ...scene, factRefs: ['cameraEvidence'] }] }, input),
  );
});

function saved(): Session {
  const o = copyReviewFixtures.routes.observations;
  const findings = evaluate(o);
  const history = (['display', 'geolocation', 'summary'] as const).map((scene) =>
    compose(scene, o, findings),
  );
  const now = Date.now();
  return {
    id: newId(),
    epoch: 1,
    createdAt: now,
    expiresAt: now + 360000,
    stage: 'summary',
    localIndex: 4,
    mode: 'standard',
    history,
    observations: o,
    findings,
    checkpointEnabled: true,
    networkConsent: true,
    aiEverSent: false,
    contentVersion: content.boot.version,
    ruleVersion: RULE_VERSION,
    locale: 'en',
    cleanup: [],
    closed: false,
    seed: 42,
    viewport: { following: true },
  };
}
test('saved English stories reopen in IndexedDB and exports still omit coordinates and full IPs', async () => {
  const repo = new CheckpointRepository();
  await repo.open();
  try {
    const s = saved();
    assert.equal(await repo.claim(s), true);
    const candidate = await repo.load();
    assert.equal(candidate.status, 'candidate');
    if (candidate.status !== 'candidate') return;
    assert.equal(candidate.session.locale, 'en');
    assert.equal(candidate.session.history[0].id, s.history[0].id);
    const report = shareReport(s);
    assert.equal(report.application, 'Peach Observatory');
    for (const view of [report, candidate.session]) {
      assert.doesNotMatch(JSON.stringify(view), /31\.23|121\.47|8\.8\.8\.8|Mozilla\//);
      assert.doesNotMatch(JSON.stringify(view.history.map((b) => b.lines)), /\p{Script=Han}/u);
    }
  } finally {
    repo.close();
  }
});
test('Chinese standard saves can be retold locally, AI saves resume in their original language', () => {
  const s = checkpointSession(saved());
  delete s.locale;
  s.history[0].lines = ['旧中文对白'];
  const next = restoreHistoryCopy(s);
  assert.equal(next.updated, true);
  assert.equal(next.history[0].id, s.history[0].id);
  assert.doesNotMatch(next.history[0].lines.join(' '), /\p{Script=Han}/u);
  assert.equal(needsOriginalLanguage(s), false);
  assert.equal(needsOriginalLanguage({ ...s, mode: 'ai' }), true);
  assert.equal(needsOriginalLanguage({ ...s, mode: 'ai', locale: 'en' }), false);
});

test('place lookup requests English only with explicit consent', async () => {
  const { locatePlace } = await import('../packages/probes/geolocation-place');
  const oldFetch = globalThis.fetch;
  const requests: URL[] = [];
  globalThis.fetch = async (url) => {
    requests.push(new URL(String(url)));
    return new Response('{}', { status: 503 });
  };
  try {
    const geo = structuredClone(copyReviewFixtures.routes.observations.geolocation);
    geo.observedAt = new Date().toISOString();
    geo.value = { latitude: 0, longitude: 0, timestamp: Date.now(), accuracy: 100 };
    const signal = new AbortController().signal;
    await locatePlace(geo, false, signal);
    assert.equal(requests.length, 0);
    await locatePlace(geo, true, signal);
    assert.equal(requests.length, 1);
    assert.equal(requests[0].searchParams.get('localityLanguage'), 'en');
  } finally {
    globalThis.fetch = oldFetch;
  }
});
