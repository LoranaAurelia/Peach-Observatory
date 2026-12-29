// These fixtures exercise advisory quality diagnostics, not live response acceptance.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { compose, summarizeForAi } from '../packages/story/composer';
import { evaluate } from '../packages/rules';
import { isSafeAiNarration } from '../packages/story/narration';
import { createProvider, providerBody, assemblePrompt } from '../apps/server/src/ai/provider';
import { auditNarration as validateNarration } from './helpers/ai-quality';
import { serverSchema } from '../packages/config/server';
import type { AiInput, Narration, Observation, ObservationMap } from '../packages/contracts';
import serverRaw from '../config/server.json';

const row = (probeId: string, value: unknown, extra: Partial<Observation> = {}): Observation => ({
  id: randomUUID(),
  probeId,
  status: 'ok',
  value,
  scope: 'client_local',
  source: 'analysis fixture',
  observedAt: '2026-11-06T00:00:00Z',
  snapshotId: 'fixture',
  durationMs: 1,
  sensitivity: 'ordinary',
  semantics: 'reported',
  ...extra,
});
const phone = (): ObservationMap => ({
  ua: row('ua', 'Mozilla/5.0 (Linux; Android 14) Chrome/120.0 Mobile Safari/537.36'),
  platform: row('platform', 'Linux armv8l'),
  viewport: row('viewport', { width: 408, height: 786 }),
  input: row('input', { touchPoints: 5, coarse: true, fine: false, hover: false }),
});
const analysisText =
  '咱猜你正在用手机：408 × 786 的视口和 5 个触点，加上移动浏览器声明，比单看触控更有说服力；设备模拟也可能凑出这个组合。';
const phoneNarration = (): Narration => ({
  scenes: [
    {
      sceneId: 'display',
      intro: '把这几条线索放在一起。',
      outro: '猜得像不像？理由可以逐条核对。',
      factRefs: ['viewport', 'input'],
      findingRefs: ['likelyPhone'],
      analysis: [
        { text: analysisText, factRefs: ['viewport', 'input'], findingRefs: ['likelyPhone'] },
      ],
    },
  ],
});

test('grounded AI analysis becomes the displayed body instead of the standard interpretation', () => {
  const observations = phone(),
    findings = evaluate(observations);
  assert.ok(findings.some((finding) => finding.id === 'likelyPhone'));
  const input = summarizeForAi(
    observations,
    findings,
    'local',
    ['display'],
    serverRaw.policyVersion,
  );
  const result = validateNarration(phoneNarration(), input);
  const standard = compose('display', observations, findings);
  const ai = compose('display', observations, findings, result, { mode: 'ai' });
  assert.equal(ai.narrationSource, 'ai');
  assert.equal(ai.narrationFallback, undefined);
  assert.ok(ai.lines.includes(analysisText));
  assert.ok(!standard.lines.includes(analysisText));
  assert.ok(
    standard.lines.slice(1).every((line) => !ai.lines.includes(line)),
    'fixed interpretation is actually replaced',
  );
  assert.deepEqual(
    ai.observations,
    standard.observations,
    'the exact observation table remains intact',
  );
});

test('transitions-only saved responses preserve framing but disclose the template body', () => {
  const observations = phone(),
    findings = evaluate(observations);
  const legacy = phoneNarration();
  delete legacy.scenes[0].analysis;
  const block = compose('display', observations, findings, legacy, { mode: 'ai' });
  assert.equal(block.narrationSource, 'template');
  assert.equal(block.narrationFallback, 'legacy');
  assert.equal(block.lines[0], legacy.scenes[0].intro);
  assert.equal(block.lines.at(-1), legacy.scenes[0].outro);
});

test('a supported conversational device question reaches the AI body without a template fallback', () => {
  const observations = phone(),
    findings = evaluate(observations);
  const input = summarizeForAi(
    observations,
    findings,
    'local',
    ['display'],
    serverRaw.policyVersion,
  );
  const response = phoneNarration();
  const paragraph = response.scenes[0].analysis![0];
  paragraph.text = '用手机打开的吧？窗口窄，又能触屏。';
  const result = validateNarration(response, input);
  const block = compose('display', observations, findings, result, { mode: 'ai' });
  assert.equal(block.narrationSource, 'ai');
  assert.ok(block.lines.includes(paragraph.text));
  for (const text of ['你用的是手机。', '肯定是手机吧？', '一定是手机吧？', '你用的是平板吧？']) {
    paragraph.text = text;
    assert.throws(() => validateNarration(response, input), { message: 'AI_INVALID' }, text);
  }
  paragraph.text = '用手机打开的吧？';
  paragraph.findingRefs = [];
  assert.throws(() => validateNarration(response, input), { message: 'AI_INVALID' });
});

