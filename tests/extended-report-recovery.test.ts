import { test } from 'node:test';
import assert from 'node:assert/strict';
import { IDBFactory } from 'fake-indexeddb';
import { CheckpointRepository, MAX_BLOCK_PARAGRAPHS } from '../apps/web/src/recovery/repository';
import { compose } from '../packages/story/composer';
import { evaluate, RULE_VERSION } from '../packages/rules';
import { newId, type Observation, type ObservationMap, type Session } from '../packages/contracts';
import { content } from '../packages/story/content';

test('a complete multi-signal dossier survives an actual IndexedDB checkpoint and reload', async () => {
  const snapshotId = newId(),
    observedAt = new Date().toISOString();
  const row = (probeId: string, value: unknown): Observation => ({
    id: newId(),
    probeId,
    value,
    status: 'ok',
    scope: 'client_local',
    source: 'fixture',
    observedAt,
    snapshotId,
    durationMs: 1,
    semantics: 'reported',
    sensitivity: 'ordinary',
  });
  const observations: ObservationMap = {
    ua: row('ua', 'Mozilla/5.0 (Linux; Android 16; K) Chrome/140.0.0.0 Mobile Safari/537.36'),
    platform: row('platform', 'Linux armv8l'),
    input: row('input', { touchPoints: 5, coarse: true, fine: false, hover: false }),
    viewport: row('viewport', { width: 408, height: 786 }),
    languages: row('languages', ['zh-CN', 'zh']),
    timezone: row('timezone', 'Asia/Shanghai'),
    cpu: row('cpu', 8),
    memory: row('memory', 8),
    preferences: row('preferences', {
      dark: true,
      reducedMotion: false,
      highContrast: false,
      forcedColors: false,
      p3: true,
      hdr: false,
    }),
    webgl: row('webgl', {
      renderer: 'Adreno (TM) 740',
      vendor: 'Qualcomm',
      version: 'WebGL 2',
      maxTextureSize: 16384,
      maxVertexAttribs: 16,
    }),
    canvas: row('canvas', { first: 'same', second: 'same' }),
    privacy: row('privacy', { cookieEnabled: true, gpc: true, dnt: '1' }),
  };
  const history = [compose('summary', observations, evaluate(observations))];
  // A detailed but finite chapter must not become an incompatible recovery
  // record merely because its prose exceeds the old ten-paragraph allowance.
  const extended = compose('privacy', observations, evaluate(observations));
  extended.lines = Array.from({ length: 16 }, (_, i) => `这是第 ${i + 1} 段可独立阅读的线索分析。`);
  history.unshift(extended);
  const session: Session = {
    id: newId(),
    epoch: 1,
    createdAt: Date.now(),
    expiresAt: Date.now() + 60000,
    stage: 'summary',
    localIndex: 4,
    mode: 'standard',
    history,
    observations,
    findings: evaluate(observations),
    checkpointEnabled: true,
    networkConsent: false,
    aiEverSent: false,
    cleanup: [],
    closed: false,
    seed: 1,
    viewport: { following: false },
    ruleVersion: RULE_VERSION,
    contentVersion: content.boot.version,
  };
  const original = Object.getOwnPropertyDescriptor(globalThis, 'indexedDB');
  Object.defineProperty(globalThis, 'indexedDB', { configurable: true, value: new IDBFactory() });
  const repository = new CheckpointRepository();
  try {
    await repository.open();
    assert.equal(await repository.claim(session, true), true);
    const loaded = await repository.load();
    assert.equal(loaded.status, 'candidate');
    if (loaded.status !== 'candidate') return;
    assert.equal(loaded.session.history[0].lines.length, 16);
    assert.equal(loaded.session.history[1].scene, 'summary');
    assert.ok(loaded.session.history.every((b) => b.lines.length <= MAX_BLOCK_PARAGRAPHS));
  } finally {
    repository.close();
    if (original) Object.defineProperty(globalThis, 'indexedDB', original);
    else Reflect.deleteProperty(globalThis, 'indexedDB');
  }
});
