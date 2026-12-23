import { useDossierStore, useHistoryStore } from '../stores';
import type { Element, Link } from '../types';
import type { ReplacePlan } from './graphReplace';

/**
 * Write a replacement plan to the graph in one go, undoable as one action.
 * Items gone since the plan was made are left out. Returns the occurrences replaced.
 */
export async function applyReplacePlan(plan: ReplacePlan): Promise<number> {
  const store = useDossierStore.getState();
  const written = await store.updateEach(
    plan.elements.map((c) => ({ id: c.id, changes: c.after })),
    plan.links.map((c) => ({ id: c.id, changes: c.after })),
  );
  const elementIds = new Set(written.elementIds);
  const linkIds = new Set(written.linkIds);
  const elements = plan.elements.filter((c) => elementIds.has(c.id));
  const links = plan.links.filter((c) => linkIds.has(c.id));
  if (elements.length === 0 && links.length === 0) return 0;
  useHistoryStore.getState().pushAction({
    type: 'update-each',
    undo: {
      bulkElements: elements.map((c) => ({ id: c.id, changes: c.before as Partial<Element> })),
      bulkLinks: links.map((c) => ({ id: c.id, changes: c.before as Partial<Link> })),
    },
    redo: {
      bulkElements: elements.map((c) => ({ id: c.id, changes: c.after as Partial<Element> })),
      bulkLinks: links.map((c) => ({ id: c.id, changes: c.after as Partial<Link> })),
    },
  });
  return [...elements, ...links].reduce((n, c) => n + c.count, 0);
}
