import test from 'node:test';
import assert from 'node:assert/strict';
import { get } from 'svelte/store';
import { awaitAiJob, aiJobError, findSubmittedAiJob, readAiState } from '../apps/web/src/ai-jobs';
import { ApiError } from '../apps/web/src/api';
import { SessionController } from '../apps/web/src/session';
import { AI_FACTS_VERSION, newId, type Narration, type Session } from '../packages/contracts';
import { publicConfig } from '../packages/config/public';
import { content } from '../packages/story/content';
import { compose } from '../packages/story/composer';
import { RULE_VERSION } from '../packages/rules';

const narration: Narration = {
  scenes: [
    {
      sceneId: 'summary',
      intro: '咱再看看这些线索。',
      outro: '你觉得咱猜得像不像？',
      factRefs: ['viewport'],
      findingRefs: [],
      analysis: [
        {
          text: '这扇视口只有390像素宽，界面可用的横向空间比较紧。',
          factRefs: ['viewport'],
          findingRefs: [],
        },
      ],
    },
  ],
};
const flush = () => new Promise<void>((resolve) => setImmediate(resolve));

test('a lost submission response retrieves the accepted job by operation ID and displays its AI body', async () => {
  const originalFetch = globalThis.fetch;
  const originalDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    value: Object.assign(new EventTarget(), { hidden: false }),
  });
  const engine = new SessionController();
  const now = Date.now();
  const session: Session = {
    id: newId(),
    epoch: 1,
    createdAt: now,
    expiresAt: now + 86400000,
    stage: 'network_gate',
    localIndex: 4,
    mode: 'ai',
    history: [],
    findings: [],
    observations: {
      viewport: {
        id: newId(),
        probeId: 'viewport',
        scope: 'client_local',
        status: 'ok',
        value: { width: 390, height: 844 },
        source: 'fixture',
        observedAt: new Date(now).toISOString(),
        snapshotId: newId(),
        durationMs: 0,
        semantics: 'measured',
        sensitivity: 'ordinary',
      },
    },
    checkpointEnabled: false,
    networkConsent: false,
    aiEverSent: false,
    aiDisclosureVersion: AI_FACTS_VERSION,
    aiSessionId: newId(),
    policyVersion: '2026-11-04',
    cleanup: [],
    closed: false,
    seed: 1,
    viewport: { following: true },
  };
  engine.store.update((state) => ({ ...state, initialized: true, fast: true, session }));
  const requests: string[] = [];
  let operationId = '';
  globalThis.fetch = async (path, options) => {
    requests.push(`${options?.method} ${path}`);
    if (options?.method === 'POST') {
      operationId = JSON.parse(String(options.body)).operationId;
      throw new TypeError('proxy lost the POST response after the job was accepted');
    }
    assert.equal(path, `/api/ai/stages/${operationId}`);
    return Response.json({
      id: operationId,
      stage: 'summary',
      status: 'accepted',
      result: narration,
    });
  };
  try {
    await engine.finish();
    const view = get(engine.store);
    assert.equal(view.session?.aiStages?.summary?.status, 'accepted');
    assert.equal(view.session?.aiJob, undefined);
    assert.equal(view.session?.history.at(-1)?.narrationSource, 'ai');
    assert.ok(view.session?.history.at(-1)?.lines.includes(narration.scenes[0].analysis![0].text));
    assert.equal(view.error, '');
    await engine.finish();
    assert.deepEqual(requests, ['POST /api/ai/stages', `GET /api/ai/stages/${operationId}`]);
  } finally {
    engine.destroy();
    globalThis.fetch = originalFetch;
    if (originalDocument) Object.defineProperty(globalThis, 'document', originalDocument);
    else Reflect.deleteProperty(globalThis, 'document');
  }
});

test('a transient poll transport error is retried as a GET for the original job', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 100000 });
  const original = globalThis.fetch;
  const requests: string[] = [];
  globalThis.fetch = async (path, options) => {
    requests.push(`${options?.method} ${path}`);
    if (requests.length === 1) throw new TypeError('temporary mobile network interruption');
    return Response.json({ id: 'job-one', status: 'accepted', result: narration });
  };
  try {
    const result = awaitAiJob(
      { id: 'job-one', status: 'running', remainingMs: 8000 },
      new AbortController().signal,
      () => true,
    );
    t.mock.timers.tick(2200);
    await flush();
    t.mock.timers.tick(2200);
    await flush();
    assert.deepEqual(await result, narration);
    assert.deepEqual(requests, ['GET /api/ai/stages/job-one', 'GET /api/ai/stages/job-one']);
  } finally {
    globalThis.fetch = original;
  }
});

