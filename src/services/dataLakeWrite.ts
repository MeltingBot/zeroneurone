import { GEO_FIELDS, IMPORTED_EDGES, IMPORTED_ELEMENTS, IMPORTED_LINKS, IMPORTED_TEXT, LINK_GEO_INDEX, SCOPE_FIELD, SHARED_FIELD, REV_FIELD } from '../db/importedData';
import type { NeuroneDBHandle } from '../db/neuronedbStorage';
import { isValidLngLat } from '../utils/geo';
import { ELEMENT_DAY_FIELD, LINK_DAY_FIELD } from '../utils/dayStamp';
import { deleteByScope } from './dataLakeEmpty';
import { keepCorrections, rewriteElements, type Doc } from './dataLakeEdit';
import { readTagRenames, renamedTag } from './dataLakeTagRenames';
import {
  blockOrigin, breathe, massExtent, MASS_SPACING, prepareMassElements, prepareMassLinks,
  saveTags, sinkFor, type MassBase, type Sink,
} from './massImport';

/**
 * Rows written into a dossier's DataLake as they are, already structured
 * (the plugin API, api.datalake): no mapping form, no MassTable. The writer
 * gives every id, links included, so that writing the same rows again
 * changes nothing (an upsert, never a new id). Same collections, indexes and
 * sinks as the mass import (writeMass, through prepareMassElements and
 * sinkFor): the DataLake's views read these rows as any other.
 *
 * Scope: every row of a write belongs to its scope (SCOPE_FIELD), except the
 * elements marked shared (SHARED_FIELD), which have none. The writer
 * replaces (`replaceScope`) or removes (deleteByScope) its own rows, never
 * another's. A scope is a generic origin, named by the writer.
 */

export interface LakeElementRow {
  id: string;
  label: string;
  kind?: string;
  /** Place on the map (WGS 84 degrees). */
  geo?: { lat: number; lng: number };
  /** Date in ms (timeline). */
  t?: number;
  /** `true`: `t` is a calendar day, given as its UTC midnight (the date of a day written without a time); absent: `t` is an instant, stored as given. */
  tDay?: true;
  source?: string;
  notes?: string;
  properties?: Record<string, unknown>;
  /** Written outside the scope: neither replaceScope nor deleteByScope takes it, pruneOrphans does once no link touches it. */
  shared?: boolean;
  /** `false`: never placed on the canvas (read on the map and the timeline). */
  canvas?: false;
  /** Contract 3: the element this one is a position of (a GPS fix of a device): its id. */
  of?: string;
  /** Read back only (contract 2): the scope it was written in; ignored on a write, whose `scope` option decides. */
  scope?: string;
}

export interface LakeLinkRow {
  id: string;
  fromId: string;
  toId: string;
  /** Date in ms (whole ms; rounded otherwise). */
  at?: number;
  /** `true`: `at` is a calendar day, given as its UTC midnight; absent: an instant, stored as given. */
  atDay?: true;
  /** Contract 12: when it ended, in ms (a stay, a passage), with `at` an instant; ignored before `at`. */
  end?: number;
  type?: string;
  /** Short text the writer chose to name this link (contract 2), shown in place of its type. */
  label?: string;
  /** Contract 3: where it took place (WGS 84 degrees), when known. */
  geo?: { lat: number; lng: number };
  source?: string;
  notes?: string;
  properties?: Record<string, unknown>;
  /** Read back only (contract 2): the scope it was written in; ignored on a write. */
  scope?: string;
}

export type RowBatches<T> = AsyncIterable<T[]> | Iterable<T[]>;

export interface WriteRowsProgress {
  phase: 'index' | 'elements' | 'links' | 'finishing' | 'cleanup' | 'done';
  done: number;
  /** Rows announced by `counts`; 0 when unknown. */
  total: number;
}

