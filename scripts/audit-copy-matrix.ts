import { uiLocale } from '../packages/config/locale';
import { createWriteStream } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { once } from 'node:events';
import { resolve } from 'node:path';
import { compose } from '../packages/story/composer';
import { content, type SceneId } from '../packages/story/content';
import { evaluate } from '../packages/rules';
import { ObservationSchema } from '../packages/contracts';
import { advertisingProfile } from '../packages/story/advertising-profile';
import {
  copyMatrixCases,
  copyMatrixCaseById,
  copyMatrixCatalog,
  MATRIX_AXIS_NAMES,
  MATRIX_CASE_COUNT,
  supplementalCopyCatalog,
  supplementalCopyCases,
} from '../tests/copy-matrix-catalog';

const args = process.argv.slice(2);
let out = '/tmp/peach-copy-matrix';
let replay: string | undefined;
for (let index = 0; index < args.length; index++) {
  if (args[index] === '--out' && args[index + 1]) out = args[++index];
  else if (args[index] === '--case' && args[index + 1]) replay = args[++index];
  else if (args[index] === '--help') {
    console.log(
      'node --import tsx scripts/audit-copy-matrix.ts [--out /absolute/directory] [--case device__locale__network__permission__retention]\nAll inputs are fictional. No probes, network requests or model calls run. --case prints the original inputs, redacted inputs and actual outputs.',
    );
    process.exit(0);
  } else throw new Error(`Unknown or incomplete argument: ${args[index]}`);
}
const scenes = Object.keys(content.scenes) as SceneId[];
function renderCase(item: ReturnType<typeof copyMatrixCaseById>) {
  const findings = evaluate(item.observations);
  return Object.fromEntries(
    scenes.map((scene) => {
      const block = compose(scene, item.observations, findings, undefined, {
        mode: 'standard',
        seed: item.seed,
      });
      return [
        scene,
        { lines: block.lines, findings: block.findings, narrationSource: block.narrationSource },
      ];
    }),
  ) as Record<SceneId, { lines: string[]; findings: typeof findings; narrationSource: string }>;
}
if (replay) {
  const item = copyMatrixCaseById(replay);
  console.log(
    JSON.stringify(
      {
        fictional: true,
        ...item,
        scenes: renderCase(item),
        advertising: advertisingProfile(item.observations),
      },
      null,
      2,
    ),
  );
  process.exit(0);
}

const directory = resolve(out);
await mkdir(directory, { recursive: true });
const caseStream = createWriteStream(resolve(directory, 'case.jsonl'), { encoding: 'utf8' });
const supplementalStream = createWriteStream(resolve(directory, 'supplemental-case.jsonl'), {
  encoding: 'utf8',
});
for (const stream of [caseStream, supplementalStream])
  stream.on('error', (error) => {
    console.error(error);
    process.exitCode = 1;
  });
async function append(stream: ReturnType<typeof createWriteStream>, value: string) {
  if (!stream.write(value)) await once(stream, 'drain');
}
async function finish(stream: ReturnType<typeof createWriteStream>) {
  stream.end();
  await once(stream, 'finish');
}
type Occurrence = { caseId: string; scene: string; line: number };
type UniqueText = { id: string; text: string; count: number; examples: Occurrence[] };
const paragraphs = new Map<string, UniqueText>();
const pairs = new Map<string, UniqueText>();
const summaries = new Map<string, UniqueText>();
function remember(map: Map<string, UniqueText>, prefix: string, text: string, example: Occurrence) {
  let item = map.get(text);
  if (!item) {
    item = {
      id: `${prefix}${String(map.size + 1).padStart(6, '0')}`,
      text,
      count: 0,
      examples: [],
    };
    map.set(text, item);
  }
  item.count++;
  if (
    item.examples.length < 3 &&
    !item.examples.some((value) => value.caseId === example.caseId && value.scene === example.scene)
  )
    item.examples.push(example);
}
type Issue = { kind: string; count: number; text?: string; examples: Occurrence[] };
const issues = new Map<string, Issue>();
function issue(kind: string, example: Occurrence, text?: string) {
  const key = `${kind}\n${text ?? ''}`;
  const item = issues.get(key) ?? {
    kind,
    count: 0,
    ...(text === undefined ? {} : { text }),
    examples: [],
  };
  item.count++;
  if (item.examples.length < 8) item.examples.push(example);
  issues.set(key, item);
}
const longParagraphs = new Map<string, UniqueText>();
const findingHits: Record<string, number> = {},
  claimHits: Record<string, number> = {},
  confidenceHits: Record<string, number> = {};
