import type { CanvasTab, Comment, DossierId, Element, ElementId, Link, Report, SavedQuery, View } from '../types';
import { checkDossier, DOSSIER_TABLES, insertGrouped, TABLE_NAMES, type DossierStorage, type DossierWrite, type ElementRows, type LinkRows, type OpeningStep, type RowPatch, type Rows, type StorageAdapter, type TableName } from './storage';
import { META_COLLECTION, RETIRED_QUERY_COLLECTIONS } from './baseCollections';
import { fromStoredRow, toStoredRow } from './rowFormat';
import { EVENT_GEO_NEAR, GEO_NEAR } from '../services/query/ndb/rows';

/**
 * Elements and links in a NeuroneDB base (for now one base for every dossier,
 * each dossier seeing only its rows):
 * collections `elements` and `links`, the latter an edge collection
 * (fromId → toId), with field indexes on dossierId, parentGroupId, fromId and
 * toId. NeuroneDB stores JSON: dates come back as ISO strings, which the
 * repositories already rehydrate (as with the encrypted Dexie tables); the
 * Date values of properties are marked in the rows (rowFormat.ts) and come
 * back as Dates. ZN's queries run on these rows (services/query/ndb/rows.ts),
 * through the indexes declared here (ROW_INDEXES).
 *
 * Writes go one after the other: a patch reads then rewrites its rows, and no
 * other write of this store may land in between.
 */

type Doc = { id: string; [field: string]: unknown };

/** A collection as the engine describes it (`collections()`). */
export interface CollectionInfo {
  name: string;
  edges: { from: string; to: string; at?: string } | null;
  indexes: (
    | { kind: 'field'; path: string; fold: IndexFold; expr?: IndexExpr }
    | { kind: 'interval'; name: string; start: string; end?: string; expr?: IntervalExpr }
    | { kind: 'point'; name: string; x: string; y: string; where?: { path: string; equals: string } }
    | { kind: 'text'; name: string; paths: string[] }
    | { kind: 'ngram'; path: string; fold: IndexFold; expr?: IndexExpr }
    | { kind: 'words'; path: string; expr?: IndexExpr }
    | { kind: 'geo'; path: string; expr?: IndexExpr }
  )[];
  /** Ranks (in `indexes`) of indexes to make again to serve at their best (declaring them again does it) */
  outdated?: number[];
}

/** Declares a collection and its indexes in another base, as `collections()` describes them. */
export async function declareCollection(db: NeuroneDBHandle, info: CollectionInfo): Promise<void> {
  await db.ensureCollection(info.name, info.edges ? { edges: info.edges } : undefined);
  for (const spec of info.indexes) {
    if (spec.kind === 'field') await db.ensureIndex(info.name, spec.path, { ...(spec.fold !== false ? { fold: spec.fold } : {}), ...spec.expr });
    else if (spec.kind === 'point') await db.ensurePointIndex(info.name, spec.name, { x: spec.x, y: spec.y, ...(spec.where ? { where: spec.where } : {}) });
    else if (spec.kind === 'interval') await db.ensureIntervalIndex(info.name, spec.name, { start: spec.start, ...(spec.end === undefined ? {} : { end: spec.end }), ...spec.expr });
    else if (spec.kind === 'ngram') await db.ensureNgramIndex(info.name, spec.path, { ...(spec.fold !== false ? { fold: spec.fold } : {}), ...spec.expr });
    else if (spec.kind === 'words') await db.ensureWordIndex(info.name, spec.path, spec.expr ?? {});
    else if (spec.kind === 'geo') await db.ensureGeoIndex(info.name, spec.path, spec.expr ?? {});
    else await db.ensureTextIndex(info.name, spec.name, spec.paths);
  }
}
type Where = Record<string, unknown>;
/** A value pick of the engine (planner/values.ts): among objects, those whose `field` equals `equals`, then `take`. */
export interface IndexPick {
  field?: string;
  equals?: string;
  fold?: 'case';
  take: string | string[];
  first?: boolean;
  truthy?: boolean;
  then?: IndexPick;
}
/** Fold of a field index: without accents nor case (true), without case only ('case'), none (false). */
export type IndexFold = boolean | 'case';
/** Expression of a field index (fallback paths, pick, conversions; `keyed`: one entry per object, under its key). */
export interface IndexExpr {
  fallback?: string[];
  pick?: IndexPick;
  cast?: ('text' | 'number' | 'instant' | 'civil' | 'day')[];
  keyed?: string;
}
/** Expression of an interval index: start taken elsewhere when absent, dates converted, one interval per object of a list (`each`). */
export interface IntervalExpr {
  fallback?: string[];
  cast?: 'instant'[];
  each?: string;
}
/** Edges of one direction between two nodes: count, first and last date (ms; null when none is dated). */
export type ContactSide = { count: number; first: number | null; last: number | null };

/** What the store uses of a NeuroneDB handle (the client, or the engine in tests). */
/** Where the engine stands in validating a bulk load: the last batch written, its indexes, the batches merged (documents read), the merged indexes. */
export interface FinishStep {
  step: string;
  done: number;
  total: number;
}

