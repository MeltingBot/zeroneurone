import { attachedReferentials } from '../db/storageSelect';
import { storageDb } from '../db/storageDatabase';
import { useDossierStore } from '../stores/dossierStore';
import { useTabStore } from '../stores/tabStore';

/**
 * The referentials a plugin reads for the dossier `dossierId`: those it is attached to (a row of theirs
 * copied into its graph, D2), and the one its DataLake view shows while the dossier is open — the
 * analyst opened it in this dossier. Showing one does not attach it: once the view leaves it, a plugin
 * reads it no more (unless attached).
 */
export async function readableReferentials(dossierId: string): Promise<{ id: string; name: string }[]> {
  const list = await attachedReferentials(dossierId);
  const shown = useTabStore.getState().dataLake;
  if (useDossierStore.getState().currentDossier?.id !== dossierId || shown?.kind !== 'referential') return list;
  if (list.some((r) => r.id === shown.id)) return list;
  const rec = await storageDb.referentials.get(shown.id);
  if (!rec) return list;
  return [...list, { id: rec.id, name: rec.name }].sort((a, b) => a.name.localeCompare(b.name));
}

/** Whether a plugin reads the referential `id` for the dossier `dossierId` (readableReferentials). */
export async function readsReferential(dossierId: string, id: string): Promise<boolean> {
  return (await readableReferentials(dossierId)).some((r) => r.id === id);
}
