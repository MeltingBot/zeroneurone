import { withLakeBase } from '../db/storageSelect';
import { IMPORTED_ELEMENTS } from '../db/importedData';
import { dossierMassEdited } from '../hooks/useDossierMass';
import { useDossierStore } from '../stores/dossierStore';
import { useHistoryStore } from '../stores/historyStore';
import type { Element } from '../types';
import { bulkEdit, bulkField, copyUpdate, editElement, undoBulkEdit, undoElementEdit, type BulkEdit, type Doc, type EditChanges } from './dataLakeEdit';
import { importedIdOf } from './importedPromotion';
import { readTagRenames, withRename, writeTagRenames, type TagRenames } from './dataLakeTagRenames';
import { targetOfLake, type DataLakeTarget } from '../utils/dataLakeTarget';

/**
 * Corrections of the DataLake (dataLakeEdit.ts) saved as one undo step each:
 * the rows of the DataLake and, when asked, the copies of these elements in
 * the graph (their DataLake id), corrected the same way. Undone and redone
 * by the history's `datalake-edit` step; the DataLake's views read again.
 * `lake`: the key of the DataLake corrected (lakeKey), the dossier's own or
 * a referential's; the traces name the open dossier.
 */

type CopyUpdate = { id: string; before: Partial<Element>; after: Partial<Element> };

/**
 * The graph's copies of the elements of the DataLake `from`, by their DataLake id: those of another
 * DataLake are not among them, even under the same id (§3.3), and no correction of `from` reaches them.
 */
export function graphCopies(from: DataLakeTarget, ids?: ReadonlySet<string>): Map<string, Element> {
  const out = new Map<string, Element>();
  for (const el of useDossierStore.getState().elements) {
    const id = importedIdOf(el, from);
    if (id !== null && (!ids || ids.has(id))) out.set(id, el);
  }
  return out;
}

async function applyCopies(updates: readonly CopyUpdate[], side: 'before' | 'after'): Promise<void> {
  const store = useDossierStore.getState();
  for (const u of updates) await store.updateElement(u.id, u[side]);
}

function pushStep(lake: string, undo: () => Promise<void>, redo: () => Promise<void>): void {
  useHistoryStore.getState().pushAction({
    type: 'datalake-edit',
    undo: { snapshot: { run: async () => { await undo(); dossierMassEdited(lake); } } },
    redo: { snapshot: { run: async () => { await redo(); dossierMassEdited(lake); } } },
  });
}

/** One element corrected (and its graph copy when `copy`): its row after, null when nothing changed. */
export async function saveElementEdit(lake: string, id: string, changes: EditChanges, copy: boolean): Promise<Doc | null> {
  const at = Date.now();
  const by = useDossierStore.getState().currentDossier?.id;
  const done = await withLakeBase(lake, (base) => editElement(base, id, changes, at, by));
  if (!done) return null;
  const fields = [...changes.keys()];
  const el = copy ? graphCopies(targetOfLake(lake), new Set([id])).get(id) : undefined;
  const u = el ? copyUpdate(el, done.before, done.after, fields) : null;
  const copies: CopyUpdate[] = el && u ? [{ id: el.id, ...u }] : [];
  await applyCopies(copies, 'after');
  // Undone and redone field by field over the row as it is then: a re-analysis between keeps what it brought
  pushStep(
    lake,
    async () => {
      await withLakeBase(lake, (base) => undoElementEdit(base, id, done.before, fields));
      await applyCopies(copies, 'before');
    },
    async () => {
      await withLakeBase(lake, (base) => editElement(base, id, changes, at, by));
      await applyCopies(copies, 'after');
    },
  );
  dossierMassEdited(lake);
  return done.after;
}

/**
 * Every element of `ids` corrected the same way (and their graph copies
 * when `copy`), page by page: how many changed.
 */
export async function saveBulkEdit(
  lake: string, ids: readonly string[], op: BulkEdit, copy: boolean, onProgress?: (done: number) => void,
  /** Done after the rows (and again on redo), undone after them: a rule the correction sets */
  also?: { done: () => Promise<void>; undone: () => Promise<void> },
): Promise<number> {
  const at = Date.now();
  const by = useDossierStore.getState().currentDossier?.id;
  const undo = await withLakeBase(lake, (base) => bulkEdit(base, ids, op, at, onProgress, by));
  if (!undo || undo.ids.length === 0) return 0;
  const changed = undo.ids;
  let copies: CopyUpdate[] = [];
  if (copy) {
    const els = graphCopies(targetOfLake(lake), new Set(changed));
    if (els.size > 0) {
      const keys = [...els.keys()];
      const docs = ((await withLakeBase(lake, (base) => base.getMany(IMPORTED_ELEMENTS, keys))) ?? []) as (Doc | null)[];
      const field = bulkField(op);
      // The value each copy's element had before (its tag, the only one copyUpdate reads from before)
      const was = new Map<string, unknown>();
      changed.forEach((id, k) => {
        if (els.has(id)) was.set(id, undo.values[k]);
      });
      copies = keys.flatMap((id, i) => {
        const after = docs[i];
        const el = els.get(id)!;
        if (!after) return [];
        const before: Doc = { ...after, kind: field === 'kind' ? was.get(id) : after.kind };
        const u = copyUpdate(el, before, after, [field]);
        return u ? [{ id: el.id, ...u }] : [];
      });
      await applyCopies(copies, 'after');
    }
  }
  await also?.done();
  pushStep(
    lake,
    async () => {
      await withLakeBase(lake, (base) => undoBulkEdit(base, undo));
      await applyCopies(copies, 'before');
      await also?.undone();
    },
    async () => {
      await withLakeBase(lake, (base) => bulkEdit(base, changed, op, at, undefined, by));
      await applyCopies(copies, 'after');
      await also?.done();
    },
  );
  dossierMassEdited(lake);
  return changed.length;
}

/** Ids of the DataLake's elements of a tag, read at once. */
const TAG_IDS_PAGE = 100_000;

/**
 * A tag of the DataLake renamed: every element holding it given the new one
 * (saveBulkEdit, the graph's copies with them, one undo step), kept through
 * a re-analysis as any correction, and a rule (dataLakeTagRenames.ts): a row
 * written after under the old name takes the new one. Undone, the rule is
 * as it was. How many changed.
 */
export async function renameLakeTag(lake: string, from: string, to: string, onProgress?: (done: number) => void): Promise<number> {
  const name = to.trim();
  if (name === '' || name === from) return 0;
  const ids = await withLakeBase(lake, async (base) => {
    const out: string[] = [];
    for (let after: string | null = null; ; ) {
      const page: { ids: string[]; next: string | null } = await base.findIds(IMPORTED_ELEMENTS, { where: { kind: from }, limit: TAG_IDS_PAGE, after });
      out.push(...page.ids);
      if ((after = page.next) === null) return out;
    }
  });
  if (!ids || ids.length === 0) return 0;
  const before = (await withLakeBase(lake, (base) => readTagRenames(base))) ?? {};
  const after = withRename(before, from, name);
  const rule = (map: TagRenames) => async () => { await withLakeBase(lake, (base) => writeTagRenames(base, map)); };
  return saveBulkEdit(lake, ids, { kind: 'setTag', tag: name }, true, onProgress, { done: rule(after), undone: rule(before) });
}