const probeStatuses: Record<string, Record<string, number>> = {};
const advertisingTagHits: Record<string, number> = {};
const addHit = (target: Record<string, number>, key: string) => {
  target[key] = (target[key] ?? 0) + 1;
};
function auditText(text: string, example: Occurrence) {
  if (typeof text !== 'string' || !text.trim()) issue('empty-paragraph', example);
  if (
    /\{[A-Za-z][A-Za-z0-9_]*(?:\|[^}]+)?\}|\b(?:undefined|null|NaN|Infinity)\b|\[object Object\]/.test(
      text,
    )
  )
    issue('unresolved-token', example, text);
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(text))
    issue('control-character', example, text);
  if (
    uiLocale === 'en' &&
    /\b1 (?:tags|experiments|attempts|observations|changes|logical processors)\b|[.!?][A-Z][a-z]{2,}/.test(
      text,
    )
  )
    issue('english-inflection-or-spacing', example, text);
  remember(paragraphs, 'P', text, example);
  if ([...text].length > 240) remember(longParagraphs, 'L', text, example);
}
let count = 0,
  supplementalCount = 0,
  chapterCount = 0,
  supplementalChapterCount = 0,
  totalParagraphs = 0;
const start = Date.now();
console.error(
  `Copy matrix: ${MATRIX_CASE_COUNT} fictional cases + ${supplementalCopyCatalog.length} directed boundaries × ${scenes.length} scenes; writing ${directory}`,
);
function* allCases() {
  yield* copyMatrixCases();
  yield* supplementalCopyCases();
}
for (const item of allCases()) {
  const supplemental = item.id.startsWith('edge__');
  if (supplemental) supplementalCount++;
  else count++;
  for (const [key, observation] of Object.entries(item.observations)) {
    addHit((probeStatuses[key] ??= {}), observation.status);
    const checked = ObservationSchema.safeParse(observation);
    if (!checked.success)
      issue(
        'invalid-observation',
        { caseId: item.id, scene: key, line: -1 },
        checked.error.issues.map((entry) => `${entry.path.join('.')}: ${entry.message}`).join('; '),
      );
  }
  const outputs = renderCase(item);
  const advertising = advertisingProfile(item.observations);
  await append(
    supplemental ? supplementalStream : caseStream,
    JSON.stringify({
      fictional: true,
      category: supplemental ? 'supplemental' : 'matrix',
      id: item.id,
      axes: item.axes,
      seed: item.seed,
      scenes: outputs,
      advertising,
    }) + '\n',
  );
  for (const [scene, block] of Object.entries(outputs)) {
    if (supplemental) supplementalChapterCount++;
    else chapterCount++;
    const seen = new Set<string>();
    if (!block.lines.length) issue('empty-scene', { caseId: item.id, scene, line: -1 });
    block.lines.forEach((text, line) => {
      const example = { caseId: item.id, scene, line };
      totalParagraphs++;
      auditText(text, example);
      if (seen.has(text)) issue('duplicate-paragraph-in-scene', example, text);
      seen.add(text);
      if (line > 0) remember(pairs, 'T', block.lines[line - 1] + '\n\n' + text, example);
    });
  }
  for (const finding of outputs.summary.findings) {
    addHit(findingHits, finding.id);
    addHit(claimHits, finding.claimKey);
    addHit(confidenceHits, finding.confidence?.level ?? 'ungraded');
    const card = (content.findings as Record<string, { title: string; body: string }>)[
      finding.claimKey
    ];
    if (card)
      [card.title, card.body].forEach((text, line) =>
        auditText(text, { caseId: item.id, scene: `finding:${finding.claimKey}`, line }),
      );
    else
      issue('missing-finding-copy', {
        caseId: item.id,
        scene: `finding:${finding.claimKey}`,
        line: -1,
      });
  }
  const adLines = [
    advertising.summary,
    ...advertising.tags.flatMap((tag) => [tag.title, tag.evidence, tag.reason, tag.caveat]),
    ...advertising.recommendations.flatMap((recommendation) => [
      recommendation.title,
      recommendation.body,
    ]),
  ];
  advertising.tags.forEach((tag) => addHit(advertisingTagHits, tag.id));
  adLines.forEach((text, line) => auditText(text, { caseId: item.id, scene: 'advertising', line }));
  remember(summaries, 'S', outputs.summary.lines.join('\n\n'), {
    caseId: item.id,
    scene: 'summary',
    line: 0,
  });
  if (!supplemental && (count % 3000 === 0 || count === MATRIX_CASE_COUNT))
    console.error(`Rendered ${count}/${MATRIX_CASE_COUNT} cases (${chapterCount} scenes).`);
}
await finish(caseStream);
await finish(supplementalStream);
const allOffCase = copyMatrixCaseById('desktop__zh-shanghai__domestic-split__none__live');
const advertisingAllOff = advertisingProfile(allOffCase.observations, {
  hardware: false,
  locale: false,
  network: false,
});
await writeFile(
  resolve(directory, 'advertising-all-off.json'),
  JSON.stringify(
    {
      fictional: true,
      caseId: allOffCase.id,
      enabled: { hardware: false, locale: false, network: false },
      profile: advertisingAllOff,
    },
    null,
    2,
  ) + '\n',
);
if (advertisingAllOff.tags.length)
  issue('advertising-all-off-retains-tags', {
    caseId: allOffCase.id,
    scene: 'advertising-all-off',
    line: -1,
  });
