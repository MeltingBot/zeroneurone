import { GEO_INDEX, IMPORTED_ELEMENTS, IMPORTED_LINKS } from '../db/importedData';
import { ELEMENT_DAY_FIELD, isDayRow } from '../utils/dayStamp';
import { PLANES, planeOf, pointIn, type CanvasPlane, type DataLakeLayout } from './dataLakePlanes';
import type { NeuroneDBHandle } from '../db/neuronedbStorage';
import { canvasToGeo, geoToCanvas, MAX_LAT, project } from './massGeoLayout';
import { viewportFor } from './massImport';
import { dominantColors, type TagIndex } from './dataLakeTagDensity';

/**
 * What the canvas shows of a dossier's imported mass (importedData.ts) in an
 * area: read by query, the visible part only, never the whole mass.
 *
 * - Few elements in the area: each one (position, label), and when fewer
 *   still, the links between the ones shown.
 * - Many: their density, counted per cell without reading them (gridCount):
 *   an inBox cut short would show the first blocks of the Hilbert curve, one
 *   corner of the area, not a sample of it.
 *
 * Memory held: at most DETAIL_LIMIT elements, the links between at most
 * LINK_NODE_LIMIT of them, or one grid; whatever the size of the mass.
 */

export type Rect = { minX: number; minY: number; maxX: number; maxY: number };
type Base = Pick<NeuroneDBHandle, 'gridCount' | 'inBox' | 'adjacent' | 'getMany'>;

/** Elements drawn one by one up to this many in the area; their density beyond. */
export const DETAIL_LIMIT = 4000;
/**
 * Links fetched when at most this many elements are in the area: as long as
 * they are drawn one by one (fewer, zooming out lost the links of dots still
 * drawn, those of an island among them).
 */
export const LINK_NODE_LIMIT = DETAIL_LIMIT;
/** Side of a density cell on the screen, in pixels. */
export const CELL_PX = 6;

export interface MassDetail {
  kind: 'detail';
  rect: Rect;
  ids: string[];
  labels: string[];
  /** Their tag (the imported `kind`), null for none: its colour on the views */
  tags: (string | null)[];
  /** Their date (ms), null for none: shown with them, in ZN's time */
  times: (number | null)[];
  /** Whether each date is a calendar day (marked on the row), not an instant */
  days?: boolean[];
  x: Float64Array;
  y: Float64Array;
  /** Links between elements shown, as index pairs (each pair once); null when there were too many elements. */
  links: { a: Uint32Array; b: Uint32Array } | null;
}

export interface MassDensity {
  kind: 'density';
  rect: Rect;
  cols: number;
  rows: number;
  counts: Uint32Array;
  /** Most elements in one cell (for the shading). */
  max: number;
  total: number;
  /**
   * Geographic layout: the cells' left and right edges on the canvas, and the
   * canvas y of each row's edges (rows + 1, row j from rowY[j + 1] to rowY[j]:
   * rows go northward, the canvas y southward). Absent: `rect` evenly cut.
   */
  colX?: [number, number];
  rowY?: Float64Array;
  /** Each cell's colour: the tag holding at least half of it (dataLakeTagDensity), null for grey; absent without coloured tags */
  colors?: (string | null)[];
}

export type MassFrame = MassDetail | MassDensity;

/** The grid of a rectangle drawn at `zoom` (screen pixels per canvas unit), one cell per CELL_PX pixels. */
export function gridFor(rect: Rect, zoom: number): { cols: number; rows: number } {
  const side = (px: number) => Math.max(1, Math.min(1024, Math.ceil((px * zoom) / CELL_PX)));
  return { cols: side(rect.maxX - rect.minX), rows: side(rect.maxY - rect.minY) };
}

/**
 * The visible area widened by half its size on each side, so that a short
 * pan stays within what was fetched; rounded to a step that depends on its
 * size, so that the same view fetches the same area.
 */
