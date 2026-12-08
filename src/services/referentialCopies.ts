import { storageDb } from '../db/storageDatabase';
import type { DossierId, Element } from '../types';
import { copyOriginOf } from './importedPromotion';

/**
 * The copies of a referential's rows in a dossier's graph, as the registry keeps them
 * (docs/datalake-commun-v1.md §3.2): an entry per copy (`referentialCopies`, its `alignedAt`) and the
 * dossier's attachment to the referential (`dossierReferentials`, D2). What is authoritative is the graph
 * (the DataLake and DataLakeRef properties of its elements); the tables are a cache of `alignedAt`, made
 * at each copy (at 0), reconciled with the graph when the dossier opens, and aligned by the check of
 * referentialAlign.ts.
 */

/**
 * Rows of the referential `referentialId` just copied into the dossier's graph: their entries, aligned at
 * 0 (the row may have been read before a correction from another tab: the next opening checks the copy
 * once, §7), and the dossier attached to the referential if it was not (the first copy attaches it, D2).
 */
export async function recordCopies(dossierId: DossierId, referentialId: string, rowIds: readonly string[], at = Date.now()): Promise<void> {
  if (rowIds.length === 0) return;
  await storageDb.transaction('rw', [storageDb.dossierReferentials, storageDb.referentialCopies], async () => {
    await storageDb.referentialCopies.bulkPut(rowIds.map((rowId) => ({ dossierId, referentialId, rowId, alignedAt: 0 })));
    if (!(await storageDb.dossierReferentials.get([dossierId, referentialId]))) {
      await storageDb.dossierReferentials.put({ dossierId, referentialId, attachedAt: at });
    }
  });
}

/** What a reconciliation changed in the tables. */
export interface CopiesReconciled {
  added: number;
  removed: number;
  attached: number;
  detached: number;
}

/**
 * The dossier's entries and attachments brought in line with its graph (§3.2): a copy without an entry
 * gets one, aligned at 0 (checked once, §7); an entry without a copy goes; the dossier is attached to each
 * referential it holds copies of, and no longer to one it holds none of (D2). Copies of a referential
 * not in the registry (deleted, or of another browser) get no entry and attach nothing.
 */
export async function reconcileCopies(dossierId: DossierId, elements: readonly Pick<Element, 'properties'>[], at = Date.now()): Promise<CopiesReconciled> {
  const inGraph = new Map<string, Set<string>>();
  for (const el of elements) {
    const origin = copyOriginOf(el);
    if (origin?.referentialId == null) continue;
    let rows = inGraph.get(origin.referentialId);
    if (!rows) inGraph.set(origin.referentialId, (rows = new Set()));
    rows.add(origin.id);
  }
  return storageDb.transaction('rw', [storageDb.referentials, storageDb.dossierReferentials, storageDb.referentialCopies], async () => {
    const known = new Set(await storageDb.referentials.toCollection().primaryKeys());
    const held = new Map([...inGraph].filter(([id]) => known.has(id)));
    const entries = await storageDb.referentialCopies.where('dossierId').equals(dossierId).toArray();
    const stale = entries.filter((e) => !held.get(e.referentialId)?.has(e.rowId));
    if (stale.length > 0) await storageDb.referentialCopies.bulkDelete(stale.map((e): [string, string, string] => [e.dossierId, e.referentialId, e.rowId]));
    const have = new Set(entries.map((e) => `${e.referentialId}\u0000${e.rowId}`));
    const fresh = [...held].flatMap(([referentialId, rows]) => [...rows].filter((rowId) => !have.has(`${referentialId}\u0000${rowId}`)).map((rowId) => ({ dossierId, referentialId, rowId, alignedAt: 0 })));
    if (fresh.length > 0) await storageDb.referentialCopies.bulkPut(fresh);
    const attachments = await storageDb.dossierReferentials.where('dossierId').equals(dossierId).toArray();
    const loose = attachments.filter((a) => !held.has(a.referentialId));
    if (loose.length > 0) await storageDb.dossierReferentials.bulkDelete(loose.map((a): [string, string] => [a.dossierId, a.referentialId]));
    const attachedIds = new Set(attachments.map((a) => a.referentialId));
    const attach = [...held.keys()].filter((id) => !attachedIds.has(id)).map((referentialId) => ({ dossierId, referentialId, attachedAt: at }));
    if (attach.length > 0) await storageDb.dossierReferentials.bulkPut(attach);
    return { added: fresh.length, removed: stale.length, attached: attach.length, detached: loose.length };
  });
}

/** A referential as a dossier's ZIP names it (docs/datalake-commun-v1.md §6). */
export interface NamedReferential {
  id: string;
  name: string;
}

/** The referentials the elements are copies of, in the order met: their ids, from the graph itself. */
function referentialIdsOf(elements: readonly Pick<Element, 'properties'>[]): string[] {
  const ids = new Set<string>();
  for (const el of elements) {
    const ref = copyOriginOf(el)?.referentialId;
    if (ref) ids.add(ref);
  }
  return [...ids];
}

/**
 * The referentials a dossier's ZIP lists (the referentials themselves are not in it): those its graph's
 * elements are copies of, named as the registry names them (one not in the registry: by its id).
 */
export async function referentialsOf(elements: readonly Pick<Element, 'properties'>[]): Promise<NamedReferential[]> {
  const ids = referentialIdsOf(elements);
  if (ids.length === 0) return [];
  const rows = await storageDb.referentials.bulkGet(ids);
  return ids.map((id, i) => ({ id, name: rows[i]?.name ?? id }));
}

/**
 * The referentials an imported dossier's elements are copies of that this browser lacks, named as the
 * ZIP names them (`named`; an older ZIP names none: by their ids).
 */
export async function missingReferentials(elements: readonly Pick<Element, 'properties'>[], named: readonly NamedReferential[] = []): Promise<NamedReferential[]> {
  const ids = referentialIdsOf(elements);
  if (ids.length === 0) return [];
  const rows = await storageDb.referentials.bulkGet(ids);
  const names = new Map(named.filter((r) => typeof r?.id === 'string' && typeof r?.name === 'string').map((r) => [r.id, r.name]));
  return ids.filter((_, i) => !rows[i]).map((id) => ({ id, name: names.get(id) ?? id }));
}
