// These fixtures exercise advisory quality diagnostics, not live response acceptance.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import type { AiInput, Narration, Observation, ObservationMap } from '../packages/contracts';
import { compose, summarizeForAi } from '../packages/story/composer';
import { evaluate } from '../packages/rules';
import { createProvider } from '../apps/server/src/ai/provider';
import { auditNarration as validateNarration } from './helpers/ai-quality';
import { serverSchema } from '../packages/config/server';
import serverRaw from '../config/server.json';

const row = (probeId: string, value: unknown): Observation => ({
  id: randomUUID(),
  probeId,
  status: 'ok',
  value,
  scope: 'client_local',
  source: 'confidence fixture',
  observedAt: '2026-11-06T00:00:00Z',
  snapshotId: 'same-reading',
  durationMs: 1,
  sensitivity: 'ordinary',
  semantics: 'reported',
});
const phone = (): ObservationMap => ({
  ua: row('ua', 'Mozilla/5.0 (Linux; Android 14) Chrome/120.0 Mobile Safari/537.36'),
  platform: row('platform', 'Linux armv8l'),
  viewport: row('viewport', { width: 408, height: 786 }),
  input: row('input', { touchPoints: 5, coarse: true, fine: false, hover: false }),
});
const narration = (
  sceneId: string,
  text: string,
  factRefs: string[],
  findingRefs: string[],
): Narration => ({
  scenes: [
    {
      sceneId,
      intro: '喔，咱有个猜测。',
      outro: '这就是咱留意到的细节。',
      factRefs,
      findingRefs,
      analysis: [{ text, factRefs, findingRefs }],
    },
  ],
});