export function fetchRect(view: Rect): Rect {
  const w = view.maxX - view.minX;
  const h = view.maxY - view.minY;
  const step = 2 ** Math.ceil(Math.log2(Math.max(w, h, 1) / 8));
  const down = (v: number) => Math.floor(v / step) * step;
  const up = (v: number) => Math.ceil(v / step) * step;
  return { minX: down(view.minX - w / 2), minY: down(view.minY - h / 2), maxX: up(view.maxX + w / 2), maxY: up(view.maxY + h / 2) };
}

/** Whether a frame fetched for `frame` still serves the view `view` at `zoom` (inside, at a close enough scale). */
export function frameServes(frame: MassFrame, view: Rect, zoom: number, frameZoom: number): boolean {
  const r = frame.rect;
  if (view.minX < r.minX || view.minY < r.minY || view.maxX > r.maxX || view.maxY > r.maxY) return false;
  // Density cells drawn too coarse or too fine past a factor of 2
  if (frame.kind === 'density') return zoom <= frameZoom * 2 && zoom >= frameZoom / 2;
  return true;
}

/** Unique unordered pairs of elements shown, from the adjacency of their ids. */
export function linkPairs(ids: readonly string[], pairs: readonly [string, string][]): { a: Uint32Array; b: Uint32Array } {
  const index = new Map<string, number>();
  ids.forEach((id, i) => index.set(id, i));
  const seen = new Set<number>();
  const a: number[] = [];
  const b: number[] = [];
  for (const [u, v] of pairs) {
    const i = index.get(u);
    const j = index.get(v);
    if (i === undefined || j === undefined || i === j) continue;
    const lo = Math.min(i, j);
    const hi = Math.max(i, j);
    const key = lo * ids.length + hi;
    if (seen.has(key)) continue;
    seen.add(key);
    a.push(lo);
    b.push(hi);
  }
  return { a: Uint32Array.from(a), b: Uint32Array.from(b) };
}

type Point = { x: number; y: number };
const onMap = (d: Record<string, unknown>): Point | null => {
  const g = d.geo as { lat: number; lng: number } | undefined;
  return g ? { x: g.lng, y: g.lat } : null;
};

/**
 * Links between the elements shown, as index pairs; none when the mass has no
 * links (its collection exists only once links were imported, and the engine
 * refuses a collection it does not know).
 */
async function linksAmong(base: Pick<Base, 'adjacent'>, ids: string[]): Promise<{ a: Uint32Array; b: Uint32Array }> {
  try {
    return linkPairs(ids, await base.adjacent(IMPORTED_LINKS, ids));
  } catch (err) {
    if ((err as { code?: string })?.code === 'INVALID') return { a: new Uint32Array(0), b: new Uint32Array(0) };
    throw err;
  }
}

/** Key of the pair of elements a link joins, whatever its direction. */
export const pairKey = (a: string, b: string) => (a < b ? `${a}\u0000${b}` : `${b}\u0000${a}`);

/**
 * The label of the links between elements shown, per pair (pairKey): the type
 * most of them have, with their number when there are several (« Appel ×12 »);
 * none for links without a type. Read on demand (the labels of the links on
 * screen, close enough to read them).
 */
export async function linkLabelsAmong(base: Pick<NeuroneDBHandle, 'edgesAmong' | 'getMany'>, ids: string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  if (ids.length < 2) return out;
  let edges: string[];
  try {
    edges = await base.edgesAmong(IMPORTED_LINKS, ids);
  } catch (err) {
    if ((err as { code?: string })?.code === 'INVALID') return out;
    throw err;
  }
  const types = new Map<string, Map<string, number>>();
  const total = new Map<string, number>();
  for (let i = 0; i < edges.length; i += 1000) {
    for (const d of await base.getMany(IMPORTED_LINKS, edges.slice(i, i + 1000))) {
      const l = d as { fromId?: unknown; toId?: unknown; type?: unknown } | null;
      if (!l || typeof l.fromId !== 'string' || typeof l.toId !== 'string' || l.fromId === l.toId) continue;
      const k = pairKey(l.fromId, l.toId);
      total.set(k, (total.get(k) ?? 0) + 1);
      if (typeof l.type !== 'string' || l.type === '') continue;
      const m = types.get(k) ?? types.set(k, new Map()).get(k)!;
      m.set(l.type, (m.get(l.type) ?? 0) + 1);
    }
  }
  for (const [k, m] of types) {
    let best = '';
    let most = 0;
    for (const [t, n] of m) {
      if (n > most) {
        best = t;
        most = n;
      }
    }
    const n = total.get(k)!;
    out.set(k, n > 1 ? `${best} ×${n}` : best);
  }
  return out;
}

