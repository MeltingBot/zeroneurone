import { GEO_INDEX, IMPORTED_ELEMENTS, IMPORTED_LINKS, IMPORTED_TEXT, SCOPE_FIELD, SHARED_FIELD, TIME_ORDER_FIELDS, TIME_ORDER_INDEX } from '../db/importedData';
import { ELEMENT_DAY_FIELD, LINK_DAY_FIELD } from '../utils/dayStamp';
import type { NeuroneDBHandle } from '../db/neuronedbStorage';
import { importedHistogram, searchPage } from './importedPromotion';
import type { LakeElementRow, LakeLinkRow } from './dataLakeWrite';

/**
 * The DataLake read by query for the plugin API (api.datalake), never loaded
 * whole: counts, the links between two elements in time order, a period, an
 * area, the text search. Rows come back as writers give them
 * (dataLakeWrite.ts), with the scope they were written in (contract 2), and
 * without what ZN keeps for itself (place on the canvas, the links' `t`).
 */

type Doc = { id: string; [k: string]: unknown };
export type Period = [number, number];

/** Link documents read at once. */
const READ = 500;

async function collectionsOf(base: Pick<NeuroneDBHandle, 'collections'>): Promise<Set<string>> {
  return new Set((await base.collections()).map((c) => c.name));
}

const str = (v: unknown): string | undefined => (typeof v === 'string' && v !== '' ? v : undefined);

/** An element document as a row: its fields, `shared`, and `canvas: false` when it has no place on the canvas. */
export function elementRowOf(d: Doc): LakeElementRow {
  const row: LakeElementRow = { id: d.id, label: typeof d.label === 'string' ? d.label : d.id };
  const kind = str(d.kind);
  if (kind) row.kind = kind;
  const g = d.geo as { lat?: unknown; lng?: unknown } | undefined;
  if (g && typeof g.lat === 'number' && typeof g.lng === 'number') row.geo = { lat: g.lat, lng: g.lng };
  if (typeof d.t === 'number') {
    row.t = d.t;
    if (d[ELEMENT_DAY_FIELD] === true) row.tDay = true;
  }
  const source = str(d.source);
  if (source) row.source = source;
  const notes = str(d.notes);
  if (notes) row.notes = notes;
  if (d.properties && typeof d.properties === 'object') row.properties = d.properties as Record<string, unknown>;
  if (d[SHARED_FIELD] === true) row.shared = true;
  if (!d.position) row.canvas = false;
  const of = str(d.of);
  if (of) row.of = of;
  const scope = str(d[SCOPE_FIELD]);
  if (scope) row.scope = scope;
  return row;
}

export function linkRowOf(d: Doc): LakeLinkRow {
  const row: LakeLinkRow = { id: d.id, fromId: String(d.fromId), toId: String(d.toId) };
  if (typeof d.at === 'number') {
    row.at = d.at;
    if (d[LINK_DAY_FIELD] === true) row.atDay = true;
    if (typeof d.end === 'number') row.end = d.end;
  }
  const type = str(d.type);
  if (type) row.type = type;
  const label = str(d.label);
  if (label) row.label = label;
  const lg = d.geo as { lat?: unknown; lng?: unknown } | undefined;
  if (lg && typeof lg.lat === 'number' && typeof lg.lng === 'number') row.geo = { lat: lg.lat, lng: lg.lng };
  const source = str(d.source);
  if (source) row.source = source;
  const notes = str(d.notes);
  if (notes) row.notes = notes;
  if (d.properties && typeof d.properties === 'object') row.properties = d.properties as Record<string, unknown>;
  const scope = str(d[SCOPE_FIELD]);
  if (scope) row.scope = scope;
  return row;
}

type CountBase = Pick<NeuroneDBHandle, 'collections' | 'stats' | 'count' | 'query'>;

/** Documents of a collection matching every condition (equalities): the engine's count when one indexed field says it, ids counted otherwise. */
async function countWhere(base: CountBase, collection: string, where: Record<string, string>): Promise<number> {
  const fields = Object.keys(where);
  if (fields.length === 0) return (await base.stats()).collections[collection]?.docs ?? 0;
  const info = (await base.collections()).find((c) => c.name === collection);
  if (fields.length === 1 && info?.indexes.some((x) => x.kind === 'field' && x.path === fields[0] && x.expr === undefined)) {
    return base.count(collection, { where });
  }
  const leaves = fields.map((path) => ({ path, op: 'eq' as const, value: where[path]! }));
  const expr = leaves.length === 1 ? leaves[0] : { and: leaves };
  let n = 0;
  for (let after: string | null = null; ; ) {
    const page: { ids: string[]; next: string | null } = await base.query(collection, expr, { limit: 100_000, after });
    n += page.ids.length;
    if ((after = page.next) === null) return n;
  }
}

