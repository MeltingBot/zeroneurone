import {
  CANVAS_INDEX, IMPORTED_ELEMENTS, IMPORTED_LINKS, IMPORTED_META, ISLANDS_LAYOUT_COLLECTION, ISLANDS_LAYOUT_DOC, ISLANDS_LAYOUT_INDEX,
  LINKS_LAYOUT_COLLECTION, LINKS_LAYOUT_DOC, LINKS_LAYOUT_FIELDS, LINKS_LAYOUT_INDEX, type LinksLayoutDoc,
} from '../db/importedData';
import { layoutByIslands } from './dataLakeIslands';
import type { NeuroneDBHandle } from '../db/neuronedbStorage';
import { breathe, MASS_SPACING } from './massImport';

/**
 * The DataLake laid out by its links (the « links » layout of its canvas):
 * the most linked elements are centres, each with the elements linked to it
 * alone in rings around it (the more linked nearer); an element linked to
 * several centres sits between them, and centres sharing elements are laid
 * side by side, a corridor left between them for those; elements linked to
 * nothing go in a block under the rest. Generic: it reads the links only,
 * never what the elements are.
 *
 * Computed on demand (the analyst chooses the layout), never by itself: the
 * elements placed on the canvas grid (with a `position`) read by batches,
 * with those kept off the grid for the map (cells, sites) that have a link,
 * their neighbours by batches (the engine's `adjacent`), the layout computed
 * in memory on integer indexes (no document held), then the places loaded
 * in bulk into their own collection (LINKS_LAYOUT_COLLECTION, replaced
 * whole), and its point index built. The elements' documents are never
 * rewritten.
 * Deterministic: the same DataLake gives the same layout.
 */

/** Distance between two elements on a ring, and between rings (canvas units): the grid's. */
export const LAYOUT_SPACING = MASS_SPACING;

/** The graph the layout is computed on: n elements (indexes 0..n-1), their distinct neighbours as CSR. */
export interface LayoutGraph {
  n: number;
  /** Neighbours of i: targets[offsets[i]] .. targets[offsets[i + 1] - 1] (no i itself, no repeat) */
  offsets: Uint32Array;
  targets: Uint32Array;
}

/** Places of the elements: x[i], y[i]; `centres`: how many elements are centres. */
export interface LayoutResult {
  x: Float64Array;
  y: Float64Array;
  centres: number;
}

/** Elements a ring of radius r holds, `spacing` apart. */
const ringCapacity = (r: number, spacing: number) => Math.max(1, Math.floor((2 * Math.PI * r) / spacing));

/** Radius of the disc a centre needs for `n` elements in rings around it. */
export function discRadius(n: number, spacing = LAYOUT_SPACING): number {
  let ring = 0;
  let left = n;
  while (left > 0) {
    ring++;
    left -= ringCapacity(ring * spacing, spacing);
  }
  return (ring + 0.5) * spacing;
}

/** Circles placed so far, looked up by a grid of cells (a big disc is in every cell it covers). */
class Discs {
  private cells = new Map<string, number[]>();
  readonly cx: number[] = [];
  readonly cy: number[] = [];
  readonly r: number[] = [];
  private cell: number;
  constructor(cell: number) {
    this.cell = cell;
  }
  private keys(x: number, y: number, r: number): string[] {
    const out: string[] = [];
    const c = this.cell;
    for (let i = Math.floor((x - r) / c); i <= Math.floor((x + r) / c); i++) {
      for (let j = Math.floor((y - r) / c); j <= Math.floor((y + r) / c); j++) out.push(`${i},${j}`);
    }
    return out;
  }
  /** Whether a disc at (x, y) of radius r would overlap one placed, `gap` kept between them. */
  hits(x: number, y: number, r: number, gap: number): boolean {
    const seen = new Set<number>();
    for (const k of this.keys(x, y, r + gap)) {
      for (const d of this.cells.get(k) ?? []) {
        if (seen.has(d)) continue;
        seen.add(d);
        const need = this.r[d]! + r + gap;
        if ((this.cx[d]! - x) ** 2 + (this.cy[d]! - y) ** 2 < need * need) return true;
      }
    }
    return false;
  }
  add(x: number, y: number, r: number): number {
    const d = this.cx.length;
    this.cx.push(x);
    this.cy.push(y);
    this.r.push(r);
    for (const k of this.keys(x, y, r)) {
      const list = this.cells.get(k);
      if (list) list.push(d);
      else this.cells.set(k, [d]);
    }
    return d;
  }
}

