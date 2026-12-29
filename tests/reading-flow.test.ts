import { sessionLifetime } from './session-lifetime';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, writeFile, rm } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { compile } from 'svelte/compiler';
import { render } from 'svelte/server';
import { get } from 'svelte/store';
import { newId, type Session } from '../packages/contracts';
import { SessionController } from '../apps/web/src/session';
import { compose } from '../packages/story/composer';
import { content } from '../packages/story/content';

test('actual result markup keeps interpretation hidden at the read gate and folds technical cards after the dialogue', async () => {
  const filename = resolve('apps/web/src/components/Result.svelte');
  const suffix = newId();
  const detailTemp = resolve(dirname(filename), `.reading-detail-${suffix}.mjs`);
  const profileTemp = resolve(dirname(filename), `.reading-profile-${suffix}.mjs`);
  const resultTemp = resolve(dirname(filename), `.reading-result-${suffix}.mjs`);
  const networkTemp = resolve(dirname(filename), `.reading-network-${suffix}.mjs`);
  const block = compose('privacy', {}, []);
  const keys = Object.keys(content.findings).slice(0, 3);
  block.findings = keys.map((claimKey, i) => ({
    id: `f${i}`,
    claimKey,
    evidenceIds: ['probe'],
    ruleVersion: 'test',
    assessment: 'inconclusive',
    strength: 'weak',
  }));
  try {
    await writeFile(
      detailTemp,
      compile(await readFile(resolve(dirname(filename), 'Detail.svelte'), 'utf8'), {
        filename: resolve(dirname(filename), 'Detail.svelte'),
        generate: 'server',
      }).js.code,
    );
    await writeFile(
      profileTemp,
      compile(await readFile(resolve(dirname(filename), 'ProfilingDemo.svelte'), 'utf8'), {
        filename: resolve(dirname(filename), 'ProfilingDemo.svelte'),
        generate: 'server',
      }).js.code,
    );
    await writeFile(
      networkTemp,
      compile(await readFile(resolve(dirname(filename), 'NetworkEvidence.svelte'), 'utf8'), {
        filename: resolve(dirname(filename), 'NetworkEvidence.svelte'),
        generate: 'server',
      }).js.code,
    );
    await writeFile(
      resultTemp,
      compile(await readFile(filename, 'utf8'), { filename, generate: 'server' })
        .js.code.replace(
          /(['"])\.\/Detail\.svelte\1/,
          JSON.stringify(pathToFileURL(detailTemp).href),
        )
        .replace(
          /(['"])\.\/ProfilingDemo\.svelte\1/,
          JSON.stringify(pathToFileURL(profileTemp).href),
        )
        .replace(
          /(['"])\.\/NetworkEvidence\.svelte\1/,
          JSON.stringify(pathToFileURL(networkTemp).href),
        ),
    );
    const Result = (await import(pathToFileURL(resultTemp).href)).default;
    const draw = (
      phase: string,
      findings: number,
      textChars = block.lines.join('\n\n').length,
      canFeedback = false,
    ) =>
      render(Result, {
        props: {
          block,
          canFeedback,
          presentation: {
            blockId: block.id,
            phase,
            commandChars: 100,
            rows: 7,
            textChars,
            findings,
          },
          selected: false,
          wide: false,
          ondetail() {},
          onclose() {},
        },
      }).body;
    for (const phase of ['typing', 'results', 'reading', 'dialogue', 'more'])
      assert.doesNotMatch(
        draw(phase, 0),
        /data-reading-action="explain"/,
        `follow-up must wait until the whole stage is finished: ${phase}`,
      );
    assert.equal((draw('ready', 0).match(/data-reading-action="explain"/g) ?? []).length, 1);
    const typingMarkup = draw('dialogue', 0, 8);
    assert.match(
      typingMarkup,
      /<p[^>]*data-reading=[^>]*>(?:(?!<\/p>)[\s\S])*<span[^>]*class="cursor[^>]*>▎<\/span>(?:<!--[^]*?-->|\s)*<\/p>/,
      'the cursor stays inside its paragraph rather than creating another line below it',
    );
    assert.doesNotMatch(draw('ready', 0), /class="cursor/);
    assert.equal(draw('reading', 0).includes('observer-voice'), false);
    assert.equal(draw('reading', 0).includes('profiling-demo'), false);
    assert.equal((draw('dialogue', 0).match(/class="finding(?: |")/g) ?? []).length, 0);
    assert.equal((draw('dialogue', 1).match(/class="finding(?: |")/g) ?? []).length, 0);
    assert.equal((draw('ready', 3).match(/class="finding(?: |")/g) ?? []).length, 3);
    assert.equal(draw('ready', 3).includes('profiling-demo'), false);
    assert.match(draw('ready', 3), /class="dialogue-text(?: [^"]*)?" aria-hidden="false"/);
    const paused = draw('more', 0, block.lines[0].length);
    assert.match(paused, /class="dialogue-text(?: [^"]*)?" aria-hidden="false"/);
    assert.ok(paused.includes(`${block.id}-paragraph-0`));
    assert.ok(!paused.includes(`${block.id}-paragraph-1`));
    assert.ok(paused.includes(content.nav.analysisPageReady));
    assert.equal((draw('more', 2).match(/class="finding(?: |")/g) ?? []).length, 0);
    assert.ok(!draw('more', 2).includes(`${block.id}-finding-1`));
    assert.match(draw('ready', 3), /<details class="summary-findings[^"]*">/);
    assert.doesNotMatch(draw('ready', 3), /<details[^>]+open/);
    assert.ok(draw('ready', 3).includes(content.nav.analysisReady));
    assert.match(draw('ready', 3), /tabindex="-1" aria-labelledby="chapter-/);
    block.guessTopics = ['device'];
    assert.ok(draw('ready', 3, 999, true).includes('猜错了'));
    assert.ok(!draw('ready', 3, 999, true).includes('设备模拟'));
    assert.ok(!draw('more', 0, 1, true).includes('猜错了'));
    assert.ok(!draw('ready', 3).includes('猜错了'));
    const originalLines = block.lines;
    block.lines = ['第一段。'.repeat(35), '第二段。'.repeat(35), '第三段。'.repeat(35)];
    const firstReply = draw('more', 0, block.lines[0].length);
    const nextReply = draw('more', 0, block.lines.slice(0, 2).join('\n\n').length);
    assert.equal((firstReply.match(/data-reply-start=/g) ?? []).length, 1);
    assert.equal((nextReply.match(/data-reply-start=/g) ?? []).length, 2);
    assert.ok(nextReply.includes(`${block.id}-reply-1`));
    const firstMessage = (html: string) =>
      html.match(
        /<div[^>]*class="observer-voice[^>]*>[\s\S]*?(?=<div[^>]*class="observer-voice|<p class="sr-only")/,
      )?.[0];
    assert.equal(
      firstMessage(firstReply)
        ?.replace(/<!--[^]*?-->/g, '')
        .trim(),
      firstMessage(nextReply)
        ?.replace(/<!--[^]*?-->/g, '')
        .trim(),
      'continuing must not append text to the previous reply',
    );
    assert.equal((draw('ready', 0).match(/data-reply-start=/g) ?? []).length, 3);
    block.restored = true;
    assert.equal((draw('ready', 0).match(/data-reply-start=/g) ?? []).length, 3);
    block.lines = originalLines;
    block.scene = 'summary';
    assert.equal(draw('more', 0).includes('profiling-demo'), false);
    assert.equal((draw('dialogue', 1).match(/class="finding(?: |")/g) ?? []).length, 0);
    const summary = draw('ready', 0);
    assert.match(summary, /<details class="summary-findings[^"]*">/);
    assert.equal((summary.match(/class="finding(?: |")/g) ?? []).length, 3);
    assert.ok(summary.includes('profiling-demo'));
    block.narrationFallback = 'invalid';
    assert.ok(draw('ready', 3).includes(content.nav.narrationAiFallback));
    assert.ok(draw('ready', 3).includes(content.nav.narrationFallbackReasons.invalid));
    block.narrationSource = 'ai';
    assert.ok(draw('ready', 3).includes(content.nav.narrationAi));
    assert.ok(!draw('ready', 3).includes(content.nav.narrationAiFallback));
  } finally {
    await Promise.all([
      rm(detailTemp, { force: true }),
      rm(resultTemp, { force: true }),
      rm(profileTemp, { force: true }),
      rm(networkTemp, { force: true }),
    ]);
  }
});

