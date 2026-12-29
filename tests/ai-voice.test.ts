// These fixtures exercise advisory quality diagnostics, not live response acceptance.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { assemblePrompt, createProvider } from '../apps/server/src/ai/provider';
import { auditNarration as validateNarration } from './helpers/ai-quality';
import { serverSchema } from '../packages/config/server';
import type { AiInput, Narration } from '../packages/contracts';
import serverRaw from '../config/server.json';

const input = (): AiInput => ({
  stage: 'local',
  operationId: randomUUID(),
  expectedSessionId: randomUUID(),
  facts: [],
  findingIds: [],
  sceneIds: ['identity'],
  policyVersion: serverRaw.policyVersion,
});
const narration = (change: Partial<Narration['scenes'][number]> = {}): Narration => ({
  scenes: [
    {
      sceneId: 'identity',
      intro: '咱先收好这张名片。',
      outro: '接着看看其他线索。',
      factRefs: [],
      findingRefs: [],
      ...change,
    },
  ],
});

test('every AI stage gets the character and a flexible structural contract', () => {
  for (const stage of [
    'local',
    'network',
    'geolocation',
    'camera',
    'microphone',
    'permissions',
    'summary',
  ] as const) {
    const prompt = assemblePrompt({ ...input(), stage }).text;
    assert.match(prompt, /自称「咱」/);
    assert.match(prompt, /好奇的桃树/);
    assert.match(prompt, /intro 和 outro 可以是空字符串/);
    assert.match(prompt, /正文自由安排段落/);
    assert.doesNotMatch(prompt, /同一阶段不超过两处|通常一段、六十|intro 与 outro 都必须是非空/);
  }
});

test('permission and summary instructions do not turn absent records into device operations', () => {
  const permissions = assemblePrompt({ ...input(), stage: 'permissions' }).text;
  assert.match(permissions, /不存在的字段表示没有本页记录/);
  assert.match(permissions, /不把旧结果当作设备当前仍在开启/);
  const summary = assemblePrompt({ ...input(), stage: 'summary' }).text;
  assert.match(summary, /不承诺清理、删除或第三方留存状态/);
});

test('each narration paragraph rejects empty-looking text and leaked implementation placeholders', () => {
  const invalid = [
    '   ',
    '\n\t',
    '……？！',
    '🌸✨',
    'completed',
    '咱看到的是 undefined。',
    '这部分是 null。',
    '结果为 NaN。',
    '这一页是 [object Object]。',
    '咱看看 {platform}。',
    '这里还有 TODO。',
    'AI_INVALID，继续看看吧。',
    '这部分暂为 unsupported。',
    '咱\u200b先看看。',
    '咱\u202e先看看。',
  ];
  for (const field of ['intro', 'outro'] as const) {
    for (const value of invalid) {
      assert.throws(
        () => validateNarration(narration({ [field]: value }), input()),
        { message: 'AI_INVALID' },
        `${field}: ${JSON.stringify(value)}`,
      );
    }
    assert.throws(
      () => validateNarration(narration({ [field]: '' }), input()),
      `${field}: an empty string must fail the schema`,
    );
  }
});

test('character narration rejects 我 and 我们 without changing visitor quotations', () => {
  const invalid = [
    '我先看看这张名片。',
    '谢谢你把好奇心交给我。',
    '让我看看。',
    '我的观察先留在这里。',
    '我们继续观察。',
    '咱想说：「我来看看。」',
    '作为 AI 助手，咱会继续为你分析。',
    '身为大型语言模型，咱会尽力判断。',
    '咱是人工智能助手，接下来咱会为您服务。',
    '咱就是 ChatGPT。',
  ];
  for (const field of ['intro', 'outro'] as const) {
    for (const value of invalid) {
      assert.throws(
        () => validateNarration(narration({ [field]: value }), input()),
        { message: 'AI_INVALID' },
        `${field}: ${value}`,
      );
    }
  }
  const valid = [
    '咱先看看这张名片。',
    '咱们继续观察。',
    '这次先留一点空白。',
    '先看看浏览器的自我介绍。',
    '你说「我想看看」，咱们就接着看。',
    '你刚才提到：“我们想再看看。”咱就接着往下说。',
    '你的原话是“我想看看”，咱记下了。',
    '你说“作为 AI 助手”，咱听到了。',
    '这一段的 AI 标记是文字来源提示。',
    '欸，咱留意到一个细节。',
    '喔，原来如此。',
    '自我介绍还得和实际读数对一对。',
  ];
  for (const value of valid) {
    const expected = narration({ intro: value, outro: value });
    assert.deepEqual(
      validateNarration(expected, input()),
      expected,
      `preserve valid wording verbatim: ${value}`,
    );
  }
});

test('real HTTP responses accept omitted framing and free wording without retries', async () => {
  const outputs = [
    narration({ intro: '   ' }),
    narration({ outro: '我们继续观察。' }),
    narration({ intro: '咱看到的是 undefined。' }),
    narration(),
  ].map((value) => ({
    ...value,
    scenes: value.scenes.map((scene) => ({ ...scene, analysis: [] })),
  }));
  let requests = 0;
  const server = createServer(async (request, response) => {
    for await (const _chunk of request) {
      /* consume the submitted request */
    }
    const result = outputs[requests++];
    response.setHeader('content-type', 'application/json');
    response.end(
      JSON.stringify({
        status: 'completed',
        output: [
          {
            content: [
              {
                type: 'output_text',
                text: JSON.stringify(result),
              },
            ],
          },
        ],
      }),
    );
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  // Direct adapter fixture only; production endpoint restrictions stay intact.
  const provider = createProvider(
    serverSchema.parse({
      ...serverRaw,
      endpoint: `http://127.0.0.1:${address.port}/v1/responses`,
      model: 'voice-fixture',
    }),
  );
  try {
    for (let index = 0; index < outputs.length - 1; index++) {
      assert.deepEqual(await provider(input(), AbortSignal.timeout(3000)), outputs[index]);
      assert.equal(requests, index + 1, 'invalid completed output must not trigger a retry');
    }
    assert.deepEqual(await provider(input(), AbortSignal.timeout(3000)), outputs.at(-1));
    assert.equal(requests, outputs.length);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
  }
});

test('voice restrictions also cover grounded analysis while natural uncertainty stays readable', () => {
  const report: AiInput = {
    ...input(),
    facts: [{ id: 'platform', value: 'Android' }],
    sceneIds: ['identity'],
  };
  const text = '浏览器报告的系统族是 Android，这是一项声明，不能据此确认真实系统。';
  const answer = (value: string): Narration =>
    narration({
      factRefs: ['platform'],
      analysis: [{ text: value, factRefs: ['platform'], findingRefs: [] }],
    });
  assert.deepEqual(validateNarration(answer(text), report), answer(text));
  for (const prefix of ['作为 AI 助手，', '身为语言模型，', '咱是人工智能。', '我认为，']) {
    assert.throws(
      () => validateNarration(answer(prefix + text), report),
      { message: 'AI_INVALID' },
      prefix,
    );
  }
});

test('network prompt separates database labels, observed routes and candidates', () => {
  const network = assemblePrompt({ ...input(), stage: 'network' }).text;
  assert.match(network, /端点部署地点不等于出口地点/);
  assert.match(network, /WebRTC 是候选，HTTP 是实际请求/);
  assert.match(network, /不是家宽或商宽分类/);
  assert.doesNotMatch(network, /同一阶段不超过两处/);
});
