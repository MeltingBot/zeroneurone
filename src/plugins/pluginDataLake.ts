import { db } from '../db/database';
import { placeInGraph } from '../utils/graphPlacement';
import { IMPORTED_ELEMENTS, IMPORTED_ID_PROPERTY, IMPORTED_LINKS, TIME_INDEX } from '../db/importedData';
import { LINK_DAY_FIELD } from '../utils/dayStamp';
import type { NeuroneDBHandle } from '../db/neuronedbStorage';
import { circleRing, convexHull } from '../utils/geo';
import { haversineKm } from '../services/query/evaluator';
import { useImportedFocus } from '../services/importedFocus';
import { addTargetTabId, useTabStore } from '../stores/tabStore';
import { readableReferentials, readsReferential } from '../services/readableReferentials';
import { dossierBaseState, withDossierBase, withExistingDossierBase, withLakeBase } from '../db/storageSelect';
import { dossierMassChanged, onDossierMassChanged } from '../hooks/useDossierMass';
import { deleteByScope, pruneOrphans } from '../services/dataLakeEmpty';
import { contactsOf, countRows, getRows, inArea, inPeriod, linkHistogram, linksAmong, linksBetween, searchRows, type LakeContact, type LinkCursor, type Period } from '../services/dataLakeReads';
import { queryLake, QUERY_NOTHING, type DataLakeQueryResult } from '../services/dataLakeQuery';
import { groupElements, groupLinkEnds, type DataLakeEndsResult, type DataLakeGroupsResult } from '../services/dataLakeGroups';
import { massSampleOf } from '../services/massQuery';
import { parseQuery } from '../services/query/parser';
import {
  writeRows, type LakeElementRow, type LakeLinkRow, type RowBatches, type WriteRowsOptions, type WriteRowsProgress, type WriteRowsResult,
} from '../services/dataLakeWrite';
import { copyOriginOf, importedIdOf, promoteImported, type ImportedContact } from '../services/importedPromotion';
import { readTagRenames, renamedTag } from '../services/dataLakeTagRenames';
import { DOSSIER_LAKE, lakeKey, referentialOfLake, sameTarget, type DataLakeTarget } from '../utils/dataLakeTarget';
import { pushLinkUpdates } from '../services/dataLakeHistory';
import { onScopeChange, scopeNow, type DataLakeScope } from '../services/dataLakeScope';
import { selectInLake, type DataLakeSelectResult } from '../services/dataLakeSelect';
import { useDossierStore } from '../stores/dossierStore';
import { useHistoryStore } from '../stores/historyStore';
import { useSelectionStore } from '../stores/selectionStore';
import { useViewStore } from '../stores/viewStore';
import type { DossierId, Element, Link, Position } from '../types';
import { refuseWrite } from '../utils/dossierLock';

/**
 * `api.datalake` (contract version DATALAKE_CONTRACT, below): a plugin writes rows into a dossier's
 * DataLake (the mass of its NeuroneDB base, read by query, never loaded
 * whole) and reads them back, as ZN's own mass import and views do. Generic:
 * rows and links, a scope per write (the writer's origin), shared rows; ZN
 * knows nothing of the plugin's own notions. Contract in
 * src/types/plugin-api.d.ts (DataLakeAPI), guide in docs/plugin-development-fr.md.
 *
 * A dossier still in the former storage (Dexie: from before, or any dossier
 * until the user agrees to the new storage) is never moved by a plugin:
 * `available` says `not-moved`, and a write is refused. Every write and
 * removal tells the DataLake's views (dossierMassChanged), and `onChange`.
 */

