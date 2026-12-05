/**
 * What the repositories share: dates read back from IndexedDB, the dossier
 * marked as changed, rows of a dossier dropped by the Y.Doc sync.
 */
import type { Table } from 'dexie';
import { db } from '../database';
import type { DateRange, DossierId } from '../../types';

/** A row with its creation and update dates, which IndexedDB may give back as strings */
export function rehydrateTimestamps<T extends { createdAt: Date; updatedAt: Date }>(row: T): T {
  return { ...row, createdAt: new Date(row.createdAt), updatedAt: new Date(row.updatedAt) };
}

/** A date range read back from IndexedDB: its bounds as dates, its precision kept */
export function rehydrateDateRange(range: DateRange | null | undefined): DateRange | null {
  if (!range) return null;
  return {
    ...range,
    start: range.start ? new Date(range.start) : null,
    end: range.end ? new Date(range.end) : null,
  };
}

/** Marks the dossier as changed, for the dossier list */
export async function touchDossier(dossierId: DossierId): Promise<void> {
  await db.dossiers.update(dossierId, { updatedAt: new Date() });
}

/** Deletes the rows of a dossier whose id is not kept (deletions synced from the Y.Doc) */
export async function deleteDossierRowsNotIn<T extends { id: string; dossierId: DossierId }>(
  table: Table<T, string>,
  dossierId: DossierId,
  keepIds: readonly string[],
): Promise<void> {
  const keep = new Set(keepIds);
  const rows = await table.where({ dossierId }).toArray();
  const toDelete = rows.filter((row) => !keep.has(row.id)).map((row) => row.id);
  if (toDelete.length > 0) await table.where('id').anyOf(toDelete).delete();
}
