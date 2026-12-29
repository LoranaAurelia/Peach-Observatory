// These fixtures exercise advisory quality diagnostics, not live response acceptance.
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { auditNarration as validateNarration } from './helpers/ai-quality';
import { isSafeAiNarration } from '../packages/story/narration';
import type { AiInput, Narration } from '../packages/contracts';

type PermissionFact = Extract<AiInput['facts'][number], { id: 'permissionSummary' }>;
function check(text: string, value: PermissionFact['value']) {
  const input: AiInput = {
    stage: 'permissions',
    operationId: randomUUID(),
    facts: [{ id: 'permissionSummary', value }],
    findingIds: [],
    sceneIds: ['permissions_summary'],
    policyVersion: 'fixture',
  };
  const narration: Narration = {
    scenes: [
      {
        sceneId: 'permissions_summary',
        intro: '咱看看这次的记录。',
        outro: '线索还在这里。',
        factRefs: ['permissionSummary'],
        findingRefs: [],
        analysis: [{ text, factRefs: ['permissionSummary'], findingRefs: [] }],
      },
    ],
  };
  return validateNarration(narration, input);
}

test('permission success claims require the result for that device, not another successful permission', () => {
  for (const status of [
    'not_allowed',
    'timeout',
    'error',
    'cancelled',
    'skipped',
    'unsupported',
    'unavailable',
  ] as const) {
    for (const text of [
      '摄像头实验成功返回了结果。',
      '摄像头这次取得了可用结果。',
      '摄像头和麦克风都返回了结果。',
    ])
      assert.throws(
        () => check(text, { camera: status, microphone: 'ok' }),
        { message: 'AI_INVALID' },
        `${status}: ${text}`,
      );
  }
  assert.throws(() => check('定位实验成功返回了结果。', { camera: 'ok' }), {
    message: 'AI_INVALID',
  });
});

test('permission failure categories cannot be borrowed from another recorded experiment', () => {
  const value = { camera: 'not_allowed', microphone: 'ok', geolocation: 'timeout' } as const;
  for (const text of [
    '麦克风请求超时了。',
    '定位请求被取消了。',
    '摄像头请求被跳过了。',
    '麦克风这次没有返回可用结果。',
  ])
    assert.throws(() => check(text, value), { message: 'AI_INVALID' }, text);
});

test('matching permission outcomes, joint outcomes and neutral missing-record wording remain usable', () => {
  for (const [text, value] of [
    ['摄像头实验成功返回了结果。', { camera: 'ok' }],
    ['摄像头这次取得了部分结果。', { camera: 'partial' }],
    ['摄像头和麦克风都返回了结果。', { camera: 'ok', microphone: 'partial' }],
    [
      '摄像头这次未获允许；定位请求超时了；麦克风返回了结果。',
      { camera: 'not_allowed', geolocation: 'timeout', microphone: 'ok' },
    ],
    ['摄像头请求被取消了。', { camera: 'cancelled' }],
    ['摄像头请求被跳过了。', { camera: 'skipped' }],
    ['摄像头这次没有返回可用结果。', { camera: 'not_allowed' }],
    ['本页没有摄像头的尝试记录，不能据此说从未执行过。', { microphone: 'ok' }],
    ['如果摄像头返回了结果，也不能证明它现在仍然开启。', { camera: 'not_allowed' }],
    ['摄像头请求超时而麦克风返回了结果。', { camera: 'timeout', microphone: 'ok' }],
    ['摄像头没有返回结果、麦克风返回了结果。', { camera: 'not_allowed', microphone: 'ok' }],
    ['摄像头请求没有超时。', { camera: 'ok' }],
    ['摄像头实验没有成功。', { camera: 'not_allowed' }],
  ] as const)
    assert.doesNotThrow(() => check(text, value), text);
});

test('status-only permission facts cannot identify who refused or assert that no experiment ever occurred', () => {
  for (const value of [
    { camera: 'not_allowed' },
    { camera: 'ok' },
    { microphone: 'timeout' },
  ] as const)
    for (const text of [
      '你拒绝了摄像头权限。',
      '你同意了摄像头权限。',
      '咱没有进行过摄像头实验。',
      '摄像头从未尝试过。',
      '这台设备没有摄像头。',
    ])
      assert.throws(() => check(text, value), { message: 'AI_INVALID' }, text);
});

test('permission outcomes cannot be smuggled into fact-free AI framing', () => {
  for (const text of [
    '摄像头实验成功返回了结果。',
    '麦克风请求超时了。',
    '定位这次未获允许。',
    '摄像头请求被跳过了。',
    '摄像头这次没有返回可用结果。',
    '本页没有摄像头的尝试记录。',
  ])
    assert.equal(isSafeAiNarration(text), false, text);
  for (const text of ['咱看看这些权限记录。', '如果摄像头返回了结果，也不能证明它现在仍然开启。'])
    assert.equal(isSafeAiNarration(text), true, text);
});

test('trailing caveats and negated outcomes cannot reverse the recorded permission state', () => {
  for (const text of [
    '摄像头已经成功返回了结果并且无法证明它仍然开启。',
    '摄像头已经成功返回了结果并不代表它仍然开启。',
    '摄像头已经成功返回了结果却不能证明它仍然开启。',
  ]) {
    assert.throws(() => check(text, { camera: 'not_allowed' }), { message: 'AI_INVALID' }, text);
    assert.equal(isSafeAiNarration(text), false, text);
  }
  assert.throws(() => check('摄像头请求没有超时。', { camera: 'timeout' }), {
    message: 'AI_INVALID',
  });
  assert.throws(() => check('摄像头实验没有成功。', { camera: 'ok' }), { message: 'AI_INVALID' });
});

test('each explicit negative permission category must agree with its own recorded status', () => {
  const categories = [
    ['timeout', '超时'],
    ['cancelled', '被取消'],
    ['skipped', '被跳过'],
    ['error', '出错'],
  ] as const;
  for (const [status, wording] of categories) {
    const text = `摄像头请求没有${wording}。`;
    assert.throws(() => check(text, { camera: status }), { message: 'AI_INVALID' }, text);
    assert.doesNotThrow(() => check(text, { camera: 'ok' }), text);
    assert.equal(isSafeAiNarration(text), false, text);
  }
  assert.throws(() => check('摄像头未获允许而且没有超时。', { camera: 'ok' }), {
    message: 'AI_INVALID',
  });
  assert.doesNotThrow(() => check('摄像头请求超时，没有返回可用结果。', { camera: 'timeout' }));
});
