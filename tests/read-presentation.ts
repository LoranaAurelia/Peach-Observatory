import assert from 'node:assert/strict';
import { get } from 'svelte/store';
import type { Presenter } from '../apps/web/src/player/presentation';

/** A visitor explicitly continues each reading pause; never force-complete
 * the chapter in tests that depend on the normal acknowledgment flow. */
export function readPresentation(presenter: Presenter) {
  for (let steps = 0; steps < 100; steps++) {
    const phase = get(presenter.store).phase;
    if (phase === 'ready') return;
    if (phase === 'reading' || phase === 'more') presenter.continue(true);
    else presenter.skip();
  }
  assert.fail('the chapter did not finish after 100 explicit reading actions');
}
