import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  loadConfig,
  securitySchema,
  serverSchema,
  validateRelationships,
  resolveReasoningEffort,
} from '../packages/config/server';
import { publicSchema } from '../packages/config/public';
import publicRaw from '../config/public.json';
import serverRaw from '../config/server.json';
import securityRaw from '../config/security.json';

test('older public configurations gain reading pauses without migration and invalid limits are rejected', () => {
  const { readingMaxChars, readingMaxParagraphs, readingMaxFindings, ...legacy } = publicRaw;
  const defaults = publicSchema.parse(legacy);
  assert.equal(defaults.readingMaxChars, 240);
  assert.equal(defaults.readingMaxParagraphs, 3);
  assert.equal(defaults.readingMaxFindings, 2);
  for (const invalid of [
    { readingMaxChars: 0 },
    { readingMaxChars: 801 },
    { readingMaxParagraphs: 0 },
    { readingMaxParagraphs: 2.5 },
    { readingMaxFindings: 5 },
  ])
    assert.equal(publicSchema.safeParse({ ...legacy, ...invalid }).success, false);
});

test('environment overrides are validated after merging and never reflected to public config', () => {
  const root = mkdtempSync(join(tmpdir(), 'airisu-config-'));
  mkdirSync(join(root, 'config'));
  writeFileSync(join(root, 'config/server.json'), JSON.stringify(serverRaw));
  writeFileSync(join(root, 'config/security.json'), JSON.stringify(securityRaw));
  try {
    assert.throws(() => loadConfig(root, { AIRISU_ORIGIN: 'https://example.com/path' }));
    assert.throws(() => loadConfig(root, { AIRISU_ORIGIN: 'https://user:pass@example.com' }));
    assert.throws(() => loadConfig(root, { AIRISU_MODEL: 'x'.repeat(161) }));
    const config = loadConfig(root, { AIRISU_ORIGIN: 'https://example.com' });
    assert.deepEqual(config.security.allowedOrigins, ['https://example.com']);
    assert.ok(!JSON.stringify(publicSchema.parse(publicRaw)).includes('endpoint'));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
test('proxy trust rejects catch-all and malformed addresses', () => {
  for (const value of ['0.0.0.0/0', '::/0', 'true', '*', '192.168.1.1/99', '127.0.0.1/8/1']) {
    assert.throws(() => securitySchema.parse({ ...securityRaw, trustedProxies: [value] }));
  }
  assert.deepEqual(
    securitySchema.parse({ ...securityRaw, trustedProxies: ['127.0.0.1', '::1', '192.0.2.0/24'] })
      .trustedProxies,
    ['127.0.0.1', '::1', '192.0.2.0/24'],
  );
});
test('an env key does not silently enable AI and an explicit switch reports the missing config names without values',()=>{
 const root=mkdtempSync(join(tmpdir(),'peach-ai-config-'));mkdirSync(join(root,'config'));
 writeFileSync(join(root,'config/server.json'),JSON.stringify(serverRaw));writeFileSync(join(root,'config/security.json'),JSON.stringify(securityRaw));
 try {
  assert.equal(loadConfig(root,{OPENAI_API_KEY:'DO_NOT_PRINT'}).server.aiEnabled,false);
  assert.throws(()=>loadConfig(root,{AIRISU_AI_ENABLED:'true',OPENAI_API_KEY:'DO_NOT_PRINT',AIRISU_MODEL:'fixture'}),error=>{
   assert.ok(error instanceof Error);assert.match(error.message,/AIRISU_HMAC_SECRET/);assert.match(error.message,/dailyBudgetUsd/);assert.match(error.message,/inputPricePerMillion/);assert.doesNotMatch(error.message,/DO_NOT_PRINT/);return true;
  });
  assert.throws(()=>loadConfig(root,{AIRISU_AI_ENABLED:'yes'}),/must be true or false/);
 } finally {rmSync(root,{recursive:true,force:true})}
});
test('child lifetimes and budgets cannot exceed their parent bounds', () => {
  const server = serverSchema.parse(serverRaw),
    security = securitySchema.parse(securityRaw);
  assert.throws(() => validateRelationships({ ...server, sessionMaxAgeSeconds: 120 }, security));
  assert.throws(() => validateRelationships(server, { ...security, quotaWindowSeconds: 60 }));
  assert.throws(() => validateRelationships({ ...server, maxSessionUsd: 0.001 }, security));
  assert.throws(() =>
    validateRelationships({ ...server, aiEnabled: true, dailyBudgetUsd: 0.001 }, security),
  );
});
test('provider disclosure cannot silently route through an undeclared relay', () => {
  const server = serverSchema.parse(serverRaw),
    security = securitySchema.parse(securityRaw);
  assert.throws(() =>
    validateRelationships(
      {
        ...server,
        aiEnabled: true,
        dailyBudgetUsd: 1,
        endpoint: 'https://relay.example/v1/responses',
      },
      security,
    ),
  );
  assert.throws(() => serverSchema.parse({ ...server, provider: 'undeclared-provider' }));
});
test('legacy AI configurations default to auto reasoning without changing their output or cost budgets', () => {
  const { reasoningEffort: _reasoning, ...legacy } = serverRaw;
  const config = serverSchema.parse({ ...legacy, model: 'gpt-6-luna', maxOutputTokens: 3000 });
  assert.equal(config.reasoningEffort, 'auto');
  assert.equal(resolveReasoningEffort(config), 'none');
  assert.equal(config.maxOutputTokens, 3000);
  assert.equal(config.maxStageUsd, legacy.maxStageUsd);
  assert.equal(config.maxSessionUsd, legacy.maxSessionUsd);
  assert.equal(config.dailyBudgetUsd, legacy.dailyBudgetUsd);
});
test('reasoning auto only selects a supported effort for the exact verified model, while explicit efforts are retained', () => {
  for (const model of ['other-model', 'gpt-6-luna-preview', 'gpt-6-luna-2026-11-01', '']) {
    assert.equal(
      resolveReasoningEffort(serverSchema.parse({ ...serverRaw, model })),
      undefined,
      model,
    );
  }
  for (const reasoningEffort of ['none', 'low', 'medium', 'high', 'xhigh', 'max'] as const) {
    assert.equal(
      resolveReasoningEffort(
        serverSchema.parse({ ...serverRaw, model: 'operator-model', reasoningEffort }),
      ),
      reasoningEffort,
    );
  }
  for (const reasoningEffort of ['minimal', 'disabled', '', null, 0]) {
    assert.throws(() => serverSchema.parse({ ...serverRaw, reasoningEffort }));
  }
});
