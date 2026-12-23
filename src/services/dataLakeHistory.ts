import { useHistoryStore } from '../stores/historyStore';
import type { LinkUpdate } from './importedPromotion';

/**
 * The graph links an add from the DataLake brought up to date (a group of
 * DataLake links already in the graph, grown since): one undo step that puts
 * their fields back, the same step redone.
 */
export function pushLinkUpdates(updated: readonly LinkUpdate[]): void {
  if (updated.length === 0) return;
  useHistoryStore.getState().pushAction({
    type: 'update-bulk',
    undo: { bulkLinks: updated.map((u) => ({ id: u.id, changes: u.before })) },
    redo: { bulkCalls: updated.map((u) => ({ kind: 'links' as const, ids: [u.id], changes: u.after })) },
  });
}
