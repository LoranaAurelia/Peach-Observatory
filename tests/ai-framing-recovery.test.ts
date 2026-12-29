import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  newId,
  type Session,
  type Observation,
  type HistoryBlock,
  type Narration,
} from '../packages/contracts';
import { content } from '../packages/story/content';
import { RULE_VERSION, evaluate } from '../packages/rules';
import { compose } from '../packages/story/composer';
import { checkpointSession, shareReport } from '../packages/story/privacy';
import { restoreHistoryCopy } from '../apps/web/src/recovery/history-copy';
import { CheckpointRepository } from '../apps/web/src/recovery/repository';
import { IDBFactory } from 'fake-indexeddb';

const intro = '咱把你选择过的线索收成这一页。';
const outro = '这份观察留给你慢慢核对，咱就在这里。';
const discardedAnalysis = '咱猜这台相机支持很高的画面尺寸，这段旧分析应当随原始设置一起移除。';
const observation = (probeId: string, value: unknown, sensitive = false): Observation => ({
  id: newId(),
  probeId,
  value,
  status: 'ok',
  scope: sensitive ? 'permission.camera' : 'client_local',
  source: 'isolated fixture',
  observedAt: new Date().toISOString(),
  snapshotId: newId(),
  durationMs: 1,
  semantics: 'reported',
  sensitivity: sensitive ? 'sensitive' : 'ordinary',
});
function fixture(): Session {
  const observations = {
    platform: observation('platform', 'Linux'),
    camera: observation(
      'camera',
      { tracks: [{ kind: 'video', width: 4096, height: 2160 }], tracksStopped: true },
      true,
    ),
  };
  const sceneIds = ['summary', 'permissions_summary'] as const;
  // These are previously accepted history blocks; recovery must not preserve
  // their factual middle merely because the two framing lines are readable.
  const history: HistoryBlock[] = sceneIds.map((scene) => ({
    ...compose(scene, observations, evaluate(observations)),
    lines: [intro, discardedAnalysis, outro],
    narrationSource: 'ai',
  }));
  const aiNarration: Narration = {
    scenes: sceneIds.map((sceneId) => ({
      sceneId,
      intro,
      outro,
      factRefs: [],
      findingRefs: [],
      analysis: [{ text: discardedAnalysis, factRefs: ['permissionSummary'], findingRefs: [] }],
    })),
  };
  return {
    id: newId(),
    epoch: 1,
    createdAt: Date.now(),
    expiresAt: Date.now() + 60000,
    stage: 'summary',
    localIndex: 4,
    mode: 'ai',
    history,
    observations,
    findings: evaluate(observations),
    checkpointEnabled: true,
    networkConsent: false,
    aiEverSent: true,
    aiNarration,
    cleanup: [],
    closed: false,
    seed: 1,
    viewport: { following: false, anchorId: history[0].id, offsetPx: 24 },
    ruleVersion: RULE_VERSION,
    contentVersion: content.boot.version,
  };
}

test('checkpoint redaction retains safe summary framing but replaces analysis and counts with retained evidence', () => {
  const session = fixture(),
    original = structuredClone(session);
  const saved = checkpointSession(session);
  assert.equal(saved.observations.camera.value, undefined);
  for (const block of saved.history) {
    assert.equal(block.lines[0], intro);
    assert.equal(block.lines.at(-1), outro);
    assert.ok(!block.lines.includes(discardedAnalysis));
    assert.equal(
      block.narrationSource,
      'template',
      'a regenerated factual body must not be labeled full AI analysis',
    );
    assert.equal(block.narrationFallback, 'restored');
    assert.match(
      block.lines.join('\n'),
      block.scene === 'summary'
        ? /(?:记录里有 1 项实验试过|试过的 1 项实验|记录里的 1 项实验)/
        : /(?:记录里有 1 项实验试过|试过的 1 项实验|记录里的 1 项实验)/,
    );
    if (block.scene === 'summary') assert.match(block.lines.join('\n'), /当前能看到读数的有 1 项/);
    else assert.match(block.lines.join('\n'), /目前没有可用读数。/);
    assert.ok(!block.lines.join('\n').includes('4096'));
  }
  assert.ok(saved.aiNarration!.scenes.every((scene) => !scene.analysis));
  assert.deepEqual(session, original, 'saving must not rewrite the still-open live report');
});

