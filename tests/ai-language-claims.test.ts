import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { AiInput, Narration } from '../packages/contracts';
import { sceneAnalysisIssue } from '../packages/story/narration';
import { createProvider, providerBody, assemblePrompt } from '../apps/server/src/ai/provider';
import { serverSchema } from '../packages/config/server';
import config from '../config/server.json';

const input = (languages = ['zh-CN', 'en-AU'], zone?: string): AiInput => ({
  stage: 'local',
  operationId: randomUUID(),
  expectedSessionId: randomUUID(),
  facts: [
    { id: 'languages', value: languages },
    ...(zone ? [{ id: 'timezone' as const, value: zone }] : []),
  ],
  findingIds: [],
  sceneIds: ['locale'],
  policyVersion: config.policyVersion,
});
const scene = (text: string, factRefs = ['languages']): Narration['scenes'][number] => ({
  sceneId: 'locale',
  intro: '咱留意到一个细节。',
  outro: '接着看看。',
  factRefs,
  findingRefs: [],
  analysis: [{ text, factRefs, findingRefs: [] }],
});
const guess = '你平时常用中文吧？浏览器把中文放在了首选。';

for (const zone of [
  'Australia/Brisbane',
  'Australia/Sydney',
  'Europe/London',
  'Asia/Shanghai',
  undefined,
])
  test(`cited preferred Chinese supports a tentative habit guess with timezone ${zone ?? 'missing'}`, () => {
    assert.equal(sceneAnalysisIssue(scene(guess), input(['zh-CN', 'en-AU'], zone)), undefined);
  });

test('Chinese variants retain their preference meaning without a timezone combination rule', () => {
  for (const language of ['zh', 'zh-TW', 'zh-Hant-HK', 'ZH-cn'])
    assert.equal(sceneAnalysisIssue(scene(guess), input([language])), undefined);
});

test('secondary, absent and unrelated language evidence do not support a Chinese habit guess', () => {
  for (const languages of [['en-AU', 'zh-CN'], ['en'], ['ja'], ['zhx']])
    assert.equal(
      sceneAnalysisIssue(scene(guess), input(languages))?.reason,
      'LANGUAGE_RULE_MISSING',
    );
  const report = input(['zh-CN'], 'Australia/Brisbane');
  assert.equal(
    sceneAnalysisIssue(scene(guess, ['timezone']), report)?.reason,
    'LANGUAGE_RULE_MISSING',
  );
  report.facts = report.facts.filter((fact) => fact.id !== 'languages');
  assert.equal(
    sceneAnalysisIssue(scene(guess, ['timezone']), report)?.reason,
    'LANGUAGE_RULE_MISSING',
  );
});

test('a chapter-level language citation is not borrowed by an uncited paragraph', () => {
  const entry = scene(guess, ['languages', 'timezone']);
  entry.analysis![0].factRefs = ['timezone'];
  assert.equal(
    sceneAnalysisIssue(entry, input(['zh-CN'], 'Australia/Brisbane'))?.reason,
    'LANGUAGE_RULE_MISSING',
  );
});

test('ordinary preference observations are not combined with habit words in another sentence', () => {
  for (const text of [
    '浏览器首选中文。网页可以据此选择显示语言。至于使用习惯，还需要别的线索。',
    '单凭这项设置不能确定使用习惯。浏览器首选的是中文。',
    '浏览器首选中文，不能确定你的日常习惯。',
    '不能判断你是否习惯使用中文。浏览器只是把中文放在首选。',
  ])
    assert.equal(sceneAnalysisIssue(scene(text), input()), undefined, text);
});

test('habit guesses require uncertainty in their own clause and reject exaggerated confidence', () => {
  for (const text of [
    '你平时常用中文。',
    '你肯定习惯用中文吧？',
    '你应该常用中文吧？',
    '你大概率常用中文。',
    '这可能是一条线索。你平时常用中文。',
    '不能判断你是否习惯使用中文，但你平时常用中文。',
    '不能判断你是否习惯使用中文而是你平时常用中文。',
  ])
    assert.equal(sceneAnalysisIssue(scene(text), input())?.reason, 'LANGUAGE_CERTAINTY', text);
});

test('an existing language combination supports a cautious guess but does not make certainty valid', () => {
  const report = input();
  report.findingIds = ['chineseLocale'];
  const entry = scene(guess);
  entry.factRefs = [];
  entry.findingRefs = ['chineseLocale'];
  entry.analysis![0].factRefs = [];
  entry.analysis![0].findingRefs = ['chineseLocale'];
  assert.equal(sceneAnalysisIssue(entry, report), undefined);
  entry.analysis![0].text = '你平时常用中文。';
  assert.equal(sceneAnalysisIssue(entry, report)?.reason, 'LANGUAGE_CERTAINTY');
});

test('a Chinese preference does not allow residence, nationality or unrelated activity claims', () => {
  for (const text of ['你住在中国吧？', '你的国籍是中国吧？', '你可能经常玩游戏。'])
    assert.ok(sceneAnalysisIssue(scene(text), input()), text);
});