/**
 * 1: the first contract. 2: a link row may carry a `label` (written, read
 * back, shown in place of its type, in the links' text index; a row without
 * it reads as before), rows read back carry their `scope`, the slot
 * `datalake:rowActions`; and, for every plugin, `promote` makes one graph
 * link per pair, direction and type, its origin the group's id. 3: an
 * element row may say the element it is a position of (`of`: a GPS fix and
 * its device), a link row where it took place (`geo`); both read back, and
 * used by the DataLake's link queries (NEAR on a link: its own place, else a
 * position of its device within the margin of time). 4: `locate` shows a
 * row or a place in the DataLake's views when they are the ones shown. 5:
 * `linksBetween` and `inPeriod` read page by page with a cursor (`after`
 * back from `next`), by date then id, none skipped however many share a
 * millisecond; `inPeriod` gives the oldest first (before: an unordered
 * sample when truncated). 6: `get` (rows by id), `contacts` (the elements
 * linked to one, as the DataLake panel lists them) and `query` (a ZNQuery
 * text on the DataLake, answered through the indexes it already has). 7:
 * the referentials the dossier is attached to (`referentials`), read as
 * its own DataLake is (`referential`: the same reads, nothing written), and
 * where a graph copy comes from, its DataLake included (`copyOrigin`), and
 * a row shown in its DataLake's views, the view switched to it (`show`).
 * 8: the rows to work on in the DataLake shown (`scope`: picked, put
 * forward, or all of a small one) and when they change (`onScopeChange`),
 * and the links among a set of elements (`linksAmong`, a referential's too).
 * 9: `query` builds the indexes it lacks when asked (`build`), as the query
 * panel does, instead of answering `needsIndex`. 10: rows selected in a
 * DataLake's views on the analyst's click (`select`: ids and a query's
 * answer, 500 rows at most; past that, the query in the query panel). 11:
 * rows counted per value through the indexes (`groupBy`: elements per value
 * of a field; `linkEnds`: links per element at one end), the most or the
 * fewest first. 12: a link row may say when it ended (`end`, ms, with `at`
 * an instant), read back; the DataLake panel opens its other end over that
 * period.
 */
export const DATALAKE_CONTRACT = 12;

export type DataLakeAvailability = 'ready' | 'empty' | 'not-moved' | 'unsupported';

export interface DataLakeWriteInput {
  elements?: RowBatches<LakeElementRow>;
  links?: RowBatches<LakeLinkRow>;
  /** How many rows come, for the progress only (the canvas grid needs no count). */
  counts?: { elements?: number; links?: number };
}

export type DataLakeWriteOptions = Omit<WriteRowsOptions, 'avoid'>;

/** The error of a write or removal refused because of where the dossier stands. */
export class DataLakeUnavailableError extends Error {
  readonly reason: 'not-moved' | 'no-dossier';
  constructor(reason: 'not-moved' | 'no-dossier') {
    super(reason === 'not-moved'
      ? 'api.datalake: the dossier is still in the former storage; ZN proposes the move, a plugin never forces it'
      : 'api.datalake: no such dossier');
    this.reason = reason;
    this.name = 'DataLakeUnavailableError';
  }
}

/** Throws unless rows can be written into this dossier (its base made at once for a new dossier). */
async function writable(dossierId: DossierId): Promise<void> {
  const state = await dossierBaseState(dossierId);
  if (state === 'none') throw new DataLakeUnavailableError('no-dossier');
  if (state === 'not-moved') throw new DataLakeUnavailableError('not-moved');
  if ((await db.dossiers.get(dossierId))?.closedAt) refuseWrite('closed');
}

/** The working graph's box when the dossier is open: new rows go under it on the canvas. */
function graphBox(dossierId: string): { minX: number; maxY: number } | null {
  const s = useDossierStore.getState();
  if (s.currentDossier?.id !== dossierId) return null;
  let minX = Infinity;
  let maxY = -Infinity;
  for (const el of s.elements) {
    if (el.position.x < minX) minX = el.position.x;
    if (el.position.y > maxY) maxY = el.position.y;
  }
  return Number.isFinite(minX) ? { minX, maxY } : null;
}

/** Read from the dossier's base when it has one; `none` otherwise (no base is made by a read). */
async function reading<T>(dossierId: string, none: T, fn: (base: Parameters<Parameters<typeof withExistingDossierBase>[1]>[0]) => Promise<T>): Promise<T> {
  return (await withExistingDossierBase(dossierId as DossierId, fn)) ?? none;
}

/** The centre of the canvas on screen, where promoted elements go when no place is given. */
function viewCentre(): Position {
  const { x, y, zoom } = useViewStore.getState().viewport;
  const box = typeof document !== 'undefined' ? document.querySelector('.react-flow')?.getBoundingClientRect() : undefined;
  const w = box?.width ?? (typeof window !== 'undefined' ? window.innerWidth / 2 : 0);
  const h = box?.height ?? (typeof window !== 'undefined' ? window.innerHeight / 2 : 0);
  return { x: Math.round((w / 2 - x) / zoom), y: Math.round((h / 2 - y) / zoom) };
}

const noProgress = () => {};

/** Margin of time to a device's position, for the place of a link without its own (as NEAR's default). */
const FIX_MARGIN_MS = 10 * 60_000;

/** Least radius of the area of an estimated place (metres): a single position, or positions on top of each other. */
const AREA_MIN_M = 50;

/**
 * Where one of these elements was around `at` (its positions: elements whose
 * `of` is it, GPS fixes, within FIX_MARGIN_MS): the position nearest in time,
 * and the area of them all (their convex hull; a circle around them when
 * they are fewer than three or on a line); null for none.
 */
