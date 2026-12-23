import { IMPORTED_ELEMENTS, IMPORTED_ID_PROPERTY, REFERENTIAL_ID_PROPERTY } from '../db/importedData';
import type { DataLakeTarget } from '../utils/dataLakeTarget';
import type { NeuroneDBHandle } from '../db/neuronedbStorage';
import type { Element, GeoPoint, Link, Position } from '../types';
import { copiedIds, originProperties, searchPage, toProperties } from './importedPromotion';

/**
 * The DataLake's matrix: a dossier's imported mass (importedData.ts) read as
 * a table, page by page, never whole. Rows come in the order of their ids
 * (scan), or as the results of a search in the mass's text index (the same
 * index and words as the side panel's search); each page is read from the
 * cursor its previous one gave. Only a window of consecutive pages is kept:
 * past it, the pages at the other end are dropped, and read again from their
 * cursor when the table comes back to them.
 *
 * Filters per column: a query on the mass (dataLakeFilter.ts), its rows read
 * the same way, page by page. No sort.
 */

type Base = Pick<NeuroneDBHandle, 'scan' | 'search' | 'getMany' | 'collections'>;

/** Rows read at once. */
export const PAGE_ROWS = 200;
/** Pages kept at once: the rows in memory are at most PAGE_ROWS × KEPT_PAGES. */
export const KEPT_PAGES = 10;
/** Property columns shown at most (the first ones met). */
export const MAX_COLUMNS = 200;
/** Rows added to the working graph at once, at most. */
export const ADD_LIMIT = 500;

export interface DataLakeRow {
  id: string;
  label: string;
  kind: string | null;
  geo: { lat: number; lng: number } | null;
  properties: Record<string, unknown>;
  /** Metadata, carried as such to the graph */
  source: string | null;
  notes: string | null;
}

/** A row of the table, from an imported element as stored. */
export function rowOf(doc: { id: string; [k: string]: unknown }): DataLakeRow {
  const p = doc.properties;
  const g = doc.geo as { lat?: unknown; lng?: unknown } | undefined;
  return {
    id: doc.id,
    label: typeof doc.label === 'string' ? doc.label : doc.id,
    kind: typeof doc.kind === 'string' ? doc.kind : null,
    geo: g && typeof g.lat === 'number' && typeof g.lng === 'number' ? { lat: g.lat, lng: g.lng } : null,
    properties: p && typeof p === 'object' && !Array.isArray(p) ? (p as Record<string, unknown>) : {},
    source: typeof doc.source === 'string' && doc.source !== '' ? doc.source : null,
    notes: typeof doc.notes === 'string' && doc.notes !== '' ? doc.notes : null,
  };
}

/**
 * One page of rows from `after` (null: the first one): every imported element
 * in the order of its id, or, when `text` holds a word, those whose label or
 * indexed fields hold these words (the last one as a beginning). `next`: the
 * cursor of the page after, null at the end.
 */
export async function readRows(base: Base, text: string, after: string | null, limit = PAGE_ROWS): Promise<{ rows: DataLakeRow[]; next: string | null }> {
  const words = text.trim();
  const page = words === ''
    ? await base.scan(IMPORTED_ELEMENTS, { limit, after })
    : await searchPage(base, words, after, limit);
  return { rows: page.docs.map(rowOf), next: page.next };
}

/**
 * The property columns: those already shown, in the same order, then the
 * keys met for the first time in `rows`, in their order; `known` itself when
 * there is none (the columns stay where they are while pages come and go).
 */
export function propertyKeys(known: readonly string[], rows: readonly DataLakeRow[], max = MAX_COLUMNS): readonly string[] {
  if (known.length >= max) return known;
  let seen: Set<string> | null = null;
  let out: string[] | null = null;
  for (const row of rows) {
    for (const key of Object.keys(row.properties)) {
      if (key === IMPORTED_ID_PROPERTY || key === REFERENTIAL_ID_PROPERTY) continue;
      seen ??= new Set(known);
      if (seen.has(key)) continue;
      seen.add(key);
      out ??= [...known];
      out.push(key);
      if (out.length >= max) return out;
    }
  }
  return out ?? known;
}