test('a language-habit question needs cited language evidence and does not prove residence', () => {
  const observations: ObservationMap = {
    languages: row('languages', ['zh-CN', 'zh']),
    timezone: row('timezone', 'Asia/Shanghai'),
  };
  const findings = evaluate(observations);
  const input = summarizeForAi(
    observations,
    findings,
    'local',
    ['locale'],
    serverRaw.policyVersion,
  );
  const response: Narration = {
    scenes: [
      {
        sceneId: 'locale',
        intro: '咱再看一眼。',
        outro: '猜得对吗？',
        factRefs: ['languages', 'timezone'],
        findingRefs: ['chineseLocale'],
        analysis: [
          {
            text: '你平时用中文比较多吧？咱看浏览器选的是中文，时区也设在东八区。',
            factRefs: ['languages', 'timezone'],
            findingRefs: ['chineseLocale'],
          },
        ],
      },
    ],
  };
  const result = validateNarration(response, input);
  assert.equal(
    compose('locale', observations, findings, result, { mode: 'ai' }).narrationSource,
    'ai',
  );
  const paragraph = response.scenes[0].analysis![0];
  paragraph.findingRefs = [];
  assert.doesNotThrow(() => validateNarration(response, input));
  paragraph.factRefs = ['timezone'];
  assert.throws(() => validateNarration(response, input), { message: 'AI_INVALID' });
  paragraph.factRefs = ['languages', 'timezone'];
  paragraph.findingRefs = ['chineseLocale'];
  for (const text of ['你住在中国吧？', '你应该在中国吧？', '你的国籍是中国吧？']) {
    paragraph.text = text;
    assert.throws(() => validateNarration(response, input), { message: 'AI_INVALID' }, text);
  }
});

test('new measurements, uncited device assertions and unsupported network claims are rejected', () => {
  const observations = phone(),
    findings = evaluate(observations);
  const input = summarizeForAi(
    observations,
    findings,
    'local',
    ['display'],
    serverRaw.policyVersion,
  );
  const invalid = [
    analysisText.replace('408', '409'),
    '咱猜你正在用 iPhone，因为这扇窗口很窄。',
    '咱猜你用的是手机，真实 IP 是 203.0.113.10。',
    '咱猜你用了代理，因为 WebRTC 看到了另一条出口。',
    '咱猜你正在用手机，而且你的摄像头已经关闭。',
    '咱猜你正在用手机，记录已经删除。',
    '咱猜你正在用手机，人在澳大利亚。',
    '咱猜你正在用手机，物理核心有 5 个。',
  ];
  for (const text of invalid) {
    const response = phoneNarration();
    response.scenes[0].analysis![0].text = text;
    assert.throws(() => validateNarration(response, input), { message: 'AI_INVALID' }, text);
  }
  const uncited = phoneNarration();
  uncited.scenes[0].analysis![0].findingRefs = [];
  assert.throws(() => validateNarration(uncited, input), { message: 'AI_INVALID' });
  const stale = compose('display', observations, [], phoneNarration(), { mode: 'ai' });
  assert.equal(stale.narrationSource, 'template');
  assert.equal(stale.narrationFallback, 'invalid');
});

test('qualitative confidence and device conclusions stay bound to the actual combination rule', () => {
  const observations = phone(),
    findings = evaluate(observations),
    report = summarizeForAi(observations, findings, 'local', ['display'], serverRaw.policyVersion);
  const likely = phoneNarration();
  likely.scenes[0].analysis![0].text = analysisText.replace('正在用手机', '大概率在用手机');
  assert.deepEqual(validateNarration(likely, report), likely);
  for (const device of ['电脑', '平板', '桌面设备']) {
    const wrong = phoneNarration();
    wrong.scenes[0].analysis![0].text = analysisText.replace('手机', device);
    assert.throws(() => validateNarration(wrong, report), { message: 'AI_INVALID' }, device);
  }
});