/** Progress of an index built over existing segments (step `build`): documents read, out of those to read. Not called when the index already exists. */
export type IndexProgress = (p: FinishStep) => void;

export interface NeuroneDBHandle {
  ensureCollection(name: string, opts?: { edges?: { from: string; to: string } }): Promise<void>;
  ensureIndex(collection: string, path: string, opts?: { fold?: IndexFold; onProgress?: IndexProgress } & IndexExpr): Promise<void>;
  /** Index of every point { lat, lng } at a path or expression (fallback, pick): NEAR, exactly. */
  ensureGeoIndex(collection: string, path: string, expr?: { fallback?: string[]; pick?: IndexPick; onProgress?: IndexProgress }): Promise<void>;
  /** Index of the words of the text values at a path or expression (LIKE, with a trigram index without accents nor case). */
  ensureWordIndex(collection: string, path: string, expr?: Omit<IndexExpr, 'keyed'> & { onProgress?: IndexProgress }): Promise<void>;
  /** Index of the trigrams of the text values at a path or expression (contains, starts, ends). */
  ensureNgramIndex(collection: string, path: string, opts?: { fold?: IndexFold; onProgress?: IndexProgress } & Omit<IndexExpr, 'keyed'>): Promise<void>;
  /** Removes the field (or trigram, `kind: 'ngram'`) index of this path and expression, whatever its fold; false when there was none. */
  dropIndex(collection: string, path: string, opts?: IndexExpr & { kind?: 'field' | 'ngram' | 'words' | 'geo' | 'text' | 'point' }): Promise<boolean>;
  get(collection: string, id: string): Promise<Doc | null>;
  getMany(collection: string, ids: string[]): Promise<(Doc | null)[]>;
  find(collection: string, q: { where: Where; limit?: number; after?: string | null }): Promise<{ docs: Doc[]; next: string | null }>;
  findIds(collection: string, q: { where: Where; limit?: number; after?: string | null }): Promise<{ ids: string[]; next: string | null }>;
  count(collection: string, q: { where: Where }): Promise<number>;
  /**
   * Documents per value of an indexed field (GROUP BY … COUNT), the most frequent first, read through
   * the index the options name (fold, cast…, as for ensureIndex): its groups are the values a query
   * through it finds equal; `idSet`: only those documents; past 200 000 distinct values, `tooMany`.
   */
  countBy(collection: string, path: string, q?: { limit?: number; idSet?: string; order?: 'desc' | 'asc'; fold?: boolean | 'case' } & IndexExpr): Promise<{ groups: { value: string | number | boolean | null; count: number }[]; distinct: number; total: number; tooMany: boolean; folded: boolean }>;
  scan(collection: string, q: { limit?: number; after?: string | null }): Promise<{ docs: Doc[]; next: string | null }>;
  putMany(collection: string, docs: Doc[]): Promise<void>;
  deleteMany(collection: string, ids: string[]): Promise<void>;
  /** `expect`: written only if these documents are still as read (null: absent), else CONFLICT and nothing written (NeuroneDB 6acc05e). */
  writeMany(ops: { collection: string; put?: Doc[]; delete?: string[]; expect?: { id: string; doc: Doc | null }[] }[]): Promise<void>;
  flush(): Promise<void>;
  compact(collection: string): Promise<void>;
  /** Removes a collection, its documents, indexes and files (irreversible); false when it did not exist. */
  dropCollection(collection: string): Promise<boolean>;
  ensureTextIndex(collection: string, name: string, paths: string[], opts?: { onProgress?: IndexProgress }): Promise<void>;
  /** `where`: only the documents whose field `path` holds the text `equals` (NeuroneDB format 10) */
  ensurePointIndex(collection: string, name: string, fields: { x: string; y: string; where?: { path: string; equals: string }; onProgress?: IndexProgress }): Promise<void>;
  ensureIntervalIndex(collection: string, name: string, fields: { start: string; end?: string; onProgress?: IndexProgress } & IntervalExpr): Promise<void>;
  /** `idSet`: only the documents of a set of ids kept in the base (idSet) */
  inBox(collection: string, name: string, rect: { minX: number; minY: number; maxX: number; maxY: number }, q?: { limit?: number; idSet?: string }): Promise<{ docs: Doc[]; truncated: boolean }>;
  /** Keeps a set of ids in the base's worker, for the `idSet` option of inBox and gridCount (16 at most); its name. */
  idSet(ids: string[]): Promise<string>;
  /** Keeps as a set of ids (idSet) a query's whole answer through its indexes, its ids not sent back; its name and size. */
  idSetOfQuery(collection: string, expr: unknown): Promise<{ set: string; total: number }>;
  /** Frees a set of ids (idSet); false when it did not exist. */
  dropIdSet(set: string): Promise<boolean>;
  /** Documents whose interval [start, end] overlaps the window (an interval index), by pages. */
  inWindow(collection: string, name: string, window: [number, number], q?: { limit?: number; after?: string | null }): Promise<{ docs: Doc[]; next: string | null }>;
  /** Calls back with the query's result now, then at each change (by batch); the returned function stops. */
  subscribe(query: Record<string, unknown>, onResult: (result: unknown) => void, onError?: (err: unknown) => void): Promise<() => Promise<void> | void>;
  /** Neighbours of a node, with the edges between them and their first and last date, by count. */
  contacts(collection: string, id: string, opts?: { window?: [number, number]; limit?: number }): Promise<{ contacts: (ContactSide & { id: string; out: ContactSide; in: ContactSide })[]; total: number }>;
  /**
   * Edges of several nodes, each in its window, without their ids: per edge its neighbour, date (null:
   * undated) and direction (`out` 1: it leaves the node), in columns, request i at starts[i] ..
   * starts[i + 1], by date. At most `limit` per request (`truncated` beyond), 1 000 000 per call.
   */
  entriesOf(
    collection: string,
    requests: { id: string; window?: [number, number] }[],
    opts?: { direction?: 'out' | 'in' | 'both'; limit?: number },
  ): Promise<{ nbr: string[]; at: (number | null)[]; out: Uint8Array; starts: Uint32Array; truncated: Uint8Array }>;
  /** Dated edges of a node counted per equal slice of time (all, or one direction). */
  histogram(collection: string, id: string, opts: { window?: [number, number]; buckets: number; direction?: 'out' | 'in' | 'both' }): Promise<{ from: number; to: number; counts: Uint32Array; undated: number }>;
  /** Ids of the documents matching a composed query (and, or, not, conditions on field paths), by pages. */
  query(collection: string, expr: unknown, opts?: { limit?: number; after?: string | null; indexOnly?: boolean }): Promise<{ ids: string[]; next: string | null; unplanned?: true }>;
  /** Edges whose both ends are among these nodes (loops included), sorted. */
  edgesAmong(collection: string, ids: string[], opts?: { window?: [number, number] }): Promise<string[]>;
  /** Edges between two nodes, both ways, by date then id (undated after, `at` null), by pages: `next` back as `after`. */
  edgesBetween(
    collection: string,
    a: string,
    b: string,
    opts?: { window?: [number, number]; limit?: number; after?: { at: number | null; id: string } },
  ): Promise<{ edges: { id: string; at: number | null }[]; next: { at: number | null; id: string } | null }>;
  /** Nodes reached from several nodes in at most `depth` hops, starts included. */
  reach(collection: string, ids: string[], opts?: { depth?: number; window?: [number, number] }): Promise<string[]>;
  /** Documents of the rectangle counted per cell of a cols × rows grid (counts[j * cols + i]), without reading them. */
  gridCount(collection: string, name: string, rect: { minX: number; minY: number; maxX: number; maxY: number }, grid: { cols: number; rows: number }, q?: { idSet?: string }): Promise<{ counts: Uint32Array; total: number }>;
  /** Bounds of the points of a point index, from memory (no read); never smaller than the points, null when it holds none. */
  extent(collection: string, name: string): Promise<{ minX: number; minY: number; maxX: number; maxY: number } | null>;
  adjacent(collection: string, ids: string[], opts?: { window?: [number, number] }): Promise<[string, string][]>;
  similarNodes(collection: string, id: string, opts?: { k?: number; window?: [number, number] }): Promise<{ id: string; score: number; common: number }[]>;
  /** Collections and what declares them (edge fields, indexes): enough to rebuild them elsewhere. */
  collections(): Promise<CollectionInfo[]> | CollectionInfo[];
  bulkLoad(collection: string, opts?: { edges?: { from: string; to: string; at?: string } | null }): Promise<{ add(docs: Doc[], opts?: { onProgress?: (p: FinishStep) => void }): Promise<void>; commit(opts?: { onProgress?: (p: FinishStep) => void }): Promise<unknown>; abort(): Promise<void> }>;
  neighbors(collection: string, id: string, opts?: { depth?: number; limit?: number }): Promise<string[]>;
  path(collection: string, a: string, b: string, opts?: { maxDepth?: number; window?: [number, number] }): Promise<string[] | null>;
  search(collection: string, name: string, text: string, opts?: { limit?: number; after?: string | null; rank?: boolean }): Promise<{ docs: Doc[]; next: string | null; scores?: number[]; partial?: true }>;
  stats(): Promise<{ collections: Record<string, { docs: number }> }> | { collections: Record<string, { docs: number }> };
}