async function estimatedPlace(base: Pick<NeuroneDBHandle, 'inBox' | 'collections'>, ends: string[], at: number): Promise<{ place: { lat: number; lng: number }; area: [number, number][]; gapMs: number; fixes: [number, number][] } | null> {
  const infos = await base.collections();
  if (!infos.some((c) => c.name === IMPORTED_ELEMENTS && c.indexes.some((x) => x.kind === 'point' && (x as { name?: string }).name === TIME_INDEX))) return null;
  const w = { minX: at - FIX_MARGIN_MS, minY: at - FIX_MARGIN_MS, maxX: at + FIX_MARGIN_MS, maxY: at + FIX_MARGIN_MS };
  let best: { lat: number; lng: number; d: number; gap: number } | null = null;
  const points: [number, number][] = [];
  for (const d of (await base.inBox(IMPORTED_ELEMENTS, TIME_INDEX, w, { limit: 5000 })).docs) {
    const g = d.geo as { lat?: unknown; lng?: unknown } | undefined;
    if (typeof d.of !== 'string' || !ends.includes(d.of) || typeof d.t !== 'number' || !g || typeof g.lat !== 'number' || typeof g.lng !== 'number') continue;
    points.push([g.lng, g.lat]);
    const dist = Math.abs(d.t - at);
    if (!best || dist < best.d) best = { lat: g.lat, lng: g.lng, d: dist, gap: d.t - at };
  }
  if (!best) return null;
  const hull = convexHull(points);
  let area: [number, number][];
  if (hull.length >= 3) area = [...hull, hull[0]!];
  else {
    const c = { lat: points.reduce((a, p) => a + p[1], 0) / points.length, lng: points.reduce((a, p) => a + p[0], 0) / points.length };
    const r = Math.max(AREA_MIN_M, ...points.map((p) => haversineKm(c.lat, c.lng, p[1], p[0]) * 1000 + AREA_MIN_M));
    area = circleRing(c.lat, c.lng, r);
  }
  return { place: { lat: best.lat, lng: best.lng }, area, gapMs: best.gap, fixes: points };
}

/** The error of a read of a referential the dossier is not attached to (or no longer in the registry). */
export class DataLakeReferentialError extends Error {
  constructor(referentialId: string) {
    super(`api.datalake: the referential ${referentialId} is not attached to this dossier`);
    this.name = 'DataLakeReferentialError';
  }
}

/**
 * The reads of one DataLake, by its key (lakeKey): the dossier's own, or a referential's. `allowed`
 * runs before each read (a referential: still attached to the dossier); a DataLake without base reads
 * as empty, none is made by a read.
 */