/** Rows of the DataLake, of one scope and, for elements, one kind. */
export async function countRows(base: CountBase, sel: { scope?: string; kind?: string } = {}): Promise<{ elements: number; links: number }> {
  const have = await collectionsOf(base);
  const scoped: Record<string, string> = sel.scope !== undefined ? { [SCOPE_FIELD]: sel.scope } : {};
  return {
    elements: have.has(IMPORTED_ELEMENTS) ? await countWhere(base, IMPORTED_ELEMENTS, { ...scoped, ...(sel.kind !== undefined ? { kind: sel.kind } : {}) }) : 0,
    links: have.has(IMPORTED_LINKS) ? await countWhere(base, IMPORTED_LINKS, scoped) : 0,
  };
}

type LinksBase = Pick<NeuroneDBHandle, 'collections' | 'edgesBetween' | 'getMany'>;

/** Where a page of links stopped (contract 5): the date of its last link (null: undated) and its id. */
export interface LinkCursor {
  at: number | null;
  id: string;
}

/**
 * The links between `a` and `b` (either direction, loops left out), the
 * `limit` oldest in time order (then by id) after the cursor `after`, with
 * `truncated` and `next` (the cursor of the next page) when there are more.
 * Read by the engine's pages of edges between two nodes (edgesBetween),
 * whatever their number in one millisecond. Without `period`, undated links
 * come after the dated ones. `types`: only links of these types.
 */
export async function linksBetween(base: LinksBase, a: string, b: string, o: { period?: Period; limit: number; types?: string[]; after?: LinkCursor }): Promise<{ links: LakeLinkRow[]; truncated: boolean; next: LinkCursor | null }> {
  const limit = Math.max(0, Math.floor(o.limit));
  if (a === b || limit === 0 || !(await collectionsOf(base)).has(IMPORTED_LINKS)) return { links: [], truncated: false, next: null };
  const types = o.types ? new Set(o.types) : null;
  const need = limit + 1;
  const out: LakeLinkRow[] = [];
  const keep = (d: Doc | null): d is Doc => d !== null && d.fromId !== d.toId
    && ((d.fromId === a && d.toId === b) || (d.fromId === b && d.toId === a))
    && (types === null || (typeof d.type === 'string' && types.has(d.type)));
  let after = o.after;
  // Edges of both directions in date then id order: their documents read page by page, the types kept
  for (;;) {
    const page = await base.edgesBetween(IMPORTED_LINKS, a, b, { limit: Math.min(100_000, Math.max(need - out.length, 1000)), ...(o.period ? { window: o.period } : {}), ...(after ? { after } : {}) });
    for (let i = 0; i < page.edges.length && out.length < need; i += READ) {
      const ids = page.edges.slice(i, i + READ).map((e) => e.id);
      for (const d of (await base.getMany(IMPORTED_LINKS, ids)) as (Doc | null)[]) if (keep(d) && out.length < need) out.push(linkRowOf(d));
    }
    if (out.length >= need || page.next === null) break;
    after = page.next;
  }
  const links = out.slice(0, limit);
  const last = links[links.length - 1];
  const truncated = out.length > limit;
  return { links, truncated, next: truncated && last ? { at: last.at ?? null, id: last.id } : null };
}

/** Elements at most of linksAmong (the engine's set of ends, sent at once). */
export const AMONG_IDS = 5000;

/**
 * The links between the elements `ids` (both ends among them, loops left out), `limit` at most in the
 * engine's order, with `truncated` when there are more (contract 8). AMONG_IDS elements at most.
 */
export async function linksAmong(base: Pick<NeuroneDBHandle, 'collections' | 'edgesAmong' | 'getMany'>, ids: readonly string[], o: { limit: number }): Promise<{ links: LakeLinkRow[]; truncated: boolean }> {
  const limit = Math.max(0, Math.floor(o.limit));
  const among = [...new Set(ids)];
  if (among.length > AMONG_IDS) throw new RangeError(`api.datalake: linksAmong reads ${AMONG_IDS} elements at most`);
  if (among.length < 2 || limit === 0 || !(await collectionsOf(base)).has(IMPORTED_LINKS)) return { links: [], truncated: false };
  let edges: string[];
  try {
    edges = await base.edgesAmong(IMPORTED_LINKS, among);
  } catch (err) {
    // Links without the engine's edge index: none read
    if ((err as { code?: string })?.code === 'INVALID') return { links: [], truncated: false };
    throw err;
  }
  const out: LakeLinkRow[] = [];
  for (let i = 0; i < edges.length && out.length <= limit; i += READ) {
    for (const d of (await base.getMany(IMPORTED_LINKS, edges.slice(i, i + READ))) as (Doc | null)[]) {
      if (d !== null && d.fromId !== d.toId) out.push(linkRowOf(d));
      if (out.length > limit) break;
    }
  }
  return { links: out.slice(0, limit), truncated: out.length > limit };
}

