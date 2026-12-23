import { storageDb } from '../db/storageDatabase';
import { withReferentialBase } from '../db/storageSelect';
import { IMPORTED_ELEMENTS, REV_FIELD } from '../db/importedData';
import { useDossierStore } from '../stores/dossierStore';
import { useHistoryStore } from '../stores/historyStore';
import type { DossierId, Element } from '../types';
import type { Doc } from './dataLakeEdit';
import { importedIdOf } from './importedPromotion';
import { driftOf, needsCheck, realignUpdate, type FieldDrift } from './referentialDrift';

/**
 * The copies of a referential's rows that no longer match their row (docs/datalake-commun-v1.md §7):
 * found when a dossier opens, after its copies are reconciled (referentialCopies.ts); realigned on the
 * row, or ignored, on demand. The comparison itself: referentialDrift.ts.
 *
 * A copy is checked when it was never seen aligned (`alignedAt` 0: just copied, or found in the graph
 * without an entry) or when its row was written since (`rev` > `alignedAt`); a row written before `rev`
 * existed is checked only in the first case.
 *
 * Once seen identical, realigned or ignored, a copy is aligned on the row as it was read: its `rev`, or
 * the instant before the read for a row without one, so a write after the read is still found.
 */

/** Rows read at once. */
const PAGE = 1_000;

/** A copy that differs from its row, with the row as read. */
export interface CopyDrift {
  referentialId: string;
  rowId: string;
  elementId: string;
  label: string;
  fields: FieldDrift[];
  doc: Doc;
  /** Where the copy is aligned once realigned or ignored. */
  alignTo: number;
}

/** What the check of a dossier's copies found. */
export interface DriftReport {
  drifts: CopyDrift[];
  /** Copies whose row is no longer in the referential. */
  missing: number;
}

/** The rows `ids` of a referential, page by page (null: gone). */
async function readRows(referentialId: string, ids: readonly string[]): Promise<(Doc | null)[]> {
  return withReferentialBase(referentialId, async (base) => {
    const out: (Doc | null)[] = [];
    for (let i = 0; i < ids.length; i += PAGE) out.push(...((await base.getMany(IMPORTED_ELEMENTS, ids.slice(i, i + PAGE))) as (Doc | null)[]));
    return out;
  });
}

type Key = [string, string, string];

/**
 * The dossier's copies checked against their rows (§7): those that differ, and those whose row is gone.
 * Those found identical are aligned. A referential that cannot be read is left for the next opening.
 */
export async function findDrifts(dossierId: DossierId, elements: readonly Element[]): Promise<DriftReport> {
  const entries = await storageDb.referentialCopies.where('dossierId').equals(dossierId).toArray();
  const byRef = new Map<string, typeof entries>();
  for (const e of entries) {
    let list = byRef.get(e.referentialId);
    if (!list) byRef.set(e.referentialId, (list = []));
    list.push(e);
  }
  const drifts: CopyDrift[] = [];
  const aligned: { key: Key; alignedAt: number }[] = [];
  let missing = 0;
  for (const [referentialId, list] of byRef) {
    const from = { kind: 'referential', id: referentialId } as const;
    // A row may have several copies (an element duplicated keeps its origin)
    const copies = new Map<string, Element[]>();
    for (const el of elements) {
      const id = importedIdOf(el, from);
      if (id === null) continue;
      let els = copies.get(id);
      if (!els) copies.set(id, (els = []));
      els.push(el);
    }
    const held = list.filter((e) => copies.has(e.rowId));
    if (held.length === 0) continue;
    const readAt = Date.now();
    let docs: (Doc | null)[];
    try {
      docs = await readRows(referentialId, held.map((e) => e.rowId));
    } catch (err) {
      console.warn('[ZN] Referential copies not checked', referentialId, err);
      continue;
    }
    held.forEach((entry, i) => {
      const doc = docs[i];
      if (!doc) {
        missing += copies.get(entry.rowId)!.length;
        return;
      }
      const rev = typeof doc[REV_FIELD] === 'number' ? (doc[REV_FIELD] as number) : null;
      if (!needsCheck(entry.alignedAt, rev)) return;
      const alignTo = rev ?? readAt;
      let differ = false;
      for (const el of copies.get(entry.rowId)!) {
        const fields = driftOf(el, doc);
        if (fields.length === 0) continue;
        differ = true;
        drifts.push({ referentialId, rowId: entry.rowId, elementId: el.id, label: el.label || doc.id, fields, doc, alignTo });
      }
      if (!differ) aligned.push({ key: [dossierId, referentialId, entry.rowId], alignedAt: alignTo });
    });
  }
  await setAligned(aligned);
  return { drifts, missing };
}

/** Entries given their `alignedAt` (one gone since is left gone). */
async function setAligned(list: readonly { key: Key; alignedAt: number }[]): Promise<void> {
  if (list.length === 0) return;
  await storageDb.transaction('rw', storageDb.referentialCopies, async () => {
    for (const { key, alignedAt } of list) await storageDb.referentialCopies.update(key, { alignedAt });
  });
}

/** The `alignedAt` of the copies' entries, as they are now. */
async function alignedOf(dossierId: DossierId, drifts: readonly CopyDrift[]): Promise<{ key: Key; alignedAt: number }[]> {
  const keys = [...new Map(drifts.map((d) => [`${d.referentialId}\u0000${d.rowId}`, [dossierId, d.referentialId, d.rowId] as Key])).values()];
  const rows = await storageDb.referentialCopies.bulkGet(keys);
  return keys.flatMap((key, i) => (rows[i] ? [{ key, alignedAt: rows[i]!.alignedAt }] : []));
}

const alignedFor = (dossierId: DossierId, drifts: readonly CopyDrift[]) =>
  drifts.map((d) => ({ key: [dossierId, d.referentialId, d.rowId] as Key, alignedAt: d.alignTo }));

/**
 * The copies `drifts` given their rows' values (as read), in one undo step that gives back the copies'
 * values and their `alignedAt` of before: how many changed.
 */
export async function realign(dossierId: DossierId, drifts: readonly CopyDrift[]): Promise<number> {
  const store = useDossierStore.getState();
  const byId = new Map(store.elements.map((el) => [el.id, el] as const));
  const updates = drifts.flatMap((d) => {
    const el = byId.get(d.elementId);
    const u = el ? realignUpdate(el, d.doc) : null;
    return u ? [{ id: d.elementId, ...u }] : [];
  });
  const was = await alignedOf(dossierId, drifts);
  const now = alignedFor(dossierId, drifts);
  const apply = async (side: 'before' | 'after') => {
    const s = useDossierStore.getState();
    for (const u of updates) await s.updateElement(u.id, u[side]);
  };
  await apply('after');
  await setAligned(now);
  if (updates.length > 0) {
    useHistoryStore.getState().pushAction({
      type: 'datalake-edit',
      undo: { snapshot: { run: async () => { await apply('before'); await setAligned(was); } } },
      redo: { snapshot: { run: async () => { await apply('after'); await setAligned(now); } } },
    });
  }
  return updates.length;
}

/** The copies `drifts` left as they are, aligned on their rows as read: not signalled again until their rows change. */
export async function ignoreDrifts(dossierId: DossierId, drifts: readonly CopyDrift[]): Promise<void> {
  await setAligned(alignedFor(dossierId, drifts));
}