test('refresh recomputes live counts while preserving already-retained AI ending and anchors', () => {
  const saved = checkpointSession(fixture());
  const restored = restoreHistoryCopy(saved);
  for (let index = 0; index < restored.history.length; index++) {
    const block = restored.history[index];
    assert.equal(block.id, saved.history[index].id);
    assert.equal(block.snapshotId, saved.history[index].snapshotId);
    assert.equal(block.lines[0], intro);
    assert.equal(block.lines.at(-1), outro);
    assert.equal(block.narrationSource, 'template');
    assert.equal(block.narrationFallback, 'restored');
    if (block.scene === 'summary') assert.match(block.lines.join('\n'), /当前能看到读数的有 1 项/);
    else assert.match(block.lines.join('\n'), /目前没有可用读数。/);
  }
  assert.equal(saved.viewport.anchorId, saved.history[0].id);
});

test('legacy accepted summary framing survives count refresh without retaining its former analysis', () => {
  const session = fixture();
  session.observations.camera = {
    ...session.observations.camera,
    value: undefined,
    reasonCode: 'omitted_on_restore',
  };
  for (const block of session.history)
    block.observations = block.observations.map((o) =>
      o.probeId === 'camera' ? session.observations.camera : o,
    );
  const restored = restoreHistoryCopy(session);
  assert.ok(
    restored.history.every((block) => block.lines[0] === intro && block.lines.at(-1) === outro),
  );
  assert.ok(restored.history.every((block) => !block.lines.includes(discardedAnalysis)));
});

test('factual, malformed or false cleanup framing is discarded instead of surviving redaction', () => {
  for (const unsafe of ['咱已经读到了 4096 像素的画面。', '咱已经删除全部记录。', 'undefined']) {
    const session = fixture();
    session.history[0].lines[0] = unsafe;
    const saved = checkpointSession(session);
    assert.notEqual(saved.history[0].lines[0], unsafe);
    assert.equal(saved.history[0].narrationSource, 'template');
    assert.notEqual(saved.history[0].narrationFallback, 'restored');
  }
});

test('redacted export retains the safe ending and never resurrects stripped analysis', () => {
  const report = shareReport(fixture());
  assert.ok(
    report.history.every((block) => block.lines[0] === intro && block.lines.at(-1) === outro),
  );
  assert.ok(report.history.every((block) => block.narrationSource === 'template'));
  assert.ok(!JSON.stringify(report).includes(discardedAnalysis));
  assert.equal(report.observations.camera.value, undefined);
});

test('the actual checkpoint schema retains framing provenance across a write and reload', async () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'indexedDB');
  Object.defineProperty(globalThis, 'indexedDB', { configurable: true, value: new IDBFactory() });
  const repository = new CheckpointRepository();
  try {
    await repository.open();
    assert.equal(await repository.claim(fixture(), true), true);
    const loaded = await repository.load();
    assert.equal(loaded.status, 'candidate');
    if (loaded.status !== 'candidate') return;
    assert.ok(loaded.session.history.every((block) => block.narrationFallback === 'restored'));
    assert.ok(
      restoreHistoryCopy(loaded.session).history.every((block) => block.lines.at(-1) === outro),
    );
    assert.ok(loaded.session.aiNarration!.scenes.every((scene) => !scene.analysis));
  } finally {
    repository.close();
    if (original) Object.defineProperty(globalThis, 'indexedDB', original);
    else Reflect.deleteProperty(globalThis, 'indexedDB');
  }
});