/** The links of an element per `buckets` equal slices of `period` (or of its first to last dated link), both directions together; null when none is dated there. */
export async function linkHistogram(base: Parameters<typeof importedHistogram>[0], id: string, buckets: number, period?: Period): Promise<{ counts: number[]; span: Period } | null> {
  const h = await importedHistogram(base, id, buckets, period ?? null);
  if (h === null) return null;
  return { counts: Array.from(h.outgoing, (n, i) => n + h.incoming[i]!), span: [h.from, h.to] };
}

/** Rows of one call to the engine's interval index (inWindow's bound). */
const WINDOW_PAGE = 10_000;

/**
 * Elements or links dated in `span`, the `limit` oldest by date then id
 * after the cursor `after` (contract 5), with `truncated` and `next` (the
 * cursor of the next page) when there may be more. Read by the interval
 * index on the date (TIME_ORDER_INDEX), declared here at the first call on
 * a DataLake (built once, reading the whole collection).
 */
export async function inPeriod(
  base: Pick<NeuroneDBHandle, 'collections' | 'ensureIntervalIndex' | 'inWindow'>,
  coll: 'elements' | 'links',
  span: Period,
  o: { limit: number; after?: string | null },
): Promise<{ docs: Array<LakeElementRow | LakeLinkRow>; truncated: boolean; next: string | null }> {
  const collection = coll === 'elements' ? IMPORTED_ELEMENTS : IMPORTED_LINKS;
  const limit = Math.max(0, Math.floor(o.limit));
  const info = limit === 0 ? undefined : (await base.collections()).find((c) => c.name === collection);
  if (info === undefined) return { docs: [], truncated: false, next: null };
  // Declared (a write, which waits for an import running) only when this DataLake lacks it
  if (!info.indexes.some((x) => x.kind === 'interval' && x.name === TIME_ORDER_INDEX)) {
    await base.ensureIntervalIndex(collection, TIME_ORDER_INDEX, TIME_ORDER_FIELDS);
  }
  const docs: Doc[] = [];
  let after = o.after ?? null;
  for (;;) {
    const page = await base.inWindow(collection, TIME_ORDER_INDEX, span, { limit: Math.min(WINDOW_PAGE, limit - docs.length), after });
    docs.push(...(page.docs as Doc[]));
    after = page.next;
    if (after === null || docs.length >= limit) break;
  }
  return { docs: docs.map((d): LakeElementRow | LakeLinkRow => (coll === 'elements' ? elementRowOf(d) : linkRowOf(d))), truncated: after !== null, next: after };
}

/** Rows read in the box when `period` or `kind` filters them after: more than `limit`, so that a page stays full. */
const FILTERED_READ = 8;

/**
 * Elements placed on the map in `bbox` (degrees), `limit` at most; with
 * `period` (their date) and `kind`, filtered after reading up to
 * FILTERED_READ × `limit` of the box. `truncated`: there may be more (the
 * box held more than was read, or more passed than `limit`).
 */
export async function inArea(
  base: Pick<NeuroneDBHandle, 'collections' | 'inBox'>,
  bbox: { minLng: number; minLat: number; maxLng: number; maxLat: number },
  o: { limit: number; period?: Period; kind?: string },
): Promise<{ docs: LakeElementRow[]; truncated: boolean }> {
  if (!(await collectionsOf(base)).has(IMPORTED_ELEMENTS)) return { docs: [], truncated: false };
  const filtered = o.period !== undefined || o.kind !== undefined;
  const read = filtered ? Math.min(100_000, o.limit * FILTERED_READ) : o.limit;
  const { docs, truncated } = await base.inBox(IMPORTED_ELEMENTS, GEO_INDEX, { minX: bbox.minLng, minY: bbox.minLat, maxX: bbox.maxLng, maxY: bbox.maxLat }, { limit: read });
  const kept = (docs as Doc[]).filter((d) => (o.kind === undefined || d.kind === o.kind)
    && (o.period === undefined || (typeof d.t === 'number' && d.t >= o.period[0] && d.t <= o.period[1])));
  return { docs: kept.slice(0, o.limit).map(elementRowOf), truncated: truncated || kept.length > o.limit };
}

