/**
 * Files imported into a dossier, with their SHA-256: shown with the dossier,
 * to compare with the fingerprint noted at the export. Kept in IndexedDB
 * only (never exported, never shared).
 */
import { db } from '../db/database';
import { useDossierStore } from '../stores/dossierStore';
import type { DossierId, ImportedFile } from '../types';
import { sha256Hex } from './archiveIntegrity';

/** Adds `file` to the imported files of the dossier; null if its SHA-256 cannot be computed. */
export async function recordImportedFile(dossierId: DossierId, file: File): Promise<ImportedFile | null> {
  let sha256: string;
  try {
    sha256 = await sha256Hex(file);
  } catch {
    return null;
  }
  const entry: ImportedFile = { filename: file.name, sha256, importedAt: new Date() };
  const stored = await db.dossiers.get(dossierId);
  if (!stored) return entry;
  const importedFiles = [...(stored.importedFiles ?? []), entry];
  await db.dossiers.update(dossierId, { importedFiles });
  // Local field: written into the store directly, not through updateDossier
  // (which dates the dossier as modified and syncs the shared document)
  useDossierStore.setState((state) => ({
    currentDossier: state.currentDossier?.id === dossierId ? { ...state.currentDossier, importedFiles } : state.currentDossier,
    dossiers: state.dossiers.map((d) => (d.id === dossierId ? { ...d, importedFiles } : d)),
  }));
  return entry;
}

/** Forgets the imported files of the dossier: its content was replaced, they describe what is gone. */
export async function clearImportedFiles(dossierId: DossierId): Promise<void> {
  const stored = await db.dossiers.get(dossierId);
  if (!stored?.importedFiles) return;
  await db.dossiers.update(dossierId, { importedFiles: undefined });
  // Local field, as recordImportedFile writes it
  useDossierStore.setState((state) => ({
    currentDossier: state.currentDossier?.id === dossierId ? { ...state.currentDossier, importedFiles: undefined } : state.currentDossier,
    dossiers: state.dossiers.map((d) => (d.id === dossierId ? { ...d, importedFiles: undefined } : d)),
  }));
}