test('a completed natural 大概率 phone analysis reaches the visible display and final summary', async () => {
  const observations = phone(),
    findings = evaluate(observations);
  assert.ok(findings.some((finding) => finding.id === 'likelyPhone'));
  let output: Narration;
  let requests = 0;
  const server = createServer(async (request, response) => {
    for await (const _chunk of request) {
      /* consume the real provider request */
    }
    requests++;
    response.setHeader('content-type', 'application/json');
    response.end(
      JSON.stringify({
        status: 'completed',
        output: [{ content: [{ type: 'output_text', text: JSON.stringify(output) }] }],
      }),
    );
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const provider = createProvider(
    serverSchema.parse({
      ...serverRaw,
      model: 'confidence-fixture',
      endpoint: `http://127.0.0.1:${address.port}/v1/responses`,
    }),
  );
  try {
    for (const scene of ['display', 'summary'] as const) {
      const text =
        scene === 'display'
          ? '你大概率在用手机：窗口很窄，移动版声明和触控也对得上。设备模拟会让咱猜错。'
          : '所以，你大概率在用 Android 手机和 Chrome 浏览器。移动版声明、窄窗口和触控都对上了；开了设备模拟的话，咱就可能猜错。';
      const refs =
        scene === 'display'
          ? ['viewport', 'input']
          : ['platform', 'browserFamily', 'viewport', 'input'];
      output = narration(scene, text, refs, ['likelyPhone']);
      const input = summarizeForAi(
        observations,
        findings,
        scene === 'display' ? 'local' : 'summary',
        [scene],
        serverRaw.policyVersion,
      );
      const result = await provider(input, AbortSignal.timeout(3000));
      const block = compose(scene, observations, findings, result, { mode: 'ai' });
      assert.equal(block.narrationSource, 'ai', scene);
      assert.equal(block.narrationFallback, undefined, scene);
      assert.ok(block.lines.includes(text), scene);
    }
    assert.equal(requests, 2, 'one completed request per stage, no paid retry');
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('plain 大概率 and 应该 routing guesses are accepted only with actual route evidence', () => {
  for (const finding of [
    'publicRouteMismatch',
    'publicRouteFork',
    'regionalRoutesDiffer',
  ] as const) {
    const input: AiInput = {
      stage: 'network',
      operationId: randomUUID(),
      facts: [],
      findingIds: [finding],
      sceneIds: ['network'],
      policyVersion: serverRaw.policyVersion,
    };
    for (const confidence of ['大概率', '应该']) {
      const text =
        finding === 'regionalRoutesDiffer'
          ? `你这边${confidence}有代理、分流或多出口：同一轮请求换了目标，出口也跟着换了。`
          : `你这边${confidence}有代理、分流或多出口：HTTP 出口和 WebRTC 公网候选没走同一条路径。候选还不等于最终连接。`;
      const response = narration('network', text, [], [finding]);
      assert.deepEqual(validateNarration(response, input), response);
      assert.throws(() => validateNarration(response, { ...input, findingIds: [] }), {
        message: 'AI_INVALID',
      });
    }
  }
});

test('confidence acceptance does not turn locale-only differences into strong proxy conclusions', () => {
  const input: AiInput = {
    stage: 'network',
    operationId: randomUUID(),
    facts: [
      { id: 'languages', value: ['zh-CN'] },
      { id: 'timezone', value: 'Asia/Shanghai' },
    ],
    findingIds: ['networkLocale'],
    sceneIds: ['network'],
    policyVersion: serverRaw.policyVersion,
  };
  for (const confidence of ['大概率', '应该', '很可能']) {
    const response = narration(
      'network',
      `你${confidence}用了代理，设备还保留着中文设置。`,
      ['languages', 'timezone'],
      ['networkLocale'],
    );
    assert.throws(() => validateNarration(response, input), { message: 'AI_INVALID' });
  }
});

test('confident phone wording still needs the actual device rule and cannot borrow another device type', () => {
  const observations = phone(),
    findings = evaluate(observations);
  const input = summarizeForAi(
    observations,
    findings,
    'local',
    ['display'],
    serverRaw.policyVersion,
  );
  for (const device of ['手机', '平板', '电脑']) {
    const response = narration(
      'display',
      `你大概率在用${device}，移动版声明和触控都对上了。`,
      ['viewport', 'input'],
      ['likelyPhone'],
    );
    if (device === '手机') assert.deepEqual(validateNarration(response, input), response);
    else assert.throws(() => validateNarration(response, input), { message: 'AI_INVALID' });
    assert.throws(() => validateNarration(response, { ...input, findingIds: [] }), {
      message: 'AI_INVALID',
    });
  }
});

test('prompt-required hardware precision limits do not discard otherwise grounded AI analysis', () => {
  const input: AiInput = {
    stage: 'local',
    operationId: randomUUID(),
    facts: [
      { id: 'cpu', value: 8 },
      { id: 'memory', value: 8 },
      { id: 'localInsights', value: { storage: { quotaGiB: 128, usagePercent: 0 } } },
    ],
    findingIds: [],
    sceneIds: ['hardware'],
    policyVersion: serverRaw.policyVersion,
  };
  for (const text of [
    '浏览器报告 8 个逻辑处理器，不是物理核心数。网页可以用它决定并行任务开多少。',
    '浏览器报告 8 GB 的内存档位，不是精确内存。网页可以用这个档位安排任务。',
    '浏览器报告 8 个逻辑处理器；这个读数不等于物理核心数量。',
    '浏览器报告 8 GB 的内存档位，这不是显存。',
    '浏览器给这个网站的存储配额是 128 GiB，不是磁盘容量。',
  ]) {
    const response = narration('hardware', text, ['cpu', 'memory', 'localInsights'], []);
    assert.deepEqual(validateNarration(response, input), response, text);
  }
});

test('precision caveats cannot hide physical-core or exact-memory assertions in another clause', () => {
  const input: AiInput = {
    stage: 'local',
    operationId: randomUUID(),
    facts: [
      { id: 'cpu', value: 8 },
      { id: 'memory', value: 8 },
    ],
    findingIds: [],
    sceneIds: ['hardware'],
    policyVersion: serverRaw.policyVersion,
  };
  for (const text of [
    '浏览器报告 8 个物理核心。',
    '这不是物理核心数，但你的物理核心有 8 个。',
    '不能说不是物理核心数。',
    '浏览器报告 8 GB 的精确内存。',
    '这不是精确内存，但装机内存为 8 GB。',
    '这不是物理核心数，咱已经识别出你的真实身份。',
    '浏览器报告 8 GB 的显存，这不是精确内存。',
    '这不是精确内存，硬盘容量是 8 GB。',
    '这不是精确内存，独显应该是 NVIDIA。',
  ]) {
    assert.throws(
      () => validateNarration(narration('hardware', text, ['cpu', 'memory'], []), input),
      { message: 'AI_INVALID' },
      text,
    );
  }
  assert.throws(
    () =>
      validateNarration(narration('hardware', '这不是物理核心数。', ['memory'], []), {
        ...input,
        facts: [{ id: 'memory', value: 8 }],
      }),
    { message: 'AI_INVALID' },
  );
});