const ELEMENTS = 'elements';
const LINKS = 'links';
const FIND_PAGE = 10_000;
const IDS_PAGE = 100_000;
/** Values per `in` condition (NeuroneDB's own limit). */
const IN_CHUNK = 10_000;

function chunks<T>(list: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
}

/**
 * Links NeuroneDB can store: both ends set (an edge collection refuses the
 * others, and the whole write with them). The others are left out with a
 * warning: the store then has one link fewer than the Y.Doc, so the mirror
 * check (reconcileDexieMirror) rebuilds that dossier's copy at each opening,
 * once, until the link is fixed or deleted.
 */
export function storableLinks<T>(links: T[]): T[] {
  const ok = (l: T) => {
    const { fromId, toId } = l as { fromId?: unknown; toId?: unknown };
    return typeof fromId === 'string' && fromId !== '' && typeof toId === 'string' && toId !== '';
  };
  if (links.every(ok)) return links;
  const left = links.filter((l) => !ok(l));
  console.warn('[ZN] Links without both ends, not stored in NeuroneDB:', left.map((l) => (l as { id?: unknown }).id));
  return links.filter(ok);
}

/** Field of the query projection that earlier versions stored in the rows (removed when read or migrated). */
const QUERY_FIELD = '_q';

/** A row as stored: JSON (Date → ISO string, undefined dropped), the Date values of properties marked. */
export function storedDoc(row: unknown): Doc {
  const doc = toStoredRow(row) as Doc;
  delete doc[QUERY_FIELD];
  return doc;
}