advertisingAllOff.recommendations.forEach((item, line) => {
  auditText(item.title, { caseId: allOffCase.id, scene: 'advertising-all-off', line: line * 2 });
  auditText(item.body, { caseId: allOffCase.id, scene: 'advertising-all-off', line: line * 2 + 1 });
});
auditText(advertisingAllOff.summary, {
  caseId: allOffCase.id,
  scene: 'advertising-all-off',
  line: 0,
});
async function writeReview(
  name: string,
  title: string,
  map: Map<string, UniqueText>,
  description: string,
) {
  const stream = createWriteStream(resolve(directory, name), { encoding: 'utf8' });
  stream.on('error', (error) => {
    console.error(error);
    process.exitCode = 1;
  });
  await append(
    stream,
    `# ${title}\n\n全部输入均为虚构测试数据，不是真实访客记录。${description}\n\n可用 \`node --import tsx scripts/audit-copy-matrix.ts --case ID\` 重放样例及原始输入。\n\n`,
  );
  for (const item of map.values()) {
    await append(
      stream,
      `## ${item.id} · 出现 ${item.count} 次\n\n${item.examples.map((sample) => `- \`${sample.caseId}\` · ${sample.scene} · 段落 ${sample.line + 1}`).join('\n')}\n\n${item.text}\n\n`,
    );
  }
  await finish(stream);
}
await writeReview(
  'paragraphs.md',
  '去重段落审读',
  paragraphs,
  '按实际输出原文去重，保留次数与最多三个可重放样例；不是只审核模板源文件。',
);
await writeReview(
  'adjacent-pairs.md',
  '相邻段落与转场审读',
  pairs,
  '保留同一章节中相邻的两段，便于检查重复、先后指代与衔接。',
);
await writeReview(
  'summaries.md',
  '去重完整收尾审读',
  summaries,
  '每条均是 compose("summary") 的完整实际输出，未截断。',
);
await writeReview(
  'long-paragraphs.md',
  '较长段落审读候选',
  longParagraphs,
  '长度超过 240 个 Unicode 字符只是人工审读候选，不计作错误，也不等于“AI 味”。',
);
const summary = {
  fictional: true,
  generatedAt: new Date().toISOString(),
  locale: uiLocale,
  contentVersion: content.boot.version,
  scope:
    'Exhaustive Cartesian product of this finite catalog, not every possible browser value, model output or live UX state. Standard-mode composition only; no network or AI requests.',
  axes: Object.fromEntries(
    MATRIX_AXIS_NAMES.map((axis) => [
      axis,
      {
        count: copyMatrixCatalog[axis].length,
        variants: copyMatrixCatalog[axis].map(({ id, label }) => ({ id, label })),
      },
    ]),
  ),
  expectedCases: MATRIX_CASE_COUNT,
  cases: count,
  expectedSupplementalCases: supplementalCopyCatalog.length,
  supplementalCases: supplementalCount,
  supplementalCatalog: supplementalCopyCatalog.map(
    ({ id, label, expectedFindings, absentFindings, expectedClaims, expectedAdvertisingTags }) => ({
      id,
      label,
      expectedFindings,
      absentFindings,
      expectedClaims,
      expectedAdvertisingTags,
    }),
  ),
  totalCases: count + supplementalCount,
  scenesPerCase: scenes.length,
  chapters: chapterCount,
  supplementalChapters: supplementalChapterCount,
  totalChapters: chapterCount + supplementalChapterCount,
  totalParagraphs,
  uniqueParagraphs: paragraphs.size,
  uniqueAdjacentPairs: pairs.size,
  uniqueSummaries: summaries.size,
  longParagraphCandidates: longParagraphs.size,
  findingHits,
  claimHits,
  confidenceHits,
  probeStatuses,
  advertisingTagHits,
  anomalyCount: [...issues.values()].reduce((sum, item) => sum + item.count, 0),
  anomalies: [...issues.values()],
  durationMs: Date.now() - start,
  artifacts: [
    'case.jsonl',
    'supplemental-case.jsonl',
    'paragraphs.md',
    'adjacent-pairs.md',
    'summaries.md',
    'long-paragraphs.md',
    'advertising-all-off.json',
  ],
};
await writeFile(resolve(directory, 'summary.json'), JSON.stringify(summary, null, 2) + '\n');
console.error(
  `Done: ${count} matrix cases + ${supplementalCount} boundaries, ${paragraphs.size} paragraphs, ${pairs.size} transitions, ${summary.anomalyCount} objective anomalies. See ${resolve(directory, 'summary.json')}`,
);
if (summary.anomalyCount > 0) process.exitCode = 1;
