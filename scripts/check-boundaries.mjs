import { readdirSync, readFileSync, existsSync } from 'node:fs';
import { resolve, relative, dirname, extname } from 'node:path';

const root = process.cwd();
function walk(path) {
  return readdirSync(path, { withFileTypes: true }).flatMap((item) => {
    const file = resolve(path, item.name);
    return item.isDirectory() ? walk(file) : [file];
  });
}
const clientRoots = [
  'apps/web/src',
  'packages/contracts',
  'packages/probes',
  'packages/rules',
  'packages/story',
  'packages/network',
];
const files = clientRoots.flatMap((path) => walk(resolve(root, path)));
files.push(
  resolve(root, 'packages/config/public.ts'),
  resolve(root, 'packages/config/branding.ts'),
  resolve(root, 'packages/config/locale.ts'),
);
const failures = [];
for (const file of files.filter((file) => ['.ts', '.svelte'].includes(extname(file)))) {
  const text = readFileSync(file, 'utf8');
  for (const match of text.matchAll(/(?:\bfrom\s*|\bimport\s*\(?\s*)['"]([^'"]+)['"]/g)) {
    const specifier = match[1];
    const target = relative(root, resolve(dirname(file), specifier)).replaceAll('\\', '/');
    if (
      specifier.startsWith('node:') ||
      /^(?:apps\/server|server-content|config\/(?:server|security)|packages\/config\/server)(?:[/.]|$)/.test(
        target,
      )
    ) {
      failures.push(`${relative(root, file)} imports server-only ${specifier}`);
    }
    if (
      specifier.startsWith('.') &&
      !['', '.ts', '.json', '/index.ts', '.svelte'].some((ext) =>
        existsSync(resolve(dirname(file), specifier + ext)),
      )
    ) {
      failures.push(`${relative(root, file)} imports missing ${specifier}`);
    }
  }
  if (/process\.env|OPENAI_API_KEY|AIRISU_HMAC_SECRET/.test(text)) {
    failures.push(`${relative(root, file)} contains a server-only environment reference`);
  }
}
for (const base of ['content', 'config']) {
  for (const file of walk(resolve(root, base)).filter((file) => file.endsWith('.json'))) {
    try {
      JSON.parse(readFileSync(file, 'utf8'));
    } catch {
      failures.push(`${relative(root, file)} is invalid JSON`);
    }
  }
}
if (failures.length) {
  for (const failure of failures) console.error(failure);
  process.exit(1);
}
console.log(
  `Client/server import boundaries and content JSON checked (${files.length} client files).`,
);