/** A row without the projection an earlier version stored in it. */
function bare(doc: Doc): Doc;
function bare(doc: Doc | null): Doc | null;
function bare(doc: Doc | null): Doc | null {
  if (doc === null || !(QUERY_FIELD in doc)) return doc;
  const { [QUERY_FIELD]: _drop, ...rest } = doc;
  void _drop;
  return rest as Doc;
}

/** Ids checked per query before an insert (the engine's limit for IN). */
const INSERT_CHECK = 10_000;

/** A stored row as ZN reads it: without a carried projection, the marked dates of properties as Dates. */
const readRow = (doc: Doc): Doc => fromStoredRow(bare(doc));

/**
 * Indexes of the rows for ZN's queries (services/query/ndb/rows.ts): each one
 * the very expression a translated condition carries, so that the engine's
 * planner serves it (equality, IN, ranges). Text in ZN is compared in lower
 * case: those indexes are folded the same way (`fold: 'case'`, accents kept),
 * so that they answer by ids alone. Properties by key:
 * one entry per property, under its key in lower case (`fold: 'case'`), for
 * text, number and date comparisons.
 */
const PROPERTY = { fold: 'case' as const, take: 'value' };
const PROPERTY_DATE = { fold: 'case' as const, take: ['asDate', 'value'] };
/** Elements and links carry the same fields for these (a link's label, tags, confidence, dates, properties). */
export const ITEM_INDEXES: readonly [string, { fold?: IndexFold } & IndexExpr][] = [
    ['label', { fold: 'case', cast: ['text'] }],
    ['tags', { fold: 'case', cast: ['text'] }],
    ['confidence', { cast: ['number'] }],
    ['date', { fallback: ['dateRange.start'], cast: ['instant'] }],
    ['createdAt', { cast: ['instant'] }],
    ['properties', { pick: PROPERTY, keyed: 'key', fold: 'case', cast: ['text'] }],
    ['properties', { pick: PROPERTY, keyed: 'key', cast: ['number'] }],
    ['properties', { pick: PROPERTY_DATE, keyed: 'key', cast: ['civil'] }],
];

/**
 * Indexes earlier versions declared, removed at opening: a date equality is
 * now a range on the instant (`between` its local day), the day indexes are
 * no longer read.
 */
const RETIRED_ROW_INDEXES: readonly [string, IndexExpr][] = [
  ['date', { fallback: ['dateRange.start'], cast: ['instant', 'day'] }],
  ['properties', { pick: PROPERTY_DATE, keyed: 'key', cast: ['civil', 'day'] }],
];
const ROW_INDEXES: Record<string, readonly [string, { fold?: IndexFold } & IndexExpr][]> = { [ELEMENTS]: ITEM_INDEXES, [LINKS]: ITEM_INDEXES };

/**
 * Trigram indexes of the rows, for CONTAINS, STARTS, ENDS, MATCHES and LIKE
 * (the expression rows.ts gives them): without accents nor case, the fold LIKE
 * needs (the others are served too, candidates rechecked). The label only, of
 * elements and links, until the writing cost of more is measured.
 */
export const NGRAM_INDEXES: readonly [string, string, { fold: IndexFold; cast: ['text'] }][] = [
  [ELEMENTS, 'label', { fold: true, cast: ['text'] }],
  [LINKS, 'label', { fold: true, cast: ['text'] }],
];

