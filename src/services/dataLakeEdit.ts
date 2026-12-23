import { EDITED_FIELD, IMPORTED_ELEMENTS, IMPORTED_META, REV_FIELD, TAGS_DOC } from '../db/importedData';
import type { NeuroneDBHandle } from '../db/neuronedbStorage';
import { readStatsDoc } from '../db/lakeStatsDoc';
import type { Element, GeoData } from '../types';
import { ELEMENT_DAY_FIELD } from '../utils/dayStamp';
import { toProperties } from './importedPromotion';

/**
 * Elements of the DataLake corrected by hand: one in its card (label, tag,
 * properties, place, date, source, notes), or every element a query found
 * (a property given a value or removed, a tag given). The row is written
 * again: the indexes (search, map, timeline, queries) follow.
 *
 * Each field corrected keeps its value of origin and the date of its last
 * correction, in a field of its own (EDITED_FIELD, out of the properties: no
 * query reads it); a field set back to its value of origin loses it. A
 * writer's new reading of a corrected element keeps the corrections
 * (keepCorrections). Undone in one step (dataLakeEditHistory.ts), field by
 * field over the row as it is then, from the value and trace each field
 * touched had before (restoredField): what a re-analysis brought between
 * stays.
 *
 * Every row written here takes the time of the write (REV_FIELD), and a
 * trace names the dossier it was corrected from (`dossierId`), absent for a
 * correction made out of a dossier (docs/datalake-commun-v1.md §3.1).
 */

type Base = Pick<NeuroneDBHandle, 'getMany' | 'writeMany' | 'collections'>;
export type Doc = { id: string; [k: string]: unknown };

/** Attempts of a read, change and write of elements before a conflict is given up (each one reads again). */
const ATTEMPTS = 5;

/**
 * The write of the DataLake's list of tags (TAGS_DOC) that a page of rows needs: those of their `kind`
 * it lacks, added (never removed). The same write as the rows, conditional on the list as it was read.
 * Nothing when no row brings a new tag, or when the list was never recorded (the tags are then read
 * from the statistics or a sample, dataLakeTags).
 */
async function tagsOp(base: Base, put: readonly Doc[]): Promise<{ collection: string; put: Doc[]; expect: { id: string; doc: Doc | null }[] } | null> {
  const kinds = new Set<string>();
  for (const d of put) if (typeof d.kind === 'string' && d.kind !== '') kinds.add(d.kind);
  if (kinds.size === 0) return null;
  if (!(await base.collections()).some((c) => c.name === IMPORTED_META)) return null;
  const [doc] = (await base.getMany(IMPORTED_META, [TAGS_DOC])) as (Doc | null)[];
  const list = (doc as { list?: unknown } | null)?.list;
  if (doc && !Array.isArray(list)) return null;
  // No list yet: one made from the statistics' tags (counted over the whole DataLake), never from the new tags
  // alone, which would hide the older ones (dataLakeTags reads a sample only when it has no tag at all)
  const stats = doc ? null : await readStatsDoc(base);
  if (!doc && !stats?.tags?.length) return null;
  const from: unknown[] = doc ? (list as unknown[]) : stats!.tags!.map((t) => t.tag);
  const known = from.filter((t): t is string => typeof t === 'string');
  const added = [...kinds].filter((k) => !known.includes(k));
  if (added.length === 0) return null;
  const next = [...new Set([...from, ...added])];
  return { collection: IMPORTED_META, put: [{ ...(doc ?? { id: TAGS_DOC }), list: next }], expect: [{ id: TAGS_DOC, doc: doc ?? null }] };
}

/**
 * Elements read, changed by `change` and written back only if none of those
 * written changed since the read (NeuroneDB conditional write, `expect`): on
 * a conflict (another write between, a correction during a re-analysis),
 * read and changed again. `change` is called once per attempt and gives the
 * rows to write and what the caller wants back.
 */