test('the server generation budget is respected beyond the old 45 second browser limit', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 100000 });
  const original = globalThis.fetch;
  let reads = 0;
  globalThis.fetch = async () => {
    reads++;
    return Response.json(
      reads === 1
        ? { id: 'slow-job', status: 'running', remainingMs: 40000 }
        : { id: 'slow-job', status: 'accepted', result: narration },
    );
  };
  try {
    const result = awaitAiJob(
      { id: 'slow-job', status: 'running', remainingMs: 90000 },
      new AbortController().signal,
      () => true,
    );
    t.mock.timers.tick(60000);
    await flush();
    t.mock.timers.tick(2200);
    await flush();
    assert.deepEqual(await result, narration);
    assert.equal(reads, 2);
  } finally {
    globalThis.fetch = original;
  }
});

test('repeated read errors have a finite deadline and never resubmit a job', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 100000 });
  const original = globalThis.fetch;
  let reads = 0;
  globalThis.fetch = async (_path, options) => {
    assert.equal(options?.method, 'GET');
    reads++;
    return Response.json({ code: 'UNKNOWN' }, { status: 502 });
  };
  try {
    const result = awaitAiJob(
      { id: 'offline-job', status: 'running', remainingMs: 0 },
      new AbortController().signal,
      () => true,
    );
    const rejection = assert.rejects(
      result,
      (error: unknown) => error instanceof ApiError && error.code === 'AI_STATUS',
    );
    t.mock.timers.tick(publicConfig.requestTimeoutMs + 1);
    await flush();
    await rejection;
    assert.equal(reads, 1);
  } finally {
    globalThis.fetch = original;
  }
});

test('cancelling a read retry stops its timer and makes no second request', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const original = globalThis.fetch;
  const controller = new AbortController();
  let reads = 0;
  globalThis.fetch = async () => {
    reads++;
    throw new TypeError('offline');
  };
  try {
    const task = readAiState('/api/ai/session', controller.signal);
    const rejection = assert.rejects(task, { name: 'AbortError' });
    await flush();
    controller.abort();
    t.mock.timers.tick(10000);
    await flush();
    await rejection;
    assert.equal(reads, 1);
  } finally {
    globalThis.fetch = original;
  }
});

test('session recovery retries a transient read while preserving the same resource', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 100000 });
  const original = globalThis.fetch;
  let reads = 0;
  globalThis.fetch = async (path, options) => {
    assert.equal(path, '/api/ai/session');
    assert.equal(options?.method, 'GET');
    return ++reads === 1
      ? Response.json({}, { status: 503 })
      : Response.json({ id: 'same-session' });
  };
  try {
    const result = readAiState('/api/ai/session', new AbortController().signal);
    await flush();
    t.mock.timers.tick(700);
    await flush();
    assert.deepEqual(await result, { id: 'same-session' });
    assert.equal(reads, 2);
  } finally {
    globalThis.fetch = original;
  }
});

test('a lost submission can become visible after its first read returned 404', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 100000 });
  const original = globalThis.fetch;
  let reads = 0;
  globalThis.fetch = async (path, options) => {
    assert.equal(path, '/api/ai/stages/pending-operation');
    assert.equal(options?.method, 'GET');
    return ++reads === 1
      ? Response.json({ code: 'SESSION' }, { status: 404 })
      : Response.json({ id: 'pending-operation', status: 'accepted', result: narration });
  };
  try {
    const lookup = findSubmittedAiJob('pending-operation', new AbortController().signal);
    await flush();
    t.mock.timers.tick(700);
    await flush();
    assert.deepEqual(await lookup, {
      id: 'pending-operation',
      status: 'accepted',
      result: narration,
    });
    assert.equal(reads, 2);
  } finally {
    globalThis.fetch = original;
  }
});

test('404 is still terminal for established job polling and ordinary session reads', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 100000 });
  const original = globalThis.fetch;
  let reads = 0;
  globalThis.fetch = async (_path, options) => {
    assert.equal(options?.method, 'GET');
    reads++;
    return Response.json({ code: 'SESSION' }, { status: 404 });
  };
  try {
    await assert.rejects(
      readAiState('/api/ai/session', new AbortController().signal),
      (error: unknown) => error instanceof ApiError && error.code === 'SESSION',
    );
    const poll = awaitAiJob(
      { id: 'gone', status: 'running', remainingMs: 90000 },
      new AbortController().signal,
      () => true,
    );
    const rejection = assert.rejects(
      poll,
      (error: unknown) => error instanceof ApiError && error.code === 'SESSION',
    );
    t.mock.timers.tick(2200);
    await flush();
    await rejection;
    t.mock.timers.tick(30000);
    await flush();
    assert.equal(reads, 2);
  } finally {
    globalThis.fetch = original;
  }
});

