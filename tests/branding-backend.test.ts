import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BrandingSchema, defaultBranding, readBrandingBootstrap, renderBrandingHtml } from '../packages/config/branding';
import { PublicRuntimeSchema } from '../packages/contracts';
import { loadBranding } from '../apps/server/src/branding';
import { buildServer } from '../apps/server/src/app';
import { registerFrontend } from '../apps/server/src/frontend';
import { assemblePrompt } from '../apps/server/src/ai/provider';
import { getRuntime, safeRuntime } from '../apps/web/src/api';
import type { AiInput } from '../packages/contracts';

const template = '<!doctype html><html><head><meta name="description" content="old"><title>old</title></head><body><div id="app"></div></body></html>';
const bootstrap = (html: string) => JSON.parse(html.match(/<script type="application\/json" id="site-branding">([\s\S]*?)<\/script>/)![1]);

test('branding validates visible labels, bounded logos and safe host/export names', () => {
  assert.equal(BrandingSchema.parse(defaultBranding).projectName, '桃枝观测室');
  for (const value of ['', '   ', 'line\nbreak', 'name\u0000', 'name\u202e', 'x'.repeat(161)]) {
    assert.throws(() => BrandingSchema.parse({ ...defaultBranding, pageTitle: value }));
  }
  for (const key of ['terminalHost', 'reportFilePrefix'] as const) {
    for (const value of ['../private', 'name/name', ' name', '-name', 'name-', 'a'.repeat(65)]) {
      assert.throws(() => BrandingSchema.parse({ ...defaultBranding, [key]: value }));
    }
  }
  for (const terminalLogoLines of [[], [''], Array(5).fill('PART')]) {
    assert.throws(() => BrandingSchema.parse({ ...defaultBranding, terminalLogoLines }));
  }
  assert.equal(BrandingSchema.parse({ ...defaultBranding, projectName: '  自定义观测室  ' }).projectName, '自定义观测室');
  assert.throws(() => BrandingSchema.parse({ ...defaultBranding, privateKey: 'never publish' }));
});

test('startup loader requires a complete branding configuration and rejects malformed data', () => {
  const root = mkdtempSync(join(tmpdir(), 'peach-branding-'));
  try {
    assert.throws(() => loadBranding(root), /Invalid config\/branding.json/);
    mkdirSync(join(root, 'config'));
    writeFileSync(join(root, 'config/branding.json'), '{');
    assert.throws(() => loadBranding(root), /Invalid config\/branding.json/);
    writeFileSync(join(root, 'config/branding.json'), JSON.stringify({ ...defaultBranding, pageTitle: '' }));
    assert.throws(() => loadBranding(root), /Invalid config\/branding.json/);
    const custom = { ...defaultBranding, projectName: '雪桃测试台', pageTitle: '另一个标题' };
    writeFileSync(join(root, 'config/branding.json'), JSON.stringify(custom));
    assert.deepEqual(loadBranding(root), custom);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('HTML titles, descriptions and JSON bootstrap escape markup without interpreting replacement symbols', () => {
  const label = `标记 $& $\u0060 $' <tag> " & </script><script>alert(1)</script>`;
  const custom = { ...defaultBranding, pageTitle: label, description: label, projectName: '$& </script><img src=x>' };
  const html = renderBrandingHtml(template, custom);
  assert.equal((html.match(/<title>/g) ?? []).length, 1);
  assert.equal((html.match(/id="site-branding"/g) ?? []).length, 1);
  assert.ok(html.includes("$&amp; $` $&#39; &lt;tag&gt; &quot; &amp; &lt;/script&gt;"));
  assert.ok(!html.includes('<script>alert'));
  assert.ok(!html.includes('<img'));
  assert.deepEqual(bootstrap(html), custom);
  assert.deepEqual(readBrandingBootstrap(JSON.stringify(custom)), custom);
  assert.deepEqual(readBrandingBootstrap('{'), defaultBranding);
  assert.deepEqual(readBrandingBootstrap(JSON.stringify({ ...custom, reportFilePrefix: '../x' })), defaultBranding);
  const updated = renderBrandingHtml(html, { ...defaultBranding, pageTitle: '替换后的标题' });
  assert.ok(updated.includes('<title>替换后的标题</title>'));
  assert.equal((updated.match(/id="site-branding"/g) ?? []).length, 1);
  assert.deepEqual(bootstrap(updated), { ...defaultBranding, pageTitle: '替换后的标题' });
});

test('runtime API and every HTML entry use startup branding over an older frontend build', async () => {
  const root = mkdtempSync(join(tmpdir(), 'peach-branding-html-'));
  const custom = { ...defaultBranding, projectName: '部署后的观测台', pageTitle: '无需重新构建的标题', terminalName: '另一终端' };
  writeFileSync(join(root, 'index.html'), renderBrandingHtml(template, defaultBranding));
  const { app, branding } = await buildServer({ branding: custom, development: true, database: ':memory:' });
  try {
    await registerFrontend(app, root, branding);
    for (const url of ['/', '/index.html', '/index.html?view=1', '/%69ndex.html', '/index%2ehtml', '/some/story']) {
      const response = await app.inject(url);
      assert.equal(response.statusCode, 200, url);
      assert.equal(response.headers['cache-control'], 'no-store');
      assert.match(response.body, /<title>无需重新构建的标题<\/title>/);
      assert.deepEqual(bootstrap(response.body), custom);
      assert.ok(!response.body.includes(defaultBranding.pageTitle));
    }
    const config = (await app.inject('/api/config')).json();
    assert.deepEqual(PublicRuntimeSchema.parse(config).branding, custom);
    assert.equal(config.aiEnabled, false);
    assert.equal((await app.inject('/api/missing')).statusCode, 404);
    assert.equal((await app.inject('/assets/missing.js')).statusCode, 404);
  } finally { await app.close(); rmSync(root, { recursive: true, force: true }); }
});

test('runtime failures and legacy/static payloads retain bootstrap branding and keep AI disabled', async () => {
  const originalFetch = globalThis.fetch, originalBranding = safeRuntime.branding;
  const custom = { ...defaultBranding, projectName: 'HTML 中的配置' };
  safeRuntime.branding = custom;
  try {
    globalThis.fetch = async () => { throw new Error('offline'); };
    assert.deepEqual((await getRuntime()).branding, custom);
    assert.equal((await getRuntime()).aiEnabled, false);
    const { branding: _branding, ...legacy } = safeRuntime;
    globalThis.fetch = async () => Response.json(legacy);
    assert.deepEqual((await getRuntime()).branding, custom);
    globalThis.fetch = async () => Response.json({ ...legacy, branding: {} });
    assert.deepEqual((await getRuntime()).branding, custom);
    assert.equal((await getRuntime()).aiEnabled, false);
    globalThis.fetch = async () => Response.json({ ...legacy, branding: defaultBranding });
    assert.deepEqual((await getRuntime()).branding, defaultBranding);
  } finally { globalThis.fetch = originalFetch; safeRuntime.branding = originalBranding; }
});

test('AI identity names distinguish project from terminal and substitute only designated slots once', () => {
  const input = { stage: 'local' } as AiInput;
  const custom = { ...defaultBranding, projectName: '{{terminalName}} $&', terminalName: '试验终端' };
  const prompt = assemblePrompt(input, process.cwd(), custom);
  assert.ok(prompt.text.includes(JSON.stringify(custom.projectName)));
  assert.ok(prompt.text.includes(JSON.stringify(custom.terminalName)));
  assert.match(prompt.text, /自称「咱」/);
  assert.notEqual(prompt.hash, assemblePrompt(input).hash);
});
