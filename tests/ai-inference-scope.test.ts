// These fixtures exercise advisory quality diagnostics, not live response acceptance.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { assemblePrompt, providerBody } from '../apps/server/src/ai/provider';
import { auditNarration as validateNarration } from './helpers/ai-quality';
import { serverSchema } from '../packages/config/server';
import type { AiInput, Narration } from '../packages/contracts';
import serverRaw from '../config/server.json';

const routes = [
  ['likelyPhone', 'display', 'local'],
  ['likelyTablet', 'display', 'local'],
  ['desktopInput', 'display', 'local'],
  ['chineseLocale', 'locale', 'local'],
  ['networkLocale', 'network', 'network'],
] as const;

test('combination findings reach only their matching AI chapter and the summary', () => {
  for (const [finding, scene, stage] of routes) {
    const input: AiInput = {
      stage,
      operationId: randomUUID(),
      expectedSessionId: randomUUID(),
      facts: [],
      findingIds: [finding],
      sceneIds: [scene, 'identity', 'summary'],
      policyVersion: serverRaw.policyVersion,
    };
    const body = providerBody(serverSchema.parse(serverRaw), input, assemblePrompt(input));
    const sent = JSON.parse(body.input[0].content[0].text);
    assert.deepEqual(sent.referenceScope[scene].findingRefs, [finding]);
    assert.deepEqual(sent.referenceScope.summary.findingRefs, [finding]);
    assert.deepEqual(sent.referenceScope.identity.findingRefs, []);

    const narration: Narration = {
      scenes: input.sceneIds.map((sceneId) => ({
        sceneId,
        intro: '把这些线索放在一起看看。',
        outro: '理由就在这里，可以逐条核对。',
        factRefs: [],
        findingRefs: sceneId === 'identity' ? [] : [finding],
      })),
    };
    assert.deepEqual(validateNarration(narration, input), narration);
    const misplaced = structuredClone(narration);
    misplaced.scenes.find((value) => value.sceneId === 'identity')!.findingRefs = [finding];
    assert.throws(() => validateNarration(misplaced, input), { message: 'AI_INVALID' });
  }
});

test('a permitted combination rule cannot be referenced when it did not run', () => {
  for (const [finding, scene, stage] of routes) {
    const input: AiInput = {
      stage,
      operationId: randomUUID(),
      expectedSessionId: randomUUID(),
      facts: [],
      findingIds: [],
      sceneIds: [scene],
      policyVersion: serverRaw.policyVersion,
    };
    assert.throws(
      () =>
        validateNarration(
          {
            scenes: [
              {
                sceneId: scene,
                intro: '把这些线索放在一起看看。',
                outro: '接着核对已有的线索。',
                factRefs: [],
                findingRefs: [finding],
              },
            ],
          },
          input,
        ),
      { message: 'AI_INVALID' },
    );
  }
});