/** The indexes read: those of the tags chosen, or the plane's own. */
const namesOf = (only: readonly TagIndex[] | undefined, index: string): string[] => (only ? only.map((x) => x.name) : [index]);

/** A document of one of the tags chosen (none: every tag). */
const ofTags = (d: Record<string, unknown>, tags: readonly string[]) => tags.length === 0 || (typeof d.kind === 'string' && tags.includes(d.kind));

/**
 * Counts per cell over indexes of one collection, summed: each a tag's (an
 * element has one tag, so none is counted twice), or the plane's own.
 */
async function countIn(base: Pick<NeuroneDBHandle, 'gridCount'>, collection: string, indexes: readonly string[], rect: Rect, grid: { cols: number; rows: number }, among: { idSet?: string } = {}): Promise<{ counts: Uint32Array; total: number }> {
  if (indexes.length === 1) return base.gridCount(collection, indexes[0]!, rect, grid, among);
  const counts = new Uint32Array(grid.cols * grid.rows);
  let total = 0;
  for (const name of indexes) {
    const read = await base.gridCount(collection, name, rect, grid, among);
    for (let i = 0; i < counts.length; i++) counts[i] = counts[i]! + read.counts[i]!;
    total += read.total;
  }
  return { counts, total };
}

/**
 * What to draw of the mass in `rect` of a plane (the grid, or the links
 * layout), seen at `zoom`. `only`: the views kept to some tags, read on
 * their own indexes (dataLakeTagFilter).
 */
export async function queryMass(base: Base, rect: Rect, zoom: number, tags: readonly TagIndex[] = [], only?: readonly TagIndex[], plane: CanvasPlane = 'grid', idSet?: string): Promise<MassFrame> {
  return queryMassIn(base, PLANES[plane].index, (d) => pointIn(d, plane), rect, gridFor(rect, zoom), true, tags, only, plane, idSet);
}

/**
 * What to draw of the mass on the map in `rect` (x: longitude, y: latitude),
 * on a grid of `grid` cells: the elements placed there one by one when they
 * are few, their density beyond. No links (the map shows places).
 */
export async function queryMassOnMap(base: Base, rect: Rect, grid: { cols: number; rows: number }, tags: readonly TagIndex[] = [], only?: readonly TagIndex[], idSet?: string): Promise<MassFrame> {
  return queryMassIn(base, GEO_INDEX, onMap, rect, grid, false, tags, only, 'grid', idSet);
}

/** Counts of the mass on the map per cell of `grid` over `rect`, for its heatmap (no document read). */
export interface MassHeat {
  rect: Rect;
  cols: number;
  rows: number;
  counts: Uint32Array;
  total: number;
}

/**
 * The mass on the map counted per cell (x: longitude, y: latitude), whatever
 * their number: the heatmap of the DataLake's places reads only these counts.
 * `only`: kept to some tags, on their own indexes.
 */
export async function queryMassHeatOnMap(base: Pick<NeuroneDBHandle, 'gridCount'>, rect: Rect, grid: { cols: number; rows: number }, only?: readonly TagIndex[]): Promise<MassHeat> {
  const { counts, total } = await countIn(base, IMPORTED_ELEMENTS, namesOf(only, GEO_INDEX), rect, grid);
  return { rect, cols: grid.cols, rows: grid.rows, counts, total };
}