/**
 * The layout of a graph (see the top of this file). Centres: in decreasing
 * number of neighbours (then index), an element no centre is linked to yet
 * becomes one. Each other linked element belongs to the centres it is
 * linked to: one, it goes on that centre's rings; several, it is shared and
 * goes between them. Centres are laid one after the other: next to the
 * centre already laid they share the most elements with (a corridor as wide
 * as their shared elements need), otherwise on a spiral from the middle.
 */
export function layoutByLinks(g: LayoutGraph, spacing = LAYOUT_SPACING): LayoutResult {
  const { n, offsets, targets } = g;
  const x = new Float64Array(n).fill(NaN);
  const y = new Float64Array(n).fill(NaN);
  const degree = (i: number) => offsets[i + 1]! - offsets[i]!;
  const order = Array.from({ length: n }, (_, i) => i).sort((a, b) => degree(b) - degree(a) || a - b);
  // Centres: a greedy cover by number of neighbours
  const rank = new Int32Array(n).fill(-1);
  const covered = new Uint8Array(n);
  const centres: number[] = [];
  for (const i of order) {
    if (degree(i) === 0 || covered[i]) continue;
    // An element with one link, to an element with more: it follows that one, never a centre
    if (degree(i) === 1 && degree(targets[offsets[i]!]!) > 1) continue;
    rank[i] = centres.length;
    centres.push(i);
    covered[i] = 1;
    for (let k = offsets[i]!; k < offsets[i + 1]!; k++) covered[targets[k]!] = 1;
  }
  // Each other element: its centres, by rank
  const own: number[][] = centres.map(() => []);
  const shared = new Map<string, { centres: number[]; members: number[] }>();
  /** Per centre, the centres it shares elements with, and how many */
  const affinity: Map<number, number>[] = centres.map(() => new Map());
  const isolated: number[] = [];
  /** The centre an element belongs to (its own, or the first of those it shares), -1 before it is known */
  const home = new Int32Array(n).fill(-1);
  for (const c of centres) home[c] = rank[c]!;
  const followers: number[] = [];
  for (const i of order) {
    if (rank[i] !== -1) continue;
    if (degree(i) === 0) {
      isolated.push(i);
      continue;
    }
    const hs: number[] = [];
    for (let k = offsets[i]!; k < offsets[i + 1]!; k++) {
      const r = rank[targets[k]!]!;
      if (r !== -1) hs.push(r);
    }
    hs.sort((a, b) => a - b);
    if (hs.length === 0) {
      // Linked to no centre (one link to an element that is not one): with its neighbour's centre
      followers.push(i);
      continue;
    }
    home[i] = hs[0]!;
    if (hs.length === 1) {
      own[hs[0]!]!.push(i);
      continue;
    }
    const key = hs.join(',');
    let s = shared.get(key);
    if (!s) shared.set(key, (s = { centres: hs, members: [] }));
    s.members.push(i);
    for (const a of hs) for (const b of hs) if (a !== b) affinity[a]!.set(b, (affinity[a]!.get(b) ?? 0) + 1);
  }

  // Followers on the outer rings of their neighbour's centre (a chain: as many passes as it is long)
  for (let left = followers; left.length > 0; ) {
    const next: number[] = [];
    for (const i of left) {
      const h = home[targets[offsets[i]!]!]!;
      if (h === -1) next.push(i);
      else {
        home[i] = h;
        own[h]!.push(i);
      }
    }
    if (next.length === left.length) {
      // Nothing reaches a centre (cannot happen with the cover above): laid with the unlinked
      isolated.push(...next);
      break;
    }
    left = next;
  }

  // Centres laid in rank order, each disc wide enough for its rings
  const radius = own.map((list) => discRadius(list.length, spacing));
  const discs = new Discs(Math.max(4 * spacing, 1));
  const disc = new Int32Array(centres.length).fill(-1);
  // The spiral of centres alone: its angle grows, never searched again from the middle
  let turn = 0;
  const spiral = (r: number): [number, number] => {
    for (;;) {
      const t = turn;
      const d = spacing * 2 * Math.sqrt(t);
      const a = t * 2.399963; // golden angle
      const px = d * Math.cos(a);
      const py = d * Math.sin(a);
      if (!discs.hits(px, py, r, spacing)) return [px, py];
      turn += 1;
    }
  };
  // Shared elements, by the centre laid last among theirs: their block placed then, kept clear of what comes after
  const groupsOf: { centres: number[]; members: number[] }[][] = centres.map(() => []);
  for (const sg of [...shared.values()].sort((a, b) => (a.centres.join(',') < b.centres.join(',') ? -1 : 1))) groupsOf[sg.centres[sg.centres.length - 1]!]!.push(sg);
  const placeShared = (sg: { centres: number[]; members: number[] }) => {
    const ds = sg.centres.map((c) => disc[c]!);
    let mx = 0;
    let my = 0;
    for (const d of ds) {
      mx += discs.cx[d]!;
      my += discs.cy[d]!;
    }
    mx /= ds.length;
    my /= ds.length;
    if (ds.length === 2) {
      // Middle of the corridor between the two discs' edges
      const [a, b] = ds as [number, number];
      const dx = discs.cx[b]! - discs.cx[a]!;
      const dy = discs.cy[b]! - discs.cy[a]!;
      const len = Math.hypot(dx, dy) || 1;
      const mid = (discs.r[a]! + (len - discs.r[b]!)) / 2;
      mx = discs.cx[a]! + (dx / len) * mid;
      my = discs.cy[a]! + (dy / len) * mid;
    }
    const side = Math.ceil(Math.sqrt(sg.members.length));
    const rows = Math.ceil(sg.members.length / side);
    sg.members.forEach((j, m) => {
      x[j] = mx + ((m % side) - (side - 1) / 2) * spacing;
      y[j] = my + (Math.floor(m / side) - (rows - 1) / 2) * spacing;
    });
    // The block, a disc no centre laid after may cover
    discs.add(mx, my, (Math.hypot(side, rows) / 2) * spacing);
  };
  for (let c = 0; c < centres.length; c++) {
    const r = radius[c]!;
    // The centre laid already sharing the most elements with this one (then the higher ranked)
    let near = -1;
    let most = 0;
    for (const [other, count] of affinity[c]!) {
      if (disc[other] === -1) continue;
      if (count > most || (count === most && other < near)) {
        most = count;
        near = other;
      }
    }
    let at: [number, number] | null = null;
    if (near !== -1) {
      const d = disc[near]!;
      // A corridor for the elements they share: as wide as their block
      const gap = (Math.ceil(Math.sqrt(most)) + 1) * spacing;
      const base = discs.r[d]! + r + gap;
      for (let step = 0; step < 48 && at === null; step++) {
        const dist = base + step * spacing;
        const tries = Math.max(12, Math.ceil((2 * Math.PI * dist) / (2 * r + spacing)));
        for (let k = 0; k < tries; k++) {
          const a = (2 * Math.PI * k) / tries;
          const px = discs.cx[d]! + dist * Math.cos(a);
          const py = discs.cy[d]! + dist * Math.sin(a);
          if (!discs.hits(px, py, r, spacing)) {
            at = [px, py];
            break;
          }
        }
      }
    }
    at ??= spiral(r);
    disc[c] = discs.add(at[0], at[1], r);
    const i = centres[c]!;
    x[i] = at[0];
    y[i] = at[1];
    // Its own elements on rings, the most linked on the inner ones
    let k = 0;
    for (let ring = 1; k < own[c]!.length; ring++) {
      const rr = ring * spacing;
      const cap = Math.min(ringCapacity(rr, spacing), own[c]!.length - k);
      for (let m = 0; m < cap; m++, k++) {
        const a = (2 * Math.PI * m) / cap - Math.PI / 2 + (ring % 2 ? 0 : Math.PI / cap);
        const j = own[c]![k]!;
        x[j] = at[0] + rr * Math.cos(a);
        y[j] = at[1] + rr * Math.sin(a);
      }
    }
    for (const sg of groupsOf[c]!) placeShared(sg);
  }

  // Nothing on another: in the order laid (centres, their rings, shared blocks), an element closer than
  // `spacing` to one already kept goes to the nearest free place around where it was (a few, at most)
  {
    const laidOrder: number[] = [];
    for (let c = 0; c < centres.length; c++) laidOrder.push(centres[c]!, ...own[c]!);
    for (const sg of shared.values()) laidOrder.push(...sg.members);
    const cellOf = (px: number, py: number) => `${Math.floor(px / spacing)},${Math.floor(py / spacing)}`;
    const grid = new Map<string, number[]>();
    const min2 = (spacing * 0.99) ** 2;
    const free = (px: number, py: number) => {
      const ci = Math.floor(px / spacing);
      const cj = Math.floor(py / spacing);
      for (let di = -1; di <= 1; di++) {
        for (let dj = -1; dj <= 1; dj++) {
          for (const j of grid.get(`${ci + di},${cj + dj}`) ?? []) if ((x[j]! - px) ** 2 + (y[j]! - py) ** 2 < min2) return false;
        }
      }
      return true;
    };
    for (const i of laidOrder) {
      let px = x[i]!;
      let py = y[i]!;
      for (let t = 1; !free(px, py); t++) {
        const d = spacing * 0.5 * Math.sqrt(t);
        const a = t * 2.399963;
        px = x[i]! + d * Math.cos(a);
        py = y[i]! + d * Math.sin(a);
      }
      x[i] = px;
      y[i] = py;
      const k = cellOf(px, py);
      (grid.get(k) ?? grid.set(k, []).get(k)!).push(i);
    }
  }

  // Elements linked to nothing: a block under the rest
  if (isolated.length > 0) {
    let minX = 0;
    let maxY = 0;
    let any = false;
    for (let i = 0; i < n; i++) {
      if (Number.isNaN(x[i]!)) continue;
      if (!any || x[i]! < minX) minX = x[i]!;
      if (!any || y[i]! > maxY) maxY = y[i]!;
      any = true;
    }
    const top = any ? maxY + 3 * spacing : 0;
    const cols = Math.ceil(Math.sqrt(isolated.length));
    isolated.forEach((j, m) => {
      x[j] = minX + (m % cols) * spacing;
      y[j] = top + Math.floor(m / cols) * spacing;
    });
  }
  return { x, y, centres: centres.length };
}