test('a submission that never becomes visible has bounded read-only reconciliation', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 100000 });
  const original = globalThis.fetch;
  let reads = 0;
  globalThis.fetch = async (_path, options) => {
    assert.equal(options?.method, 'GET');
    reads++;
    return Response.json({ code: 'SESSION' }, { status: 404 });
  };
  try {
    const lookup = findSubmittedAiJob('never-created', new AbortController().signal);
    const rejection = assert.rejects(
      lookup,
      (error: unknown) => error instanceof ApiError && error.code === 'SESSION',
    );
    await flush();
    for (const interval of [700, 1400, 2100, 2800, 3500]) {
      t.mock.timers.tick(interval);
      await flush();
    }
    await rejection;
    assert.equal(reads, 6);
    assert.ok(Date.now() - 100000 < publicConfig.requestTimeoutMs);
  } finally {
    globalThis.fetch = original;
  }
});

test('terminal backend diagnoses remain distinct from transport uncertainty and have readable messages', () => {
  for (const code of [
    'AI_AUTH',
    'AI_ACCESS',
    'AI_MODEL',
    'AI_REQUEST',
    'AI_RATE_LIMIT',
    'AI_UPSTREAM',
    'AI_REFUSED',
    'AI_OUTPUT_LIMIT',
    'AI_INVALID',
  ]) {
    assert.equal(aiJobError({ status: 'failed', errorCode: code }).code, code);
    assert.equal(typeof content.errors[code as keyof typeof content.errors], 'string');
  }
  for (const code of ['AI_CONNECTION', 'AI_TIMEOUT', 'AI_STORAGE'])
    assert.equal(aiJobError({ status: 'uncertain', errorCode: code }).code, code);
  assert.equal(aiJobError({ status: 'failed', errorCode: '<untrusted>' }).code, 'AI_INVALID');
  assert.equal(aiJobError({ status: 'uncertain', errorCode: '<untrusted>' }).code, 'UNCERTAIN');
});

test('malformed accepted narration is a validation failure, not a connection failure', async () => {
  await assert.rejects(
    awaitAiJob(
      { id: 'bad-result', status: 'accepted', result: { nonsense: true } },
      new AbortController().signal,
      () => true,
    ),
    (error: unknown) => error instanceof ApiError && error.code === 'AI_INVALID',
  );
});

for (const omitted of [false, true])
  test(`late accepted narration repairs a restored fallback only when its evidence remains readable (omitted=${omitted})`, async () => {
    const original = globalThis.fetch;
    const engine = new SessionController();
    const now = Date.now();
    const observations: Session['observations'] = {
      viewport: {
        id: newId(),
        probeId: 'viewport',
        scope: 'client_local',
        status: 'ok',
        ...(omitted
          ? { reasonCode: 'omitted_on_restore' }
          : { value: { width: 390, height: 844 } }),
        source: 'fixture',
        observedAt: new Date(now).toISOString(),
        snapshotId: newId(),
        durationMs: 0,
        semantics: 'measured',
        sensitivity: 'ordinary',
      },
    };
    const block = compose('display', observations, [], undefined, { mode: 'ai' });
    const jobId = newId();
    const session: Session = {
      id: newId(),
      epoch: 1,
      createdAt: now,
      expiresAt: now + 86400000,
      stage: 'local',
      localIndex: 1,
      mode: 'ai',
      history: [block],
      observations,
      findings: [],
      checkpointEnabled: false,
      networkConsent: false,
      aiEverSent: true,
      aiDisclosureVersion: AI_FACTS_VERSION,
      aiSessionId: newId(),
      aiJob: { id: jobId, stage: 'local' },
      aiStages: { local: { operationId: jobId, jobId, status: 'uncertain' } },
      policyVersion: '2026-11-04',
      cleanup: [],
      closed: false,
      seed: 1,
      viewport: { following: true },
      contentVersion: content.boot.version,
      ruleVersion: RULE_VERSION,
    };
    const candidate = { status: 'candidate' as const, session, savedAt: now };
    engine.store.update((state) => ({ ...state, initialized: true, fast: true, candidate }));
    engine.repo.load = async () => candidate;
    engine.repo.claim = async () => true;
    const requests: string[] = [];
    globalThis.fetch = async (path, options) => {
      requests.push(`${options?.method} ${path}`);
      return Response.json({
        id: session.aiSessionId,
        policyVersion: session.policyVersion,
        expiresAt: session.expiresAt,
        jobs: [
          {
            id: jobId,
            stage: 'local',
            status: 'accepted',
            result: { scenes: [{ ...narration.scenes[0], sceneId: 'display' }] },
          },
        ],
      });
    };
    try {
      await engine.restore();
      const restored = get(engine.store).session!.history[0];
      assert.equal(restored.id, block.id, 'existing reading anchor is stable');
      assert.equal(restored.narrationSource, omitted ? 'template' : 'ai');
      assert.equal(restored.lines.includes(narration.scenes[0].analysis![0].text), !omitted);
      assert.deepEqual(requests, ['GET /api/ai/session']);
    } finally {
      engine.destroy();
      globalThis.fetch = original;
    }
  });