/**
 * The frame of `rect` from a point index: counts per cell beyond DETAIL_LIMIT,
 * else the elements one by one. On the links layout (`plane` links), its
 * documents hold places only: the elements' labels and tags are read by
 * their ids, and a place whose element is gone (removed since the layout) is
 * not drawn. `idSet`: only the elements of a set of ids kept in the base
 * (dataLakeIdSet.ts), what the DataLake puts forward; no links read then
 * (what is put forward brings its own).
 */
async function queryMassIn(base: Base, index: string, at: (d: Record<string, unknown>) => Point | null, rect: Rect, grid: { cols: number; rows: number }, withLinks: boolean, tagIndexes: readonly TagIndex[] = [], only?: readonly TagIndex[], plane: CanvasPlane = 'grid', idSet?: string): Promise<MassFrame> {
  const among = idSet === undefined ? {} : { idSet };
  if (idSet !== undefined) withLinks = false;
  const collection = PLANES[plane].collection;
  // Kept to some tags: their own indexes, coloured by them alone
  const indexes = namesOf(only, index);
  if (only) tagIndexes = only.filter((x) => x.color !== null);
  const density = await countIn(base, collection, indexes, rect, grid, among);
  if (density.total > DETAIL_LIMIT) {
    let max = 0;
    for (const c of density.counts) if (c > max) max = c;
    // Only the coloured tags colour the cells (the indexes of tags chosen without colour serve the filter)
    const colouring = tagIndexes.filter((x) => x.color !== null);
    const colors = colouring.length > 0 ? await dominantColors(base, colouring, rect, grid, density.counts, collection) : undefined;
    return { kind: 'density', rect, cols: grid.cols, rows: grid.rows, counts: density.counts, max, total: density.total, ...(colors ? { colors } : {}) };
  }
  let docs: { id: string; [k: string]: unknown }[] = [];
  for (const name of indexes) docs.push(...(await base.inBox(collection, name, rect, { limit: DETAIL_LIMIT, ...among })).docs);
  if (!PLANES[plane].elements && docs.length > 0) {
    // Places only: each with its element's label and tag, read now (always up to date)
    const els = await base.getMany(IMPORTED_ELEMENTS, docs.map((d) => d.id));
    docs = docs.flatMap((d, i) => {
      const el = els[i] as Record<string, unknown> | null;
      return el ? [{ ...d, label: el.label, kind: el.kind, t: el.t, ...(el[ELEMENT_DAY_FIELD] === true ? { [ELEMENT_DAY_FIELD]: true } : {}) }] : [];
    });
  }
  const n = docs.length;
  const ids = new Array<string>(n);
  const labels = new Array<string>(n);
  const tags = new Array<string | null>(n);
  const times = new Array<number | null>(n);
  const days = new Array<boolean>(n);
  const x = new Float64Array(n);
  const y = new Float64Array(n);
  docs.forEach((d, i) => {
    const p = at(d) ?? { x: NaN, y: NaN };
    ids[i] = d.id;
    labels[i] = typeof d.label === 'string' ? d.label : d.id;
    tags[i] = typeof d.kind === 'string' && d.kind !== '' ? d.kind : null;
    times[i] = typeof d.t === 'number' && Number.isFinite(d.t) ? d.t : null;
    days[i] = isDayRow(d);
    x[i] = p.x;
    y[i] = p.y;
  });
  const links = withLinks && n > 0 && n <= LINK_NODE_LIMIT ? await linksAmong(base, ids) : null;
  return { kind: 'detail', rect, ids, labels, tags, times, days, x, y, links };
}

/** The whole map, in degrees: longitude as x, latitude as y. */
export const WORLD: Rect = { minX: -180, minY: -90, maxX: 180, maxY: 90 };

/**
 * What to draw of the mass in `rect` of the DataLake's canvas laid out
 * geographically (massGeoLayout.ts): the elements with coordinates, read from
 * the geographic index over the box of longitudes and latitudes the
 * rectangle covers, drawn at their projected place.
 */
