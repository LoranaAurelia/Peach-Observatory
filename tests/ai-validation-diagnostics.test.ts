import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createProvider } from '../apps/server/src/ai/provider';
import { AiValidationError, schemaFailure } from '../apps/server/src/ai/validation-error';
import { aiDiagnostic } from '../apps/server/src/ai/diagnostics';
import { serverSchema } from '../packages/config/server';
import type { AiInput, Narration } from '../packages/contracts';
import config from '../config/server.json';

const input: AiInput = {
  stage: 'local',
  operationId: randomUUID(),
  expectedSessionId: randomUUID(),
  facts: [{ id: 'platform', value: 'Linux' }],
  findingIds: [],
  sceneIds: ['identity'],
  policyVersion: config.policyVersion,
};
const valid = (): Narration => ({
  scenes: [
    {
      sceneId: 'identity',
      intro: '咱看看这条记录。',
      outro: '接着看下一项。',
      factRefs: ['platform'],
      findingRefs: [],
      analysis: [{ text: '浏览器报告的系统族是 Linux。', factRefs: ['platform'], findingRefs: [] }],
    },
  ],
});
const envelope = (value: unknown) => ({
  status: 'completed',
  output: [{ type: 'message', content: [{ type: 'output_text', text: JSON.stringify(value) }] }],
});
const edited = (edit: (v: Narration) => void) => {
  const v = valid();
  edit(v);
  return envelope(v);
};
const cases: [string, unknown, string, string?][] = [
  ['outer JSON', '{PRIVATE_RESPONSE', 'RESPONSE_JSON'],
  ['null envelope', null, 'RESPONSE_ENVELOPE'],
  ['missing output', { status: 'completed' }, 'OUTPUT_MISSING'],
  ['missing text', { status: 'completed', output: [] }, 'OUTPUT_TEXT_MISSING'],
  [
    'inner JSON',
    {
      status: 'completed',
      output: [{ content: [{ type: 'output_text', text: '{PRIVATE_RESPONSE' }] }],
    },
    'NARRATION_JSON',
  ],
  [
    'schema',
    edited((v) => {
      v.scenes[0].analysis = undefined;
    }),
    'NARRATION_SCHEMA',
    'analysis',
  ],
  [
    'voice',
    edited((v) => {
      v.scenes[0].intro = '我看看这条记录。PRIVATE_RESPONSE';
    }),
    'VOICE_SELF_REFERENCE',
    'intro',
  ],
  [
    'framing fact',
    edited((v) => {
      v.scenes[0].intro = 'Linux 这一项很明显。';
    }),
    'FRAMING_FACT',
    'intro',
  ],
  [
    'citation',
    edited((v) => {
      v.scenes[0].factRefs = ['PRIVATE_REFERENCE'];
    }),
    'SCENE_REFERENCE_INVALID',
  ],
  ['missing scene', envelope({ scenes: [] }), 'SCENE_MISSING'],
  [
    'empty analysis',
    edited((v) => {
      v.scenes[0].analysis = [];
    }),
    'ANALYSIS_EMPTY',
    'analysis',
  ],
  [
    'unsupported number',
    edited((v) => {
      v.scenes[0].analysis![0].text = '浏览器报告 999 个线索。';
    }),
    'NUMBER_NOT_IN_EVIDENCE',
    'analysis',
  ],
];
for (const [name, value, reason, field] of cases)
  test(`server log identifies ${name} without disclosing generated content; prose issues remain accepted`, async () => {
    const logs: Record<string, unknown>[] = [];
    let requests = 0;
    const provider = createProvider(serverSchema.parse(config), undefined, {
      apiKey: 'PRIVATE_KEY',
      log: (entry) => logs.push(entry),
      request: async () => {
        requests++;
        return new Response(typeof value === 'string' ? value : JSON.stringify(value), {
          headers: { 'x-request-id': 'req_diagnostic' },
        });
      },
    });
    const advisory = ['VOICE_SELF_REFERENCE', 'FRAMING_FACT', 'NUMBER_NOT_IN_EVIDENCE'].includes(
      reason,
    );
    if (advisory) await provider(input, new AbortController().signal);
    else
      await assert.rejects(provider(input, new AbortController().signal), {
        message: 'AI_INVALID',
      });
    assert.equal(requests, 1);
    if (advisory) {
      assert.deepEqual(logs, []);
      return;
    }
    assert.equal(logs.length, 1);
    assert.equal(advisory ? logs[0].qualityReason : logs[0].validationReason, reason);
    assert.equal(logs[0].event, advisory ? 'narration_warning' : 'request_failed');
    if (advisory) assert.equal(logs[0].accepted, true);
    else assert.equal(logs[0].httpStatus, 200);
    assert.equal(logs[0].requestId, 'req_diagnostic');
    if (field) assert.equal(logs[0].field, field);
    if (reason === 'NUMBER_NOT_IN_EVIDENCE') {
      assert.equal(logs[0].paragraphIndex, 0);
      assert.equal(logs[0].sceneId, 'identity');
    }
    assert.doesNotMatch(JSON.stringify(logs), /PRIVATE_KEY|PRIVATE_RESPONSE|PRIVATE_REFERENCE/);
  });

test('untrusted schema paths and unknown exception fields cannot inject diagnostic content', () => {
  const error = schemaFailure({
    issues: [{ path: ['scenes', 0, 'analysis', 1, 'PRIVATE_SECRET'], code: 'PRIVATE_SECRET' }],
  });
  const record = aiDiagnostic(error);
  assert.equal(record.sceneIndex, 0);
  assert.equal(record.paragraphIndex, 1);
  assert.equal(record.field, 'analysis');
  assert.equal(record.issueType, undefined);
  assert.doesNotMatch(JSON.stringify(record), /PRIVATE_SECRET/);
  const untrusted = new AiValidationError('PRIVATE_SECRET', {
    sceneId: 'PRIVATE_SECRET',
    field: 'PRIVATE_SECRET',
    sceneIndex: Infinity,
  });
  assert.doesNotMatch(JSON.stringify(aiDiagnostic(untrusted)), /PRIVATE_SECRET|Infinity/);
});

test('a valid structured response still passes and emits no validation failure', async () => {
  const logs: unknown[] = [];
  const provider = createProvider(serverSchema.parse(config), undefined, {
    log: (entry) => logs.push(entry),
    request: async () => Response.json(envelope(valid())),
  });
  assert.deepEqual(await provider(input, new AbortController().signal), valid());
  assert.deepEqual(logs, []);
});