// ─── Read, compute, write ────────────────────────────────────

type Base = Pick<NeuroneDBHandle, 'scan' | 'adjacent' | 'getMany' | 'putMany' | 'deleteMany' | 'collections' | 'stats' | 'ensurePointIndex' | 'gridCount' | 'ensureCollection' | 'dropCollection' | 'bulkLoad'>;

export interface LinksLayoutProgress {
  phase: 'elements' | 'links' | 'layout' | 'write' | 'index' | 'done';
  done: number;
  total: number;
}

/** The layouts computed and stored: the links layout, the islands. */
export type StoredLayout = 'links' | 'islands';
const STORED: Record<StoredLayout, { collection: string; index: string; doc: string }> = {
  links: { collection: LINKS_LAYOUT_COLLECTION, index: LINKS_LAYOUT_INDEX, doc: LINKS_LAYOUT_DOC },
  islands: { collection: ISLANDS_LAYOUT_COLLECTION, index: ISLANDS_LAYOUT_INDEX, doc: ISLANDS_LAYOUT_DOC },
};
/** What a layout was computed from (its document in IMPORTED_META). */
interface LayoutMeta {
  id: string;
  /** Elements laid out */
  elements: number;
  links: number;
  /** Of them, the elements placed on the grid (absent: a layout of the grid's elements alone) */
  gridded?: number;
}