/** JSON with sorted keys: the same expression written in another order compares equal. */
function canonical(v: unknown): string {
  if (v === undefined || v === null || typeof v !== 'object') return JSON.stringify(v ?? null);
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`;
  const o = v as Record<string, unknown>;
  return `{${Object.keys(o).filter((k) => o[k] !== undefined).sort().map((k) => `${JSON.stringify(k)}:${canonical(o[k])}`).join(',')}}`;
}

/**
 * Declares a row index; one on the same path and expression with another
 * fold (an earlier version's) is removed first, the engine keeping one fold
 * per expression.
 */
async function ensureRowIndex(db: NeuroneDBHandle, collection: string, path: string, opts: { fold?: IndexFold } & IndexExpr, kind: 'field' | 'ngram' = 'field'): Promise<void> {
  const { fold = false, ...expr } = opts;
  const shape = canonical(Object.keys(expr).length > 0 ? expr : undefined);
  const info = (await db.collections()).find((c) => c.name === collection);
  const same = info?.indexes.find((s) => s.kind === kind && s.path === path && canonical(s.expr) === shape);
  if (same !== undefined && (same.kind === 'field' || same.kind === 'ngram') && same.fold !== fold) await db.dropIndex(collection, path, { ...expr, kind });
  if (kind === 'ngram') await db.ensureNgramIndex(collection, path, opts);
  else await db.ensureIndex(collection, path, opts);
}

/** Point indexes of the elements, for NEAR: the expressions the translation gives it (rows.ts). */
export const GEO_INDEXES: readonly { path: string; fallback?: readonly string[]; pick?: { take: readonly string[] } }[] = [GEO_NEAR, EVENT_GEO_NEAR];

/** Version of the rows' format: 2, property dates marked (rowFormat.ts) and no projection. */
const ROW_FORMAT = 2;
/** A Date as JSON wrote it (toISOString): how a version 1 row kept a property's Date value. */
const ISO_DATE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

/** Property types whose value ZN holds as a Date. */
const DATE_TYPES = new Set(['date', 'datetime']);

/** A version 1 row in ZN's terms: values of date properties written by toISOString taken back as Dates. */
function legacyRow(doc: Doc): Doc {
  const revive = (props: unknown) =>
    Array.isArray(props)
      ? props.map((p: { value?: unknown; type?: unknown } | null) =>
          p && DATE_TYPES.has(p.type as string) && typeof p.value === 'string' && ISO_DATE.test(p.value) ? { ...p, value: new Date(p.value) } : p,
        )
      : props;
  const out: Doc = { ...bare(doc) };
  if (Array.isArray(out.properties)) out.properties = revive(out.properties);
  if (Array.isArray(out.events)) out.events = (out.events as { properties?: unknown }[]).map((ev) => (ev && Array.isArray(ev.properties) ? { ...ev, properties: revive(ev.properties) } : ev));
  return out;
}

/**
 * Brings a base to the current row format, once (a mark in META_COLLECTION):
 * the rows of elements and links written again (property dates marked, no
 * projection), the query collections of earlier versions emptied. Version 1
 * kept a property's Date as its ISO text: the value of a date or datetime
 * property in that exact form (milliseconds and Z) is taken back as a Date.
 * Starting again after a cut gives the same rows. `room`: checks, before the
 * rows are written again, that the storage left holds them (throws otherwise).
 */
async function migrateRows(db: NeuroneDBHandle, room?: () => Promise<void>, onStep?: (step: OpeningStep) => void): Promise<void> {
  await db.ensureCollection(META_COLLECTION);
  const mark = await db.get(META_COLLECTION, 'rowFormat');
  if (typeof mark?.version === 'number' && mark.version >= ROW_FORMAT) return;
  onStep?.({ step: 'rows' });
  const stats = (await db.stats()).collections;
  if ((stats[ELEMENTS]?.docs ?? 0) + (stats[LINKS]?.docs ?? 0) > 0) await room?.();
  for (const collection of [ELEMENTS, LINKS]) {
    for (let after: string | null = null; ; ) {
      const page: { docs: Doc[]; next: string | null } = await db.scan(collection, { limit: 1000, after });
      if (page.docs.length > 0) await db.writeMany([{ collection, put: page.docs.map((d) => storedDoc(legacyRow(d))) }]);
      if ((after = page.next) === null) break;
    }
  }
  for (const q of RETIRED_QUERY_COLLECTIONS) {
    if ((stats[q]?.docs ?? 0) === 0) continue;
    for (;;) {
      const page = await db.scan(q, { limit: FIND_PAGE });
      if (page.docs.length === 0) break;
      await db.deleteMany(q, page.docs.map((d) => d.id));
    }
    await db.flush();
    await db.compact(q);
  }
  await db.putMany(META_COLLECTION, [{ id: 'rowFormat', version: ROW_FORMAT }]);
}

async function allDocs(db: NeuroneDBHandle, collection: string, where: Where): Promise<Doc[]> {
  const out: Doc[] = [];
  for (let after: string | null = null; ; ) {
    const page: { docs: Doc[]; next: string | null } = await db.find(collection, { where, limit: FIND_PAGE, after });
    out.push(...page.docs);
    if ((after = page.next) === null) return out;
  }
}

async function allIds(db: NeuroneDBHandle, collection: string, where: Where): Promise<string[]> {
  const out: string[] = [];
  for (let after: string | null = null; ; ) {
    const page: { ids: string[]; next: string | null } = await db.findIds(collection, { where, limit: IDS_PAGE, after });
    out.push(...page.ids);
    if ((after = page.next) === null) return out;
  }
}

/** Every id of a collection, from the engine's ids (no document read). */
async function everyId(db: NeuroneDBHandle, collection: string): Promise<string[]> {
  const out: string[] = [];
  for (let after: string | null = null; ; ) {
    const page: { ids: string[]; next: string | null } = await db.query(collection, { path: 'id', op: 'exists' }, { limit: IDS_PAGE, after });
    out.push(...page.ids);
    if ((after = page.next) === null) return out;
  }
}

/** Ids of the links with an end among these elements, each once. */
async function touchingIds(db: NeuroneDBHandle, elementIds: string[]): Promise<string[]> {
  const ids = new Set<string>();
  for (const part of chunks([...new Set(elementIds)], IN_CHUNK)) {
    for (const end of ['fromId', 'toId']) for (const id of await allIds(db, LINKS, { [end]: { in: part } })) ids.add(id);
  }
  return [...ids];
}

/**
 * Prepares the base: collections, the current row format, indexes
 * (idempotent). `room`: checks that the storage left holds a rewrite of the
 * rows, run before a base of an earlier format is brought to the current one.
 */
export async function prepareNeuroneDBStorage(
  db: NeuroneDBHandle,
  opts: { room?: () => Promise<void>; dedicated?: boolean; onStep?: (step: OpeningStep) => void } = {},
): Promise<void> {
  // Each index checked (built when missing) in turn, counted for the loading screen
  type Task = () => Promise<unknown>;
  const before: Task[] = [];
  const after: Task[] = [];
  for (const name of TABLE_NAMES) {
    // Links are an edge collection (fromId → toId), for the graph queries
    await db.ensureCollection(name, name === LINKS ? { edges: { from: 'fromId', to: 'toId' } } : undefined);
    for (const field of DOSSIER_TABLES[name].indexes) {
      // A base of one dossier: every row is of it, the dossierId index would only take room
      if (opts.dedicated && field === 'dossierId') before.push(() => db.dropIndex(name, field));
      else before.push(() => db.ensureIndex(name, field));
    }
  }
  before.push(() => db.ensureTextIndex(ELEMENTS, TEXT_INDEX, ['label', 'notes']));
  before.push(() => db.ensurePointIndex(ELEMENTS, ELEMENT_CANVAS_INDEX, { x: 'position.x', y: 'position.y' }));
  // What the canvas reads apart from positions (canvasGather.ts): groups, elements drawn larger than usual
  for (const path of CANVAS_FIELD_INDEXES) before.push(() => db.ensureIndex(ELEMENTS, path));
  for (const [collection, indexes] of Object.entries(ROW_INDEXES)) for (const [path, o] of indexes) after.push(() => ensureRowIndex(db, collection, path, o));
  for (const collection of [ELEMENTS, LINKS]) for (const [path, expr] of RETIRED_ROW_INDEXES) after.push(() => db.dropIndex(collection, path, expr));
  for (const [collection, path, o] of NGRAM_INDEXES) {
    after.push(() => ensureRowIndex(db, collection, path, o, 'ngram'));
    // Its words too, for LIKE (the engine compares the query's words with the vocabulary)
    after.push(() => db.ensureWordIndex(collection, path, { cast: o.cast }));
  }
  for (const g of GEO_INDEXES) {
    after.push(() => db.ensureGeoIndex(ELEMENTS, g.path, { ...(g.fallback ? { fallback: [...g.fallback] } : {}), ...(g.pick ? { pick: { take: [...g.pick.take] } } : {}) }));
  }
  for (const iv of INTERVAL_INDEXES) after.push(() => db.ensureIntervalIndex(iv.collection, iv.name, { start: iv.start, ...(iv.end ? { end: iv.end } : {}), ...iv.expr }));
  const total = before.length + after.length;
  let done = 0;
  const run = async (tasks: Task[]) => {
    for (const task of tasks) {
      opts.onStep?.({ step: 'indexes', done, total });
      await task();
      done++;
    }
  };
  await run(before);
  await migrateRows(db, opts.room, opts.onStep);
  await run(after);
}

/**
 * Interval indexes of the timeline (inWindow): the elements' events, one per
 * event; the period of an element or a link (`dateRange`), or else its date
 * (an instant). A period without an end is an instant here: the timeline
 * draws it until now, so it widens its window and rechecks. Creation dates
 * need none: the createdAt field index serves their ranges.
 */
export const INTERVAL_INDEXES: readonly { collection: string; name: string; start: string; end?: string; expr: IntervalExpr }[] = [
  { collection: ELEMENTS, name: 'events', start: 'date', end: 'dateEnd', expr: { each: 'events', cast: ['instant'] } },
  { collection: ELEMENTS, name: 'period', start: 'dateRange.start', end: 'dateRange.end', expr: { fallback: ['date'], cast: ['instant'] } },
  { collection: LINKS, name: 'period', start: 'dateRange.start', end: 'dateRange.end', expr: { fallback: ['date'], cast: ['instant'] } },
];

/**
 * Point index of the elements' positions on the canvas: what a view of the
 * canvas shows (inBox), and the overview's density (gridCount), without
 * reading the rows.
 */
export const ELEMENT_CANVAS_INDEX = 'canvas';
/** Field indexes of the elements the canvas reads by (groups, custom sizes). */
export const CANVAS_FIELD_INDEXES = ['isGroup', 'visual.customWidth', 'visual.customHeight'] as const;

/** Text index of the elements (label and notes), for DossierQueries.search. */
const TEXT_INDEX = 'text';

/** Every row of a collection, by pages of ids (a base that holds one dossier). */
async function scanAll(db: NeuroneDBHandle, collection: string): Promise<Doc[]> {
  const out: Doc[] = [];
  for (let after: string | null = null; ; ) {
    const page: { docs: Doc[]; next: string | null } = await db.scan(collection, { limit: FIND_PAGE, after });
    out.push(...page.docs);
    if ((after = page.next) === null) return out;
  }
}

/**
 * The store over an open, prepared base (prepareNeuroneDBStorage). `dedicated`:
 * the base holds one dossier only, so its rows are read by a plain scan and
 * counted in constant time from the base's statistics.
 */
/** The store over a base, and when its writes are done. */
export interface NeuroneDBStorage extends StorageAdapter {
  /** Settles once every write asked so far has reached the base (a read of the base after it sees them). */
  settled(): Promise<void>;
}

export function createNeuroneDBStorage(db: NeuroneDBHandle, options: { dedicated?: boolean } = {}): NeuroneDBStorage {
  const dedicated = options.dedicated === true;
  type Listener = (table: TableName, rows: number) => void;
  const listeners = new Set<Listener>();
  let queue: Promise<unknown> = Promise.resolve();
  /**
   * Rows per dossier, kept until the next write: counting walks the index
   * keys (about 150 ms for 900 000 rows under Node), and the home page asks
   * for every dossier card.
   */
  const counts = new Map<string, number>();
  let generation = 0;
  /** Runs the writes one at a time, in call order; a failure does not block the next ones. */
  const exclusive = <R>(run: () => Promise<R>): Promise<R> => {
    const result = queue.then(() => {
      generation++;
      counts.clear();
      return run();
    }).finally(() => {
      generation++;
      counts.clear();
    });
    queue = result.catch(() => {});
    return result;
  };
  const notify = (table: TableName, n: number) => {
    if (n > 0) for (const listener of listeners) listener(table, n);
  };

  /** Ids among these that are rows of the dossier. */
  async function owned(collection: TableName, dossierId: DossierId, ids: string[]): Promise<string[]> {
    if (ids.length === 0) return [];
    const docs = await db.getMany(collection, ids);
    return ids.filter((_, i) => docs[i]?.dossierId === dossierId);
  }

  /**
   * Refuses an insert of an id already there (a row of any dossier, or twice in the list), as Dexie's
   * bulkAdd does: an insert never replaces a row. `freed`: ids the same write deletes first; `put`: ids
   * the same write puts before (taken then).
   */
  async function refuseTaken(collection: TableName, list: { id: string }[], freed: ReadonlySet<string> = new Set(), put: ReadonlySet<string> = new Set()): Promise<void> {
    const asked = list.map((r) => r.id);
    let taken = asked.find((id, i) => put.has(id) || asked.indexOf(id) !== i);
    // Ids known by the segments' ids, no row read (an `id IN` query)
    for (let i = 0; taken === undefined && i < asked.length; i += INSERT_CHECK) {
      const part = asked.slice(i, i + INSERT_CHECK);
      const found = (await db.query(collection, { path: 'id', op: 'in', value: part }, { limit: part.length })).ids;
      taken = found.find((id) => !freed.has(id));
    }
    if (taken !== undefined) {
      const err = new Error(`${collection}: id ${taken} already present, insert refused`);
      err.name = 'ConstraintError';
      throw err;
    }
  }

  function rows<T extends { id: string; dossierId: DossierId }>(collection: TableName, dossierId: DossierId): Rows<T> {
    const mine = (d: Doc | null) => (d !== null && d.dossierId === dossierId ? (readRow(d) as unknown as T) : undefined);
    const putNow = (rows: T[]) => {
      checkDossier(dossierId, rows);
      const list = collection === LINKS ? storableLinks(rows) : rows;
      return list.length === 0 ? Promise.resolve() : db.writeMany([{ collection, put: list.map(storedDoc) }]);
    };
    return {
      get: async (id) => mine(await db.get(collection, id)),
      getMany: async (ids) => (await db.getMany(collection, ids)).map(mine),
      all: async () => (dedicated ? await scanAll(db, collection) : await allDocs(db, collection, { dossierId })).map(readRow) as unknown as T[],
      // Keys only, no document read: every id of a dedicated base, or by the dossierId index
      ids: () => (dedicated ? everyId(db, collection) : allIds(db, collection, { dossierId })),
      count: async () => {
        if (dedicated) return (await db.stats()).collections[collection]?.docs ?? 0;
        const cacheKey = `${collection}\u0000${dossierId}`;
        const known = counts.get(cacheKey);
        if (known !== undefined) return known;
        // A count that a write overtook is returned, not kept
        const before = generation;
        const n = await db.count(collection, { where: { dossierId } });
        if (generation === before) counts.set(cacheKey, n);
        return n;
      },
      put: (list) => exclusive(() => putNow(list)),
      insert: (list) =>
        exclusive(async () => {
          if (list.length === 0) return;
          checkDossier(dossierId, list);
          await refuseTaken(collection, list);
          await putNow(list);
          notify(collection, list.length);
        }),
      patch: (patches: RowPatch<T>[]) =>
        exclusive(async () => {
          if (patches.length === 0) return;
          const merged = new Map<string, Doc>();
          const stored = await db.getMany(collection, [...new Set(patches.map((p) => p.id))]);
          for (const d of stored) if (d && d.dossierId === dossierId) merged.set(d.id, d);
          for (const { id, changes } of patches) {
            const d = merged.get(id);
            if (d) merged.set(id, storedDoc({ ...readRow(d), ...changes, id }));
          }
          if (merged.size > 0) await db.writeMany([{ collection, put: [...merged.values()] }]);
        }),
      delete: (ids) =>
        exclusive(async () => {
          const own = await owned(collection, dossierId, ids);
          if (own.length > 0) await db.writeMany([{ collection, delete: own }]);
        }),
    };
  }

  function dossier(dossierId: DossierId): DossierStorage {
    const elements: ElementRows = {
      ...rows<Element>(ELEMENTS, dossierId),
      byParentGroup: async (groupId: ElementId) =>
        (await allDocs(db, ELEMENTS, { parentGroupId: groupId })).filter((d) => d.dossierId === dossierId).map(readRow) as unknown as Element[],
    };
    const links: LinkRows = {
      ...rows<Link>(LINKS, dossierId),
      touching: async (elementIds) => {
        const ids = await touchingIds(db, elementIds);
        return (await db.getMany(LINKS, ids)).filter((d): d is Doc => d !== null && d.dossierId === dossierId).map(readRow) as unknown as Link[];
      },
    };
    const clearNow = async () => {
      for (const name of TABLE_NAMES) {
        const own = dedicated ? await everyId(db, name) : await allIds(db, name, { dossierId });
        for (const part of chunks(own, IDS_PAGE)) await db.writeMany([{ collection: name, delete: part }]);
      }
    };
    return {
      id: dossierId,
      elements,
      links,
      views: rows<View>('views', dossierId),
      reports: rows<Report>('reports', dossierId),
      canvasTabs: rows<CanvasTab>('canvasTabs', dossierId),
      savedQueries: rows<SavedQuery>('savedQueries', dossierId),
      comments: rows<Comment>('comments', dossierId),
      write: (batch: DossierWrite) =>
        exclusive(async () => {
          const ops = batch as Record<TableName, { put?: { id: string; dossierId?: unknown }[]; insert?: { id: string; dossierId?: unknown }[]; delete?: string[] } | undefined>;
          const touching = batch.links?.deleteTouching?.length ? await touchingIds(db, batch.links.deleteTouching) : [];
          // writeMany: entries in order, each one deletions then writes; all
          // deletions first, as in the Dexie transaction
          const deletes: { collection: string; delete: string[] }[] = [];
          const puts: { collection: string; put: Doc[] }[] = [];
          for (const name of TABLE_NAMES) {
            const op = ops[name];
            const del = [...(op?.delete ?? []), ...(name === LINKS ? touching : [])];
            const own = del.length > 0 ? await owned(name, dossierId, del) : [];
            if (own.length > 0) deletes.push({ collection: name, delete: own });
            // An insert of an id there refuses the whole write (nothing written yet); a put of the same write counts as there
            if (op?.insert?.length) {
              checkDossier(dossierId, op.insert);
              await refuseTaken(name, op.insert, new Set(own), new Set((op.put ?? []).map((r) => r.id)));
            }
            const put = [...(op?.put ?? []), ...(op?.insert ?? [])];
            if (put.length === 0) continue;
            checkDossier(dossierId, put);
            puts.push({ collection: name, put: (name === LINKS ? storableLinks(put) : put).map(storedDoc) });
          }
          await db.writeMany([...deletes, ...puts]);
          for (const name of TABLE_NAMES) notify(name, ops[name]?.insert?.length ?? 0);
        }),
      clear: () => exclusive(clearNow),
      // Journal emptied into segments, then each collection rewritten without
      // its masked rows: a rewrite of the whole base (one base for every dossier).
      erase: () =>
        exclusive(async () => {
          await db.flush();
          for (const name of TABLE_NAMES) await db.compact(name);
        }),
    };
  }

  const adapter: StorageAdapter = {
    dossier,
    // Through the engine: links are an edge collection, elements carry a text index
    queries: (dossierId) => ({
      neighbors: async (elementId, opts = {}) => (await db.neighbors(LINKS, elementId, { depth: opts.depth ?? 1, limit: opts.limit })) as ElementId[],
      path: async (fromId, toId, opts = {}) => (await db.path(LINKS, fromId, toId, { maxDepth: opts.maxDepth ?? 4 })) as ElementId[] | null,
      search: async (text, opts = {}) =>
        (await db.search(ELEMENTS, TEXT_INDEX, text, { limit: opts.limit ?? 50 })).docs.filter((d) => d.dossierId === dossierId).map(readRow) as unknown as Element[],
    }),
    insertByDossier: (rowsByDossier) => insertGrouped(adapter, rowsByDossier),
    deleteDossier: async (id) => {
      const d = dossier(id);
      await d.clear();
      await d.erase();
    },
    clear: () =>
      exclusive(async () => {
        for (const collection of TABLE_NAMES) {
          for (;;) {
            const page = await db.scan(collection, { limit: FIND_PAGE });
            if (page.docs.length === 0) break;
            await db.deleteMany(collection, page.docs.map((d) => d.id));
          }
        }
      }),
    totals: async () => {
      const stats = await db.stats();
      return Object.fromEntries(TABLE_NAMES.map((name) => [name, stats.collections[name]?.docs ?? 0])) as Record<TableName, number>;
    },
    onInsert(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    // One open handle: nothing to keep open nor to close here
    using: (_dossierId, fn) => fn(),
    hold: async () => async () => {},
    pin: async () => {},
    unpin: async () => {},
  };
  return { ...adapter, settled: () => queue.then(() => {}) };
}
