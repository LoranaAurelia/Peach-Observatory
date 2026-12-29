import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { writeFile, rm } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { randomUUID } from 'node:crypto';
import figlet from 'figlet';
import { compile } from 'svelte/compiler';
import { render as renderComponent } from 'svelte/server';
import { createLogoArt, selectLogoArt } from '../apps/web/src/presentation/logo-art';
import { defaultBranding } from '../packages/config/branding';

figlet.parseFont('ANSI Shadow', readFileSync('node_modules/figlet/fonts/ANSI Shadow.flf', 'utf8'));
const render = (text: string) => createLogoArt(figlet.textSync(text, { font: 'ANSI Shadow' }));

test('every nonempty ASCII glyph in the actual bundled font maps to supported vector cells', () => {
  for (let code = 33; code <= 126; code++) {
    const char = String.fromCharCode(code),
      text = figlet.textSync(char, { font: 'ANSI Shadow' });
    if (!text.trim()) continue; // The component uses the full plain label for absent glyphs.
    const art = createLogoArt(text);
    assert.ok(art, `Unsupported art emitted for ${char}`);
    assert.ok(art.blocks.length + art.lines.length > 0, `Empty visible art for ${char}`);
    assert.equal(art.height, art.rows * 16);
    assert.equal(art.width, art.columns * 10);
    assert.ok(!/NaN|Infinity|undefined/.test(art.blocks + art.lines));
  }
});

test('block and box-drawing cells use shared coordinates, independent of font metrics', () => {
  const art = createLogoArt('█▀▄\n╔═╗\n║ ║\n╚═╝')!;
  assert.deepEqual([art.columns, art.rows, art.width, art.height], [3, 4, 30, 64]);
  assert.equal(art.blocks, 'M0,0h10v16h-10ZM10,0h10v8h-10ZM20,8h10v8h-10Z');
  // The top-left corner and following horizontal cell meet at x = 10.
  assert.ok(art.lines.includes('M10,21L3,21L3,32'));
  assert.ok(art.lines.includes('M10,21L20,21'));
  // Both vertical strokes connect to the next row at the same x coordinates.
  assert.ok(art.lines.includes('M3,32L3,48'));
  assert.ok(art.lines.includes('M7,32L7,48'));
});

test('the default logo stays inside narrow mobile containers and switches to one line on desktop', () => {
  const full = render('AIRISUTEK');
  const split = createLogoArt(
    ['AIRISU', 'TEK']
      .map((text) => figlet.textSync(text, { font: 'ANSI Shadow' }).trimEnd())
      .join('\n'),
  );
  for (const width of [220, 240, 280, 320, 348, 390]) {
    const selected = selectLogoArt(full, split, width)!;
    assert.ok(selected, `Missing art at ${width}px`);
    assert.equal(selected.narrow, true);
    assert.ok(selected.width <= width);
    assert.equal(selected.art.columns, 39);
  }
  assert.equal(selectLogoArt(full, split, 600)?.narrow, false);
  assert.equal(selectLogoArt(full, split, 600)?.art.columns, 64);
});

test('unrenderable or unreadably dense configured art falls back to the complete label', () => {
  assert.equal(createLogoArt('桃枝'), null);
  assert.equal(createLogoArt(''), null);
  assert.equal(selectLogoArt(null, render('TEK'), 320), null);
  const veryLong = render('W'.repeat(40));
  assert.equal(selectLogoArt(veryLong, veryLong, 240), null);
});

test('the rendered logo contains geometry only, while missing font glyphs preserve the complete configured label', async () => {
  const filename = resolve('apps/web/src/components/Logo.svelte');
  const temp = resolve('apps/web/src/components', `.logo-art-${randomUUID()}.mjs`);
  try {
    await writeFile(
      temp,
      compile(readFileSync(filename, 'utf8'), { filename, generate: 'server' }).js.code,
    );
    const Logo = (await import(pathToFileURL(temp).href)).default;
    const html = renderComponent(Logo).body;
    assert.ok(html.includes('<svg'));
    assert.equal((html.match(/<path /g) || []).length, 2);
    assert.ok(!html.includes('<text') && !html.includes('<pre'));
    assert.ok(!/[█═║╔╗╚╝]/.test(html));
    assert.ok(html.includes('class="sr-only">AirisuTek</span>'));
    const label = 'AIRISU+TEK';
    const fallback = renderComponent(Logo, {
      props: {
        branding: { ...defaultBranding, terminalLogo: label, terminalLogoLines: [label] },
      },
    }).body;
    assert.ok(fallback.includes(`class="logo-compact" aria-hidden="true">${label}</div>`));
    assert.ok(!fallback.includes('<svg'));
  } finally {
    await rm(temp, { force: true });
  }
});
