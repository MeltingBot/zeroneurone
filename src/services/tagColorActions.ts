import { useDossierStore, useHistoryStore } from '../stores';
import { planTagSetApply } from './tagSetApply';

/**
 * Set a tag's colour from its chip, for the open dossier only (its settings):
 * the tag family, shared by every dossier, is left as it is. Clearing it gives
 * the tag back its family's colour. The elements whose main tag it is can
 * then take the colour, in one undoable action.
 */
export async function setTagColor(tag: string, color: string | null): Promise<string[]> {
  await useDossierStore.getState().setDossierTagColor(tag, color);
  if (!color) return [];
  return planTagSetApply(useDossierStore.getState().elements, tag, { color, shape: null, icon: null }, []).visualIds;
}

/** Give the elements the colour, undoable as one action */
export async function recolorElements(ids: string[], color: string): Promise<void> {
  const store = useDossierStore.getState();
  const byId = new Map(store.elements.map((el) => [el.id, el]));
  const kept = ids.filter((id) => byId.has(id));
  if (kept.length === 0) return;
  const undo = kept.map((id) => ({ id, changes: { visual: { color: byId.get(id)!.visual.color } } as never }));
  await store.updateElements(kept, { visual: { color } } as never);
  useHistoryStore.getState().pushAction({
    type: 'update-bulk',
    undo: { bulkElements: undo },
    redo: { bulkCalls: [{ kind: 'elements' as const, ids: kept, changes: { visual: { color } } as never }] },
  });
}
