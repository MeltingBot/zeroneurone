import { GEO_INDEX, IMPORTED_ELEMENTS } from '../db/importedData';
import { PLANES, pointIn, type DataLakeLayout } from './dataLakePlanes';
import type { NeuroneDBHandle } from '../db/neuronedbStorage';
import { pointInPolygon } from '../utils/geo';
import { searchPage, type FacetFilter } from './importedPromotion';
import { WORLD, type Rect } from './massView';
import { canvasToGeo } from './massGeoLayout';

/**
 * The elements of a dossier's imported mass (importedData.ts) placed inside a
 * zone of the map: a polygon drawn on the DataLake's map, or the polygon of a
 * working graph element. Read from the geographic index (GEO_INDEX), never
 * the whole mass at once.
 *
 * The engine's inBox has no cursor (no global order across segments), and
 * returns at most a bounded number of points: the zone's bounding box is cut
 * into tiles, like a quadtree, a tile being cut in four as long as it holds
 * more than LEAF_POINTS elements (gridCount, without reading them). A tile
 * wholly outside the polygon is skipped; a tile wholly inside counts its
 * elements without reading them; only the tiles the polygon's edge crosses
 * are read, and their points tested one by one. Tiles never share an edge
 * (each one stops at the largest number below its neighbour's start), so a
 * point on a cut is counted once, though inBox and gridCount include their
 * bounds.
 *
 * Polygons as ZN stores them: an open ring of [lng, lat] (WGS 84 degrees).
 * A zone across the antimeridian is not handled (its box would span the
 * other way round the world). A rectangle drawn on the DataLake's grid is
 * read the same way from the canvas index (CANVAS_INDEX), its ring in canvas
 * units (`space: 'canvas'`).
 */

type Base = Pick<NeuroneDBHandle, 'inBox' | 'gridCount' | 'getMany'>;
type Doc = { id: string; [k: string]: unknown };
export type Ring = readonly (readonly [number, number])[];

/**
 * Where a zone's ring lies: on the map ([lng, lat], GEO_INDEX), on the
 * DataLake's grid (canvas units, CANVAS_INDEX) or on its links layout
 * (canvas units, LINKS_LAYOUT_INDEX).
 */
export type ZoneSpace = 'geo' | 'canvas' | 'links' | 'islands';
interface Space {
  /** Collection the point index is on (the links layout's: places only, elements read by their ids) */
  collection: string;
  index: string;
  /** The element's point in this space, null when it has none */
  at: (d: Record<string, unknown>) => [number, number] | null;
  /** Bounds a zone's box is kept within, null for none */
  world: Rect | null;
}
const SPACES: Record<ZoneSpace, Space> = {
  geo: {
    collection: IMPORTED_ELEMENTS,
    index: GEO_INDEX,
    at: (d) => {
      const g = d.geo as { lat?: unknown; lng?: unknown } | undefined;
      return g && typeof g.lng === 'number' && typeof g.lat === 'number' ? [g.lng, g.lat] : null;
    },
    world: WORLD,
  },
  canvas: {
    collection: PLANES.grid.collection,
    index: PLANES.grid.index,
    at: (d) => {
      const p = pointIn(d, 'grid');
      return p ? [p.x, p.y] : null;
    },
    world: null,
  },
  links: {
    collection: PLANES.links.collection,
    index: PLANES.links.index,
    at: (d) => {
      const p = pointIn(d, 'links');
      return p ? [p.x, p.y] : null;
    },
    world: null,
  },
  islands: {
    collection: PLANES.islands.collection,
    index: PLANES.islands.index,
    at: (d) => {
      const p = pointIn(d, 'islands');
      return p ? [p.x, p.y] : null;
    },
    world: null,
  },
};

/** A tile is read once it holds at most this many elements, cut in four beyond. */
export const LEAF_POINTS = 256;
/** A tile is not cut below this side, in degrees (elements at the very same place). */
const MIN_SIDE = 1e-7;
/** At most this many elements read from a tile that cannot be cut any more (the engine's bound). */
const MAX_READ = 100_000;
/** Pages of the text index read at most by one page of a zone filtered by a search. */
const SEARCH_PAGES = 20;
const SEARCH_PAGE_SIZE = 500;
const ONE_CELL = { cols: 1, rows: 1 } as const;

const f64 = new Float64Array(1);
const i64 = new BigInt64Array(f64.buffer);
/** The largest number below `v`. */
function below(v: number): number {
  if (v === 0) return -Number.MIN_VALUE;
  f64[0] = v;
  i64[0] += v > 0 ? -1n : 1n;
  return f64[0]!;
}

