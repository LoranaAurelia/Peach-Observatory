import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { createProvider } from '../apps/server/src/ai/provider';
import { serverSchema } from '../packages/config/server';
import type { AiInput, Narration } from '../packages/contracts';
import serverRaw from '../config/server.json';

const input = (): AiInput => ({
  stage: 'local',
  operationId: randomUUID(),
  expectedSessionId: randomUUID(),
  facts: [{ id: 'platform', value: 'Linux' }],
  findingIds: [],
  sceneIds: ['identity'],
  policyVersion: serverRaw.policyVersion,
});
const narration: Narration = {
  scenes: [
    {
      sceneId: 'identity',
      intro: '先把这张名片收好。',
      outro: '接着看看其他线索。',
      factRefs: ['platform'],
      findingRefs: [],
      analysis: [{ text: '浏览器报告的系统族是 Linux。', factRefs: ['platform'], findingRefs: [] }],
    },
  ],
};
const envelope = (value: unknown = narration) => ({
  status: 'completed',
  output: [{ type: 'message', content: [{ type: 'output_text', text: JSON.stringify(value) }] }],
});
type Handler = (request: IncomingMessage, response: ServerResponse, body: string) => void;

// This is a real loopback HTTP server. Only this direct adapter fixture accepts a
// loopback endpoint; production endpoint validation remains unchanged.
async function fixture(handler: Handler) {
  let requests = 0;
  const server = createServer(async (request, response) => {
    requests++;
    let body = '';
    for await (const chunk of request) body += chunk.toString();
    handler(request, response, body);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const provider = createProvider(
    serverSchema.parse({
      ...serverRaw,
      endpoint: `http://127.0.0.1:${address.port}/v1/responses`,
      model: 'http-fixture',
    }),
  );
  return {
    provider,
    count: () => requests,
    close: async () => {
      server.closeAllConnections();
      await new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      );
    },
  };
}

test('HTTP provider accepts completed structured output and sends only report content', async () => {
  let received: { method?: string; url?: string; contentType?: string; payload: any } | undefined;
  const x = await fixture((request, response, body) => {
    received = {
      method: request.method,
      url: request.url,
      contentType: request.headers['content-type'],
      payload: JSON.parse(body),
    };
    response.setHeader('content-type', 'application/json');
    response.end(JSON.stringify(envelope()));
  });
  const report = input();
  try {
    assert.deepEqual(await x.provider(report, new AbortController().signal), narration);
    assert.equal(x.count(), 1);
    assert.equal(received?.method, 'POST');
    assert.equal(received?.url, '/v1/responses');
    assert.equal(received?.contentType, 'application/json');
    assert.equal(received?.payload.store, false);
    assert.equal(received?.payload.text.format.strict, true);
    const sent = JSON.parse(received?.payload.input[0].content[0].text);
    assert.equal(sent.operationId, undefined);
    assert.equal(sent.expectedSessionId, undefined);
    assert.equal(sent.policyVersion, undefined);
    assert.deepEqual(sent.referenceScope.identity, { factRefs: ['platform'], findingRefs: [] });
  } finally {
    await x.close();
  }
});

const invalidBodies: [string, unknown][] = [
  ['incomplete status', { ...envelope(), status: 'incomplete' }],
  ['missing output collection', { status: 'completed' }],
  ['malformed outer JSON', '{'],
  [
    'malformed narration JSON',
    { status: 'completed', output: [{ content: [{ type: 'output_text', text: '{' }] }] },
  ],
  ['missing requested scene', envelope({ scenes: [] })],
  [
    'missing analysis in a new response',
    envelope({ scenes: [{ ...narration.scenes[0], analysis: undefined }] }),
  ],
  [
    'empty analysis despite available chapter facts',
    envelope({ scenes: [{ ...narration.scenes[0], analysis: [] }] }),
  ],
  ['extra narration key', envelope({ ...narration, command: 'not-allowed' })],
];
for (const [label, responseBody] of invalidBodies) {
  test(`HTTP provider rejects ${label} without retrying`, async () => {
    const x = await fixture((_, response) =>
      response.end(typeof responseBody === 'string' ? responseBody : JSON.stringify(responseBody)),
    );
    try {
      await assert.rejects(x.provider(input(), new AbortController().signal), {
        message: 'AI_INVALID',
      });
      assert.equal(x.count(), 1);
    } finally {
      await x.close();
    }
  });
}

test('HTTP provider permits an empty body only when this chapter has no usable references', async () => {
  const empty: Narration = {
    scenes: [
      {
        sceneId: 'identity',
        intro: '这一项先留空。',
        outro: '咱接着看其他记录。',
        factRefs: [],
        findingRefs: [],
        analysis: [],
      },
    ],
  };
  const x = await fixture((_, response) => response.end(JSON.stringify(envelope(empty))));
  try {
    for (const facts of [[], [{ id: 'memory', value: 8 }]] as AiInput['facts'][]) {
      assert.deepEqual(
        await x.provider({ ...input(), facts }, new AbortController().signal),
        empty,
      );
    }
    assert.equal(x.count(), 2);
  } finally {
    await x.close();
  }
});

test('HTTP provider cannot hide an available finding behind an empty analysis and empty citations', async () => {
  const response: Narration = {
    scenes: [
      {
        sceneId: 'display',
        intro: '咱看看这扇窗口。',
        outro: '这一段先看到这里。',
        factRefs: [],
        findingRefs: [],
        analysis: [],
      },
    ],
  };
  const x = await fixture((_, reply) => reply.end(JSON.stringify(envelope(response))));
  try {
    await assert.rejects(
      x.provider(
        { ...input(), facts: [], findingIds: ['likelyPhone'], sceneIds: ['display'] },
        new AbortController().signal,
      ),
      { message: 'AI_INVALID' },
    );
    assert.equal(x.count(), 1);
  } finally {
    await x.close();
  }
});

test('HTTP provider classifies upstream non-success and never retries it', async () => {
  const x = await fixture((_, response) => {
    response.statusCode = 429;
    response.end('fixture provider limit');
  });
  try {
    await assert.rejects(x.provider(input(), new AbortController().signal), {
      message: 'AI_RATE_LIMIT',
    });
    assert.equal(x.count(), 1);
  } finally {
    await x.close();
  }
});

test('HTTP provider rejects an oversized declared body before reading it', async () => {
  const x = await fixture((_, response) => {
    response.setHeader('content-length', '160001');
    response.flushHeaders();
    // Deliberately never finish: Content-Length alone must trigger the bound.
  });
  try {
    await assert.rejects(x.provider(input(), AbortSignal.timeout(3000)), { message: 'AI_INVALID' });
    assert.equal(x.count(), 1);
  } finally {
    await x.close();
  }
});

test('HTTP provider enforces the byte bound on chunked bodies without Content-Length', async () => {
  const x = await fixture((_, response) => {
    response.setHeader('transfer-encoding', 'chunked');
    response.write('x'.repeat(80000));
    response.end('x'.repeat(80001));
  });
  try {
    await assert.rejects(x.provider(input(), new AbortController().signal), {
      message: 'AI_INVALID',
    });
    assert.equal(x.count(), 1);
  } finally {
    await x.close();
  }
});

test('HTTP provider preserves a broken transport as uncertainty instead of valid output', async () => {
  const x = await fixture((_, response) => {
    response.setHeader('content-length', '1000');
    response.write('{"status":"completed",');
    setImmediate(() => response.destroy());
  });
  try {
    await assert.rejects(
      x.provider(input(), new AbortController().signal),
      (error: unknown) => error instanceof Error && error.message !== 'AI_INVALID',
    );
    assert.equal(x.count(), 1);
  } finally {
    await x.close();
  }
});

test('HTTP provider abort stops an in-flight body and does not start a second request', async () => {
  let started!: () => void;
  const requestStarted = new Promise<void>((resolve) => {
    started = resolve;
  });
  const x = await fixture((_, response) => {
    response.write('{');
    started();
  });
  const controller = new AbortController();
  try {
    const pending = x.provider(input(), controller.signal);
    const rejected = assert.rejects(
      pending,
      (error: unknown) => error instanceof Error && error.name === 'AbortError',
    );
    await requestStarted;
    controller.abort();
    await rejected;
    assert.equal(x.count(), 1);
  } finally {
    await x.close();
  }
});