export interface WriteRowsOptions {
  /** Rows of this write belong to this scope (except `shared` elements). */
  scope?: string;
  /** After the write, the scope's rows this write did not write again are removed (nothing without a scope). */
  replaceScope?: boolean;
  /**
   * An element already in the DataLake: kept, replaced (the default) or replaced with its properties
   * merged (shallow, the new ones win); replaced, its fields corrected by hand keep their correction
   * (keepCorrections). `completeProperties` (a referential merged into another): the row there stays as
   * it is, with only the fields and properties it lacks added; a link already there too.
   */
  onExisting?: 'keep' | 'replace' | 'mergeProperties' | 'completeProperties';
  /** 'none': no row of this write is placed on the canvas. Default 'grid': new rows on a near square grid (squareCell), whatever their number. */
  canvas?: 'grid' | 'none';
  /** `properties.*` paths added to the text indexes (elements, links). */
  searchable?: { elements?: string[]; links?: string[] };
  /** A link naming an element the DataLake lacks: skipped and counted (default), or the element made, labelled by its id. */
  missingEnds?: 'skip' | 'create';
  signal?: AbortSignal;
  onProgress?: (p: WriteRowsProgress) => void;
  /** Box of the working graph: new elements go under it as under the DataLake (blockOrigin). */
  avoid?: { minX: number; maxY: number } | null;
}

export interface WriteRowsResult {
  /** Elements written that were not in the DataLake. */
  elements: number;
  /** Links written that were not in the DataLake. */
  links: number;
  /** Elements already in the DataLake (kept, replaced or merged). */
  existing: number;
  /** Elements and links already there, written again. */
  replaced: number;
  /** Links not written: an end the DataLake lacks (missingEnds 'skip'). */
  skippedLinks: number;
  /** Rows of this write repeating an id it already wrote: left out. */
  duplicateIds: number;
  /** Rows of the scope removed by replaceScope. */
  removed: { elements: number; links: number };
}

export type RowsBase = MassBase & Pick<NeuroneDBHandle, 'deleteMany' | 'neighbors' | 'ensureTextIndex' | 'writeMany'>;

/** Bounds of JavaScript dates (the engine refuses an edge date beyond them). */
const MAX_DATE = 8.64e15;
/** Ids looked up at once in the DataLake. */
const LOOKUP = 10_000;

/**
 * Cell of the n-th element placed by a write: the grid grows by square
 * shells (shell k: the column k from the top, then the row k from the left),
 * so that n elements always hold in a square of ceil(sqrt(n)) cells a side,
 * without knowing how many will come (rows kept off the canvas, a writer that
 * gives no counts).
 */
export function squareCell(n: number): { col: number; row: number } {
  const k = Math.floor(Math.sqrt(n));
  const r = n - k * k;
  return r < k ? { col: k, row: r } : { col: r - k, row: k };
}

/** The error a cancelled write rejects with, as `fetch` does. */
function aborted(): DOMException {
  return new DOMException('The write was cancelled', 'AbortError');
}

async function* each<T>(input: RowBatches<T> | undefined): AsyncGenerator<T[]> {
  if (!input) return;
  for await (const batch of input as AsyncIterable<T[]>) yield batch;
}

/** The property of a `properties.<name>` path, refused otherwise (the text index reads a document's properties only). */
function propertyOf(path: string): string {
  const m = /^properties\.([^.]+)$/.exec(path);
  if (!m) throw new TypeError(`api.datalake: searchable path "${path}" must be properties.<name>`);
  return m[1]!;
}

/** A link's own label, always in the text index of the links once there is one (contract 2). */
const LINK_LABEL_PATH = 'label';

/**
 * The text index of the DataLake's links over `paths`, the links' label
 * and the paths it already reads: declared when new, rebuilt when the paths
 * are new (an index made before contract 2 is rebuilt once, for the label).
 * None until a writer asks for one.
 */
async function ensureLinkText(base: RowsBase, paths: readonly string[], onRebuild: () => void): Promise<void> {
  if (paths.length === 0) return;
  const info = (await base.collections()).find((c) => c.name === IMPORTED_LINKS);
  const spec = info?.indexes.find((x) => x.kind === 'text' && x.name === IMPORTED_TEXT) as { paths: string[] } | undefined;
  const wanted = [...new Set([...(spec?.paths ?? []), ...paths, LINK_LABEL_PATH])].sort();
  if (spec && spec.paths.length === wanted.length && spec.paths.every((p, i) => p === wanted[i])) return;
  if (spec) {
    onRebuild();
    await base.dropIndex(IMPORTED_LINKS, IMPORTED_TEXT, { kind: 'text' });
  }
  await base.ensureTextIndex(IMPORTED_LINKS, IMPORTED_TEXT, wanted);
}