/** What a cell shows of an imported value ('' for none). */
export function cellText(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (Array.isArray(value)) return value.map((v) => (typeof v === 'object' && v !== null ? JSON.stringify(v) : String(v))).join(', ');
  if (typeof value === 'object') return JSON.stringify(value);
  return String(value);
}

/**
 * The pages kept of the table: `pages[i]` is page `first + i`; `cursors[k]` is
 * the cursor that reads page k (known for every page reached, and for the one
 * after the last read until the end is met); `lastPage`: the final page, once
 * read; `offset`: the rows before the first page kept.
 */
export interface RowWindow {
  first: number;
  offset: number;
  pages: DataLakeRow[][];
  cursors: (string | null)[];
  lastPage: number | null;
}

export const emptyWindow = (): RowWindow => ({ first: 0, offset: 0, pages: [], cursors: [null], lastPage: null });

/** The rows kept, in order. */
export const windowRows = (w: RowWindow): DataLakeRow[] => w.pages.flat();

/** Number of the first row kept, counted from 0 in the whole table. */
export const windowStart = (w: RowWindow): number => w.offset;

/** The page to read after the last one kept, or null at the end. */
export function pageBelow(w: RowWindow): number | null {
  const k = w.first + w.pages.length;
  if (w.lastPage !== null && k > w.lastPage) return null;
  return k < w.cursors.length ? k : null;
}

/** The page to read before the first one kept, or null at the start. */
export const pageAbove = (w: RowWindow): number | null => (w.first > 0 ? w.first - 1 : null);

/**
 * The window once page `index` is read (`next`: the cursor it gave): added
 * below the last page or above the first, then the pages at the other end
 * dropped past `keep`. `shift`: rows added above (positive) or dropped above
 * (negative), for the scroll to stay on the same rows. A page that is not
 * next to the window (read for a window since moved) changes nothing.
 */
export function withPage(w: RowWindow, index: number, page: { rows: DataLakeRow[]; next: string | null }, keep = KEPT_PAGES): { window: RowWindow; shift: number } {
  const below = index === w.first + w.pages.length;
  const above = index === w.first - 1;
  if (!below && !above) return { window: w, shift: 0 };
  const cursors = w.cursors.slice();
  if (page.next !== null && cursors.length === index + 1) cursors.push(page.next);
  const lastPage = page.next === null ? index : w.lastPage;
  if (below) {
    const pages = [...w.pages, page.rows];
    const drop = Math.max(0, pages.length - keep);
    const shift = -pages.slice(0, drop).reduce((n, p) => n + p.length, 0) || 0;
    return { window: { first: w.first + drop, offset: w.offset - shift, pages: pages.slice(drop), cursors, lastPage }, shift };
  }
  const pages = [page.rows, ...w.pages].slice(0, keep);
  return { window: { first: index, offset: Math.max(0, w.offset - page.rows.length), pages, cursors, lastPage }, shift: page.rows.length };
}

/** Places of `n` elements on a grid centred on `center`, one row per line of the table read across. */
export function gridPositions(center: Position, n: number, step = { x: 220, y: 110 }): Position[] {
  const cols = Math.max(1, Math.ceil(Math.sqrt(n)));
  const rows = Math.ceil(n / cols);
  return Array.from({ length: n }, (_, i) => ({
    x: Math.round(center.x + ((i % cols) - (cols - 1) / 2) * step.x),
    y: Math.round(center.y + (Math.floor(i / cols) - (rows - 1) / 2) * step.y),
  }));
}

/** What addRowsToGraph needs of the dossier's store. */
export interface RowsStore {
  elements: Element[];
  currentDossier: { id: string } | null;
  pasteElements: (elements: Element[], links: Link[]) => void;
}

/**
 * Copies `rows` into the working graph, the elements only (no link): each
 * with its imported properties, its place on the map, and the id of its
 * origin; laid on a grid around `center`. A row already copied, or twice in
 * `rows`, is copied once. All are written at once (one transaction, one write
 * to the base): created one by one, 168 of 400 were written after 5 s (e2e of
 * the zone). Plugins see them created with `via: 'paste'`. Returns what was
 * created (for the undo history and the active tab). `from`: the DataLake the
 * rows were read from (§5.5): only its copies count as there, the new ones name it.
 */
