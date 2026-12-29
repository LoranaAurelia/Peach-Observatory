import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { get } from 'svelte/store';
import { Presenter } from '../apps/web/src/player/presentation';
import { compose } from '../packages/story/composer';
import { content, type SceneId } from '../packages/story/content';
import { evaluate } from '../packages/rules';
import { copyReviewFixtures } from '../tests/copy-review-fixtures';

// Actual composition + presentation, with synthetic inputs. No browser probes,
// provider requests or model calls. Each separator is a real reading pause.
const output = resolve(process.argv[2] || '/tmp/peach-reading-examples.md');
const sections = [
  `# v${content.boot.version} 雪桃文案与阅读停顿`,
  '以下都是合成样本，不是实际访客信息。正文来自实际 compose 输出；“小段”对应 Presenter 的真实停顿。页面会保留前文，点击继续后展开下一小段。技术判断卡片在正文结束后默认折叠，由读者主动展开。',
];
let chapters = 0,
  pages = 0;
for (const { title, observations } of Object.values(copyReviewFixtures)) {
  sections.push(`## ${title}`);
  for (const scene of Object.keys(content.scenes) as SceneId[]) {
    const block = compose(scene, observations, evaluate(observations));
    const presenter = new Presenter();
    const text = block.lines.join('\n\n');
    let previous = 0;
    sections.push(`### ${content.scenes[scene].title} · ${scene}`);
    try {
      presenter.play(block.id, '', 0, text.length, true, { paragraphs: block.lines, findings: 0 });
      let steps = 0;
      while (get(presenter.store).phase !== 'ready') {
        if (++steps > 100) throw new Error(`Reading stalled: ${title}/${scene}`);
        presenter.continue(true);
        const state = get(presenter.store);
        sections.push(
          `**小段 ${state.page} / ${state.pages}**`,
          text.slice(previous, state.textChars).trim(),
        );
        previous = state.textChars;
        pages++;
      }
      if (previous !== text.length) throw new Error(`Truncated chapter: ${title}/${scene}`);
      chapters++;
    } finally {
      presenter.stop();
    }
  }
}
await mkdir(dirname(output), { recursive: true });
await writeFile(output, sections.join('\n\n') + '\n');
console.log(JSON.stringify({ output, fictional: true, chapters, pages }));
