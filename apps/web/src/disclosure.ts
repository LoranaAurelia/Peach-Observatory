import type { Session, CleanupItem } from '../../../packages/contracts';
import { content } from '../../../packages/story/content';

// These are signs that a submission may have happened, not proof of delivery to
// the model provider. Checkpoint writes and HTTP requests cannot be atomic.
export function mayHaveSubmittedAi(session: Session): boolean {
  return session.aiEverSent || !!session.aiJob ||
    Object.keys(session.aiStages ?? {}).length > 0 || !!session.aiNarration?.scenes.length;
}
export function cleanupUnconfirmed(session: Session | null): boolean {
  return !!session?.cleanup.some(item => ['failed', 'unconfirmed'].includes(item.status));
}
export function clearConfirmation(session: Session | null, readOnly: boolean): string {
  return readOnly ? content.recovery.clearReadOnlyQuestion : cleanupUnconfirmed(session)
    ? content.recovery.clearUnconfirmedQuestion : content.recovery.clearQuestion;
}
export function cleanupStatus(item: CleanupItem): string {
  return item.resource === 'local' && item.status === 'unconfirmed'
    ? content.cleanup.localUnconfirmed
    : (content.cleanup as Record<string, string>)[item.status] ?? content.cleanup.unconfirmed;
}
