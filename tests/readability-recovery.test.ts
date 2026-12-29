import { sessionLifetime } from './session-lifetime';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { get } from 'svelte/store';
import { newId, type Session } from '../packages/contracts';
import { content } from '../packages/story/content';
import { RULE_VERSION } from '../packages/rules';
import { compose } from '../packages/story/composer';
import { restoreHistoryCopy } from '../apps/web/src/recovery/history-copy';
import { SessionController } from '../apps/web/src/session';
import { shareReport } from '../packages/story/privacy';

const fixture = (): Session => ({
  id: newId(), epoch: 1, ...sessionLifetime(),
  stage: 'network_gate', localIndex: 4, mode: 'standard', history: [], observations: {},
  findings: [], checkpointEnabled: false, networkConsent: false, aiEverSent: false,
  cleanup: [], closed: false, seed: 1, viewport: { following: true }, ruleVersion: RULE_VERSION,
});
const engine = () => {
  const e = new SessionController();
  e.store.update(s => ({...s, initialized: true, session: fixture(), fast: true}));
  return e;
};

test('legacy copy upgrades without changing chapter evidence, order or scroll anchors', () => {
  const session = fixture();
  const block = {...compose('identity', {}, []), lines: ['让我看看。', '我先记下。'], narrationSource: 'ai' as const};
  session.history = [block];
  session.contentVersion = '0.11.0';
  session.viewport = {following: false, anchorId: block.id, offsetPx: 17};
  const result = restoreHistoryCopy(session);
  assert.equal(result.updated, true);
  const updated = result.history[0];
  assert.equal(updated.id, block.id);
  assert.equal(updated.snapshotId, block.snapshotId);
  assert.deepEqual(updated.observations, block.observations);
  assert.deepEqual(updated.findings, block.findings);
  assert.deepEqual(updated.lines, compose('identity', {}, [], undefined, {seed: 1}).lines);
  assert.equal(updated.narrationSource, 'template');
  assert.equal(updated.restored, true);
  assert.equal(session.viewport.anchorId, block.id);
  assert.deepEqual(session.history[0].lines, ['让我看看。', '我先记下。'], 'migration must not mutate the source snapshot');
});

test('current saved blank, malformed and wrong-voice copy is repaired while readable copy is preserved', () => {
  for (const lines of [[], ['   '], ['undefined'], ['我来看看。'], ['我们继续观察。']]) {
    const session = {...fixture(), contentVersion: content.boot.version,
      history: [{...compose('identity', {}, []), lines}]};
    const result = restoreHistoryCopy(session);
    assert.equal(result.updated, true);
    assert.ok(result.history[0].lines.every(line => line.trim()));
    assert.doesNotMatch(result.history[0].lines.join(''), /(?<!自)我|undefined/);
  }
  const block = compose('identity', {}, []);
  const result = restoreHistoryCopy({...fixture(), contentVersion: content.boot.version, history: [block]});
  assert.equal(result.updated, false);
  assert.deepEqual(result.history[0].lines, block.lines);
});

test('restoring old text updates the local copy without a new network or paid request', async () => {
  const e = engine(), session = {...fixture(), contentVersion: '0.11.0', history: [compose('identity', {}, [])]};
  session.history[0].lines = ['我来看看。'];
  e.store.update(s => ({...s, session: null, candidate: {status: 'candidate', session, savedAt: Date.now()}}));
  e.repo.load = async () => ({status: 'candidate', session, savedAt: Date.now()});
  e.repo.claim = async () => true;
  const original = globalThis.fetch;
  let requests = 0;
  globalThis.fetch = async () => {requests++; throw new Error('unexpected network request');};
  try {
    await e.restore();
    assert.equal(requests, 0);
    assert.equal(get(e.store).notice, content.recovery.copyUpdated);
    assert.equal(get(e.store).session?.contentVersion, content.boot.version);
    assert.doesNotMatch(get(e.store).session!.history[0].lines.join(''), /(?<!自)我/);
  } finally {globalThis.fetch = original; e.destroy();}
});

test('malformed HTTP 200 network responses become readable failures and remain exportable', async () => {
  const original = globalThis.fetch;
  try {
    for (const value of [{}, null, [], {family: 4}, {ip: '198.51.100.1', observedAt: 'invalid'}]) {
      const e = engine();
      globalThis.fetch = async () => new Response(JSON.stringify(value));
      try {
        await e.network(true);
        const session = get(e.store).session!;
        assert.equal(session.observations.network.status, 'error');
        assert.equal(session.observations.network.reasonCode, 'RESPONSE');
        assert.ok(Number.isFinite(Date.parse(session.observations.network.observedAt)));
        assert.ok(session.history[0].lines.every(line => line.trim()));
        assert.equal(session.history[0].narrationSource, 'template');
        assert.doesNotThrow(() => shareReport(session));
        assert.equal(get(e.store).busy, null);
      } finally {e.destroy();}
    }
  } finally {globalThis.fetch = original;}
});

test('cancelling local collection leaves a specific explanation and keeps the local stage resumable', () => {
  const e = engine();
  try {
    e.store.update(s => ({...s, busy: 'collecting', session: {...s.session!, stage: 'local'}}));
    e.cancel();
    assert.equal(get(e.store).notice, content.task.localCancelled);
    assert.equal(get(e.store).busy, null);
    assert.equal(get(e.store).session?.stage, 'local');
  } finally {e.destroy();}
});
