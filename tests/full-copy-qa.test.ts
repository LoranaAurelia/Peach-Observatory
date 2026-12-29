import readingReplies from '../content/locales/zh-CN/ui/reading-replies.json';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, writeFile, rm } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { compile } from 'svelte/compiler';
import { render } from 'svelte/server';
import { SessionController, type ViewState } from '../apps/web/src/session';
import { defaultBranding, BrandingSchema } from '../packages/config/branding';
import { shareReport } from '../packages/story/privacy';
import { publicConfig } from '../packages/config/public';
import { safeRuntime, getRuntime } from '../apps/web/src/api';
import { content } from '../packages/story/content';
import { compose } from '../packages/story/composer';
import { newId, type Session, type CleanupItem } from '../packages/contracts';

function closedSession(cleanup: CleanupItem[]): Session {
  const now = Date.now();
  return {
    id: newId(),
    epoch: 1,
    createdAt: now,
    expiresAt: now + 60_000,
    stage: 'review',
    localIndex: 4,
    mode: 'standard',
    history: [],
    observations: {},
    findings: [],
    checkpointEnabled: false,
    networkConsent: false,
    aiEverSent: false,
    cleanup,
    closed: true,
    seed: 1,
    viewport: { following: true },
  };
}

// Render the real App template with a supplied controller. Decorative and child
// components are empty here so this audit tests App's own status/consent copy.
async function withApp(check: (App: any) => Promise<void>) {
  const filename = resolve('apps/web/src/App.svelte');
  const suffix = newId();
  const temp = resolve('apps/web/src', `.copy-app-${suffix}.mjs`);
  const child = resolve('apps/web/src', `.copy-child-${suffix}.mjs`);
  const busy = resolve('apps/web/src/components', `.copy-busy-${suffix}.mjs`);
  try {
    const source = (await readFile(filename, 'utf8'))
      .replace(
        'const engine = new SessionController();',
        "let { engine, qaModal = null }: { engine: SessionController; qaModal?: 'help' | 'ai' | null } = $props();",
      )
      .replace(
        "let modal = $state<'help' | 'ai' | 'permission' | 'clear' | null>(null);",
        "let modal = $state<'help' | 'ai' | 'permission' | 'clear' | null>(qaModal);",
      );
    assert.notEqual(
      source,
      await readFile(filename, 'utf8'),
      'App controller injection must still target the real initialization',
    );
    const compiled = compile(source, { filename, generate: 'server' });
    await writeFile(
      child,
      'export default function Empty(renderer, props) { props.children?.(renderer); }\n',
    );
    const busyFilename = resolve('apps/web/src/components/Busy.svelte');
    await writeFile(
      busy,
      compile(await readFile(busyFilename, 'utf8'), { filename: busyFilename, generate: 'server' })
        .js.code,
    );
    await writeFile(
      temp,
      compiled.js.code.replace(/(['"])[^'"\n]+\.svelte\1/g, (reference) =>
        JSON.stringify(pathToFileURL(reference.includes('/Busy.svelte') ? busy : child).href),
      ),
    );
    const App = (await import(pathToFileURL(temp).href)).default;
    await check(App);
  } finally {
    await Promise.all([
      rm(temp, { force: true }),
      rm(child, { force: true }),
      rm(busy, { force: true }),
    ]);
  }
}

function output(
  App: any,
  session: Session | null,
  runtime = safeRuntime,
  qaModal: 'help' | 'ai' | null = null,
  view: Partial<ViewState> = {},
) {
  const engine = new SessionController();
  engine.store.update((current) => ({
    ...current,
    initialized: true,
    fast: true,
    session,
    runtime,
    ...view,
  }));
  try {
    return render(App, { props: { engine, qaModal } }).body;
  } finally {
    engine.destroy();
  }
}

const footer = (html: string) =>
  html.match(/<span class="footer-storage">([\s\S]*?)<\/span>/)?.[1] ?? '';

test('the real App keeps chapter progression behind explicit reading pauses even in fast mode', async () => {
  await withApp(async (App) => {
    const engine = new SessionController();
    const block = compose('identity', {}, []);
    block.lines = ['甲'.repeat(90), '乙'.repeat(90), '丙'.repeat(90), '丁'.repeat(90)];
    const session: Session = {
      ...closedSession([]),
      stage: 'local',
      closed: false,
      history: [block],
    };
    engine.store.update((view) => ({ ...view, initialized: true, fast: true, session }));
    const draw = () => render(App, { props: { engine } }).body;
    try {
      engine.presenter.play(block.id, 'observe', 0, block.lines.join('\n\n').length, true, {
        paragraphs: block.lines,
        findings: 0,
      });
      assert.ok(readingReplies.interpret.some((text) => draw().includes(text)));
      assert.ok(!draw().includes(content.controls.expandChapter));
      engine.presenter.continue(true);
      const paused = draw();
      assert.ok(readingReplies.more.some((text) => paused.includes(text)));
      assert.ok(paused.includes(content.controls.expandChapter));
      assert.ok(paused.includes('本章已显示 1 / 2 小段'));
      assert.ok(!paused.includes(content.scenes.identity.reply));
      engine.presenter.skip();
      assert.ok(readingReplies.more.some((text) => draw().includes(text)));
      engine.presenter.continue(true);
      const done = draw();
      assert.ok(done.includes(content.scenes.identity.reply));
      assert.ok(!done.includes(content.controls.expandChapter));
      assert.ok(done.includes(content.controls.fast));
    } finally {
      engine.destroy();
    }
  });
});

test('the rendered closed-session footer does not claim page-only retention after uncertain local or remote cleanup', async () => {
  await withApp(async (App) => {
    for (const resource of ['local', 'server'] as const)
      for (const status of ['failed', 'unconfirmed'] as const) {
        const text = footer(output(App, closedSession([{ resource, status }])));
        assert.ok(
          text.includes(content.nav.cleanupPendingStorage),
          `${resource}/${status}: ${text}`,
        );
        assert.ok(!text.includes(content.nav.finishedStorage));
      }
    for (const status of ['confirmed_deleted', 'not_created'] as const) {
      const text = footer(output(App, closedSession([{ resource: 'local', status }])));
      assert.ok(text.includes(content.nav.finishedStorage), status);
    }
  });
});

test('the AI entry is absent unless runtime configuration explicitly enables it', async () => {
  const originalFetch = globalThis.fetch;
  try {
    globalThis.fetch = async () => {
      throw new Error('connection unavailable');
    };
    const runtime = await getRuntime();
    assert.equal(runtime.aiEnabled, false);
    await withApp(async (App) => {
      for (const disabled of [safeRuntime, runtime, { ...safeRuntime, networkAvailable: true }]) {
        const html = output(App, null, disabled);
        assert.ok(!html.includes(content.controls.ai));
        assert.ok(!html.includes(content.nav.providerDisabled));
        assert.ok(html.includes(content.controls.start));
      }
      const enabled = output(App, null, { ...safeRuntime, aiEnabled: true });
      assert.ok(enabled.includes(content.controls.ai));
      assert.ok(enabled.includes(content.nav.generative));
      assert.ok(enabled.includes(content.controls.start));
    });
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('entry distinguishes pending configuration, failed reads and confirmed disabled AI', async () => {
  await withApp(async (App) => {
    const pending = output(App, null, safeRuntime, null, { runtimeStatus: 'loading' });
    assert.ok(pending.includes(content.runtimeConfig.loading));
    assert.ok(!pending.includes(content.runtimeConfig.retry));
    assert.ok(!pending.includes(content.controls.ai));
    const failed = output(App, null, safeRuntime, null, { runtimeStatus: 'error' });
    assert.ok(failed.includes(content.runtimeConfig.failed));
    assert.ok(failed.includes(content.runtimeConfig.retry));
    assert.ok(!failed.includes(content.controls.ai));
    const disabled = output(App, null, safeRuntime, null, { runtimeStatus: 'ready' });
    assert.ok(!disabled.includes(content.runtimeConfig.loading));
    assert.ok(!disabled.includes(content.runtimeConfig.failed));
    assert.ok(!disabled.includes(content.runtimeConfig.retry));
    assert.ok(!disabled.includes(content.controls.ai));
    assert.ok(disabled.includes(content.controls.start));
  });
});

test('cleanup in progress never presents a completed retention claim', async () => {
  await withApp(async (App) => {
    const text = footer(output(App, closedSession([]), safeRuntime, null, { busy: 'cleanup' }));
    assert.ok(text.includes(content.task.cleanup));
    assert.ok(!text.includes(content.nav.finishedStorage));
    const completed = footer(
      output(
        App,
        closedSession([
          { resource: 'local', status: 'confirmed_deleted' },
          { resource: 'provider', status: 'external_policy' },
        ]),
      ),
    );
    assert.ok(completed.includes(content.nav.finishedStorage));
    assert.doesNotMatch(completed, /仅留|全部.*清除|所有.*删除/);
  });
});

test('a superseded read-only page does not claim its checkpoint is still saved', async () => {
  await withApp(async (App) => {
    const session = { ...closedSession([]), closed: false };
    const text = footer(
      output(App, session, safeRuntime, null, { readOnly: true, storage: 'saved' }),
    );
    assert.ok(text.includes(content.nav.readOnlyStorage));
    assert.ok(!text.includes(content.nav.saved));
  });
});

test('entry, help and AI retention copy render exact readable durations for valid non-hour configuration', async () => {
  const originalAge = publicConfig.checkpointMaxAgeSeconds;
  try {
    await withApp(async (App) => {
      for (const [seconds, phrase] of [
        [61, '61 秒'],
        [600, '10 分钟'],
        [86400, '24 小时'],
      ] as const) {
        publicConfig.checkpointMaxAgeSeconds = seconds;
        for (const modal of [null, 'help', 'ai'] as const) {
          const html = output(
            App,
            null,
            { ...safeRuntime, aiEnabled: true, sessionMaxAgeSeconds: seconds },
            modal,
          );
          assert.ok(html.includes(`最多 ${phrase}`), `${seconds}/${modal}`);
          assert.doesNotMatch(html, /\{(?:hours|duration)\}|\d\.\d{8,}\s*小时|undefined|NaN/);
          if (modal === 'ai') {
            assert.ok(html.includes(`最长 ${phrase}`));
            const submit = html.indexOf(content.controls.confirmAi);
            assert.ok(submit > 0);
            for (const phrase of [
              content.ai.scope,
              content.ai.optionalScope,
              content.ai.excluded,
              content.ai.retentionLabel,
              content.ai.policy,
            ]) {
              assert.ok(html.includes(phrase) && html.indexOf(phrase) < submit, phrase);
            }
          }
          if (modal === 'help') assert.ok(html.includes(`本机记录有效期最多 ${phrase}`));
        }
      }
    });
  } finally {
    publicConfig.checkpointMaxAgeSeconds = originalAge;
  }
});

test('recovery card prevents restore and discard actions while cleanup is pending', async () => {
  await withApp(async (App) => {
    const session = { ...closedSession([]), closed: false, stage: 'local' as const };
    for (const candidate of [
      { status: 'candidate' as const, session, savedAt: Date.now() },
      { status: 'incompatible' as const },
    ])
      for (const locked of [false, true]) {
        const html = output(App, null, safeRuntime, null, { candidate, locked, busy: 'cleanup' });
        for (const label of [
          content.controls.restore,
          content.controls.takeover,
          content.controls.discard,
        ]) {
          const button = html.match(new RegExp(`<button[^>]*>\\s*${label}[^<]*<\\/button>`));
          if (button)
            assert.match(
              button[0],
              /\bdisabled(?:\s|>|=)/,
              `${candidate.status}/${locked}/${label}`,
            );
        }
        assert.ok(html.includes(content.controls.discard));
        assert.ok(
          html.includes(content.task.cleanup),
          'cleanup before a session must have visible progress',
        );
        assert.match(html, /class="restore-card"[^>]*aria-busy="true"/);
        assert.ok(
          !html.includes(content.controls.cancel),
          'cleanup does not offer a misleading cancellation',
        );
      }
  });
});

test('network observation detail describes an interface report without attributing the server result to the browser', async () => {
  const filename = resolve('apps/web/src/components/Detail.svelte');
  const temp = resolve('apps/web/src/components', `.copy-detail-${newId()}.mjs`);
  try {
    await writeFile(
      temp,
      compile(await readFile(filename, 'utf8'), { filename, generate: 'server' }).js.code,
    );
    const Detail = (await import(pathToFileURL(temp).href)).default;
    const block = {
      id: newId(),
      scene: 'network',
      durationMs: 1,
      lines: [],
      findings: [],
      observations: [
        {
          id: newId(),
          probeId: 'network',
          scope: 'network_observation',
          status: 'ok',
          source: 'Same-origin POST /api/observe/network',
          observedAt: new Date().toISOString(),
          snapshotId: newId(),
          semantics: 'reported',
          sensitivity: 'sensitive',
          durationMs: 1,
          value: { family: 4, ip: '198.51.100.7' },
        },
      ],
    };
    const html = render(Detail, { props: { block, onclose: () => {} } }).body;
    assert.ok(html.includes('数值来源: 接口返回'));
    assert.ok(!html.includes('浏览器报告'));
    assert.ok(html.includes('Same-origin POST /api/observe/network'));
  } finally {
    await rm(temp, { force: true });
  }
});

test('configured project and terminal identities render independently as text in the real App', async () => {
  const branding = BrandingSchema.parse({
    ...defaultBranding,
    projectName: '枝叶观测室 <测试> $&',
    projectSubtitle: 'A DIFFERENT STORY',
    pageTitle: '自定义标题 & <安全> $&',
    terminalName: '桃花终端',
    terminalCaption: '自定义终端说明',
    terminalHost: 'peach-shell',
    reportFilePrefix: 'branch-report',
  });
  await withApp(async (App) => {
    const engine = new SessionController();
    engine.store.update((current) => ({
      ...current,
      initialized: true,
      fast: true,
      runtime: { ...safeRuntime, branding },
    }));
    try {
      const page = render(App, { props: { engine, qaModal: 'help' } });
      assert.ok(page.head.includes('<title>自定义标题 &amp; &lt;安全> $&amp;</title>'), page.head);
      assert.ok(page.body.includes('枝叶观测室 &lt;测试> $&amp;'));
      assert.ok(page.body.includes('桃花终端 · 自定义终端说明'));
      assert.ok(page.body.includes('guest@peach-shell'));
      assert.ok(page.body.includes('通过 桃花终端 呈现'));
      assert.ok(!page.body.includes('guest@airisutek'));
      assert.doesNotMatch(
        page.body,
        /\{(?:projectName|terminalName|terminalCaption|terminalHost)\}|<测试>/,
      );
      engine.store.update((current) => ({ ...current, initialized: false }));
      const initializing = render(App, { props: { engine } }).body;
      assert.ok(initializing.includes('[ / ] 桃花终端 / INITIALIZING'));
    } finally {
      engine.destroy();
    }
  });
  const session = closedSession([]),
    before = structuredClone(session);
  const report = shareReport(session, branding);
  assert.equal(report.application, branding.projectName);
  assert.equal(report.terminal, branding.terminalName);
  assert.equal(report.redacted, true);
  assert.equal('id' in report, false);
  assert.deepEqual(session, before);
});

test('configured Unicode terminal logos remain readable in the rendered fallback', async () => {
  const filename = resolve('apps/web/src/components/Logo.svelte');
  const temp = resolve('apps/web/src/components', `.copy-logo-${newId()}.mjs`);
  try {
    await writeFile(
      temp,
      compile(await readFile(filename, 'utf8'), { filename, generate: 'server' }).js.code,
    );
    const Logo = (await import(pathToFileURL(temp).href)).default;
    const branding = BrandingSchema.parse({
      ...defaultBranding,
      terminalName: '桃花终端',
      terminalLogo: '桃枝 🌸 终端',
      terminalLogoLines: ['桃枝', '终端'],
    });
    const html = render(Logo, { props: { branding } }).body;
    assert.ok(html.includes('class="sr-only">桃花终端</span>'));
    assert.ok(html.includes('class="logo-compact" aria-hidden="true">桃枝 🌸 终端</div>'));
    assert.ok(!html.includes('AIRISUTEK'));
  } finally {
    await rm(temp, { force: true });
  }
});