export async function queryMassGeoLayout(base: Base, rect: Rect, zoom: number, tags: readonly TagIndex[] = [], only?: readonly TagIndex[], idSet?: string): Promise<MassFrame> {
  const among = idSet === undefined ? {} : { idSet };
  if (only) tags = only.filter((x) => x.color !== null);
  const box = canvasToGeo(rect);
  const grid = gridFor(rect, zoom);
  if (box.maxX <= box.minX || box.maxY <= box.minY) {
    return { kind: 'density', rect, cols: grid.cols, rows: grid.rows, counts: new Uint32Array(grid.cols * grid.rows), max: 0, total: 0 };
  }
  const density = await countIn(base, IMPORTED_ELEMENTS, namesOf(only, GEO_INDEX), box, grid, among);
  if (density.total > DETAIL_LIMIT) {
    let max = 0;
    for (const c of density.counts) if (c > max) max = c;
    const cells = geoToCanvas(box);
    const rowY = new Float64Array(grid.rows + 1);
    for (let j = 0; j <= grid.rows; j++) rowY[j] = project(0, box.minY + ((box.maxY - box.minY) * j) / grid.rows).y;
    const colouring = tags.filter((x) => x.color !== null);
    const colors = colouring.length > 0 ? await dominantColors(base, colouring, box, grid, density.counts) : undefined;
    return { kind: 'density', rect, cols: grid.cols, rows: grid.rows, counts: density.counts, max, total: density.total, colX: [cells.minX, cells.maxX], rowY, ...(colors ? { colors } : {}) };
  }
  const f = await queryMassIn(base, GEO_INDEX, (d) => {
    const g = d.geo as { lat: number; lng: number } | undefined;
    return g ? project(g.lng, g.lat) : null;
  }, box, grid, true, [], only, 'grid', idSet);
  return { ...f, rect };
}

/** Margin of the ring around elements at one place, in degrees (their coordinates are read exactly). */
const PLACE_MARGIN = 1e-7;

/**
 * The imported element drawn nearest to (x, y) on the geographic canvas,
 * within `r` canvas units. `place`: when others are drawn at its very place
 * (antennas of one support), a ring of [lng, lat] just around them.
 */
export async function pickMassGeoOnCanvas(base: Pick<NeuroneDBHandle, 'inBox'>, x: number, y: number, r: number, tags: readonly string[] = []): Promise<{ id: string; label: string; place?: [number, number][] } | null> {
  const box = canvasToGeo({ minX: x - r, minY: y - r, maxX: x + r, maxY: y + r });
  // Kept to some tags (dataLakeTagFilter): the others are not drawn, not picked
  const docs = (await base.inBox(IMPORTED_ELEMENTS, GEO_INDEX, box, { limit: 200 })).docs.filter((d) => ofTags(d, tags));
  let best: { id: string; label: string; g: { lat: number; lng: number } } | null = null;
  let bestD = Infinity;
  for (const d of docs) {
    const g = d.geo as { lat: number; lng: number } | undefined;
    if (!g) continue;
    const p = project(g.lng, g.lat);
    const dist = (p.x - x) ** 2 + (p.y - y) ** 2;
    if (dist <= r * r && dist < bestD) {
      bestD = dist;
      best = { id: d.id, label: typeof d.label === 'string' ? d.label : d.id, g };
    }
  }
  if (!best) return null;
  const at = best.g;
  const same = docs.filter((d) => {
    const g = d.geo as { lat: number; lng: number } | undefined;
    return g !== undefined && g.lat === at.lat && g.lng === at.lng;
  }).length;
  const hit = { id: best.id, label: best.label };
  if (same < 2) return hit;
  const m = PLACE_MARGIN;
  return { ...hit, place: [[at.lng - m, at.lat - m], [at.lng + m, at.lat - m], [at.lng + m, at.lat + m], [at.lng - m, at.lat + m]] };
}

/** The box of longitudes (x) and latitudes (y) of the elements with coordinates, from the engine's bounds (no read); null when none. */
export function geoExtent(base: Pick<NeuroneDBHandle, 'extent'>): Promise<Rect | null> {
  return base.extent(IMPORTED_ELEMENTS, GEO_INDEX);
}