function lakeReads(key: string, allowed: () => Promise<void>) {
  const on = async <T>(none: T, fn: (base: Parameters<Parameters<typeof withLakeBase>[1]>[0]) => Promise<T>): Promise<T> => {
    await allowed();
    return (await withLakeBase(key, fn)) ?? none;
  };
  return {
    count(sel: { scope?: string; kind?: string } = {}): Promise<{ elements: number; links: number }> {
      // A tag renamed in the DataLake: asked by its old name, read by the new one
      return on({ elements: 0, links: 0 }, async (base) => countRows(base, sel.kind === undefined ? sel : { ...sel, kind: renamedTag(await readTagRenames(base), sel.kind) }));
    },
    linksBetween(a: string, b: string, o: { period?: Period; limit: number; types?: string[]; after?: LinkCursor }): Promise<{ links: LakeLinkRow[]; truncated: boolean; next: LinkCursor | null }> {
      return on({ links: [], truncated: false, next: null }, (base) => linksBetween(base, a, b, o));
    },
    /** Contract 8: the links between the elements `ids` (AMONG_IDS at most), `limit` at most. */
    linksAmong(ids: readonly string[], o: { limit: number }): Promise<{ links: LakeLinkRow[]; truncated: boolean }> {
      if (!Array.isArray(ids) || ids.some((id) => typeof id !== 'string')) throw new TypeError('api.datalake: linksAmong needs an array of ids');
      return on({ links: [], truncated: false }, (base) => linksAmong(base, ids, o));
    },
    histogram(id: string, buckets: number, period?: Period): Promise<{ counts: number[]; span: Period } | null> {
      return on(null, (base) => linkHistogram(base, id, buckets, period));
    },
    inPeriod(coll: 'elements' | 'links', span: Period, o: { limit: number; after?: string | null }): Promise<{ docs: Array<LakeElementRow | LakeLinkRow>; truncated: boolean; next: string | null }> {
      return on({ docs: [], truncated: false, next: null }, (base) => inPeriod(base, coll, span, o));
    },
    inArea(bbox: { minLng: number; minLat: number; maxLng: number; maxLat: number }, o: { limit: number; period?: Period; kind?: string }): Promise<{ docs: LakeElementRow[]; truncated: boolean }> {
      return on({ docs: [], truncated: false }, async (base) => inArea(base, bbox, o.kind === undefined ? o : { ...o, kind: renamedTag(await readTagRenames(base), o.kind) }));
    },
    search(text: string, o: { limit?: number; after?: string | null; in?: 'elements' | 'links' } = {}): Promise<{ hits: Array<LakeElementRow | LakeLinkRow>; next: string | null }> {
      return on({ hits: [], next: null }, (base) => searchRows(base, text, o));
    },
    get(ids: readonly string[], o: { in?: 'elements' | 'links' } = {}): Promise<Array<LakeElementRow | LakeLinkRow | null>> {
      if (!Array.isArray(ids) || ids.some((id) => typeof id !== 'string')) throw new TypeError('api.datalake: get needs an array of ids');
      return on(ids.map(() => null), (base) => getRows(base, ids, o));
    },
    contacts(id: string, o: { limit: number; period?: Period }): Promise<{ contacts: LakeContact[]; total: number }> {
      return on({ contacts: [], total: 0 }, (base) => contactsOf(base, id, o));
    },
    async query(text: string, o: { limit?: number; after?: string | null; build?: boolean } = {}): Promise<DataLakeQueryResult> {
      if (typeof text !== 'string') throw new TypeError('api.datalake: query needs a text');
      const { ast, error } = parseQuery(text);
      if (error || !ast) return { status: 'invalid', message: error?.message ?? 'Empty query', ...(error?.position !== undefined ? { position: error.position } : {}) };
      await allowed();
      // A dossier without base: nothing to read (none made by a read, nor its keys read)
      if (referentialOfLake(key) === null && (await dossierBaseState(key as DossierId)) !== 'base') return QUERY_NOTHING;
      const { byCase } = await massSampleOf(key);
      return on(QUERY_NOTHING, (base) => queryLake(base, ast, byCase, o));
    },
    /**
     * Contract 11: the elements per value of `field` (tag, label, source or a property), those `query`
     * finds or all, the most frequent first (`order: 'asc'`: the fewest), `limit` groups (20 by default,
     * 1000 at most), through the indexes (built first when lacking, none dropped), the rows never read.
     */
    async groupBy(field: string, o: { query?: string; order?: 'desc' | 'asc'; limit?: number } = {}): Promise<DataLakeGroupsResult> {
      await allowed();
      if (referentialOfLake(key) === null && (await dossierBaseState(key as DossierId)) !== 'base') return GROUPS_NOTHING;
      const { byCase } = await massSampleOf(key);
      return on(GROUPS_NOTHING, (base) => groupElements(base, byCase, { ...o, field }));
    },
    /**
     * Contract 11: the links per element at their end `end` (of type `type` only, written exactly), the
     * elements with the most links first (`order: 'asc'`: the fewest), with their label; an element with
     * no link at that end is in no group.
     */
    async linkEnds(o: { end: 'from' | 'to'; type?: string; order?: 'desc' | 'asc'; limit?: number }): Promise<DataLakeEndsResult> {
      await allowed();
      if (referentialOfLake(key) === null && (await dossierBaseState(key as DossierId)) !== 'base') return ENDS_NOTHING;
      return on(ENDS_NOTHING, (base) => groupLinkEnds(base, o));
    },
  };
}

const GROUPS_NOTHING: DataLakeGroupsResult = { status: 'done', groups: [], distinct: 0, total: 0, tied: 0, tiesMore: false };
const ENDS_NOTHING: DataLakeEndsResult = { status: 'done', groups: [], distinct: 0, total: 0, tied: 0, tiesMore: false };

/** The reads of a DataLake (contract 7, `referential`): those of `api.datalake` without the dossier. */
export type DataLakeReads = ReturnType<typeof lakeReads>;

const always = async () => {};

/**
 * The reads of a dossier's own DataLake: its id only (a referential's key, `ref:<id>`, passed as a
 * dossier would read the referential without the attachment check of `referential`).
 */
function dossierReads(dossierId: string): DataLakeReads {
  return lakeReads(dossierId, async () => {
    if (referentialOfLake(dossierId) !== null) throw new TypeError('api.datalake: a dossier id is expected; a referential is read through referential()');
  });
}

