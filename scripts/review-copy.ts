import { copyReviewFixtures } from '../tests/copy-review-fixtures';
import { compose } from '../packages/story/composer';
import { content, type SceneId } from '../packages/story/content';
import { evaluate } from '../packages/rules';

console.log(
  '# 文案分支审读样本\n\n由实际 compose 函数生成。全部输入均为合成样本，不代表真实访客，也不会发起检测、外部请求或模型调用。\n',
);
for (const { title, observations } of Object.values(copyReviewFixtures)) {
  console.log(`## ${title}\n`);
  const findings = evaluate(observations);
  for (const scene of Object.keys(content.scenes) as SceneId[]) {
    const block = compose(scene, observations, findings, undefined, { mode: 'standard', seed: 0 });
    console.log(`### ${scene} · ${content.scenes[scene].title}\n\n${block.lines.join('\n\n')}\n`);
  }
}