/** The box of the elements' positions on a plane of the DataLake's canvas (the grid by default), from the engine's bounds (no read); null when none. */
export function canvasExtent(base: Pick<NeuroneDBHandle, 'extent'>, plane: CanvasPlane = 'grid'): Promise<Rect | null> {
  return base.extent(PLANES[plane].collection, PLANES[plane].index);
}

/** Cells per side of the world's grid read to find where the elements are densest (half a degree). */
const DENSE_COLS = 720;
const DENSE_ROWS = 360;

/**
 * The canvas rectangle to frame the geographic layout on, for a view of
 * width × height pixels at `minZoom` at most: every element with coordinates
 * when they fit, otherwise the window of that view holding the most of them
 * (a mass spread over the world, as sites in mainland France and overseas:
 * the mainland). Null when no element has coordinates.
 */
export async function geoFrame(base: Pick<NeuroneDBHandle, 'gridCount' | 'extent'>, width: number, height: number, minZoom: number): Promise<Rect | null> {
  const box = await geoExtent(base);
  if (!box) return null;
  const all = geoToCanvas(box);
  const w = width / minZoom;
  const h = height / minZoom;
  if (all.maxX - all.minX <= w && all.maxY - all.minY <= h) return all;
  // Counts per half degree over the world, summed by a 2D prefix (rows from the south)
  const world = { minX: -180, minY: -MAX_LAT, maxX: 180, maxY: MAX_LAT };
  const { counts } = await base.gridCount(IMPORTED_ELEMENTS, GEO_INDEX, world, { cols: DENSE_COLS, rows: DENSE_ROWS });
  const C = DENSE_COLS;
  const sum = new Float64Array((DENSE_COLS + 1) * (DENSE_ROWS + 1));
  for (let j = 0; j < DENSE_ROWS; j++) {
    for (let i = 0; i < C; i++) {
      sum[(j + 1) * (C + 1) + i + 1] = counts[j * C + i]! + sum[j * (C + 1) + i + 1]! + sum[(j + 1) * (C + 1) + i]! - sum[j * (C + 1) + i]!;
    }
  }
  const cw = 360 / C;
  const ch = (2 * MAX_LAT) / DENSE_ROWS;
  const col = (lng: number) => Math.max(0, Math.min(C, Math.round((lng + 180) / cw)));
  const row = (lat: number) => Math.max(0, Math.min(DENSE_ROWS, Math.round((lat + MAX_LAT) / ch)));
  const within = (r: Rect) => {
    const g = canvasToGeo(r);
    const [i0, i1, j0, j1] = [col(g.minX), col(g.maxX), row(g.minY), row(g.maxY)];
    return sum[j1 * (C + 1) + i1]! - sum[j0 * (C + 1) + i1]! - sum[j1 * (C + 1) + i0]! + sum[j0 * (C + 1) + i0]!;
  };
  // Every non-empty cell is a candidate centre; the windows holding the most, averaged (centred on them)
  let bestN = -1;
  let sx = 0;
  let sy = 0;
  let tied = 0;
  for (let j = 0; j < DENSE_ROWS; j++) {
    for (let i = 0; i < C; i++) {
      if (counts[j * C + i] === 0) continue;
      const c = project(-180 + (i + 0.5) * cw, -MAX_LAT + (j + 0.5) * ch);
      const n = within({ minX: c.x - w / 2, minY: c.y - h / 2, maxX: c.x + w / 2, maxY: c.y + h / 2 });
      if (n > bestN) {
        bestN = n;
        sx = sy = tied = 0;
      }
      if (n === bestN) {
        sx += c.x;
        sy += c.y;
        tied++;
      }
    }
  }
  if (tied === 0) return all;
  const cx = sx / tied;
  const cy = sy / tied;
  return { minX: cx - w / 2, minY: cy - h / 2, maxX: cx + w / 2, maxY: cy + h / 2 };
}

/**
 * Whether the dossier's base holds an imported mass, and its size: elements,
 * links, and elements placed on the map (0 for a mass imported before the
 * map index, or without coordinates).
 */
