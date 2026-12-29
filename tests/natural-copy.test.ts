import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compose, summarizeForAi } from '../packages/story/composer';
import { content } from '../packages/story/content';
import { languageLabel } from '../packages/story/language-label';
import { localInsights } from '../packages/story/local-analysis';
import { evaluate } from '../packages/rules';
import { copyReviewFixtures } from './copy-review-fixtures';
import { profileAnalysis } from '../packages/story/profile-analysis';
import { permissionAnalysis } from '../packages/story/permission-analysis';
import type { Observation, ObservationMap } from '../packages/contracts';

const phone = () => structuredClone(copyReviewFixtures.phone.observations);
const row = (probeId: string, value: unknown): Observation => ({
  ...phone().ua,
  id: `natural:${probeId}`,
  probeId,
  value,
});

test('usable local results open with evidence instead of framing and do not mutate observations', () => {
  const observations = phone();
  const before = structuredClone(observations);
  const findings = evaluate(observations);
  for (const scene of ['identity', 'display', 'locale', 'hardware', 'privacy'] as const) {
    const block = compose(scene, observations, findings);
    assert.notEqual(block.lines[0], content.scenes[scene].lead);
    for (const item of block.observations) assert.deepEqual(item, before[item.probeId]);
  }
  assert.match(compose('identity', observations, findings).lines[0], /Android.*Chrome/);
  assert.match(compose('display', observations, findings).lines[0], /手机.*触屏/);
  assert.match(compose('locale', observations, findings).lines[0], /常用中文吧/);
  assert.deepEqual(observations, before);
});

test('a short positive result is complete without unrelated missing-field filler', () => {
  const samples = [
    [
      'display',
      { preferences: row('preferences', { dark: false, reducedMotion: true }) },
      /减少动画/,
    ],
    ['hardware', { cpu: row('cpu', 8) }, /8 个逻辑处理器/],
    ['locale', { languages: row('languages', ['en-AU']) }, /常用英文吧/],
  ] as const;
  for (const [scene, observations, expected] of samples) {
    const block = compose(scene, observations, evaluate(observations));
    assert.equal(block.lines.length, 1);
    assert.match(block.lines[0], expected);
    assert.doesNotMatch(block.lines[0], /没有读到|暂时未知|先空着|没认全/);
  }
  for (const scene of ['display', 'hardware', 'locale'] as const)
    assert.equal(compose(scene, {}, []).lines[0], content.scenes[scene].missing.lead);
});

test('spoken language names do not turn regional tags into a nationality while evidence retains the tag', () => {
  for (const [tag, expected] of [
    ['en-US', '英文'],
    ['en-AU', '英文'],
    ['zh-Hant', '中文'],
    ['zh-CN', '中文'],
    ['ja-JP', '日文'],
    ['de-DE', '德文'],
    ['EN-GB', '英文'],
  ]) {
    assert.equal(languageLabel(tag), expected);
    const observations = { languages: row('languages', [tag]) };
    const block = compose('locale', observations, evaluate(observations));
    assert.match(block.lines[0], new RegExp(`常用${expected}吧`));
    assert.doesNotMatch(block.lines[0], /美国人|澳大利亚人|你住在|你在中国/);
    assert.deepEqual(block.observations[0].value, [tag]);
    const ai = summarizeForAi(observations, [], 'local', ['locale'], 'language-test');
    assert.ok(JSON.stringify(ai).includes(tag));
  }
  assert.ok(languageLabel('xx').length);
  assert.equal(languageLabel('!invalid'), '!invalid');
});

test('identity keeps contradictions and model disclosures while removing redundant aligned declarations', () => {
  const observations = phone();
  observations.uaHints = row('uaHints', { platform: 'Android', model: 'SYNTHETIC_MODEL' });
  observations.worker = row('worker', {
    userAgent: observations.ua.value,
    platform: observations.platform.value,
    languages: observations.languages.value,
    hardwareConcurrency: observations.cpu.value,
  });
  const insights = localInsights(observations);
  assert.ok(insights.some((x) => x.id === 'hintsAligned'));
  assert.ok(insights.some((x) => x.id === 'workerAligned'));
  const text = compose('identity', observations, evaluate(observations)).lines.join('');
  assert.match(text, /SYNTHETIC_MODEL.*浏览器直接告诉咱的/);
  for (const item of insights.filter((x) => ['hintsAligned', 'workerAligned'].includes(x.id)))
    assert.ok(!text.includes(item.text));
  observations.uaHints.value = { platform: 'Windows' };
  const conflicted = compose('identity', observations, evaluate(observations)).lines.join('');
  assert.match(conflicted, /系统的说法前后不一样/);
  assert.match(conflicted, /Android.*Windows/);
  assert.doesNotMatch(conflicted, /Android.*浏览器是 Chrome/);
});

test('shorter permission and privacy copy preserves what the API actually reported', () => {
  const observations: ObservationMap = {
    camera: row('camera', {
      tracksStopped: true,
      tracks: [{ kind: 'video', label: '', settings: { width: 640, height: 480 } }],
    }),
    privacy: row('privacy', { cookieEnabled: true }),
  };
  const camera = permissionAnalysis('camera', observations).join('');
  assert.match(camera, /640 × 480/);
  assert.doesNotMatch(camera, /应该.*前置|应该.*后置|面向使用者|面向环境|镜头朝哪.*肯说/);
  const privacy = compose('privacy', observations, evaluate(observations)).lines.join('');
  assert.match(privacy, /Cookie 的总开关/);
  assert.doesNotMatch(privacy, /本站可以使用 Cookie|Cookie 已写入|能记住你/);
});

test('a sparse portrait starts with the available habit and avoids a not-yet implication for light settings', () => {
  const observations = {
    languages: row('languages', ['zh-CN']),
    timezone: row('timezone', 'Asia/Shanghai'),
    preferences: row('preferences', { dark: false, reducedMotion: true }),
  };
  const lines = profileAnalysis(observations);
  assert.match(lines[0], /常用中文吧.*东八区/);
  assert.match(lines[0], /减少动画开着/);
  assert.doesNotMatch(lines.join(''), /关键的设备信息.*猜不出来|浏览器还没有/);
  assert.match(profileAnalysis({}).join(''), /关键的设备信息.*猜不出来/);
});
