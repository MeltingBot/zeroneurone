/**
 * When a dossier's DataLake last changed on this device (Dossier.lakeChangedAt):
 * for a plugin that was not listening then (another tab, a backup paused, a
 * dossier closed). Not updatedAt: the dossier does not move up the list for a
 * write that leaves its graph alone. Local only, as importedFiles.
 */
import { db } from '../db/database';
import { useDossierStore } from '../stores/dossierStore';
import type { DossierId } from '../types';

export async function noteLakeChanged(dossierId: DossierId, at: Date): Promise<void> {
  if ((await db.dossiers.update(dossierId, { lakeChangedAt: at })) === 0) return;
  // Written into the store directly, not through updateDossier (which dates and syncs the dossier)
  useDossierStore.setState((state) => ({
    currentDossier: state.currentDossier?.id === dossierId ? { ...state.currentDossier, lakeChangedAt: at } : state.currentDossier,
    dossiers: state.dossiers.map((d) => (d.id === dossierId ? { ...d, lakeChangedAt: at } : d)),
  }));
}