test('country and proxy inference require the corresponding actual network evidence', () => {
  const input: AiInput = {
    stage: 'network',
    operationId: randomUUID(),
    facts: [
      {
        id: 'networkSummary',
        value: {
          status: 'ok',
          family: 4,
          geoAvailable: true,
          country: 'AU',
          timezone: 'Australia/Sydney',
        },
      },
      { id: 'languages', value: ['zh-CN'] },
      { id: 'timezone', value: 'Asia/Shanghai' },
    ],
    findingIds: ['networkLocale'],
    sceneIds: ['network'],
    policyVersion: serverRaw.policyVersion,
  };
  const refs = ['networkSummary', 'languages', 'timezone'];
  const response: Narration = {
    scenes: [
      {
        sceneId: 'network',
        intro: '这次换个观察角度。',
        outro: '这就是咱这样猜的依据。',
        factRefs: refs,
        findingRefs: ['networkLocale'],
        analysis: [
          {
            text: '咱猜你可能用了代理：出口数据库标注澳大利亚，设备却保留着中文与东八区时钟；也可能是旅行时保留了旧设置。',
            factRefs: refs,
            findingRefs: ['networkLocale'],
          },
        ],
      },
    ],
  };
  assert.deepEqual(validateNarration(response, input), response);
  const weakQuestion = structuredClone(response);
  weakQuestion.scenes[0].analysis![0].text = '你应该用了代理吧？';
  assert.throws(() => validateNarration(weakQuestion, input), { message: 'AI_INVALID' });
  for (const upgrade of ['应该', '大概率', '很可能']) {
    const overstated = structuredClone(response);
    overstated.scenes[0].analysis![0].text = overstated.scenes[0].analysis![0].text.replace(
      '可能用了',
      `${upgrade}用了`,
    );
    assert.throws(() => validateNarration(overstated, input), { message: 'AI_INVALID' }, upgrade);
  }
  for (const replacement of ['美国', '中国']) {
    const fabricated = structuredClone(response);
    fabricated.scenes[0].analysis![0].text = fabricated.scenes[0].analysis![0].text.replace(
      '澳大利亚',
      replacement,
    );
    assert.throws(() => validateNarration(fabricated, input), { message: 'AI_INVALID' });
  }
});

test('actual candidate-path rules support routing analysis without revealing raw addresses or invented geography', () => {
  for (const finding of ['publicRouteMismatch', 'publicRouteFork'] as const) {
    const input: AiInput = {
      stage: 'network',
      operationId: randomUUID(),
      facts: [],
      findingIds: [finding],
      sceneIds: ['network'],
      policyVersion: serverRaw.policyVersion,
    };
    const response: Narration = {
      scenes: [
        {
          sceneId: 'network',
          intro: '这条线索更值得放在一起看。',
          outro: '候选和最终连接还要分清。',
          factRefs: [],
          findingRefs: [finding],
          analysis: [
            {
              text: '咱猜应该存在代理或分流：HTTP 出口与 WebRTC 的公网候选路径有差异，但候选不等于最终采用的连接，多出口也可能造成这种组合。',
              factRefs: [],
              findingRefs: [finding],
            },
          ],
        },
      ],
    };
    assert.deepEqual(validateNarration(response, input), response);
    const fabricated = structuredClone(response);
    fabricated.scenes[0].analysis![0].text += '候选出口来自中国。';
    assert.throws(() => validateNarration(fabricated, input), { message: 'AI_INVALID' });
    assert.throws(() => validateNarration(response, { ...input, findingIds: [] }), {
      message: 'AI_INVALID',
    });
  }
});

