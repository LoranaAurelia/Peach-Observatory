import { spawnSync } from 'node:child_process';
import { readFileSync, mkdirSync, mkdtempSync, cpSync, rmSync } from 'node:fs';
import { resolve, relative, join } from 'node:path';
import { tmpdir } from 'node:os';

const root = process.cwd();
const { version } = JSON.parse(readFileSync('package.json', 'utf8'));
const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
const verified = spawnSync(npm, ['run', 'verify'], { cwd: root, stdio: 'inherit', shell: process.platform === 'win32' });
if (verified.status !== 0) process.exit(verified.status ?? 1);
mkdirSync('outputs', { recursive: true });
const archive = resolve('outputs', `Peach-Observatory-${version}.tar.gz`);
const staging = mkdtempSync(join(tmpdir(), 'peach-observatory-release-'));
const excluded = new Set(['node_modules', '.git', 'runtime', 'outputs', 'qa', '.sites-runtime', '.openai']);
try {
  const project = join(staging, 'Peach-Observatory');
  cpSync(root, project, { recursive: true, filter: (source) => {
    const parts = relative(root, source).split(/[\\/]/);
    return !parts.some((name) => excluded.has(name) || (name.startsWith('.env') && name !== '.env.example') || /\.sqlite(?:-|$)|\.log$/.test(name));
  } });
  const packed = spawnSync('tar', ['-czf', archive, '-C', staging, 'Peach-Observatory'], { stdio: 'inherit' });
  if (packed.status !== 0) process.exitCode = packed.status ?? 1;
  else console.log(archive);
} finally { rmSync(staging, { recursive: true, force: true }); }