/** A date the engine takes: whole ms within the bounds of JavaScript dates; undefined otherwise. */
function msOf(v: unknown): number | undefined {
  if (typeof v !== 'number' || !Number.isFinite(v)) return undefined;
  const ms = Math.round(v);
  return Math.abs(ms) <= MAX_DATE ? ms : undefined;
}

/** True when `v` is stored by NeuroneDB as it is: JSON only (finite numbers, plain objects, no undefined in a list). */
function plainJson(v: unknown, depth = 0): boolean {
  if (v === null || typeof v === 'string' || typeof v === 'boolean') return true;
  if (typeof v === 'number') return Number.isFinite(v);
  if (typeof v !== 'object' || depth > 64) return false;
  if (Array.isArray(v)) {
    for (const x of v) if (x === undefined || !plainJson(x, depth + 1)) return false;
    return true;
  }
  const proto = Object.getPrototypeOf(v);
  if (proto !== Object.prototype && proto !== null) return false;
  for (const k in v) {
    const x = (v as Record<string, unknown>)[k];
    if (x !== undefined && !plainJson(x, depth + 1)) return false;
  }
  return true;
}

/**
 * A plugin's properties as JSON, as NeuroneDB stored them before it checked documents (NaN and Infinity
 * as null, undefined in a list as null, a Date as its ISO text, functions left out): a value a plugin
 * reads badly (a speed, a GPS accuracy) does not get its whole write refused. Plain JSON is kept as it is.
 */
function propertiesOf(props: object, id: string): Record<string, unknown> {
  if (plainJson(props)) return props as Record<string, unknown>;
  try {
    return JSON.parse(JSON.stringify(props)) as Record<string, unknown>;
  } catch (err) {
    throw new TypeError(`api.datalake: properties of ${id} are not JSON (${err instanceof Error ? err.message : String(err)})`);
  }
}

function checkId(id: unknown, what: string): asserts id is string {
  if (typeof id !== 'string' || id === '') throw new TypeError(`api.datalake: ${what} without an id`);
}

/** The document of an element row: its fields as given, scope or shared, never the `canvas` flag. */
function elementDoc(row: LakeElementRow, scope: string | undefined): Record<string, unknown> {
  const doc: Record<string, unknown> = { id: row.id, label: typeof row.label === 'string' ? row.label : String(row.label ?? row.id) };
  if (typeof row.kind === 'string' && row.kind !== '') doc.kind = row.kind;
  if (row.geo && isValidLngLat(row.geo.lng, row.geo.lat)) doc.geo = { lat: row.geo.lat, lng: row.geo.lng };
  const t = msOf(row.t);
  if (t !== undefined) {
    doc.t = t;
    if (row.tDay === true) doc[ELEMENT_DAY_FIELD] = true;
  }
  if (typeof row.source === 'string' && row.source !== '') doc.source = row.source;
  if (typeof row.notes === 'string' && row.notes !== '') doc.notes = row.notes;
  if (row.properties && typeof row.properties === 'object') doc.properties = propertiesOf(row.properties, row.id);
  if (typeof row.of === 'string' && row.of !== '') doc.of = row.of;
  if (row.shared) doc[SHARED_FIELD] = true;
  else if (scope !== undefined) doc[SCOPE_FIELD] = scope;
  return doc;
}

function linkDoc(row: LakeLinkRow, scope: string | undefined): Record<string, unknown> {
  const doc: Record<string, unknown> = { id: row.id, fromId: row.fromId, toId: row.toId };
  const at = msOf(row.at);
  // `t`: the same date for the time index (TIME_INDEX), as the mass import writes it
  if (at !== undefined) {
    doc.at = doc.t = at;
    if (row.atDay === true) doc[LINK_DAY_FIELD] = true;
    const end = msOf(row.end);
    if (end !== undefined && end >= at && row.atDay !== true) doc.end = end;
  }
  if (typeof row.type === 'string' && row.type !== '') doc.type = row.type;
  if (typeof row.label === 'string' && row.label.trim() !== '') doc.label = row.label;
  if (row.geo && isValidLngLat(row.geo.lng, row.geo.lat)) doc.geo = { lat: row.geo.lat, lng: row.geo.lng };
  if (typeof row.source === 'string' && row.source !== '') doc.source = row.source;
  if (typeof row.notes === 'string' && row.notes !== '') doc.notes = row.notes;
  if (row.properties && typeof row.properties === 'object') doc.properties = propertiesOf(row.properties, row.id);
  if (scope !== undefined) doc[SCOPE_FIELD] = scope;
  return doc;
}