test('measurements remain bound to their own cited fields, not just any number in the request', () => {
  const input: AiInput = {
    stage: 'local',
    operationId: randomUUID(),
    facts: [
      { id: 'cpu', value: 4 },
      { id: 'memory', value: 8 },
    ],
    findingIds: [],
    sceneIds: ['hardware'],
    policyVersion: serverRaw.policyVersion,
  };
  const response: Narration = {
    scenes: [
      {
        sceneId: 'hardware',
        intro: '再看看资源线索。',
        outro: '这些都是浏览器报告的范围。',
        factRefs: ['cpu', 'memory'],
        findingRefs: [],
        analysis: [
          {
            text: '浏览器报告 4 个逻辑处理器和 8 GB 的内存档位，页面可以据此粗略选择任务负载；这些读数可能被限制或取整。',
            factRefs: ['cpu', 'memory'],
            findingRefs: [],
          },
        ],
      },
    ],
  };
  assert.deepEqual(validateNarration(response, input), response);
  response.scenes[0].analysis![0].text = '浏览器报告 8 个逻辑处理器和 4 GB 的内存档位。';
  assert.throws(() => validateNarration(response, input), { message: 'AI_INVALID' });
});

test('failed network records can have truthful AI analysis without inventing a successful observation', () => {
  const observations = {
    network: row('network', undefined, { status: 'error', scope: 'network_observation' }),
  };
  const input = summarizeForAi(observations, [], 'network', ['network'], serverRaw.policyVersion);
  const text = '这次网络记录没有可用的出口结果，咱还不能把它和设备设置对照。';
  const response: Narration = {
    scenes: [
      {
        sceneId: 'network',
        intro: '这一段先看已有记录。',
        outro: '缺口也记下来了。',
        factRefs: ['networkSummary'],
        findingRefs: [],
        analysis: [{ text, factRefs: ['networkSummary'], findingRefs: [] }],
      },
    ],
  };
  validateNarration(response, input);
  const result = compose('network', observations, [], response, { mode: 'ai' });
  assert.equal(result.narrationSource, 'ai');
  assert.ok(result.lines.includes(text));
  assert.ok(result.lines.some((line) => /没有|不足|未/.test(line)));
});

test('provider receives server-owned finding definitions and requires an analysis field on the wire', () => {
  const observations = phone(),
    findings = evaluate(observations);
  const input = summarizeForAi(
    observations,
    findings,
    'local',
    ['display'],
    serverRaw.policyVersion,
  );
  const body = providerBody(serverSchema.parse(serverRaw), input, assemblePrompt(input));
  const sent = JSON.parse(body.input[0].content[0].text);
  assert.ok(
    sent.findingDetails.some(
      (finding: any) =>
        finding.id === 'likelyPhone' && /移动.*触[控屏]|触[控屏].*移动/.test(finding.body),
    ),
  );
  assert.match(sent.factSemantics.viewport, /不是屏幕物理分辨率/);
  const schema = body.text.format.schema as any;
  assert.ok(schema.properties.scenes.items.required.includes('analysis'));
  assert.ok(!JSON.stringify(sent).includes('Mozilla/5.0'));
});

test('completed HTTP provider analysis survives validation and reaches the visible body', async () => {
  const observations = phone(),
    findings = evaluate(observations);
  const input = summarizeForAi(
    observations,
    findings,
    'local',
    ['display'],
    serverRaw.policyVersion,
  );
  let calls = 0;
  const server = createServer(async (request, response) => {
    for await (const _chunk of request) {
      /* receive the actual adapter request */
    }
    calls++;
    response.setHeader('content-type', 'application/json');
    response.end(
      JSON.stringify({
        status: 'completed',
        output: [{ content: [{ type: 'output_text', text: JSON.stringify(phoneNarration()) }] }],
      }),
    );
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  try {
    const provider = createProvider(
      serverSchema.parse({
        ...serverRaw,
        model: 'fixture',
        endpoint: `http://127.0.0.1:${address.port}/v1/responses`,
      }),
    );
    const received = await provider(input, AbortSignal.timeout(3000));
    const block = compose('display', observations, findings, received, { mode: 'ai' });
    assert.equal(calls, 1);
    assert.equal(block.narrationSource, 'ai');
    assert.ok(block.lines.includes(analysisText));
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('fact-free framing cannot smuggle country or media particulars through restoration', () => {
  for (const text of ['咱看到出口标注澳大利亚。', '咱看到前置摄像头。', '这次 WebRTC 读到了地址。'])
    assert.equal(isSafeAiNarration(text), false, text);
  assert.equal(isSafeAiNarration('猜得像不像？理由可以逐条核对。'), true);
});