test('permission result must be interpreted and acknowledged before another permission can be prepared', async () => {
  const engine = new SessionController();
  const session: Session = {
    id: newId(),
    epoch: 1,
    ...sessionLifetime(),
    stage: 'permissions',
    localIndex: 4,
    mode: 'standard',
    history: [],
    observations: {},
    findings: [],
    checkpointEnabled: false,
    networkConsent: false,
    aiEverSent: false,
    cleanup: [],
    closed: false,
    seed: 1,
    viewport: { following: true },
  };
  engine.store.update((state) => ({ ...state, initialized: true, session, fast: true }));
  const originalNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const originalSecure = Object.getOwnPropertyDescriptor(globalThis, 'isSecureContext');
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: {
      mediaDevices: {
        getUserMedia: async () => {
          throw new DOMException('denied', 'NotAllowedError');
        },
      },
    },
  });
  Object.defineProperty(globalThis, 'isSecureContext', { configurable: true, value: true });
  try {
    await engine.preparePermission('camera');
    await engine.permission('camera');
    const block = get(engine.store).session!.history.at(-1)!;
    assert.equal(block.scene, 'camera');
    assert.equal(get(engine.store).session!.observations.camera.status, 'not_allowed');
    assert.equal(get(engine.store).permissionResultPending, true);
    assert.equal(get(engine.presenter.store).phase, 'reading');
    await engine.preparePermission('microphone');
    assert.equal(get(engine.store).session!.permissionPending, undefined);
    await engine.next(block.id);
    assert.equal(get(engine.store).permissionResultPending, true);
    engine.presenter.continue(true);
    await engine.next(block.id);
    assert.equal(get(engine.store).permissionResultPending, false);
    await engine.preparePermission('microphone');
    assert.equal(get(engine.store).session!.permissionPending, 'microphone');
  } finally {
    engine.destroy();
    if (originalNavigator) Object.defineProperty(globalThis, 'navigator', originalNavigator);
    else Reflect.deleteProperty(globalThis, 'navigator');
    if (originalSecure) Object.defineProperty(globalThis, 'isSecureContext', originalSecure);
    else Reflect.deleteProperty(globalThis, 'isSecureContext');
  }
});