/** The box of longitudes (x) and latitudes (y) of a ring, within the world (canvas: unbounded); null for less than a triangle. */
export function zoneBounds(ring: Ring, space: ZoneSpace = 'geo'): Rect | null {
  if (ring.length < 3) return null;
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const [x, y] of ring) {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  const w = SPACES[space].world;
  const r = w ? { minX: Math.max(minX, w.minX), minY: Math.max(minY, w.minY), maxX: Math.min(maxX, w.maxX), maxY: Math.min(maxY, w.maxY) } : { minX, minY, maxX, maxY };
  return r.minX <= r.maxX && r.minY <= r.maxY ? r : null;
}

/**
 * The zone of a rectangle drawn on the DataLake's canvas (canvas units): its
 * corners on the grid, or the box of longitudes and latitudes it covers on
 * the geographic layout (a rectangle there too, Web Mercator).
 */
export function boxZone(r: Rect, layout: DataLakeLayout): { ring: [number, number][]; space: ZoneSpace } {
  const b = layout === 'geo' ? canvasToGeo(r) : r;
  return { ring: [[b.minX, b.minY], [b.maxX, b.minY], [b.maxX, b.maxY], [b.minX, b.maxY]], space: layout === 'geo' ? 'geo' : layout === 'grid' ? 'canvas' : layout };
}

/** Whether the segment a–b touches the rectangle, bounds included (Liang–Barsky). */
function segmentTouches(a: readonly [number, number], b: readonly [number, number], r: Rect): boolean {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  let t0 = 0;
  let t1 = 1;
  const clip = (p: number, q: number): boolean => {
    if (p === 0) return q >= 0;
    const t = q / p;
    if (p < 0) {
      if (t > t1) return false;
      if (t > t0) t0 = t;
    } else {
      if (t < t0) return false;
      if (t < t1) t1 = t;
    }
    return true;
  };
  return clip(-dx, a[0] - r.minX) && clip(dx, r.maxX - a[0]) && clip(-dy, a[1] - r.minY) && clip(dy, r.maxY - a[1]);
}

/**
 * Where a tile stands against the polygon: crossed by one of its edges, or
 * else wholly inside or wholly outside (then its centre tells which).
 */
export function tileAgainst(ring: Ring, r: Rect): 'in' | 'out' | 'edge' {
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    if (segmentTouches(ring[j]!, ring[i]!, r)) return 'edge';
  }
  return pointInPolygon(ring as [number, number][], [(r.minX + r.maxX) / 2, (r.minY + r.maxY) / 2]) ? 'in' : 'out';
}

/** The tile cut in two or four, without a shared edge; null when too small to cut. */
function split(r: Rect): Rect[] | null {
  const cutX = r.maxX - r.minX > MIN_SIDE;
  const cutY = r.maxY - r.minY > MIN_SIDE;
  if (!cutX && !cutY) return null;
  const xs: [number, number][] = cutX ? [[r.minX, below((r.minX + r.maxX) / 2)], [(r.minX + r.maxX) / 2, r.maxX]] : [[r.minX, r.maxX]];
  const ys: [number, number][] = cutY ? [[r.minY, below((r.minY + r.maxY) / 2)], [(r.minY + r.maxY) / 2, r.maxY]] : [[r.minY, r.maxY]];
  const out: Rect[] = [];
  for (const [minY, maxY] of ys) for (const [minX, maxX] of xs) if (minX <= maxX && minY <= maxY) out.push({ minX, minY, maxX, maxY });
  return out;
}

/** Whether an imported element is placed inside the ring. */
export function inZone(ring: Ring, box: Rect, d: Record<string, unknown>, space: ZoneSpace = 'geo'): boolean {
  const p = SPACES[space].at(d);
  if (!p) return false;
  const [x, y] = p;
  if (x < box.minX || x > box.maxX || y < box.minY || y > box.maxY) return false;
  return pointInPolygon(ring as [number, number][], p);
}

const countIn = async (base: Base, space: ZoneSpace, r: Rect) => (await base.gridCount(SPACES[space].collection, SPACES[space].index, r, ONE_CELL)).total;
const readTile = async (base: Base, space: ZoneSpace, r: Rect) => (await base.inBox(SPACES[space].collection, SPACES[space].index, r, { limit: MAX_READ })).docs as Doc[];

