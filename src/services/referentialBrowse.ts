import { IMPORTED_ELEMENTS, IMPORTED_TEXT } from '../db/importedData';
import { storageDb } from '../db/storageDatabase';
import { referentialBaseSize, referentialEncrypted, withReferentialBase } from '../db/storageSelect';
import type { NeuroneDBHandle } from '../db/neuronedbStorage';
import { readStatsDoc, type LakeStats } from '../db/lakeStatsDoc';
import { scanStats, type StatsRun } from './dataLakeStats';
import { searchPage } from './importedPromotion';

/**
 * What the page of a DataLake reads, without ever reading it whole: a page of rows (all rows, or those of a
 * tag, or those a text search finds, by cursor), its statistics (stored at import: dataLakeStats.ts), and
 * the facts of the base. Each exported function opens the base for the length of its read
 * (withReferentialBase) and keeps no handle; the `...Of` ones take the base, to be read in one go with
 * another.
 */

type Doc = Record<string, unknown> & { id: string };
type Base = Pick<NeuroneDBHandle, 'collections' | 'scan' | 'find' | 'search' | 'getMany' | 'countBy' | 'count' | 'stats' | 'query' | 'inBox'>;

/** Rows a page asks for by default. */
export const BROWSE_LIMIT = 100;
/** Pages of the engine read at most to fill one page when a tag or a scan leaves few rows. */
const BROWSE_PAGES = 20;
/** Documents of a scan page when it has to filter in memory. */
const SCAN_PAGE = 1000;

export interface BrowseRow {
  id: string;
  label: string;
  kind: string | null;
  /** Every property, as text */
  properties: Record<string, string>;
}

export interface BrowseQuery {
  /** Words to search (the search of the DataLake); empty or absent: no search */
  text?: string;
  /** Only the rows of this tag; null or absent: all */
  tag?: string | null;
  /** Only the rows of these tags (with `tag`, its rows too); empty or absent: all */
  tags?: readonly string[];
  /** The cursor of the previous page (`next`), null for the first. Start again from null when `text` or `tag` change. */
  after: string | null;
  limit?: number;
  /**
   * Rows given by their ids (the answer of a query), read in this order: `after` is then an offset in `ids`,
   * and `text` and `tag` are not looked at.
   */
  ids?: readonly string[];
}

export interface BrowsePage {
  rows: BrowseRow[];
  /** To ask the next page with; null at the end */
  next: string | null;
  /** The property names of this page, the most frequent first */
  columns: string[];
  /**
   * The search stopped short (the engine answered a part of the matches): more exist than the cursors
   * lead to. Always false without text.
   */
  capped: boolean;
}

export interface ReferentialInfo {
  createdAt: number;
  encrypted: boolean;
  /** Bytes on disk (the base's files); absent when the browser cannot tell */
  size?: number;
  /** Last change of its rows by an import or a merge; absent on a record from before it was kept */
  updatedAt?: number;
}

const text = (v: unknown): string => {
  if (v === null || v === undefined) return '';
  if (Array.isArray(v) && v.every((x) => x === null || typeof x !== 'object')) return v.map((x) => (x === null ? '' : String(x))).join(', ');
  if (typeof v === 'object') return JSON.stringify(v);
  return String(v);
};

const propsOf = (d: Doc): Record<string, unknown> => (d.properties && typeof d.properties === 'object' && !Array.isArray(d.properties) ? (d.properties as Record<string, unknown>) : {});

const rowOf = (d: Doc): BrowseRow => ({
  id: d.id,
  label: typeof d.label === 'string' ? d.label : d.id,
  kind: typeof d.kind === 'string' && d.kind !== '' ? d.kind : null,
  properties: Object.fromEntries(Object.entries(propsOf(d)).map(([k, v]) => [k, text(v)])),
});

/** The property names of the rows, the most frequent first (ties by name). */
function columnsOf(rows: BrowseRow[]): string[] {
  const freq = new Map<string, number>();
  for (const r of rows) for (const [k, v] of Object.entries(r.properties)) if (v !== '') freq.set(k, (freq.get(k) ?? 0) + 1);
  for (const r of rows) for (const k of Object.keys(r.properties)) if (!freq.has(k)) freq.set(k, 0);
  return [...freq].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([k]) => k);
}

const hasElements = async (base: Pick<NeuroneDBHandle, 'collections'>) => (await base.collections()).find((c) => c.name === IMPORTED_ELEMENTS);
const EMPTY: BrowsePage = { rows: [], next: null, columns: [], capped: false };