/** Elements read, neighbours asked at once. */
const READ = 5000;
/** Places loaded at once. */
const WRITE = 20_000;
/** Bounds of the canvas positions counted (as canvasExtent). */
const CANVAS_WORLD = { minX: -1e9, minY: -1e9, maxX: 1e9, maxY: 1e9 };
const ONE = { cols: 1, rows: 1 };

function aborted(): DOMException {
  return new DOMException('The layout was cancelled', 'AbortError');
}

const linkCount = async (base: Pick<Base, 'collections' | 'stats'>) =>
  (await base.collections()).some((c) => c.name === IMPORTED_LINKS) ? ((await base.stats()).collections[IMPORTED_LINKS]?.docs ?? 0) : 0;

/**
 * Where the links layout stands: `none` (never computed), `stale` (elements
 * or links changed since: another number of elements on the grid, or of
 * links), `ready`. Read from counts only.
 */
export async function linksLayoutState(base: Pick<Base, 'collections' | 'stats' | 'gridCount' | 'getMany'>, which: StoredLayout = 'links'): Promise<'none' | 'stale' | 'ready'> {
  const cfg = STORED[which];
  const info = (await base.collections()).find((c) => c.name === cfg.collection);
  if (!info?.indexes.some((x) => x.kind === 'point' && (x as { name?: string }).name === cfg.index)) return 'none';
  const [meta] = (await base.getMany(IMPORTED_META, [cfg.doc]).catch(() => [null])) as (LayoutMeta | null)[];
  // Places without what they were computed from: a computation cancelled midway
  if (!meta) return 'stale';
  const placed = (await base.gridCount(IMPORTED_ELEMENTS, CANVAS_INDEX, CANVAS_WORLD, ONE)).total;
  const stats = (await base.stats()).collections;
  const laid = stats[cfg.collection]?.docs ?? 0;
  if ((await linkCount(base)) !== meta.links || laid !== meta.elements) return 'stale';
  // An element off the grid and linked comes with its link (counted above)
  if (meta.gridded !== undefined) return placed === meta.gridded ? 'ready' : 'stale';
  // Computed before the elements off the grid were laid out: out of date when there are some
  return placed === laid && (stats[IMPORTED_ELEMENTS]?.docs ?? 0) === placed ? 'ready' : 'stale';
}

