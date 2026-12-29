import test from 'node:test';
import assert from 'node:assert/strict';
import { replyLabel } from '../apps/web/src/player/reply-label';

test('reading replies vary by session but remain stable across re-renders and adjacent pages differ', () => {
  const labels = new Set(
    Array.from({ length: 32 }, (_, seed) => replyLabel('locale', 'reading', 0, seed, 'block')),
  );
  assert.ok(labels.size >= 4);
  assert.equal(
    replyLabel('locale', 'reading', 0, 12, 'block'),
    replyLabel('locale', 'reading', 0, 12, 'block'),
  );
  for (let page = 1; page < 15; page++)
    assert.notEqual(
      replyLabel('locale', 'more', page, 12, 'block'),
      replyLabel('locale', 'more', page - 1, 12, 'block'),
    );
});
test('report reply choices refer to reading a report rather than explaining freshly collected data', () => {
  for (const scene of ['summary', 'permissions_summary'])
    for (const phase of ['reading', 'more'] as const)
      for (let seed = 0; seed < 24; seed++)
        assert.doesNotMatch(
          replyLabel(scene, phase, seed % 6, seed, 'block'),
          /这些是什么|怎么看出来|这里有什么/,
        );
});