/** Fields of an element row that a row already there gets when it lacks them (completeProperties). */
const ELEMENT_FILLED = ['kind', 'geo', 't', 'source', 'notes', 'of'] as const;
/** The same for a link row: its ends never change. */
const LINK_FILLED = ['at', 't', 'end', 'type', 'label', 'geo', 'source', 'notes'] as const;

/** The day markers (dayStamp.ts) that go with a time field: filled together with it. */
const DAY_MARKERS: Record<string, readonly string[]> = { t: [ELEMENT_DAY_FIELD, LINK_DAY_FIELD], at: [LINK_DAY_FIELD] };

/**
 * The row already there `old` with the fields and properties of `written` it lacks, or null when it
 * lacks none (left as it is).
 */
export function completed(old: Record<string, unknown>, written: Record<string, unknown>, fields: readonly string[]): Record<string, unknown> | null {
  const doc: Record<string, unknown> = { ...old };
  let added = false;
  for (const f of fields) {
    if (written[f] !== undefined && (old[f] === undefined || old[f] === null || old[f] === '')) {
      doc[f] = written[f];
      added = true;
      // A date filled brings its day marker with it, and never a marker alone
      for (const m of DAY_MARKERS[f] ?? []) {
        if (written[m] === true) doc[m] = true;
        else delete doc[m];
      }
    }
  }
  const had = old.properties && typeof old.properties === 'object' ? (old.properties as Record<string, unknown>) : {};
  const more = written.properties && typeof written.properties === 'object' ? (written.properties as Record<string, unknown>) : {};
  const missing = Object.keys(more).filter((k) => !(k in had));
  if (missing.length > 0) {
    doc.properties = { ...had, ...Object.fromEntries(missing.map((k) => [k, more[k]])) };
    added = true;
  }
  return added ? doc : null;
}

/** Of these ids, those the collection holds. */
export async function presentIn(base: RowsBase, collection: string, ids: string[]): Promise<Set<string>> {
  const found = new Set<string>();
  for (let i = 0; i < ids.length; i += LOOKUP) {
    for (let after: string | null = null; ; ) {
      const r: { ids: string[]; next: string | null } = await base.query(collection, { path: 'id', op: 'in', value: ids.slice(i, i + LOOKUP) }, { limit: LOOKUP, after });
      for (const id of r.ids) found.add(id);
      if ((after = r.next) === null) break;
    }
  }
  return found;
}

/**
 * Writes element rows, then link rows, into the DataLake (see the top of
 * this file). Elements: a bulk load into an empty collection (nothing is
 * written if it is cancelled), writes by batch otherwise (`existing` rows
 * then read to keep, replace or merge them). Links after every element: a
 * link whose end the DataLake lacks is skipped (or its end made). New
 * elements go on a grid under what the canvas shows, except with `canvas:
 * 'none'` and the rows marked `canvas: false`; a replaced element keeps its
 * place. Then, with `replaceScope`, the scope's rows not written again are
 * removed. Cancelled by `signal` between two batches: rejects with an
 * AbortError.
 */