/**
 * Computes the links layout of the DataLake and writes it (see the top of
 * this file): the places loaded in bulk the first time, written over the
 * former ones after (the view never empty), then its point index.
 * `onProgress` after each batch; `signal` checked between two: rejects with
 * an AbortError. Cancelled before the places are written, the layout of
 * before stays as it was; midway, it is part former, part new, and says it
 * is out of date. Returns the elements laid out, the centres and the time of
 * each phase.
 */
export async function computeLinksLayout(
  base: Base,
  opts: { signal?: AbortSignal; onProgress?: (p: LinksLayoutProgress) => void; which?: StoredLayout } = {},
): Promise<{ elements: number; centres: number; ms: Record<string, number> }> {
  const which = opts.which ?? 'links';
  const cfg = STORED[which];
  const check = () => {
    if (opts.signal?.aborted) throw aborted();
  };
  const progress = (phase: LinksLayoutProgress['phase'], done: number, total: number) => opts.onProgress?.({ phase, done, total });
  const ms: Record<string, number> = {};
  let t = performance.now();
  const lap = (name: string) => {
    const now = performance.now();
    ms[name] = Math.round(now - t);
    t = now;
  };
  check();
  // 1. The elements placed on the grid, and those off it (kept for the map: cells, sites) that have a
  // link to another element, in the order of their ids, with their tag
  const total = (await base.stats()).collections[IMPORTED_ELEMENTS]?.docs ?? 0;
  const hasLinks = (await base.collections()).some((c) => c.name === IMPORTED_LINKS);
  const all: { id: string; kind: string | undefined; off: boolean }[] = [];
  let read = 0;
  for (let after: string | null = null; ; ) {
    const page: { docs: { id: string; [k: string]: unknown }[]; next: string | null } = await base.scan(IMPORTED_ELEMENTS, { limit: READ, after });
    for (const d of page.docs) all.push({ id: d.id, kind: typeof d.kind === 'string' && d.kind !== '' ? d.kind : undefined, off: !d.position });
    read += page.docs.length;
    progress('elements', read, total);
    await breathe();
    check();
    if ((after = page.next) === null) break;
  }
  const off = hasLinks ? all.filter((e) => e.off).map((e) => e.id) : [];
  const linked = new Set<string>();
  if (off.length > 0) {
    const known = new Set(all.map((e) => e.id));
    for (let s = 0; s < off.length; s += READ) {
      for (const [u, v] of await base.adjacent(IMPORTED_LINKS, off.slice(s, s + READ))) if (u !== v && known.has(v)) linked.add(u);
      await breathe();
      check();
    }
  }
  const kept = all.filter((e) => !e.off || linked.has(e.id));
  const ids = kept.map((e) => e.id);
  const kinds = kept.map((e) => e.kind);
  const gridded = kept.length - linked.size;
  all.length = 0;
  lap('elements');
  const index = new Map<string, number>();
  ids.forEach((id, i) => index.set(id, i));
  // 2. Their neighbours among them, as CSR
  const n = ids.length;
  const offsets = new Uint32Array(n + 1);
  const chunks: Uint32Array[] = [];
  let filled = 0;
  for (let s = 0; s < n && hasLinks; s += READ) {
    const part = ids.slice(s, s + READ);
    const lists: number[][] = part.map(() => []);
    for (const [u, v] of await base.adjacent(IMPORTED_LINKS, part)) {
      const i = index.get(u);
      const j = index.get(v);
      if (i === undefined || j === undefined || i === j) continue;
      lists[i - s]!.push(j);
    }
    for (let k = 0; k < part.length; k++) {
      const uniq = [...new Set(lists[k]!)];
      offsets[s + k + 1] = offsets[s + k]! + uniq.length;
      chunks.push(Uint32Array.from(uniq));
      filled++;
    }
    progress('links', Math.min(n, s + READ), n);
    await breathe();
    check();
  }
  for (let k = filled; k < n; k++) offsets[k + 1] = offsets[k]!;
  const targets = new Uint32Array(offsets[n]!);
  let at = 0;
  for (const c of chunks) {
    targets.set(c, at);
    at += c.length;
  }
  lap('links');
  // 3. The layout
  progress('layout', 0, n);
  const laid: LayoutResult = which === 'islands' ? layoutByIslands({ n, offsets, targets }) : layoutByLinks({ n, offsets, targets });
  lap('layout');
  await breathe();
  check();
  // 4. The places (the elements are not touched). First layout: loaded in bulk. Again: written over the
  // places of before, batch by batch, the collection and its indexes kept, so that the view always reads
  // a whole layout (the former, then the new one); then the places of elements gone removed. What it was
  // computed from is cleared first: cancelled midway, the layout says it is out of date.
  const docsOf = (s: number): LinksLayoutDoc[] => {
    const docs: LinksLayoutDoc[] = [];
    for (let i = s; i < Math.min(n, s + WRITE); i++) {
      const doc: LinksLayoutDoc = { id: ids[i]!, x: Math.round(laid.x[i]!), y: Math.round(laid.y[i]!) };
      if (kinds[i] !== undefined) doc.kind = kinds[i];
      docs.push(doc);
    }
    return docs;
  };
  const before = (await base.stats()).collections[cfg.collection]?.docs ?? 0;
  const exists = (await base.collections()).some((c) => c.name === cfg.collection);
  if (!exists || before === 0) {
    if (exists) await base.dropCollection(cfg.collection);
    const load = await base.bulkLoad(cfg.collection);
    try {
      for (let s = 0; s < n; s += WRITE) {
        await load.add(docsOf(s) as never);
        progress('write', Math.min(n, s + WRITE), n);
        await breathe();
        check();
      }
      await load.commit();
    } catch (err) {
      await load.abort().catch(() => {});
      throw err;
    }
  } else {
    await base.deleteMany(IMPORTED_META, [cfg.doc]);
    // The places of before, read once: only those that move are written, those of elements gone removed
    const was = new Map<string, LinksLayoutDoc>();
    for (let after: string | null = null; ; ) {
      const page: { docs: LinksLayoutDoc[]; next: string | null } = await base.scan(cfg.collection, { limit: 10_000, after }) as never;
      for (const d of page.docs) was.set(d.id, d);
      if ((after = page.next) === null) break;
    }
    let written = 0;
    for (let s = 0; s < n; s += WRITE) {
      const moved = docsOf(s).filter((d) => {
        const o = was.get(d.id);
        return !o || o.x !== d.x || o.y !== d.y || o.kind !== d.kind;
      });
      if (moved.length > 0) await base.putMany(cfg.collection, moved as never);
      written += moved.length;
      progress('write', Math.min(n, s + WRITE), n);
      await breathe();
      check();
    }
    ms.moved = written;
    const gone = [...was.keys()].filter((id) => !index.has(id));
    for (let s = 0; s < gone.length; s += WRITE) await base.deleteMany(cfg.collection, gone.slice(s, s + WRITE));
  }
  lap('write');
  // 5. Its point index, and what it was computed from
  progress('index', 0, n);
  await base.ensurePointIndex(cfg.collection, cfg.index, { ...LINKS_LAYOUT_FIELDS, onProgress: (p) => progress('index', p.done, p.total) });
  await base.ensureCollection(IMPORTED_META);
  const meta: LayoutMeta = { id: cfg.doc, elements: n, links: await linkCount(base), gridded };
  await base.putMany(IMPORTED_META, [meta as never]);
  lap('index');
  progress('done', n, n);
  return { elements: n, centres: laid.centres, ms };
}