export function addRowsToGraph(store: RowsStore, from: DataLakeTarget, rows: readonly DataLakeRow[], center: Position, lookOf: (tag: string) => Partial<Element['visual']> = () => ({})): Element[] {
  const dossierId = store.currentDossier?.id;
  if (!dossierId) throw new Error('No dossier loaded');
  const copied = copiedIds(store.elements, from);
  const fresh: DataLakeRow[] = [];
  for (const row of rows) {
    if (copied.has(row.id)) continue;
    copied.add(row.id);
    fresh.push(row);
  }
  const at = gridPositions(center, fresh.length);
  const now = new Date();
  const created: Element[] = fresh.map((row, i) => {
    const geo: GeoPoint | null = row.geo ? { type: 'point', lat: row.geo.lat, lng: row.geo.lng } : null;
    return {
      id: crypto.randomUUID(),
      dossierId,
      label: row.label,
      notes: row.notes ?? '',
      // Its tag (the imported kind), and its TagSet's look (lookOf), as createElement gives them
      tags: row.kind ? [row.kind] : [],
      properties: [...originProperties(row.id, from), ...toProperties(row.properties)],
      confidence: null,
      source: row.source ?? '',
      date: null,
      dateRange: null,
      position: at[i]!,
      isPositionLocked: false,
      geo,
      events: [],
      // As createElement
      visual: { color: '#ffffff', borderColor: '#e5e7eb', shape: 'rectangle', size: 'medium', icon: null, image: null, ...(row.kind ? lookOf(row.kind) : {}) },
      assetIds: [],
      parentGroupId: null,
      isGroup: false,
      isAnnotation: false,
      childIds: [],
      createdAt: now,
      updatedAt: now,
    };
  });
  if (created.length > 0) store.pasteElements(created, []);
  return created;
}

/** What an add from a list created: elements, links, and how many links there were to copy. */
export interface RowsAdded {
  elements: number;
  links: number;
  linksTotal: number;
}

/** The note after an add: elements and links created, and the links left in the DataLake past the limit. */
export function addedNote(t: (key: string, opts?: Record<string, unknown>) => string, made: RowsAdded): string {
  const note = t('imported.added', { ns: 'panels', elements: made.elements, links: made.links });
  return made.linksTotal > made.links ? `${note}. ${t('imported.linksCut', { ns: 'panels', shown: made.links, total: made.linksTotal })}` : note;
}

/** Properties shown at most under a row (those that differ from row to row). */
const VARYING_SHOWN = 4;

/**
 * The properties that tell rows apart: those whose value is not the same on
 * every row (all of them when there is one row), in the order first met.
 */
export function varyingKeys(rows: readonly DataLakeRow[]): string[] {
  const first = new Map<string, string>();
  const varying = new Set<string>();
  const order: string[] = [];
  for (const r of rows) {
    for (const [k, v] of Object.entries(r.properties)) {
      const text = typeof v === 'object' ? JSON.stringify(v) : String(v);
      if (!first.has(k)) {
        first.set(k, text);
        order.push(k);
      } else if (first.get(k) !== text) varying.add(k);
    }
  }
  // A key some rows lack also tells them apart
  for (const k of order) if (rows.some((r) => !(k in r.properties))) varying.add(k);
  return rows.length <= 1 ? order : order.filter((k) => varying.has(k));
}

/** A row's line made of `keys`: their values, the first VARYING_SHOWN. */
export function propertiesLine(row: DataLakeRow, keys: readonly string[]): string {
  const out: string[] = [];
  for (const k of keys) {
    const v = row.properties[k];
    if (v === undefined || v === null || v === '') continue;
    out.push(typeof v === 'object' ? JSON.stringify(v) : String(v));
    if (out.length === VARYING_SHOWN) break;
  }
  return out.join(' · ');
}
