import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createHash } from 'node:crypto';
import postcss from 'postcss';

const base = 'apps/web/src/assets/fonts';
const read = (path: string) => readFileSync(path, 'utf8');

test('all declared webfont subsets are local WOFF2 files with matching delivery hashes', () => {
  const manifest = JSON.parse(read(`${base}/manifest.json`)) as {
    file: string;
    bytes: number;
    sha256: string;
  }[];
  const css = postcss.parse(read(`${base}/site-fonts.css`));
  const declared = new Set<string>();
  css.walkAtRules('font-face', (face) => {
    const declarations = new Map<string, string>();
    face.walkDecls((d) => {
      declarations.set(d.prop, d.value);
    });
    const source = declarations.get('src')!;
    assert.doesNotMatch(source, /local\(|https?:|data:/);
    const file = source.match(/url\(["']?\.\/([^"')]+)/)![1];
    declared.add(file);
    assert.match(declarations.get('unicode-range')!, /^U\+/);
    assert.match(declarations.get('font-family')!, /Peach Observatory (UI|Mono|Quotes)/);
    assert.equal(declarations.get('font-display'), 'swap');
  });
  assert.equal(declared.size, manifest.length);
  for (const entry of manifest) {
    const bytes = readFileSync(resolve(base, entry.file));
    assert.ok(declared.has(entry.file));
    assert.equal(bytes.subarray(0, 4).toString(), 'wOF2');
    assert.equal(bytes.length, entry.bytes);
    assert.equal(createHash('sha256').update(bytes).digest('hex'), entry.sha256);
  }
});

test('only English proportional text prefers narrow curly quotes, in both weights', () => {
  const faces = postcss.parse(read(`${base}/site-fonts.css`));
  const weights: string[] = [];
  faces.walkAtRules('font-face', (face) => {
    const props = new Map<string, string>();
    face.walkDecls((d) => {
      props.set(d.prop, d.value);
    });
    if (props.get('font-family') !== '"Peach Observatory Quotes"') return;
    assert.equal(props.get('unicode-range'), 'U+2018-2019,U+201C-201D');
    weights.push(props.get('font-weight')!);
  });
  assert.deepEqual(weights.sort(), ['400', '700']);

  const style = postcss.parse(read('apps/web/src/style.css'));
  const families: [string, string][] = [];
  style.walkDecls((d) => {
    if (d.prop === '--sans' || d.value.includes('Peach Observatory Quotes')) {
      assert.equal(d.prop, '--sans');
      families.push([(d.parent as import('postcss').Rule).selector, d.value]);
    }
  });
  assert.deepEqual(families, [
    [':root', 'var(--ui-fonts)'],
    ['html:lang(en)', "'Peach Observatory Quotes', var(--ui-fonts)"],
  ]);
});

test('interface override preserves mono regions and leaves probe measurement fonts alone', () => {
  const style = postcss.parse(read('apps/web/src/style.css'));
  const terminal = postcss.parse(read('apps/web/src/terminal.css'));
  const overrides: string[] = [];
  style.walkDecls('font-family', (d) => {
    if (d.important) {
      overrides.push((d.parent as import('postcss').Rule).selector);
      assert.equal(d.value, 'var(--peach-face, var(--sans))');
    }
  });
  assert.equal(overrides.length, 1);
  assert.deepEqual(
    overrides[0].split(',').map((x) => x.trim()),
    ['#app', '#app *'],
  );
  for (const css of [style, terminal])
    css.walkRules((rule) => {
      if (
        rule.nodes.some(
          (node) =>
            node.type === 'decl' &&
            /^font(?:-family)?$/.test(node.prop) &&
            node.value.includes('var(--mono)'),
        )
      )
        assert.ok(
          rule.nodes.some(
            (node) =>
              node.type === 'decl' && node.prop === '--peach-face' && node.value === 'var(--mono)',
          ),
          rule.selector,
        );
    });
  assert.doesNotMatch(read('packages/probes/local.ts'), /Peach Observatory|--peach-face/);
  assert.doesNotMatch(read('index.html'), /user-scalable=no|maximum-scale=1/);
});

test('font preloads and redistribution terms accompany the shipped interface', () => {
  const html = read('index.html');
  assert.match(html, /rel="preload"[^>]+peach-ui-400-core\.woff2[^>]+crossorigin/);
  assert.match(html, /rel="preload"[^>]+peach-mono-400-full\.woff2[^>]+crossorigin/);
  assert.match(read(`${base}/LICENSE-Noto.txt`), /SIL OPEN FONT LICENSE/);
  assert.match(read(`${base}/LICENSE-DejaVu.txt`), /Permission is hereby granted/);
});
