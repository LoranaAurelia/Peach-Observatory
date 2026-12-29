import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import assert from 'node:assert/strict';
import { GUESS_TOPICS, type GuessTopic } from '../packages/contracts';
import { compose } from '../packages/story/composer';
import { content, type SceneId } from '../packages/story/content';
import { blockGuessTopics, guessReply, guessCopy } from '../packages/story/guess-feedback';
import { evaluate } from '../packages/rules';
import { copyReviewFixtures } from '../tests/copy-review-fixtures';

// Enumerate every subset of eligible corrections for these synthetic profiles.
// This exercises the real composer. It runs no probes, HTTP or model requests.
const output = resolve(process.argv[2] || '/tmp/peach-feedback-audit');
await mkdir(output, { recursive: true });
const variants = structuredClone(copyReviewFixtures);
const privacy = structuredClone(variants.phone.observations);
privacy.canvas.value = { first: 'a'.repeat(64), second: 'b'.repeat(64) };
variants.privacy = { title: '绘图笔迹变化（合成）', observations: privacy };
const weak = structuredClone(variants.routes.observations);
delete weak.webrtc;
delete weak.networkRoutes;
variants.weakNetwork = { title: '只有语言时区与出口资料不一致（合成）', observations: weak };
const http = structuredClone(variants.routes.observations);
delete http.webrtc;
variants.httpNetwork = { title: '只有 HTTP 多出口，没有 WebRTC 比较（合成）', observations: http };
const provider = structuredClone(weak);
delete provider.languages;
delete provider.timezone;
variants.provider = { title: '只有出口标签（合成）', observations: provider };
const uniqueReplies = new Map<
  string,
  { topic: GuessTopic; fixture: string; scene: string; lines: string[] }
>();
const rows = [];
const coverage = Object.fromEntries(GUESS_TOPICS.map((topic) => [topic, 0]));
for (const [id, { observations: o }] of Object.entries(variants)) {
  const findings = evaluate(o);
  for (const scene of Object.keys(content.scenes) as SceneId[]) {
    const block = compose(scene, o, findings);
    for (const topic of blockGuessTopics(block)) {
      const lines = guessReply(topic, block);
      uniqueReplies.set(topic + lines.join(''), { topic, fixture: id, scene, lines });
      coverage[topic]++;
    }
  }
  const initial = compose('summary', o, findings);
  const topics = blockGuessTopics(initial);
  const original = JSON.stringify(o);
  for (let mask = 0; mask < 2 ** topics.length; mask++) {
    const rejected = topics.filter((_, index) => mask & (1 << index));
    const after = compose('summary', o, findings, undefined, { rejectedGuesses: rejected });
    assert.equal(JSON.stringify(o), original, 'feedback must not rewrite observations');
    assert.ok(after.lines.every((line) => line.trim().length > 0));
    assert.doesNotMatch(after.lines.join(''), /\{\w+\}|undefined|NaN|Infinity|\[object Object\]/);
    if (rejected.length) assert.match(after.lines[1], /你说没猜中/);
    rows.push({ fixture: id, rejected, lines: after.lines });
  }
}
for (const topic of GUESS_TOPICS) assert.ok(coverage[topic] > 0, topic + ' not exercised');
const review = [
  `# v${content.boot.version}「猜错了」分支`,
  '全部使用合成资料。这里列出实际渲染函数产生的所有不同解释；完整反馈组合另见 feedback-cases.jsonl。',
];
for (const item of uniqueReplies.values())
  review.push(
    `## ${guessCopy.topics[item.topic].label} · ${item.fixture}/${item.scene}`,
    guessCopy.acknowledge,
    ...item.lines,
  );
for (const id of ['phone', 'routes', 'privacy']) {
  const before = rows.find((row) => row.fixture === id && !row.rejected.length)!;
  const after = rows.filter((row) => row.fixture === id).at(-1)!;
  review.push(
    `## 收尾前后 · ${id}`,
    '### 原文',
    ...before.lines,
    '### 全部可用猜测均被指出没猜中',
    ...after.lines,
  );
}
await writeFile(
  resolve(output, 'feedback-cases.jsonl'),
  rows.map((row) => JSON.stringify(row)).join('\n') + '\n',
);
await writeFile(resolve(output, 'feedback-dialogues.md'), review.join('\n\n') + '\n');
const result = {
  version: content.boot.version,
  fictional: true,
  fixtures: Object.keys(variants).length,
  combinations: rows.length,
  distinctReplies: uniqueReplies.size,
  coverage,
  anomalies: 0,
};
await writeFile(resolve(output, 'summary.json'), JSON.stringify(result, null, 2) + '\n');
console.log(JSON.stringify(result));
