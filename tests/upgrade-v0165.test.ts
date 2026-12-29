import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { upgradeFile, upgradedConfig } from '../scripts/upgrade-v0.16.5.mjs';

test('upgrade changes only legacy defaults and preserves custom limits and budgets', async () => {
  const custom = {
    maxCalls: 2,
    maxOutputTokens: 1500,
    maxSessionUsd: 0.09,
    model: 'keep',
    aiEnabled: true,
  };
  assert.deepEqual(upgradedConfig(custom), custom);
  const dir = await mkdtemp(join(tmpdir(), 'peach-upgrade-'));
  const path = join(dir, 'server.json');
  const old = JSON.stringify({ ...custom, maxCalls: 5, maxOutputTokens: 2200 }, null, 4);
  try {
    await writeFile(path, old);
    const result = await upgradeFile(path);
    assert.equal(result.changed, true);
    assert.ok(result.backup);
    assert.equal(await readFile(result.backup, 'utf8'), old);
    assert.deepEqual(JSON.parse(await readFile(path, 'utf8')), {
      ...custom,
      maxCalls: 8,
      maxOutputTokens: 4096,
    });
    assert.equal((await upgradeFile(path)).changed, false);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