/**
 * A page of rows. Without text, in the order of the base; with text, most relevant first. With tags, only
 * their rows: the page holds at least `limit` of them when there are, maybe more (whole pages of the engine
 * are kept so that the cursor loses none), fewer at the end or when the pages read in one call held few.
 * The cursor belongs to one (text, tags) pair.
 */
export async function browseRowsOf(base: Base, q: BrowseQuery): Promise<BrowsePage> {
  const info = await hasElements(base);
  if (!info) return EMPTY;
  const limit = Math.max(1, Math.min(q.limit ?? BROWSE_LIMIT, 1000));
  if (q.ids !== undefined) return browseIdsOf(base, q.ids, q.after, limit);
  const words = (q.text ?? '').trim();
  const tags = [...new Set([...(q.tags ?? []), ...(q.tag ? [q.tag] : [])])].filter((x) => x !== '');
  const ofTags = (d: Doc) => typeof d.kind === 'string' && tags.includes(d.kind);
  const docs: Doc[] = [];
  let cursor = q.after;
  let capped = false;

  if (words !== '') {
    if (!info.indexes.some((x) => x.kind === 'text' && x.name === IMPORTED_TEXT)) return EMPTY;
    for (let i = 0; i < BROWSE_PAGES && docs.length < limit; i++) {
      const page = await searchPage(base, words, cursor, limit);
      docs.push(...(tags.length === 0 ? page.docs : page.docs.filter(ofTags)));
      if (page.partial === true) capped = true;
      cursor = page.next;
      if (cursor === null) break;
    }
  } else if (tags.length === 0) {
    const page = await base.scan(IMPORTED_ELEMENTS, { limit, after: cursor });
    docs.push(...(page.docs as Doc[]));
    cursor = page.next;
  } else if (info.indexes.some((x) => x.kind === 'field' && x.path === 'kind' && x.expr === undefined)) {
    const page = await base.find(IMPORTED_ELEMENTS, { where: { kind: tags.length === 1 ? tags[0]! : { in: tags } }, limit, after: cursor });
    docs.push(...(page.docs as Doc[]));
    cursor = page.next;
  } else {
    // No index on the tag (a base from before): the base read in pages and filtered
    for (let i = 0; i < BROWSE_PAGES && docs.length < limit; i++) {
      const page = await base.scan(IMPORTED_ELEMENTS, { limit: SCAN_PAGE, after: cursor });
      docs.push(...(page.docs as Doc[]).filter(ofTags));
      cursor = page.next;
      if (cursor === null) break;
    }
  }
  const rows = docs.map(rowOf);
  return { rows, next: cursor, columns: columnsOf(rows), capped };
}

/** A page of the rows of `ids` (a query's answer): from the offset `after` (null: the first), the ones gone left out. */
export async function browseIdsOf(base: Pick<NeuroneDBHandle, 'getMany'>, ids: readonly string[], after: string | null, limit: number): Promise<BrowsePage> {
  const from = after === null ? 0 : Math.max(0, Number(after) || 0);
  const to = Math.min(ids.length, from + limit);
  const docs = to > from ? ((await base.getMany(IMPORTED_ELEMENTS, ids.slice(from, to))) as (Doc | null)[]) : [];
  const rows = docs.filter((d): d is Doc => d !== null).map(rowOf);
  return { rows, next: to < ids.length ? String(to) : null, columns: columnsOf(rows), capped: false };
}

export const browseRows = (id: string, q: BrowseQuery): Promise<BrowsePage> => withReferentialBase(id, (base) => browseRowsOf(base, q));

/** The stored statistics of the referential (null when none was computed: absent, or only marked stale). */
export async function referentialStats(id: string): Promise<LakeStats | null> {
  const doc = await withReferentialBase(id, (base) => readStatsDoc(base));
  return doc !== null && typeof doc.at === 'number' ? doc : null;
}

/** The statistics computed again over the whole lake, one page of the base per read, and stored. */
export const recomputeReferentialStats = (id: string, run?: StatsRun): Promise<LakeStats> => scanStats((fn) => withReferentialBase(id, fn), run);

/** The facts of a referential's base, from its record and its files (the base is not opened). */
export async function referentialInfo(id: string): Promise<ReferentialInfo | null> {
  const rec = await storageDb.referentials.get(id);
  if (!rec) return null;
  const size = await referentialBaseSize(id);
  return {
    createdAt: rec.createdAt,
    encrypted: await referentialEncrypted(rec.encrypted),
    ...(size !== null ? { size } : {}),
    ...(typeof rec.updatedAt === 'number' ? { updatedAt: rec.updatedAt } : {}),
  };
}
