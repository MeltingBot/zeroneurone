import { useDossierStore, useHistoryStore } from '../stores';
import type { Element, Link } from '../types';
import type { ReplacePlan } from './graphReplace';

/**
 * Write a replacement plan to the graph, undoable as one action. Items gone
 * since the plan was made are left out. Returns the occurrences replaced.
 */
export async function applyReplacePlan(plan: ReplacePlan): Promise<number> {
  const store = useDossierStore.getState();
  const elementIds = new Set(store.elements.map((el) => el.id));
  const linkIds = new Set(store.links.map((lk) => lk.id));
  const elements = plan.elements.filter((c) => elementIds.has(c.id));
  const links = plan.links.filter((c) => linkIds.has(c.id));
  if (elements.length === 0 && links.length === 0) return 0;

  const doneElements: typeof elements = [];
  const doneLinks: typeof links = [];
  try {
    for (const change of elements) {
      await store.updateElement(change.id, change.after);
      doneElements.push(change);
    }
    for (const change of links) {
      await store.updateLink(change.id, change.after);
      doneLinks.push(change);
    }
  } finally {
    // What was written can be undone, even when a write failed halfway
    if (doneElements.length || doneLinks.length) {
      useHistoryStore.getState().pushAction({
        type: 'update-bulk',
        undo: {
          bulkElements: doneElements.map((c) => ({ id: c.id, changes: c.before as Partial<Element> })),
          bulkLinks: doneLinks.map((c) => ({ id: c.id, changes: c.before as Partial<Link> })),
        },
        redo: {
          bulkCalls: [
            ...doneElements.map((c) => ({ kind: 'elements' as const, ids: [c.id], changes: c.after as Partial<Element> })),
            ...doneLinks.map((c) => ({ kind: 'links' as const, ids: [c.id], changes: c.after as Partial<Link> })),
          ],
        },
      });
    }
  }
  return [...doneElements, ...doneLinks].reduce((n, c) => n + c.count, 0);
}