test('the actual provider accepts the formerly rejected language response without retry or fallback', async () => {
  const report = input(['zh-CN', 'en-AU'], 'Australia/Brisbane');
  const response: Narration = { scenes: [scene(guess)] };
  let requests = 0;
  const logs: unknown[] = [];
  const provider = createProvider(serverSchema.parse(config), undefined, {
    apiKey: 'PRIVATE_TEST_KEY',
    log: (entry) => logs.push(entry),
    request: async () => {
      requests++;
      return Response.json({
        status: 'completed',
        output: [{ content: [{ type: 'output_text', text: JSON.stringify(response) }] }],
      });
    },
  });
  assert.deepEqual(await provider(report, new AbortController().signal), response);
  assert.equal(requests, 1);
  assert.deepEqual(logs, []);
});

test('language phrasing is accepted without live semantic warning logs', async () => {
  const logs: Record<string, unknown>[] = [];
  const privateText = '你平时常用中文。';
  const provider = createProvider(serverSchema.parse(config), undefined, {
    apiKey: 'PRIVATE_TEST_KEY',
    log: (entry) => logs.push(entry),
    request: async () =>
      Response.json({
        status: 'completed',
        output: [
          {
            content: [
              { type: 'output_text', text: JSON.stringify({ scenes: [scene(privateText)] }) },
            ],
          },
        ],
      }),
  });
  const accepted = await provider(input(), new AbortController().signal);
  assert.equal(accepted.scenes[0].analysis![0].text, privateText);
  assert.deepEqual(logs, []);
  assert.ok(!JSON.stringify(logs).includes(privateText));
  assert.doesNotMatch(JSON.stringify(logs), /PRIVATE_TEST_KEY/);
});

test('provider instructions and evidence describe the same preferred-language contract', () => {
  const report = input(['zh-CN'], 'Australia/Brisbane');
  const prompt = assemblePrompt(report);
  const body = providerBody(serverSchema.parse(config), report, prompt);
  const evidence = JSON.parse(body.input[0].content[0].text);
  assert.match(evidence.factSemantics.languages, /首项为 zh/);
  assert.match(evidence.factSemantics.languages, /不要求时区为东八区/);
  assert.match(prompt.text, /不必要求时区配合/);
  assert.match(prompt.text, /可以交叉分析、提出程序没有预写的新猜测/);
});

test('an accepted paragraph with a wording warning stays AI text through composition and current-version restoration', async () => {
  const { compose, summarizeForAi } = await import('../packages/story/composer');
  const { content } = await import('../packages/story/content');
  const { evaluate, RULE_VERSION } = await import('../packages/rules');
  const { restoreHistoryCopy } = await import('../apps/web/src/recovery/history-copy');
  const { sessionLifetime } = await import('./session-lifetime');
  const observations = {
    languages: {
      id: 'language-sample',
      probeId: 'languages',
      status: 'ok' as const,
      value: ['zh-CN'],
      source: 'fixture',
      scope: 'client_local' as const,
      observedAt: '2026-11-07T00:00:00Z',
      durationMs: 0,
      snapshotId: 's',
      semantics: 'reported' as const,
      sensitivity: 'ordinary' as const,
    },
  };
  const findings = evaluate(observations);
  const report = summarizeForAi(observations, findings, 'local', ['locale'], config.policyVersion);
  const response: Narration = { scenes: [scene('你平时常用中文。')] };
  const logs: Record<string, unknown>[] = [];
  const provider = createProvider(serverSchema.parse(config), undefined, {
    apiKey: 'TEST_KEY',
    log: (entry) => logs.push(entry),
    request: async () =>
      Response.json({
        status: 'completed',
        output: [{ content: [{ type: 'output_text', text: JSON.stringify(response) }] }],
      }),
  });
  const accepted = await provider(report, new AbortController().signal);
  const block = compose('locale', observations, findings, accepted, { mode: 'ai' });
  assert.equal(block.narrationSource, 'ai');
  assert.ok(block.lines.includes('你平时常用中文。'));
  assert.equal(block.narrationFallback, undefined);
  const session: import('../packages/contracts').Session = {
    id: randomUUID(),
    epoch: 1,
    ...sessionLifetime(),
    stage: 'network_gate',
    localIndex: 4,
    mode: 'ai',
    history: [block],
    observations,
    findings,
    checkpointEnabled: false,
    networkConsent: false,
    aiEverSent: true,
    cleanup: [],
    closed: false,
    seed: 0,
    viewport: { following: true },
    ruleVersion: RULE_VERSION,
    contentVersion: content.boot.version,
  };
  const restored = restoreHistoryCopy(session);
  assert.equal(restored.updated, false);
  assert.equal(restored.history[0].narrationSource, 'ai');
  assert.deepEqual(restored.history[0].lines, block.lines);
  assert.deepEqual(logs, []);
});