export const pluginDataLake = {
  /** Contract version (features.datalake gives the same). */
  version: DATALAKE_CONTRACT,
  /** Property of a graph element copied from a DataLake row: the row's id. */
  originProperty: IMPORTED_ID_PROPERTY,
  /** The row of the dossier's DataLake a graph element was copied from, or null (a referential's copy too: api.datalake is the dossier's). */
  originOf(element: Pick<Element, 'properties'>): string | null {
    return importedIdOf(element, DOSSIER_LAKE);
  },

  /** Where the dossier's DataLake stands; never moves or creates anything. */
  async available(dossierId: string): Promise<DataLakeAvailability> {
    const state = await dossierBaseState(dossierId as DossierId);
    if (state === 'none') throw new DataLakeUnavailableError('no-dossier');
    if (state === 'not-moved') return 'not-moved';
    if (state === 'new') return 'empty';
    const rows = await reading(dossierId, { elements: 0, links: 0 }, (base) => countRows(base));
    return rows.elements + rows.links > 0 ? 'ready' : 'empty';
  },

  /** Writes rows (dataLakeWrite.ts, writeRows); the dossier's base is made if it is new. */
  async write(dossierId: string, input: DataLakeWriteInput, opts: DataLakeWriteOptions = {}): Promise<WriteRowsResult> {
    await writable(dossierId as DossierId);
    try {
      return await withDossierBase(dossierId as DossierId, (base) => writeRows(base, input, { ...opts, avoid: graphBox(dossierId) }));
    } finally {
      dossierMassChanged(dossierId);
    }
  },

  /**
   * Removes a scope's rows (and the links that touch its elements); with
   * `pruneOrphans`, then the shared elements no link touches any more.
   */
  async remove(
    dossierId: string,
    sel: { scope: string; pruneOrphans?: boolean },
    opts: { signal?: AbortSignal; onProgress?: (p: WriteRowsProgress) => void } = {},
  ): Promise<{ elements: number; links: number }> {
    if (typeof sel?.scope !== 'string' || sel.scope === '') throw new TypeError('api.datalake: remove needs a scope');
    if (opts.signal?.aborted) throw new DOMException('The removal was cancelled', 'AbortError');
    const onProgress = opts.onProgress ?? noProgress;
    try {
      const gone = await reading(dossierId, { elements: 0, links: 0 }, async (base) => {
        const r = await deleteByScope(base, sel.scope, { onProgress: (done, total) => onProgress({ phase: 'cleanup', done, total }) });
        if (sel.pruneOrphans) r.elements += await pruneOrphans(base, (done, total) => onProgress({ phase: 'cleanup', done, total }));
        return r;
      });
      onProgress({ phase: 'done', done: gone.elements + gone.links, total: gone.elements + gone.links });
      return gone;
    } finally {
      dossierMassChanged(dossierId);
    }
  },

  count(dossierId: string, sel: { scope?: string; kind?: string } = {}): Promise<{ elements: number; links: number }> {
    return dossierReads(dossierId).count(sel);
  },

  linksBetween(dossierId: string, a: string, b: string, o: { period?: Period; limit: number; types?: string[]; after?: LinkCursor }): Promise<{ links: LakeLinkRow[]; truncated: boolean; next: LinkCursor | null }> {
    return dossierReads(dossierId).linksBetween(a, b, o);
  },

  /** Contract 8: the links between the elements `ids` of the dossier's DataLake (AMONG_IDS at most), `limit` at most. */
  linksAmong(dossierId: string, ids: readonly string[], o: { limit: number }): Promise<{ links: LakeLinkRow[]; truncated: boolean }> {
    return dossierReads(dossierId).linksAmong(ids, o);
  },
  histogram(dossierId: string, id: string, buckets: number, period?: Period): Promise<{ counts: number[]; span: Period } | null> {
    return dossierReads(dossierId).histogram(id, buckets, period);
  },

  inPeriod(dossierId: string, coll: 'elements' | 'links', span: Period, o: { limit: number; after?: string | null }): Promise<{ docs: Array<LakeElementRow | LakeLinkRow>; truncated: boolean; next: string | null }> {
    return dossierReads(dossierId).inPeriod(coll, span, o);
  },

  inArea(
    dossierId: string,
    bbox: { minLng: number; minLat: number; maxLng: number; maxLat: number },
    o: { limit: number; period?: Period; kind?: string },
  ): Promise<{ docs: LakeElementRow[]; truncated: boolean }> {
    return dossierReads(dossierId).inArea(bbox, o);
  },

  search(dossierId: string, text: string, o: { limit?: number; after?: string | null; in?: 'elements' | 'links' } = {}): Promise<{ hits: Array<LakeElementRow | LakeLinkRow>; next: string | null }> {
    return dossierReads(dossierId).search(text, o);
  },

  /** Contract 6: rows by id (elements, or links with `in: 'links'`), in the order of `ids`, null for an id not there. */
  get(dossierId: string, ids: readonly string[], o: { in?: 'elements' | 'links' } = {}): Promise<Array<LakeElementRow | LakeLinkRow | null>> {
    return dossierReads(dossierId).get(ids, o);
  },

  /** Contract 6: the elements linked to `id` (links of `period` only), most links first; `total`: how many there are. */
  contacts(dossierId: string, id: string, o: { limit: number; period?: Period }): Promise<{ contacts: LakeContact[]; total: number }> {
    return dossierReads(dossierId).contacts(id, o);
  },

  /**
   * Contract 6: a ZNQuery text run on the DataLake, as the query panel aimed
   * at it, through the indexes it already has only (never built here, the
   * mass never read in full): a page of rows (`limit`, 100 by default,
   * QUERY_LIMIT at most; `next` back as `after`), or why it is not answered.
   */
  query(dossierId: string, text: string, o: { limit?: number; after?: string | null; build?: boolean } = {}): Promise<DataLakeQueryResult> {
    return dossierReads(dossierId).query(text, o);
  },

  /** Contract 11: the elements per value of a field (DataLakeReads.groupBy), on the dossier's own DataLake. */
  groupBy(dossierId: string, field: string, o: { query?: string; order?: 'desc' | 'asc'; limit?: number } = {}): Promise<DataLakeGroupsResult> {
    return dossierReads(dossierId).groupBy(field, o);
  },

  /** Contract 11: the links per element at one end (DataLakeReads.linkEnds), on the dossier's own DataLake. */
  linkEnds(dossierId: string, o: { end: 'from' | 'to'; type?: string; order?: 'desc' | 'asc'; limit?: number }): Promise<DataLakeEndsResult> {
    return dossierReads(dossierId).linkEnds(o);
  },

  /**
   * Contract 7: the referentials the dossier is attached to (a row of theirs copied into its graph),
   * and the one its DataLake view shows (readableReferentials), by name, with their size. Reading one
   * never attaches it.
   */
  async referentials(dossierId: string): Promise<Array<{ id: string; name: string; elements: number; links: number }>> {
    const list = await readableReferentials(dossierId);
    // One that cannot be read counts no rows: the others are still listed
    return Promise.all(list.map(async (r) => ({
      ...r,
      ...(await lakeReads(lakeKey(dossierId, { kind: 'referential', id: r.id }), always).count().catch(() => ({ elements: 0, links: 0 }))),
    })));
  },

  /**
   * Contract 7: the reads of a referential the dossier is attached to, as those of its own DataLake
   * without the dossier (count, linksBetween, histogram, inPeriod, inArea, search, get, contacts,
   * query); each read rejects with DataLakeReferentialError once it is neither attached nor shown. Nothing
   * is written into a referential through the API.
   */
  referential(dossierId: string, referentialId: string): DataLakeReads {
    if (typeof referentialId !== 'string' || referentialId === '') throw new TypeError('api.datalake: referential needs an id');
    return lakeReads(lakeKey(dossierId, { kind: 'referential', id: referentialId }), async () => {
      if (!(await readsReferential(dossierId, referentialId))) throw new DataLakeReferentialError(referentialId);
    });
  },

  /** Contract 7: where a graph element or link was copied from: the row's id and its referential (null: the dossier's own DataLake); null when it is no copy. */
  copyOrigin(element: Pick<Element, 'properties'>): { id: string; referential: string | null } | null {
    const o = copyOriginOf(element);
    return o === null ? null : { id: o.id, referential: o.referentialId };
  },

  /**
   * Contract 4: shows a row or a place in the DataLake's views, when the
   * DataLake is the view shown of this open dossier, the side panel left as
   * it is (the plugin's stays open): an element brought into view and
   * ringed; a link, its first end so, with this link unfolded under it in
   * the DataLake panel once opened (as the element); a place, the map (or
   * the canvas laid out geographically) centred on it. False, and nothing
   * done, when the DataLake is not shown (the plugin shows it its own way)
   * or the row is not there.
   */
  async locate(dossierId: string, target: { element: string } | { link: string } | { point: { lat: number; lng: number } }): Promise<boolean> {
    if (useDossierStore.getState().currentDossier?.id !== dossierId || useTabStore.getState().dataLake?.kind !== 'dossier') return false;
    if ('point' in target) {
      const { lat, lng } = target.point;
      if (!Number.isFinite(lat) || !Number.isFinite(lng)) return false;
      useImportedFocus.getState().flyPoint(lat, lng);
      return true;
    }
    const hitOf = (d: Record<string, unknown> | null, id: string) => ({ id, label: typeof d?.label === 'string' ? d.label : id, kind: typeof d?.kind === 'string' ? d.kind : null });
    const shown = await withExistingDossierBase(dossierId as DossierId, async (base) => {
      if ('element' in target) {
        const [d] = await base.getMany(IMPORTED_ELEMENTS, [target.element]);
        if (!d) return false;
        useImportedFocus.getState().open(hitOf(d as Record<string, unknown>, target.element));
        // Ringed and flown to now, whatever the panel shown
        useImportedFocus.getState().setCurrent(target.element);
        return true;
      }
      const [l] = (await base.getMany(IMPORTED_LINKS, [target.link])) as (Record<string, unknown> | null)[];
      if (!l || typeof l.fromId !== 'string' || typeof l.toId !== 'string') return false;
      const [from, to] = (await base.getMany(IMPORTED_ELEMENTS, [l.fromId, l.toId])) as (Record<string, unknown> | null)[];
      useImportedFocus.getState().open(hitOf(from ?? null, l.fromId), l.toId, { id: target.link, otherLabel: hitOf(to ?? null, l.toId).label });
      useImportedFocus.getState().setCurrent(l.fromId);
      // The link itself shown: drawn on the canvas between its ends, at its place on the map, on its line of the timeline
      const at = typeof l.at === 'number' ? l.at : null;
      const label = typeof l.label === 'string' && l.label !== '' ? l.label : typeof l.type === 'string' && l.type !== '' ? l.type : null;
      const g = l.geo as { lat?: unknown; lng?: unknown } | undefined;
      // Its own place when recorded; else where its device was around it (an area, not a point)
      const own = g && typeof g.lat === 'number' && typeof g.lng === 'number' ? { lat: g.lat, lng: g.lng } : null;
      const estimated = !own && at !== null ? await estimatedPlace(base, [l.fromId, l.toId], at) : null;
      useImportedFocus.getState().setCurrentLink({ id: target.link, fromId: l.fromId, toId: l.toId, at, atDay: l[LINK_DAY_FIELD] === true, label, place: own ?? estimated?.place ?? null, area: estimated?.area ?? null, gapMs: estimated?.gapMs ?? null, fixes: estimated?.fixes ?? [] });
      return true;
    }).catch(() => null);
    return shown === true;
  },

  /**
   * Contract 7: shows an element row in the views of its DataLake, the dossier's own or a referential
   * it is attached to (`referential`): the view switched to that DataLake when another is shown (or
   * the graph), the row brought into view and ringed, ready in the DataLake panel when it is opened;
   * the side panel left as it is. Only in the open dossier; false, nothing done, when the row is not
   * there or the referential not attached.
   */
  async show(dossierId: string, target: { element: string; referential?: string | null }): Promise<boolean> {
    if (useDossierStore.getState().currentDossier?.id !== dossierId || typeof target?.element !== 'string') return false;
    const ref = target.referential ?? null;
    if (ref !== null && !(await readsReferential(dossierId, ref))) return false;
    const lake: DataLakeTarget = ref === null ? DOSSIER_LAKE : { kind: 'referential', id: ref };
    const doc = await withLakeBase(lakeKey(dossierId, lake), async (base) => (await base.getMany(IMPORTED_ELEMENTS, [target.element]))[0] ?? null)
      .catch(() => null) as Record<string, unknown> | null;
    if (!doc) return false;
    // Still the open dossier once the row is read
    if (useDossierStore.getState().currentDossier?.id !== dossierId) return false;
    if (!sameTarget(useTabStore.getState().dataLake, lake)) useTabStore.getState().setDataLake(lake);
    const hit = { id: target.element, label: typeof doc.label === 'string' ? doc.label : target.element, kind: typeof doc.kind === 'string' ? doc.kind : null };
    useImportedFocus.getState().open(hit);
    useImportedFocus.getState().setCurrent(target.element);
    return true;
  },

  /**
   * Contract 8: the rows to work on in the DataLake shown in this open dossier (its own or a referential
   * it is attached to): those picked, else those its views put forward (a query's answer, the temporal
   * window), else the whole DataLake when it holds `limit` elements at most (source none past it);
   * `limit` ids at most (SCOPE_MAX), `total` their number; source none with a `reason` while its views
   * are read or when the referential shown is not attached. null when no DataLake is shown.
   */
  scope(dossierId: string, o: { limit: number }): Promise<DataLakeScope | null> {
    return scopeNow(dossierId, o?.limit ?? 0);
  },

  /**
   * Contract 10: rows selected in a DataLake of this open dossier (its own, or a referential it is
   * attached to), on the analyst's click: those of `ids` and those `query` (a ZNQuery text) finds. Up to
   * 500 rows (ADD_LIMIT) become the DataLake's selection, the view switched to it; past that, or for a
   * query on links, the query is opened in the query panel, aimed at that DataLake. Never on its own: a
   * plugin calls it from the analyst's action.
   */
  select(dossierId: string, target: { referential?: string | null; ids?: string[]; query?: string }): Promise<DataLakeSelectResult> {
    return selectInLake(dossierId, target ?? {});
  },

  /** Contract 8: calls `cb` when the scope may have changed (picked rows, query, window, DataLake shown, rows written); the returned function stops. */
  onScopeChange(dossierId: string, cb: () => void): () => void {
    return onScopeChange(dossierId, cb);
  },

  /** Calls `cb` after each change of the dossier's DataLake (a write, a removal, an import); the returned function stops. */
  onChange(dossierId: string, cb: () => void): () => void {
    return onDossierMassChanged(dossierId, () => {
      try {
        cb();
      } catch (err) {
        console.warn('[ZN] api.datalake.onChange listener failed', err);
      }
    });
  },

  /**
   * Copies DataLake rows into the open dossier's graph, as the DataLake
   * panel does: `originId` at `at` (the canvas centre by default), the
   * `contactIds` around it, then the DataLake links between copied rows
   * touching one of them, one graph link per pair, direction and type
   * (contract 2; LINK_ADD_LIMIT at most, oldest first). Rows already copied
   * are reused, a link already there brought up to date. Only in the open dossier.
   */
  async promote(
    dossierId: string,
    originId: string,
    contactIds: readonly string[] = [],
    opts: { at?: Position } = {},
  ): Promise<{ elements: Element[]; links: Link[]; linksTotal: number }> {
    const store = useDossierStore.getState();
    if (store.currentDossier?.id !== dossierId) throw new Error('api.datalake: promote works in the open dossier only');
    const made = await withExistingDossierBase(dossierId as DossierId, async (base) => {
      const ids = [originId, ...contactIds.filter((id) => id !== originId)];
      const docs = await base.getMany(IMPORTED_ELEMENTS, ids);
      const hit = (i: number) => {
        const d = docs[i] as { id: string; label?: unknown; kind?: unknown } | null;
        if (!d) throw new Error(`api.datalake: no row ${ids[i]} in the DataLake`);
        return { id: d.id, label: typeof d.label === 'string' ? d.label : d.id, kind: typeof d.kind === 'string' ? d.kind : null };
      };
      const origin = hit(0);
      const side = { count: 0, first: null, last: null };
      const chosen: ImportedContact[] = ids.slice(1).map((_, i) => ({ ...hit(i + 1), ...side, out: side, in: side }));
      return promoteImported(useDossierStore.getState(), DOSSIER_LAKE, base, origin, chosen, opts.at ?? placeInGraph(useDossierStore.getState().elements, viewCentre()));
    });
    if (made === null) throw new Error('api.datalake: the dossier has no DataLake');
    const tabId = addTargetTabId();
    if (tabId) await useTabStore.getState().addMembers(tabId, made.shown);
    if (made.elements.length > 0 || made.links.length > 0) {
      useHistoryStore.getState().pushAction({
        type: 'create-elements',
        undo: {},
        redo: {
          elements: made.elements,
          links: made.links,
          ...(made.elements.length > 0 ? { elementIds: made.elements.map((e) => e.id) } : {}),
          linkIds: made.links.map((l) => l.id),
        },
      });
      if (made.elements.length > 0) useSelectionStore.getState().selectElements(made.elements.map((e) => e.id));
    }
    pushLinkUpdates(made.updated);
    return { elements: made.elements, links: made.links, linksTotal: made.linksTotal };
  },
};

export type PluginDataLake = typeof pluginDataLake;

/** Read members only, for a plugin granted `datalake:read` without `datalake:write`. */
export const DATALAKE_READ_MEMBERS = [
  'version', 'originProperty', 'originOf', 'available', 'count', 'linksBetween', 'histogram', 'inPeriod', 'inArea', 'search', 'onChange', 'locate',
  'get', 'contacts', 'query', 'referentials', 'referential', 'copyOrigin', 'show', 'linksAmong', 'scope', 'onScopeChange', 'select',
  'groupBy', 'linkEnds',
] as const satisfies readonly (keyof PluginDataLake)[];