/** The elements of places of the links layout, in their order (a place whose element is gone left out); the elements themselves elsewhere. */
async function elementsOf(base: Base, space: ZoneSpace, docs: Doc[]): Promise<Doc[]> {
  if ((space !== 'links' && space !== 'islands') || docs.length === 0) return docs;
  const els = await base.getMany(IMPORTED_ELEMENTS, docs.map((d) => d.id));
  return els.filter((d): d is Doc => d !== null);
}

/** How many elements of the mass are placed inside the ring, exactly, reading only the tiles its edge crosses. */
export async function zoneCount(base: Base, ring: Ring, space: ZoneSpace = 'geo'): Promise<number> {
  const box = zoneBounds(ring, space);
  if (!box) return 0;
  let total = 0;
  const tiles: Rect[] = [box];
  while (tiles.length > 0) {
    const r = tiles.pop()!;
    const where = tileAgainst(ring, r);
    if (where === 'out') continue;
    const n = await countIn(base, space, r);
    if (n === 0) continue;
    if (where === 'in') {
      total += n;
      continue;
    }
    const parts = n > LEAF_POINTS ? split(r) : null;
    if (parts) {
      tiles.push(...parts);
      continue;
    }
    for (const d of await readTile(base, space, r)) if (inZone(ring, box, d, space)) total++;
  }
  return total;
}

/**
 * Where a page of a zone stops: the tiles still to read (the next one last),
 * and in the first of them the id of the last element given (its elements go
 * in the order of their ids). Small: a few tiles per level of the cut.
 */
export interface ZoneCursor {
  tiles: Rect[];
  after: string | null;
}

/**
 * One page of the elements inside the ring, from `cursor` (null: the first):
 * at most `limit` documents, tile after tile, each tile's in the order of
 * their ids; `next`: where the page after starts, null at the end (it may
 * also be empty).
 */
export async function zonePage(base: Base, ring: Ring, cursor: ZoneCursor | null, limit: number, space: ZoneSpace = 'geo'): Promise<{ docs: Doc[]; next: ZoneCursor | null }> {
  const box = zoneBounds(ring, space);
  if (!box) return { docs: [], next: null };
  const tiles = cursor ? cursor.tiles.slice() : [box];
  let after = cursor?.after ?? null;
  const docs: Doc[] = [];
  while (tiles.length > 0 && docs.length < limit) {
    const r = tiles[tiles.length - 1]!;
    // A tile met for the first time: skipped, cut, or read
    if (after === null) {
      if (tileAgainst(ring, r) === 'out') {
        tiles.pop();
        continue;
      }
      const n = await countIn(base, space, r);
      if (n === 0) {
        tiles.pop();
        continue;
      }
      const parts = n > LEAF_POINTS ? split(r) : null;
      if (parts) {
        tiles.pop();
        // The first part read first: on top
        tiles.push(...parts.reverse());
        continue;
      }
    }
    const found = (await readTile(base, space, r))
      .filter((d) => inZone(ring, box, d, space) && (after === null || d.id > after))
      .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    const taken = found.slice(0, limit - docs.length);
    docs.push(...(await elementsOf(base, space, taken)));
    if (taken.length < found.length) {
      after = taken[taken.length - 1]!.id;
      break;
    }
    tiles.pop();
    after = null;
  }
  return { docs, next: tiles.length > 0 ? { tiles, after } : null };
}

/**
 * One page of the elements inside the ring that a search finds (the side
 * panel's search, searchPage: same words, same filters by facets), from the
 * text index's cursor `after`: whole pages of the search read and kept to the
 * zone, until `limit` are found or SEARCH_PAGES pages are read. `next`: the
 * search's cursor, null at its end. A page may hold a few more than `limit`,
 * or none while the search goes on (none of its pages in reach was inside).
 */
export async function zoneSearchPage(
  base: Pick<NeuroneDBHandle, 'search' | 'getMany' | 'collections'>,
  ring: Ring,
  text: string,
  after: string | null,
  limit: number,
): Promise<{ docs: Doc[]; next: string | null; filters: FacetFilter[] }> {
  const box = zoneBounds(ring);
  if (!box || text.trim() === '') return { docs: [], next: null, filters: [] };
  const docs: Doc[] = [];
  let filters: FacetFilter[] = [];
  let cursor = after;
  for (let i = 0; i < SEARCH_PAGES && docs.length < limit; i++) {
    const page = await searchPage(base, text, cursor, SEARCH_PAGE_SIZE);
    filters = page.filters;
    for (const d of page.docs) if (inZone(ring, box, d)) docs.push(d);
    cursor = page.next;
    if (cursor === null) break;
  }
  return { docs, next: cursor, filters };
}