/**
 * The text search of the DataLake: its elements (label and searchable
 * properties, with the facets of searchPage) or its links (the properties
 * writers made searchable; none until one did), most relevant first, by
 * pages from `after`.
 */
export async function searchRows(
  base: Pick<NeuroneDBHandle, 'collections' | 'search' | 'getMany'>,
  text: string,
  o: { limit?: number; after?: string | null; in?: 'elements' | 'links' } = {},
): Promise<{ hits: Array<LakeElementRow | LakeLinkRow>; next: string | null }> {
  const limit = o.limit ?? 30;
  const after = o.after ?? null;
  if (text.trim() === '') return { hits: [], next: null };
  const infos = await base.collections();
  if (o.in === 'links') {
    const info = infos.find((c) => c.name === IMPORTED_LINKS);
    if (!info?.indexes.some((x) => x.kind === 'text' && x.name === IMPORTED_TEXT)) return { hits: [], next: null };
    const r = await base.search(IMPORTED_LINKS, IMPORTED_TEXT, text, { limit, after, rank: true });
    return { hits: (r.docs as Doc[]).map(linkRowOf), next: r.next };
  }
  if (!infos.some((c) => c.name === IMPORTED_ELEMENTS)) return { hits: [], next: null };
  const r = await searchPage(base, text, after, limit);
  return { hits: r.docs.map(elementRowOf), next: r.next };
}

/**
 * Rows by id (contract 6): elements, or links with `in: 'links'`, in the
 * order of `ids`, null for an id the DataLake does not hold.
 */
export async function getRows(
  base: Pick<NeuroneDBHandle, 'collections' | 'getMany'>,
  ids: readonly string[],
  o: { in?: 'elements' | 'links' } = {},
): Promise<Array<LakeElementRow | LakeLinkRow | null>> {
  const links = o.in === 'links';
  if (ids.length === 0 || !(await collectionsOf(base)).has(links ? IMPORTED_LINKS : IMPORTED_ELEMENTS)) return ids.map(() => null);
  const out: Array<LakeElementRow | LakeLinkRow | null> = [];
  for (let i = 0; i < ids.length; i += READ) {
    const docs = (await base.getMany(links ? IMPORTED_LINKS : IMPORTED_ELEMENTS, ids.slice(i, i + READ) as string[])) as (Doc | null)[];
    for (const d of docs) out.push(d === null ? null : links ? linkRowOf(d) : elementRowOf(d));
  }
  return out;
}

/** Links of one direction between an element and a contact: their number, first and last date (ms; null when none is dated). */
export interface ContactSide {
  count: number;
  first: number | null;
  last: number | null;
}

/** An element linked to another (contract 6): both directions together, then `out` (from the element) and `in` (to it). */
export interface LakeContact extends ContactSide {
  id: string;
  label: string;
  kind?: string;
  out: ContactSide;
  in: ContactSide;
}

/**
 * The elements linked to `id` (links of `period` only, both directions; a
 * loop makes it its own contact), most links first, then by id: the `limit`
 * first, and `total`, how many there are. As the DataLake panel lists them.
 */
export async function contactsOf(
  base: Pick<NeuroneDBHandle, 'collections' | 'contacts' | 'getMany'>,
  id: string,
  o: { limit: number; period?: Period },
): Promise<{ contacts: LakeContact[]; total: number }> {
  const limit = Math.max(0, Math.floor(o.limit));
  if (limit === 0 || !(await collectionsOf(base)).has(IMPORTED_LINKS)) return { contacts: [], total: 0 };
  const { contacts, total } = await base.contacts(IMPORTED_LINKS, id, { limit, ...(o.period ? { window: o.period } : {}) });
  const docs = (await base.getMany(IMPORTED_ELEMENTS, contacts.map((c) => c.id))) as (Doc | null)[];
  const side = (s: ContactSide): ContactSide => ({ count: s.count, first: s.first, last: s.last });
  return {
    total,
    contacts: contacts.map((c, i) => {
      const d = docs[i];
      const kind = d ? str(d.kind) : undefined;
      return { id: c.id, label: d && typeof d.label === 'string' ? d.label : c.id, ...(kind ? { kind } : {}), ...side(c), out: side(c.out), in: side(c.in) };
    }),
  };
}
