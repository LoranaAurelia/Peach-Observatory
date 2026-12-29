// These fixtures exercise advisory quality diagnostics, not live response acceptance.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { auditNarration as validateNarration } from './helpers/ai-quality';
import type { AiInput, Narration } from '../packages/contracts';

const facts: AiInput['facts'] = [
  { id: 'memory', value: 8 },
  { id: 'cpu', value: 16 },
  { id: 'input', value: { touchPoints: 5, coarse: true, fine: false, hover: false } },
  { id: 'localInsights', value: { storage: { quotaGiB: 64, usagePercent: 25 } } },
  { id: 'connection', value: { effectiveType: '4g', rtt: 50, downlink: 10, saveData: false } },
];
function check(text: string, evidence = facts) {
  const refs = evidence.map((fact) => fact.id);
  const input: AiInput = {
    stage: 'summary',
    operationId: randomUUID(),
    facts: evidence,
    findingIds: [],
    sceneIds: ['summary'],
    policyVersion: 'logic-fixture',
  };
  const narration: Narration = {
    scenes: [
      {
        sceneId: 'summary',
        intro: '咱看看这次的读数。',
        outro: '这些都是浏览器提供的估计。',
        factRefs: refs,
        findingRefs: [],
        analysis: [{ text, factRefs: refs, findingRefs: [] }],
      },
    ],
  };
  return validateNarration(narration, input);
}

test('AI measurement grounding rejects numbers borrowed from a different cited field', () => {
  const quantities = [
    [16, (n: number) => `浏览器报告了 ${n} 个逻辑并行单元。`],
    [16, (n: number) => `浏览器报告了 ${n} 个 逻辑并行单元。`],
    [5, (n: number) => `浏览器报告了 ${n} 个触摸点。`],
    [5, (n: number) => `浏览器报告了 ${n} 个 触摸点。`],
    [8, (n: number) => `浏览器报告的内存档位为 ${n} GiB，不是完整装机配置。`],
    [64, (n: number) => `浏览器存储配额约 ${n} GiB。`],
    [50, (n: number) => `浏览器估计往返延迟 ${n} 毫秒。`],
    [10, (n: number) => `浏览器估计下行速率 ${n} Mbps。`],
  ] as const;
  for (const [expected, render] of quantities) {
    assert.doesNotThrow(() => check(render(expected)), render(expected));
    for (const borrowed of [5, 8, 16, 64, 25, 50, 10].filter((n) => n !== expected))
      assert.throws(() => check(render(borrowed)), { message: 'AI_INVALID' }, render(borrowed));
  }
  assert.throws(() => check('浏览器估计往返延迟 10 毫秒，下行速率 50 Mbps。'), {
    message: 'AI_INVALID',
  });
});

test('capacity labels distinguish memory from storage in either word order and do not require unrelated evidence', () => {
  for (const text of [
    '浏览器报告的内存档位为 8 GiB，不是完整装机配置。',
    '浏览器报告的内存档位为 8 GB，不是完整装机配置。',
    '浏览器报告了 8 GiB 的内存档位。',
  ])
    assert.doesNotThrow(() => check(text, [{ id: 'memory', value: 8 }]), text);
  for (const text of [
    '内存档位为 8 GiB、存储配额为 64 GiB。',
    '内存档位为 8 GiB / 存储配额为 64 GiB。',
    '浏览器报告了 8 GiB 内存档位和 64 GiB 存储配额。',
    '浏览器估计往返延迟 50 ms，下行速率 10 Mbit/s。',
    '浏览器估计下行速率 10 Mbps（往返延迟 50 毫秒）。',
    '浏览器估计往返延迟 50 毫秒及下行速率 10 Mbps。',
  ])
    assert.doesNotThrow(() => check(text), text);
  assert.throws(() => check('内存档位为 64 GiB、存储配额为 8 GiB。'), { message: 'AI_INVALID' });
  assert.throws(() => check('浏览器存储配额为 64 GB。'), { message: 'AI_INVALID' });
  assert.throws(() => check('浏览器报告的容量为 64 GiB。'), { message: 'AI_INVALID' });
  assert.throws(() => check('处理器耗时 50 毫秒。'), { message: 'AI_INVALID' });
  assert.throws(() => check('内存配额为 64 GiB。'), { message: 'AI_INVALID' });
  assert.throws(() => check('往返延迟 10 Mbps。'), { message: 'AI_INVALID' });
  assert.throws(() => check('上行速率 10 Mbps。'), { message: 'AI_INVALID' });
});