export async function massSize(base: Pick<NeuroneDBHandle, 'collections' | 'stats' | 'gridCount'>): Promise<{ elements: number; links: number; geo: number } | null> {
  const counts = await massCounts(base);
  if (counts === null) return null;
  const geo = counts.hasGeo ? (await base.gridCount(IMPORTED_ELEMENTS, GEO_INDEX, WORLD, { cols: 1, rows: 1 })).total : 0;
  return { elements: counts.elements, links: counts.links, geo };
}

/**
 * What massSize says without counting the elements placed on the map (a read of the geographic index):
 * whether the dossier's base holds a mass, its elements and links, and whether it has a map index.
 */
export async function massCounts(base: Pick<NeuroneDBHandle, 'collections' | 'stats'>): Promise<{ elements: number; links: number; hasGeo: boolean } | null> {
  const infos = await base.collections();
  const info = infos.find((c) => c.name === IMPORTED_ELEMENTS);
  if (!info) return null;
  const all = (await base.stats()).collections;
  const elements = all[IMPORTED_ELEMENTS]?.docs ?? 0;
  const links = infos.some((c) => c.name === IMPORTED_LINKS) ? (all[IMPORTED_LINKS]?.docs ?? 0) : 0;
  // A mass emptied (or an import that wrote nothing): nothing to show, no DataLake
  if (elements === 0 && links === 0) return null;
  return { elements, links, hasGeo: info.indexes.some((x) => x.kind === 'point' && x.name === GEO_INDEX) };
}

/**
 * The imported element drawn nearest to (x, y) on the canvas, within `r`
 * canvas units (a click on a dot of the mass); null when none is that close.
 */
export async function pickMassOnCanvas(base: Pick<NeuroneDBHandle, 'inBox' | 'getMany'>, x: number, y: number, r: number, tags: readonly string[] = [], plane: CanvasPlane = 'grid'): Promise<{ id: string; label: string } | null> {
  const docs = (await base.inBox(PLANES[plane].collection, PLANES[plane].index, { minX: x - r, minY: y - r, maxX: x + r, maxY: y + r }, { limit: 200 })).docs.filter((d) => ofTags(d, tags));
  let best: { id: string; label: string } | null = null;
  let bestD = Infinity;
  for (const d of docs) {
    const p = pointIn(d, plane);
    if (!p) continue;
    const dist = (p.x - x) ** 2 + (p.y - y) ** 2;
    if (dist <= r * r && dist < bestD) {
      bestD = dist;
      best = { id: d.id, label: typeof d.label === 'string' ? d.label : d.id };
    }
  }
  if (!best || PLANES[plane].elements) return best;
  // A place of the links layout: its element's label (none: removed since)
  const [el] = await base.getMany(IMPORTED_ELEMENTS, [best.id]);
  return el ? { id: best.id, label: typeof el.label === 'string' ? el.label : best.id } : null;
}

/**
 * The view framing the DataLake on a canvas of width × height pixels, in the
 * layout shown: on the grid, every element; geographic, every element with
 * coordinates when they fit, else where they are densest (geoFrame). Null
 * when nothing is placed. What « fit » and « reset » show in the DataLake.
 */
/** The bounds (degrees) to frame the DataLake's map on, for a map of width × height pixels: as geoFrame. Null when no element has coordinates. */
export async function dataLakeGeoBounds(base: Pick<NeuroneDBHandle, 'gridCount' | 'extent'>, width: number, height: number, minZoom: number): Promise<Rect | null> {
  const rect = await geoFrame(base, width, height, minZoom);
  return rect ? canvasToGeo(rect) : null;
}

export async function dataLakeViewport(base: Pick<NeuroneDBHandle, 'gridCount' | 'extent'>, layout: DataLakeLayout, width: number, height: number, minZoom: number): Promise<{ x: number; y: number; zoom: number } | null> {
  const rect = layout === 'geo' ? await geoFrame(base, width, height, minZoom) : await canvasExtent(base, planeOf(layout));
  return rect ? viewportFor(rect, width, height, minZoom) : null;
}
