import { readFile, writeFile, stat, rename, rm } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export function upgradedConfig(current) {
  const next = { ...current };
  if (next.maxCalls === 5) next.maxCalls = 8;
  if (next.maxOutputTokens === 2200) next.maxOutputTokens = 4096;
  return next;
}

export async function upgradeFile(filename) {
  const original = await readFile(filename, 'utf8');
  const current = JSON.parse(original);
  const next = upgradedConfig(current);
  if (JSON.stringify(current) === JSON.stringify(next)) return { changed: false, config: next };
  const backup = `${filename}.pre-v0.16.5.bak`;
  const temporary = `${filename}.v0.16.5.partial`;
  await writeFile(backup, original, { flag: 'wx', mode: 0o600 });
  let created = false;
  try {
    await writeFile(temporary, `${JSON.stringify(next, null, 2)}\n`, {
      flag: 'wx',
      mode: (await stat(filename)).mode & 0o777,
    });
    created = true;
    await rename(temporary, filename);
  } finally {
    if (created) await rm(temporary, { force: true });
  }
  return { changed: true, backup, config: next };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const filename = resolve(process.argv[2] ?? 'config/server.json');
  const result = await upgradeFile(filename);
  console.log(
    result.changed
      ? '已更新旧默认调用数和输出容量，并在配置旁保留原文件备份。费用预算及其他配置未改动。'
      : '没有需要迁移的旧默认值，现有配置已保留。',
  );
  if (result.config.maxCalls < 7)
    console.log('当前 maxCalls 小于 7，可能无法完成全部 AI 章节；请按自己的调用与费用预算调整。');
  console.log('接下来运行 npm run build，并按原部署方式重启。');
}
