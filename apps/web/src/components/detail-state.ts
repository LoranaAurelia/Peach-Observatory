import { writable } from 'svelte/store';
import type { Observation } from '../../../../packages/contracts';
import { CopyFeedback, maskedObservationText, type CopyStatus } from './detail-copy';

export interface DetailViewState {
  tab: 'raw' | 'explain';
  reveal: boolean;
  copyStatus: CopyStatus;
  manualCopy: boolean;
}
const initial = (): DetailViewState => ({ tab: 'explain', reveal: false, copyStatus: 'idle', manualCopy: false });

// The selected chapter owns this state, independently of its inline or sidebar
// component. Layout changes must not cancel a copy or reset the active tab.
export class DetailState {
  readonly store = writable<DetailViewState>(initial());
  private blockId?: string;
  private feedback: CopyFeedback;

  constructor(write?: (text: string, signal: AbortSignal) => Promise<boolean>) {
    this.feedback = new CopyFeedback(copyStatus => {
      this.store.update(state => ({ ...state, copyStatus,
        manualCopy: copyStatus === 'failed' ? true
          : copyStatus === 'pending' || copyStatus === 'copied' ? false : state.manualCopy }));
    }, write);
  }
  select(blockId: string) {
    if (this.blockId === blockId) return;
    this.close();
    this.blockId = blockId;
  }
  close() {
    this.blockId = undefined;
    this.feedback.reset();
    this.store.set(initial());
  }
  setTab(tab: DetailViewState['tab']) {
    this.store.update(state => ({ ...state, tab }));
  }
  toggleReveal() {
    this.store.update(state => ({ ...state, reveal: !state.reveal }));
  }
  copy(observations: Observation[]) {
    return this.feedback.copy(maskedObservationText(observations));
  }
}
