import type * as Y from 'yjs';
import { storageDb } from '../db/storageDatabase';
import { storage } from '../db/storage';
import { rehydrateElement } from '../db/repositories/elementRepository';
import { rehydrateLink } from '../db/repositories/linkRepository';
import { getYMaps } from '../types/yjs';
import { elementToYMap, linkToYMap, updateElementYMap, updateLinkYMap } from './yjs';
import type { DossierId, Element, Link } from '../types';

/**
 * Elements and links written to a dossier's copy (StorageAdapter) without its
 * Y.Doc — by a plugin, through the repositories — carried into the Y.Doc, the
 * reference. Only the fields the write changed: an entry already in the Y.Doc
 * keeps the others, which may hold a newer edit (yours, or a collaborator's
 * received while the dossier was closed). A row new to the Y.Doc goes in
 * whole; a row gone from the copy leaves it. Without this, the next opening of
 * a dossier that already had a Y.Doc dropped these rows from the copy
 * (reconcileDexieMirror).
 */

export interface RowRef {
  table: 'elements' | 'links';
  id: string;
  /** Fields the write changed; null: the whole row (a creation, a full write). */
  fields: string[] | null;
}

function pick<T extends object>(row: T, fields: string[]): Partial<T> {
  const out: Partial<T> = {};
  for (const f of fields) if (f in row) (out as Record<string, unknown>)[f] = (row as Record<string, unknown>)[f];
  return out;
}

/** Writes these rows, as the copy holds them now, into the Y.Doc, in one transaction. */
export async function pushRowsToYDoc(ydoc: Y.Doc, dossierId: DossierId, rows: RowRef[]): Promise<void> {
  if (rows.length === 0) return;
  const d = storage().dossier(dossierId);
  const of = (table: RowRef['table']) => rows.filter((r) => r.table === table);
  const [elements, links] = await Promise.all([d.elements.getMany(of('elements').map((r) => r.id)), d.links.getMany(of('links').map((r) => r.id))]);
  const maps = getYMaps(ydoc);
  ydoc.transact(() => {
    of('elements').forEach((ref, i) => {
      const stored = elements[i];
      if (!stored) return void maps.elements.delete(ref.id);
      const row = rehydrateElement(stored);
      const entry = maps.elements.get(ref.id);
      if (entry === undefined || ref.fields === null) maps.elements.set(ref.id, elementToYMap(row));
      else updateElementYMap(entry as Y.Map<unknown>, pick(row, ref.fields) as Partial<Element>, ydoc);
    });
    of('links').forEach((ref, i) => {
      const stored = links[i];
      if (!stored) return void maps.links.delete(ref.id);
      const row = rehydrateLink(stored);
      const entry = maps.links.get(ref.id);
      if (entry === undefined || ref.fields === null) maps.links.set(ref.id, linkToYMap(row));
      else updateLinkYMap(entry as Y.Map<unknown>, pick(row, ref.fields) as Partial<Link>, ydoc);
    });
  });
}

/** Rows written to a closed dossier, waiting for its next opening; fields of successive writes add up. */
export async function markPending(dossierId: DossierId, rows: RowRef[]): Promise<void> {
  if (rows.length === 0) return;
  await storageDb.transaction('rw', storageDb.pendingRows, async () => {
    for (const ref of rows) {
      const before = await storageDb.pendingRows.get([dossierId, ref.table, ref.id]);
      const fields = before === undefined ? ref.fields : before.fields === null || ref.fields === null ? null : [...new Set([...before.fields, ...ref.fields])];
      await storageDb.pendingRows.put({ dossierId, table: ref.table, id: ref.id, fields });
    }
  });
}

/** At a dossier's opening: carries its waiting rows into the Y.Doc, then forgets them. */
export async function applyPendingRows(ydoc: Y.Doc, dossierId: DossierId): Promise<number> {
  const pending = await storageDb.pendingRows.where('dossierId').equals(dossierId).toArray();
  if (pending.length === 0) return 0;
  await pushRowsToYDoc(ydoc, dossierId, pending);
  await storageDb.pendingRows.where('dossierId').equals(dossierId).delete();
  return pending.length;
}
