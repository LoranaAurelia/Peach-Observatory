import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Worker } from 'node:worker_threads';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { once } from 'node:events';
import { createChallenge, verifySolution } from 'altcha-lib';
import { deriveKey } from 'altcha-lib/algorithms/pbkdf2';

test('actual verification worker script solves official proof using WebCrypto in an isolated worker', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'airisu-proof-worker-'));
  const bootstrap = join(dir, 'worker.mjs');
  writeFileSync(bootstrap, `import { parentPort, workerData } from 'node:worker_threads';
globalThis.self = { postMessage: value => parentPort.postMessage(value) };
await import(workerData.source);
parentPort.on('message', data => self.onmessage({ data }));
parentPort.postMessage({ ready: true });
`);
  const worker = new Worker(bootstrap, { workerData: {
    source: pathToFileURL(resolve('apps/web/src/verification.worker.ts')).href,
  }, execArgv: ['--import', import.meta.resolve('tsx')] });
  const secret = 'isolated-proof-fixture-secret';
  const keySecret = 'isolated-proof-key-fixture';
  try {
    const ready = await once(worker, 'message', {signal:AbortSignal.timeout(5000)});
    assert.deepEqual(ready[0], {ready:true});
    const challenge = await createChallenge({algorithm:'PBKDF2/SHA-256',cost:1000,counter:12,deriveKey,
      hmacSignatureSecret:secret,hmacKeySignatureSecret:keySecret,expiresAt:new Date(Date.now()+60000),
    });
    const message = once(worker, 'message', {signal:AbortSignal.timeout(5000)});
    worker.postMessage(challenge);
    const [reply] = await message;
    assert.equal(reply.error,undefined);
    assert.ok(reply.solution);
    const verified = await verifySolution({challenge,solution:reply.solution,deriveKey,
      hmacSignatureSecret:secret,hmacKeySignatureSecret:keySecret});
    assert.equal(verified.verified,true);
  } finally {
    await worker.terminate();
    rmSync(dir,{recursive:true,force:true});
  }
});
