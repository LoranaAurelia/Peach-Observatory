import { test } from 'node:test';
import assert from 'node:assert/strict';
import { indexedDB } from 'fake-indexeddb';
import { newId, type Finding, type Observation, type Session } from '../packages/contracts';
import {
  ClaimConfidenceSchema,
  confidenceCopy,
  makeConfidence,
} from '../packages/rules/confidence';
import { checkpointSession } from '../packages/story/privacy';
import { CheckpointRepository } from '../apps/web/src/recovery/repository';

Object.defineProperty(globalThis, 'indexedDB', { value: indexedDB });
const observation = (
  probeId: string,
  value: unknown,
  sensitivity: Observation['sensitivity'] = 'ordinary',
): Observation => ({
  id: `confidence:${probeId}`,
  probeId,
  value,
  sensitivity,
  status: 'ok',
  scope: 'client_local',
  source: 'fixture',
  observedAt: new Date().toISOString(),
  durationMs: 1,
  snapshotId: 'confidence',
  semantics: 'reported',
});
const finding = (ids: string[]): Finding => ({
  id: 'confidence-fixture',
  assessment: 'consistent',
  strength: 'strong',
  evidenceIds: ids,
  ruleVersion: '1',
  claimKey: 'confidence-fixture',
  confidence: makeConfidence('conditional', ids, ['这些采样来自同一环境。'], ['环境可能被模拟。']),
});
function fixture(observations: Observation[], conclusion: Finding): Session {
  return {
    id: newId(),
    epoch: 1,
    createdAt: Date.now(),
    expiresAt: Date.now() + 60000,
    stage: 'review',
    localIndex: 4,
    mode: 'standard',
    observations: Object.fromEntries(observations.map((item) => [item.probeId, item])),
    findings: [conclusion],
    history: [
      {
        id: newId(),
        scene: 'identity',
        observations,
        findings: [conclusion],
        lines: ['保留的历史正文。'],
        narrationSource: 'template',
        snapshotId: 'confidence',
        durationMs: 1,
      },
    ],
    checkpointEnabled: true,
    networkConsent: true,
    aiEverSent: false,
    cleanup: [],
    closed: false,
    seed: 1,
    viewport: { following: true },
  };
}

test('confidence retains readable metadata when all of its supporting observations survive redaction', () => {
  const platform = observation('platform', 'Linux'),
    conclusion = finding([platform.id]);
  const saved = checkpointSession(fixture([platform], conclusion));
  assert.deepEqual(saved.findings[0].confidence, conclusion.confidence);
  assert.deepEqual(saved.history[0].findings[0].confidence, conclusion.confidence);
});

test('redaction downgrades mixed or unavailable evidence and removes its old conditions and counter-evidence', () => {
  const platform = observation('platform', 'Linux');
  const geo = observation(
    'geolocation',
    { latitude: 31.23456789, longitude: 121.98765432, accuracy: 10 },
    'sensitive',
  );
  const conclusion = finding([platform.id, geo.id]);
  conclusion.confidence!.conditions = ['PRIVATE_DERIVED_LOCATION'];
  conclusion.confidence!.counterEvidence = ['PRIVATE_DERIVED_CAMERA'];
  const original = fixture([platform, geo], conclusion),
    before = structuredClone(original);
  const saved = checkpointSession(original);
  for (const retained of [saved.findings[0], saved.history[0].findings[0]]) {
    assert.deepEqual(
      retained.confidence,
      makeConfidence('unknown', [platform.id], [confidenceCopy.redacted]),
    );
  }
  assert.doesNotMatch(JSON.stringify(saved), /PRIVATE_DERIVED_|31\.23456789|121\.98765432/);
  assert.deepEqual(original, before, 'checkpointing cannot rewrite the live conclusion');
  const stale = observation('platform', 'Linux');
  stale.status = 'error';
  assert.deepEqual(
    checkpointSession(fixture([stale], finding([stale.id]))).findings[0].confidence,
    makeConfidence('unknown', [], [confidenceCopy.redacted]),
  );
});

test('legacy findings remain ungraded and malformed confidence is not persisted', () => {
  const platform = observation('platform', 'Linux'),
    conclusion = finding([platform.id]);
  delete conclusion.confidence;
  assert.equal(
    checkpointSession(fixture([platform], conclusion)).findings[0].confidence,
    undefined,
  );
  const malformed = {
    ...conclusion,
    confidence: {
      level: 'certain',
      evidenceIds: [platform.id],
      conditions: [],
      counterEvidence: [],
    },
  } as unknown as Finding;
  assert.equal(checkpointSession(fixture([platform], malformed)).findings[0].confidence, undefined);
  assert.equal(
    ClaimConfidenceSchema.safeParse({
      ...finding([platform.id]).confidence,
      conditions: ['隐藏\u202e文字'],
    }).success,
    false,
  );
  for (const level of ['conflict', 'possible', 'likely', 'conditional', 'observed'])
    assert.equal(
      ClaimConfidenceSchema.safeParse({
        level,
        evidenceIds: [],
        conditions: [],
        counterEvidence: [],
      }).success,
      false,
    );
  assert.ok(ClaimConfidenceSchema.safeParse(makeConfidence('unknown', [])).success);
});

test('the actual IndexedDB checkpoint schema restores confidence metadata and its redaction downgrade', async () => {
  const repository = new CheckpointRepository();
  await repository.open();
  try {
    const platform = observation('platform', 'Linux'),
      gps = observation('geolocation', { latitude: 31, longitude: 121 }, 'sensitive');
    const session = fixture([platform, gps], finding([platform.id, gps.id]));
    assert.ok(await repository.claim(session, true));
    const restored = await repository.load();
    assert.equal(restored.status, 'candidate');
    if (restored.status === 'candidate') {
      assert.deepEqual(
        restored.session.findings[0].confidence,
        makeConfidence('unknown', [platform.id], [confidenceCopy.redacted]),
      );
      assert.deepEqual(
        restored.session.history[0].findings[0].confidence,
        restored.session.findings[0].confidence,
      );
    }
  } finally {
    repository.close();
  }
});