export async function rewriteElements<T>(
  base: Base,
  ids: readonly string[],
  change: (docs: (Doc | null)[]) => { put: Doc[]; result: T },
): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    const docs = (await base.getMany(IMPORTED_ELEMENTS, [...ids])) as (Doc | null)[];
    const { put, result } = change(docs);
    if (put.length === 0) return result;
    const read = new Map(ids.map((id, i) => [id, docs[i] ?? null] as const));
    const expect = put.map((d) => ({ id: d.id, doc: read.get(d.id) ?? null }));
    try {
      const tags = await tagsOp(base, put);
      await base.writeMany([{ collection: IMPORTED_ELEMENTS, put, expect }, ...(tags ? [tags] : [])]);
      return result;
    } catch (err) {
      if ((err as { code?: unknown })?.code !== 'CONFLICT' || attempt >= ATTEMPTS) throw err;
    }
  }
}

/** A field of an element: label, kind, geo, t, source, notes, or `properties.<key>`. */
export type EditField = string;

/**
 * The value of origin of a field corrected (`absent`: it had none), when it was last corrected, and from
 * which dossier (none: out of a dossier, or before it was recorded).
 */
export interface EditTrace {
  before: unknown;
  absent?: true;
  at: number;
  dossierId?: string;
}
export type EditTraces = Record<EditField, EditTrace>;

/** Fields of a correction: a value, or undefined to remove the field. */
export type EditChanges = Map<EditField, unknown>;

/** Elements read and written again at once. */
const PAGE = 5_000;

export const propertyField = (key: string): EditField => `properties.${key}`;

function propertiesOf(doc: Doc): Record<string, unknown> {
  const p = doc.properties;
  return p && typeof p === 'object' && !Array.isArray(p) ? (p as Record<string, unknown>) : {};
}

/** The value of a field (undefined: none). */
export function fieldValue(doc: Doc, field: EditField): unknown {
  if (field.startsWith('properties.')) return propertiesOf(doc)[field.slice('properties.'.length)];
  return doc[field];
}