export async function writeRows(
  base: RowsBase,
  input: { elements?: RowBatches<LakeElementRow>; links?: RowBatches<LakeLinkRow>; counts?: { elements?: number; links?: number } },
  opts: WriteRowsOptions = {},
): Promise<WriteRowsResult> {
  const scope = opts.scope;
  if (scope !== undefined && (typeof scope !== 'string' || scope === '')) throw new TypeError('api.datalake: scope must be a non-empty string');
  const onExisting = opts.onExisting ?? 'replace';
  const signal = opts.signal;
  const total = (input.counts?.elements ?? 0) + (input.counts?.links ?? 0);
  const progress = (phase: WriteRowsProgress['phase'], done: number) => opts.onProgress?.({ phase, done: total > 0 ? Math.min(done, total) : done, total });
  const check = () => {
    if (signal?.aborted) throw aborted();
  };
  check();
  const result: WriteRowsResult = { elements: 0, links: 0, existing: 0, replaced: 0, skippedLinks: 0, duplicateIds: 0, removed: { elements: 0, links: 0 } };

  // Collections and indexes, before any row: a bulk load builds them as it goes
  const elementText = (opts.searchable?.elements ?? []).map(propertyOf);
  const linkText = opts.searchable?.links ?? [];
  linkText.forEach(propertyOf);
  await prepareMassElements(base, elementText, () => progress('index', 0));
  for (const path of [SCOPE_FIELD, SHARED_FIELD, 'kind']) await base.ensureIndex(IMPORTED_ELEMENTS, path, { fold: false });
  // A tag renamed in the DataLake: a row given under its old name takes the new one
  const renames = await readTagRenames(base);
  const named = (row: LakeElementRow): LakeElementRow =>
    typeof row.kind === 'string' && renames[row.kind] !== undefined ? { ...row, kind: renamedTag(renames, row.kind) } : row;

  // Element ids this write made or found (link ends), and link ids it wrote: an id written twice is left out
  const elementIds = new Set<string>();
  const linkIds = new Set<string>();
  const kinds = new Set<string>();
  let done = 0;

  // The grid of new elements: under the DataLake and the working graph, filled
  // square by square (squareCell), whatever the number of rows to come
  const placing = opts.canvas !== 'none';
  const origin = placing ? blockOrigin(await massExtent(base), opts.avoid ?? null) : { x: 0, y: 0 };
  let placed = 0;
  const place = () => {
    const { col, row } = squareCell(placed++);
    return { x: origin.x + col * MASS_SPACING, y: origin.y + row * MASS_SPACING };
  };
  // The cell of a new element, kept when its batch is built again (a conflict): one cell each
  const cells = new Map<string, { x: number; y: number }>();
  const placeOnce = (id: string) => {
    let p = cells.get(id);
    if (p === undefined) cells.set(id, (p = place()));
    return p;
  };

  if (input.elements) {
    progress('elements', 0);
    const elements: Sink = await sinkFor(base, IMPORTED_ELEMENTS, null);
    try {
      for await (const batch of each(input.elements)) {
        check();
        const fresh: LakeElementRow[] = [];
        for (const row of batch) {
          checkId(row?.id, 'an element row');
          if (elementIds.has(row.id)) {
            result.duplicateIds++;
            continue;
          }
          elementIds.add(row.id);
          fresh.push(named(row));
        }
        // The rows of the batch over those already there (none in a bulk load: the collection was empty)
        const build = (olds: (Doc | null)[]) => {
          const counts = { existing: 0, replaced: 0, elements: 0 };
          const docs: Doc[] = [];
          fresh.forEach((row, i) => {
            const old = olds[i] ?? null;
            if (old) {
              counts.existing++;
              if (onExisting === 'keep') return;
              if (onExisting === 'completeProperties') {
                // Left as it is, its place too, when it lacks nothing
                const doc = completed(old, elementDoc(row, undefined), ELEMENT_FILLED) as Doc | null;
                if (doc === null) return;
                counts.replaced++;
                doc[REV_FIELD] = Date.now();
                docs.push(doc);
                return;
              }
              counts.replaced++;
            } else counts.elements++;
            const written = elementDoc(row, scope) as Doc;
            let doc = written;
            const merged = onExisting === 'mergeProperties' && !!old?.properties && typeof old.properties === 'object';
            if (merged) {
              doc = { ...written, properties: { ...(old!.properties as Record<string, unknown>), ...((written.properties as Record<string, unknown> | undefined) ?? {}) } };
            }
            // Corrected by hand in ZN: the corrections stay over the new reading
            if (old) doc = keepCorrections(old, written, doc, merged);
            if (placing && row.canvas !== false) doc.position = (old?.position as { x: number; y: number } | undefined) ?? placeOnce(row.id);
            // Written now (REV_FIELD)
            doc[REV_FIELD] = Date.now();
            docs.push(doc);
          });
          return { put: docs, result: { docs, counts } };
        };
        // Written only if none changed since read (a correction meanwhile): read and built again then
        const built = elements.bulk || fresh.length === 0
          ? build(fresh.map(() => null)).result
          : await rewriteElements(base, fresh.map((r) => r.id), build);
        result.existing += built.counts.existing;
        result.replaced += built.counts.replaced;
        result.elements += built.counts.elements;
        for (const doc of built.docs) if (typeof doc.kind === 'string') kinds.add(doc.kind);
        if (elements.bulk && built.docs.length > 0) await elements.add(built.docs);
        done += batch.length;
        progress('elements', done);
        await breathe();
        check();
      }
      progress('finishing', done);
      await elements.finish();
    } catch (err) {
      await elements.abort().catch(() => {});
      throw signal?.aborted ? aborted() : err;
    }
  }

  if (input.links) {
    await prepareMassLinks(base);
    await base.ensureIndex(IMPORTED_LINKS, SCOPE_FIELD, { fold: false });
    // Contract 3: the links with a place, on the map's fields
    await base.ensurePointIndex(IMPORTED_LINKS, LINK_GEO_INDEX, GEO_FIELDS);
    await ensureLinkText(base, linkText, () => progress('index', done));
    // Ends neither written now nor found in the DataLake, and those found there
    const found = new Set<string>();
    const missing = new Set<string>();
    const links: Sink = await sinkFor(base, IMPORTED_LINKS, IMPORTED_EDGES);
    try {
      for await (const batch of each(input.links)) {
        check();
        for (const row of batch) checkId(row?.id, 'a link row');
        const ask = [...new Set(batch.flatMap((r) => [r.fromId, r.toId]))]
          .filter((id) => typeof id === 'string' && id !== '' && !elementIds.has(id) && !found.has(id) && !missing.has(id));
        if (ask.length > 0) {
          const there = await presentIn(base, IMPORTED_ELEMENTS, ask);
          for (const id of ask) (there.has(id) ? found : missing).add(id);
        }
        const has = (id: unknown) => typeof id === 'string' && id !== '' && (elementIds.has(id) || found.has(id));
        // Row by row, as written: an id already written is a duplicate, then a missing end skips the link
        const ends: Record<string, unknown>[] = [];
        const kept: LakeLinkRow[] = [];
        for (const row of batch) {
          if (linkIds.has(row.id) || elementIds.has(row.id)) {
            result.duplicateIds++;
            continue;
          }
          if (!has(row.fromId) || !has(row.toId)) {
            if (opts.missingEnds !== 'create' || typeof row.fromId !== 'string' || typeof row.toId !== 'string' || !row.fromId || !row.toId) {
              result.skippedLinks++;
              continue;
            }
            // Ends made for the links naming them (missingEnds 'create'), written before the links
            for (const end of [row.fromId, row.toId]) {
              if (has(end)) continue;
              missing.delete(end);
              elementIds.add(end);
              const doc = elementDoc({ id: end, label: end }, scope);
              if (placing) doc.position = place();
              (doc as Record<string, unknown>)[REV_FIELD] = Date.now();
              ends.push(doc);
              result.elements++;
            }
          }
          linkIds.add(row.id);
          kept.push(row);
        }
        if (ends.length > 0) await base.putMany(IMPORTED_ELEMENTS, ends as never);
        if (onExisting === 'completeProperties' && !links.bulk && kept.length > 0) {
          // A link already there stays as it is, with the fields and properties it lacks added
          const olds = await base.getMany(IMPORTED_LINKS, kept.map((r) => r.id));
          const docs: Record<string, unknown>[] = [];
          kept.forEach((row, i) => {
            const old = olds[i] as Record<string, unknown> | null;
            if (!old) {
              result.links++;
              docs.push(linkDoc(row, scope));
              return;
            }
            const doc = completed(old, linkDoc(row, scope), LINK_FILLED);
            if (doc === null) return;
            result.replaced++;
            docs.push(doc);
          });
          if (docs.length > 0) await links.add(docs);
        } else {
          const before = links.bulk || kept.length === 0 ? new Set<string>() : await presentIn(base, IMPORTED_LINKS, kept.map((r) => r.id));
          for (const row of kept) {
            if (before.has(row.id)) result.replaced++;
            else result.links++;
          }
          if (kept.length > 0) await links.add(kept.map((r) => linkDoc(r, scope)));
        }
        done += batch.length;
        progress('links', done);
        await breathe();
        check();
      }
      progress('finishing', done);
      await links.finish();
    } catch (err) {
      await links.abort().catch(() => {});
      throw signal?.aborted ? aborted() : err;
    }
  }

  if (opts.replaceScope && scope !== undefined) {
    progress('cleanup', done);
    result.removed = await deleteByScope(base, scope, { keep: { has: (id) => elementIds.has(id) || linkIds.has(id) } });
  }
  await saveTags(base, [...kinds]);
  progress('done', done);
  return result;
}
