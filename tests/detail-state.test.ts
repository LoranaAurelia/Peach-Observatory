import { test } from 'node:test';
import assert from 'node:assert/strict';
import { get } from 'svelte/store';
import { readFile, writeFile, rm } from 'node:fs/promises';
import { resolve, dirname } from 'node:path';
import { pathToFileURL } from 'node:url';
import { compile } from 'svelte/compiler';
import { render } from 'svelte/server';
import { DetailState } from '../apps/web/src/components/detail-state';
import { inspectTerminalInteraction } from '../apps/web/src/viewport/interaction';
import { compose } from '../packages/story/composer';
import { newId } from '../packages/contracts';
import { content } from '../packages/story/content';

test('the same chapter retains RAW, reveal and manual copy feedback across Detail component remounts', async () => {
  const interaction = new DetailState(async () => false);
  const block = compose('identity', {}, []);
  interaction.select(block.id);
  interaction.setTab('raw');
  interaction.toggleReveal();
  await interaction.copy([]);
  const before = get(interaction.store);
  const filename = resolve('apps/web/src/components/Detail.svelte');
  const temp = resolve(dirname(filename), `.detail-state-${newId()}.mjs`);
  try {
    const compiled = compile(await readFile(filename, 'utf8'), { filename, generate: 'server' });
    await writeFile(temp, compiled.js.code);
    const Detail = (await import(pathToFileURL(temp).href)).default;
    for (let layout = 0; layout < 2; layout++) {
      interaction.select(block.id);
      const html = render(Detail, { props: { block, interaction, onclose: () => {} } }).body;
      assert.ok(html.includes('raw-json'));
      assert.ok(html.includes(content.nav.rawView));
      assert.ok(html.includes(content.controls.manualCopyHint));
      assert.ok(html.includes(content.controls.copyFailed));
      assert.deepEqual(get(interaction.store), before, 'destroying a layout instance cannot reset its shared chapter state');
    }
  } finally {
    interaction.close();
    await rm(temp, { force: true });
  }
});

test('switching chapters or closing cancels old copy feedback and clears sensitive reveal', async () => {
  let finish!: (success: boolean) => void;
  let signal!: AbortSignal;
  const interaction = new DetailState((_text, current) => {
    signal = current;
    return new Promise(resolve => { finish = resolve; });
  });
  try {
    interaction.select('old');
    interaction.setTab('raw');
    interaction.toggleReveal();
    const copying = interaction.copy([]);
    interaction.select('new');
    assert.equal(signal.aborted, true);
    finish(true);
    await copying;
    assert.deepEqual(get(interaction.store), { tab: 'explain', reveal: false, copyStatus: 'idle', manualCopy: false });

    interaction.setTab('raw');
    interaction.toggleReveal();
    const closingCopy = interaction.copy([]);
    interaction.close();
    interaction.select('new');
    finish(false);
    await closingCopy;
    assert.deepEqual(get(interaction.store), { tab: 'explain', reveal: false, copyStatus: 'idle', manualCopy: false });
  } finally { interaction.close(); }
});

test('selecting the same chapter during a pending copy preserves its completion feedback', async () => {
  let finish!: (success: boolean) => void;
  let signal!: AbortSignal;
  const interaction = new DetailState((_text, current) => {
    signal = current;
    return new Promise(resolve => { finish = resolve; });
  });
  try {
    interaction.select('same');
    interaction.setTab('raw');
    const copying = interaction.copy([]);
    interaction.select('same');
    assert.equal(signal.aborted, false);
    assert.equal(get(interaction.store).copyStatus, 'pending');
    finish(true);
    await copying;
    assert.equal(get(interaction.store).copyStatus, 'copied');
    assert.equal(get(interaction.store).tab, 'raw');
  } finally { interaction.close(); }
});

test('non-interactive terminal output does not implicitly pause following', () => {
  let inspections = 0;
  inspectTerminalInteraction({ closest: () => null } as unknown as EventTarget, () => { inspections++; });
  inspectTerminalInteraction(null, () => { inspections++; });
  assert.equal(inspections, 0);
});