/** The traces of an element's corrections (none: {}). */
export function tracesOf(doc: Doc | null | undefined): EditTraces {
  const e = doc?.[EDITED_FIELD];
  return e && typeof e === 'object' && !Array.isArray(e) ? (e as EditTraces) : {};
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const isEmpty = (v: unknown) => v === undefined || v === null || v === '';

function setField(doc: Doc, field: EditField, value: unknown): void {
  if (field.startsWith('properties.')) {
    const props = { ...propertiesOf(doc) };
    const key = field.slice('properties.'.length);
    if (value === undefined) delete props[key];
    else props[key] = value;
    doc.properties = props;
  } else if (value === undefined) delete doc[field];
  else doc[field] = value;
}

function setTraces(doc: Doc, traces: EditTraces): void {
  if (Object.keys(traces).length === 0) delete doc[EDITED_FIELD];
  else doc[EDITED_FIELD] = traces;
}

/** A trace's last correction: when, and from which dossier (none given: none kept). */
const lastCorrection = (trace: Omit<EditTrace, 'at' | 'dossierId'>, at: number, dossierId: string | undefined): EditTrace => {
  const { before, absent } = trace;
  return { before, ...(absent ? { absent } : {}), at, ...(dossierId ? { dossierId } : {}) };
};

/**
 * The element corrected: each field changed takes its value (an empty one
 * removes it), its value of origin kept the first time, the trace dropped
 * when it is set back to it; the last correction's time (`at`) and dossier
 * (`dossierId`) on its trace, the time of the write (`rev`) on the row. The
 * same row when nothing changes.
 */
export function corrected(doc: Doc, changes: EditChanges, at: number, dossierId?: string, rev = Date.now()): Doc {
  const next: Doc = { ...doc };
  const traces = { ...tracesOf(doc) };
  let changed = false;
  for (const [field, raw] of changes) {
    const value = isEmpty(raw) ? undefined : raw;
    const current = fieldValue(doc, field);
    if (same(current, value)) continue;
    changed = true;
    setField(next, field, value);
    const trace = traces[field];
    const origin = trace ?? (current === undefined ? { before: null, absent: true as const, at } : { before: current, at });
    if (origin.absent ? value === undefined : same(origin.before, value)) delete traces[field];
    else traces[field] = lastCorrection(origin, at, dossierId);
  }
  if (!changed) return doc;
  setTraces(next, traces);
  next[REV_FIELD] = rev;
  return next;
}

/**
 * An element written again by its writer (a re-analysis, dataLakeWrite.ts)
 * over its row corrected by hand: each field corrected keeps its corrected
 * value, and the value now written becomes its value of origin; the trace
 * goes when the writer now gives the corrected value. `written`: the row as
 * the writer gives it; `next`: the row about to be written (its properties
 * merged with the old ones when `merged`, where a property the writer does
 * not give again keeps its value of origin). `next` itself when nothing was
 * corrected.
 */
export function keepCorrections(old: Doc, written: Doc, next: Doc, merged: boolean): Doc {
  const traces = tracesOf(old);
  if (Object.keys(traces).length === 0) return next;
  const out: Doc = { ...next };
  const kept: EditTraces = {};
  for (const [field, trace] of Object.entries(traces)) {
    const value = fieldValue(old, field);
    setField(out, field, value);
    const incoming = fieldValue(written, field);
    if (incoming === undefined && merged && field.startsWith('properties.')) kept[field] = trace;
    else if (incoming === undefined ? value === undefined : same(incoming, value)) continue;
    else kept[field] = lastCorrection(incoming === undefined ? { before: null, absent: true } : { before: incoming }, trace.at, trace.dossierId);
  }
  // A date kept as corrected keeps its own day marker, never the writer's (dayStamp.ts)
  if (traces.t) {
    if (old[ELEMENT_DAY_FIELD] === true) out[ELEMENT_DAY_FIELD] = true;
    else delete out[ELEMENT_DAY_FIELD];
  }
  setTraces(out, kept);
  return out;
}

/**
 * A field of an element given back what it had before a correction (undo),
 * over its row as it is now: a re-analysis since (keepCorrections) may have
 * given it a new value of origin. Not corrected before: it takes its value
 * of origin as it is now, the trace dropped. Corrected before: it takes that
 * correction again, its value of origin as it is now, the date and dossier
 * of that correction. Without a re-analysis between, the value and trace of
 * before. The row takes the time of the undo (`rev`).
 */
export function restoredField(doc: Doc, field: EditField, before: { value: unknown; trace: EditTrace | undefined }, rev = Date.now()): Doc {
  const next: Doc = { ...doc };
  const traces = { ...tracesOf(doc) };
  const now = traces[field];
  if (before.trace === undefined) {
    setField(next, field, now ? (now.absent ? undefined : now.before) : before.value);
    delete traces[field];
  } else {
    setField(next, field, before.value);
    const origin = now ?? before.trace;
    const trace = lastCorrection(origin.absent ? { before: null, absent: true } : { before: origin.before }, before.trace.at, before.trace.dossierId);
    if (trace.absent ? before.value === undefined : same(trace.before, before.value)) delete traces[field];
    else traces[field] = trace;
  }
  setTraces(next, traces);
  next[REV_FIELD] = rev;
  return next;
}

/** An element's correction undone field by field (restoredField), over its row as it is now; false when it is gone. */
export async function undoElementEdit(base: Base, id: string, before: Doc, fields: readonly EditField[]): Promise<boolean> {
  return rewriteElements(base, [id], ([doc]) => {
    if (!doc) return { put: [], result: false };
    let next = doc;
    for (const f of fields) next = restoredField(next, f, { value: fieldValue(before, f), trace: tracesOf(before)[f] });
    return { put: [next], result: true };
  });
}

/** One element corrected (from the dossier `dossierId`, if any): its rows before and after (null: gone, or nothing changed). */
export async function editElement(base: Base, id: string, changes: EditChanges, at = Date.now(), dossierId?: string): Promise<{ before: Doc; after: Doc } | null> {
  return rewriteElements(base, [id], ([doc]) => {
    if (!doc) return { put: [], result: null };
    const after = corrected(doc, changes, at, dossierId);
    return after === doc ? { put: [], result: null } : { put: [after], result: { before: doc, after } };
  });
}

/** A correction of many elements: one property given a value or removed, or one tag given. */
export type BulkEdit = { kind: 'setProperty'; key: string; value: string } | { kind: 'removeProperty'; key: string } | { kind: 'setTag'; tag: string };

export function bulkField(op: BulkEdit): EditField {
  return op.kind === 'setTag' ? 'kind' : propertyField(op.key);
}

const bulkValue = (op: BulkEdit): unknown => (op.kind === 'setProperty' ? op.value : op.kind === 'setTag' ? op.tag : undefined);

/** What each element changed had before, for the field touched: undone from it. */
export interface BulkUndo {
  field: EditField;
  ids: string[];
  values: unknown[];
  traces: (EditTrace | undefined)[];
}

/**
 * Every element of `ids` corrected the same way (from the dossier
 * `dossierId`, if any), page by page; `onProgress` after each page. Those
 * already holding the value are left as they are.
 */
export async function bulkEdit(base: Base, ids: readonly string[], op: BulkEdit, at = Date.now(), onProgress?: (done: number) => void, dossierId?: string): Promise<BulkUndo> {
  const field = bulkField(op);
  const changes: EditChanges = new Map([[field, bulkValue(op)]]);
  const undo: BulkUndo = { field, ids: [], values: [], traces: [] };
  for (let i = 0; i < ids.length; i += PAGE) {
    // What the page had before, kept once it is written (read again on a conflict)
    const page = await rewriteElements(base, ids.slice(i, i + PAGE), (docs) => {
      const seen: Omit<BulkUndo, 'field'> = { ids: [], values: [], traces: [] };
      const put: Doc[] = [];
      for (const doc of docs) {
        if (!doc) continue;
        const after = corrected(doc, changes, at, dossierId);
        if (after === doc) continue;
        seen.ids.push(doc.id);
        seen.values.push(fieldValue(doc, field));
        seen.traces.push(tracesOf(doc)[field]);
        put.push(after);
      }
      return { put, result: seen };
    });
    undo.ids.push(...page.ids);
    undo.values.push(...page.values);
    undo.traces.push(...page.traces);
    onProgress?.(Math.min(ids.length, i + PAGE));
  }
  return undo;
}

/** The elements of a bulk correction given back their value and trace of before, page by page. */
export async function undoBulkEdit(base: Base, undo: BulkUndo): Promise<void> {
  for (let i = 0; i < undo.ids.length; i += PAGE) {
    await rewriteElements(base, undo.ids.slice(i, i + PAGE), (docs) => {
      const put: Doc[] = [];
      docs.forEach((doc, k) => {
        if (doc) put.push(restoredField(doc, undo.field, { value: undo.values[i + k], trace: undo.traces[i + k] }));
      });
      return { put, result: undefined };
    });
  }
}

/**
 * The fields of a graph element copied from the DataLake (importedPromotion)
 * that a correction changes, before and after: label, tag (the DataLake's
 * tag replaced among its tags), place, source, notes, the properties
 * changed. Its date is not copied to the graph: left out. Null: nothing
 * changes on it.
 */
export function copyUpdate(el: Element, before: Doc, after: Doc, fields: readonly EditField[]): { before: Partial<Element>; after: Partial<Element> } | null {
  const b: Partial<Element> = {};
  const a: Partial<Element> = {};
  const text = (d: Doc, f: string) => (typeof d[f] === 'string' ? (d[f] as string) : '');
  for (const f of fields) {
    if (f === 'label') {
      b.label = el.label;
      a.label = text(after, 'label') || after.id;
    } else if (f === 'source' || f === 'notes') {
      b[f] = el[f];
      a[f] = text(after, f);
    } else if (f === 'kind') {
      const old = text(before, 'kind');
      const now = text(after, 'kind');
      b.tags = el.tags;
      a.tags = [...el.tags.filter((x) => x !== old && x !== now), ...(now ? [now] : [])];
    } else if (f === 'geo') {
      const g = after.geo as { lat?: unknown; lng?: unknown } | undefined;
      b.geo = el.geo;
      a.geo = g && typeof g.lat === 'number' && typeof g.lng === 'number' ? ({ type: 'point', lat: g.lat, lng: g.lng } as GeoData) : null;
    }
  }
  const keys = fields.filter((f) => f.startsWith('properties.')).map((f) => f.slice('properties.'.length));
  if (keys.length > 0) {
    const values = propertiesOf(after);
    const kept = el.properties.filter((p) => !keys.includes(p.key));
    b.properties = el.properties;
    a.properties = [...kept, ...toProperties(Object.fromEntries(keys.filter((k) => k in values).map((k) => [k, values[k]])))];
  }
  return Object.keys(a).length > 0 ? { before: b, after: a } : null;
}
