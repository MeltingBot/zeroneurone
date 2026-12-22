// The DataLake laid out by its links (dataLakeLinksLayout.ts): the layout itself on small graphs
// (centres, rings, shared elements between their centres, nothing overlapping, the same each
// time), then computed and written on a real NeuroneDB base, in-process on a memory directory
// (as dataLakeWrite.test.ts): read by batches, its point index, when it is out of date.
import { describe, it, expect } from 'vitest';
import { IMPORTED_ELEMENTS, IMPORTED_META, LINKS_LAYOUT_COLLECTION, LINKS_LAYOUT_DOC, LINKS_LAYOUT_INDEX } from '../db/importedData';
import { computeLinksLayout, discRadius, layoutByLinks, linksLayoutState, LAYOUT_SPACING, type LayoutGraph } from './dataLakeLinksLayout';
import { writeRows, type LakeElementRow, type LakeLinkRow, type RowsBase } from './dataLakeWrite';

const S = LAYOUT_SPACING;

/** A graph from undirected edges between n elements. */
function graph(n: number, edges: [number, number][]): LayoutGraph {
  const lists: Set<number>[] = Array.from({ length: n }, () => new Set());
  for (const [a, b] of edges) {
    if (a === b) continue;
    lists[a]!.add(b);
    lists[b]!.add(a);
  }
  const offsets = new Uint32Array(n + 1);
  lists.forEach((l, i) => (offsets[i + 1] = offsets[i]! + l.size));
  const targets = new Uint32Array(offsets[n]!);
  lists.forEach((l, i) => targets.set([...l].sort((a, b) => a - b), offsets[i]!));
  return { n, offsets, targets };
}

const dist = (r: { x: Float64Array; y: Float64Array }, i: number, j: number) => Math.hypot(r.x[i]! - r.x[j]!, r.y[i]! - r.y[j]!);

/** The smallest distance between two elements placed. */
function closest(r: { x: Float64Array; y: Float64Array }): number {
  let best = Infinity;
  for (let i = 0; i < r.x.length; i++) for (let j = i + 1; j < r.x.length; j++) best = Math.min(best, dist(r, i, j));
  return best;
}

describe('layoutByLinks', () => {
  it('a star: its centre in the middle, the elements linked to it on rings, the inner one full first', () => {
    // 0 linked to 1..20
    const r = layoutByLinks(graph(21, Array.from({ length: 20 }, (_, i) => [0, i + 1] as [number, number])));
    expect(r.centres).toBe(1);
    expect([r.x[0], r.y[0]]).toEqual([0, 0]);
    const rings = Array.from({ length: 20 }, (_, i) => Math.round(dist(r, 0, i + 1) / S));
    // Ring 1 holds 6 (2π / 1), ring 2 holds 12, the rest on ring 3
    expect(rings.filter((k) => k === 1)).toHaveLength(6);
    expect(rings.filter((k) => k === 2)).toHaveLength(12);
    expect(rings.filter((k) => k === 3)).toHaveLength(2);
    expect(closest(r)).toBeGreaterThanOrEqual(S * 0.99);
    expect(discRadius(20)).toBe(3.5 * S);
  });

  it('the more linked elements of a centre sit on its inner ring; an element with one link follows its neighbour\'s centre', () => {
    // 0 linked to 1..30; 1..3 each linked to two more (31..36), linked to nothing else
    const edges: [number, number][] = Array.from({ length: 30 }, (_, i) => [0, i + 1]);
    for (let k = 0; k < 3; k++) edges.push([k + 1, 31 + k], [k + 1, 34 + k]);
    const r = layoutByLinks(graph(37, edges));
    // 31..36 are no centres: one link each, to an element with more
    expect(r.centres).toBe(1);
    // 1..3 have 3 links, the others of 0 one: on the inner ring
    for (const i of [1, 2, 3]) expect(Math.round(dist(r, 0, i) / S)).toBe(1);
    // 31..36 on the outer rings of 0, with the fewest links
    for (let i = 31; i < 37; i++) expect(Math.round(dist(r, 0, i) / S)).toBe(3);
    expect(closest(r)).toBeGreaterThanOrEqual(S * 0.99);
  });

  it('two centres sharing elements: side by side, the shared ones between them, nothing overlapping', () => {
    // 0 and 1 have 15 elements each of their own; 32..35 are linked to both
    const edges: [number, number][] = [];
    for (let i = 0; i < 15; i++) edges.push([0, 2 + i], [1, 17 + i]);
    for (let k = 32; k < 36; k++) edges.push([0, k], [1, k]);
    const r = layoutByLinks(graph(36, edges));
    expect(r.centres).toBe(2);
    const d01 = dist(r, 0, 1);
    for (let k = 32; k < 36; k++) {
      // Nearer to each centre than the centres are to each other: between them
      expect(dist(r, 0, k)).toBeLessThan(d01);
      expect(dist(r, 1, k)).toBeLessThan(d01);
      // Outside both discs of rings
      expect(dist(r, 0, k)).toBeGreaterThan(discRadius(15) - S);
      expect(dist(r, 1, k)).toBeGreaterThan(discRadius(15) - S);
    }
    expect(closest(r)).toBeGreaterThanOrEqual(S * 0.99);
  });

  it('a second origin sharing a few elements with the first lays its block next to them, not far away', () => {
    // Origin A: hub 0 with 40 of its own; origin B: hub 1 with 40 of its own, unrelated hubs 2..9 with 3 each laid before B? No: B shares 3 with A
    const edges: [number, number][] = [];
    let next = 10;
    for (let i = 0; i < 40; i++) edges.push([0, next++]);
    for (let i = 0; i < 40; i++) edges.push([1, next++]);
    // Small unrelated centres, laid on the spiral
    for (let h = 2; h < 10; h++) for (let i = 0; i < 3; i++) edges.push([h, next++]);
    const shared = [next++, next++, next++];
    for (const k of shared) edges.push([0, k], [1, k]);
    const r = layoutByLinks(graph(next, edges));
    // B's centre is right past A's disc and the corridor, closer than any unrelated centre is
    const gap = dist(r, 0, 1) - 2 * discRadius(40);
    expect(gap).toBeLessThanOrEqual(4 * S);
    expect(closest(r)).toBeGreaterThanOrEqual(S * 0.99);
  });

  it('elements linked to nothing go in a block under the rest; the same graph gives the same layout', () => {
    const edges: [number, number][] = [[0, 1], [0, 2], [3, 4]];
    const g = graph(8, edges);
    const a = layoutByLinks(g);
    const b = layoutByLinks(g);
    expect(Array.from(a.x)).toEqual(Array.from(b.x));
    expect(Array.from(a.y)).toEqual(Array.from(b.y));
    const linkedMaxY = Math.max(...[0, 1, 2, 3, 4].map((i) => a.y[i]!));
    for (const i of [5, 6, 7]) expect(a.y[i]!).toBeGreaterThan(linkedMaxY);
    expect(Array.from(a.x).every(Number.isFinite)).toBe(true);
    expect(closest(a)).toBeGreaterThanOrEqual(S * 0.99);
  });

  it('a random sparse graph of 3 000 elements: every one placed, none on another', () => {
    let seed = 7;
    const rand = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
    const n = 3000;
    const edges: [number, number][] = [];
    for (let i = 0; i < 4000; i++) {
      // A few hubs draw most links
      const a = rand() < 0.6 ? Math.floor(rand() * 20) : Math.floor(rand() * n);
      edges.push([a, Math.floor(rand() * n)]);
    }
    const r = layoutByLinks(graph(n, edges));
    expect(Array.from(r.x).every(Number.isFinite)).toBe(true);
    // Not every pair (n² / 2 = 4.5 M): neighbours on a grid of cells
    const cell = new Map<string, number[]>();
    for (let i = 0; i < n; i++) {
      const k = `${Math.floor(r.x[i]! / S)},${Math.floor(r.y[i]! / S)}`;
      (cell.get(k) ?? cell.set(k, []).get(k)!).push(i);
    }
    let best = Infinity;
    for (let i = 0; i < n; i++) {
      const cx = Math.floor(r.x[i]! / S);
      const cy = Math.floor(r.y[i]! / S);
      for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) for (const j of cell.get(`${cx + dx},${cy + dy}`) ?? []) if (j !== i) best = Math.min(best, dist(r, i, j));
    }
    expect(best).toBeGreaterThanOrEqual(S * 0.7);
  });
});

// ─── On a real base ──────────────────────────────────────────

const SOURCES = new URL('../../packages/neuronedb/src', import.meta.url).href;
type TestBase = RowsBase & { close(): void; get(c: string, id: string): Promise<Record<string, unknown> | null>; scan: never; adjacent: never };

async function memoryBase(): Promise<TestBase> {
  const [{ Engine }, { MemoryDir }] = (await Promise.all([
    import(/* @vite-ignore */ `${SOURCES}/engine.ts`),
    import(/* @vite-ignore */ `${SOURCES}/storage/fs.ts`),
  ])) as [{ Engine: { open(dir: unknown, opts?: Record<string, unknown>): Promise<never> } }, { MemoryDir: new () => unknown }];
  return Engine.open(new MemoryDir(), { key: null, deltaMaxRows: 5000 });
}

describe('computeLinksLayout on a base', () => {
  it('writes each element\'s place and its index; out of date once the DataLake changes; a rewrite keeps the place', async () => {
    const base = await memoryBase();
    try {
      // Two hubs of 12 each sharing 3, one element alone, one point off the canvas, one cell off the canvas linked to a hub
      const elements: LakeElementRow[] = [
        ...Array.from({ length: 30 }, (_, i) => ({ id: `e${String(i).padStart(2, '0')}`, label: `E${i}` })),
        { id: 'gps', label: 'GPS', canvas: false, geo: { lat: 45, lng: 4 } },
        { id: 'cell', label: 'Cellule', kind: 'cellule', canvas: false, geo: { lat: 45, lng: 4 } },
      ];
      const links: LakeLinkRow[] = [];
      for (let i = 0; i < 12; i++) links.push({ id: `a${i}`, fromId: 'e00', toId: `e${String(2 + i).padStart(2, '0')}` }, { id: `b${i}`, fromId: 'e01', toId: `e${String(14 + i).padStart(2, '0')}` });
      for (const k of ['e26', 'e27', 'e28']) links.push({ id: `sa${k}`, fromId: 'e00', toId: k }, { id: `sb${k}`, fromId: 'e01', toId: k });
      // Many links between the same two count once
      for (let i = 0; i < 5; i++) links.push({ id: `dup${i}`, fromId: 'e00', toId: 'e02', at: i });
      links.push({ id: 'seen', fromId: 'e00', toId: 'cell' });
      await writeRows(base, { elements: [elements], links: [links] }, { scope: 's' });
      expect(await linksLayoutState(base as never)).toBe('none');

      const phases = new Set<string>();
      const made = await computeLinksLayout(base as never, { onProgress: (p) => phases.add(p.phase) });
      expect(made.elements).toBe(31);
      expect(made.centres).toBe(2);
      expect([...phases]).toEqual(['elements', 'links', 'layout', 'write', 'index', 'done']);
      expect(await linksLayoutState(base as never)).toBe('ready');
      const placed = await base.gridCount(LINKS_LAYOUT_COLLECTION, LINKS_LAYOUT_INDEX, { minX: -1e9, minY: -1e9, maxX: 1e9, maxY: 1e9 }, { cols: 1, rows: 1 });
      expect(placed.total).toBe(31);
      // Places of their own: the element's id, place and tag; the elements untouched (as their writer wrote them, its time too)
      expect(await base.get(LINKS_LAYOUT_COLLECTION, 'e00')).toEqual({ id: 'e00', x: 0, y: 0 });
      // Off the grid: laid out when linked (with its tag), left to the map when not
      expect(await base.get(LINKS_LAYOUT_COLLECTION, 'gps')).toBeNull();
      expect(await base.get(LINKS_LAYOUT_COLLECTION, 'cell')).toMatchObject({ id: 'cell', kind: 'cellule' });
      expect(await base.get(IMPORTED_ELEMENTS, 'cell')).not.toHaveProperty('position');
      const hub = (await base.get(IMPORTED_ELEMENTS, 'e00'))!;
      expect(Object.keys(hub).sort()).toEqual(['id', 'label', 'position', 'rev', 'scope']);

      // A rewrite of the same rows (labels changed): places kept, still up to date
      await writeRows(base, { elements: [elements.slice(0, 5).map((e) => ({ ...e, label: `${e.label} bis` }))] }, { scope: 's' });
      expect(await base.get(LINKS_LAYOUT_COLLECTION, 'e00')).toEqual({ id: 'e00', x: 0, y: 0 });
      expect(await linksLayoutState(base as never)).toBe('ready');
      // A new link: out of date
      await writeRows(base, { links: [[{ id: 'new', fromId: 'e29', toId: 'e00' }]] }, { scope: 's' });
      expect(await linksLayoutState(base as never)).toBe('stale');
      await computeLinksLayout(base as never);
      expect(await linksLayoutState(base as never)).toBe('ready');
      // A new element on the grid: out of date
      await writeRows(base, { elements: [[{ id: 'e99', label: 'E99', kind: 'k' }]] }, { scope: 's' });
      expect(await linksLayoutState(base as never)).toBe('stale');
      // Computed again: the collection replaced whole, its tag kept on the place
      await computeLinksLayout(base as never);
      expect(await base.get(LINKS_LAYOUT_COLLECTION, 'e99')).toMatchObject({ id: 'e99', kind: 'k' });
      expect((await base.stats()).collections[LINKS_LAYOUT_COLLECTION]?.docs).toBe(32);
      // A point off the grid and linked to nothing: the layout still up to date
      await writeRows(base, { elements: [[{ id: 'gps2', label: 'GPS 2', canvas: false, geo: { lat: 46, lng: 4 } }]] }, { scope: 's' });
      expect(await linksLayoutState(base as never)).toBe('ready');
    } finally {
      base.close();
    }
  });

  it('a layout computed before the elements off the grid were laid out: out of date when there are some', async () => {
    const base = await memoryBase();
    try {
      await writeRows(base, { elements: [[{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }]], links: [[{ id: 'ab', fromId: 'a', toId: 'b' }]] });
      await computeLinksLayout(base as never);
      // Its record as written then (no count of the grid's elements)
      await base.putMany(IMPORTED_META, [{ id: LINKS_LAYOUT_DOC, elements: 2, links: 1 } as never]);
      expect(await linksLayoutState(base as never)).toBe('ready');
      await writeRows(base, { elements: [[{ id: 'c', label: 'C', kind: 'cellule', canvas: false, geo: { lat: 45, lng: 4 } }]] });
      expect(await linksLayoutState(base as never)).toBe('stale');
    } finally {
      base.close();
    }
  });

  it('cancelled between two batches: rejects with an AbortError', async () => {
    const base = await memoryBase();
    try {
      await writeRows(base, { elements: [[{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }]], links: [[{ id: 'ab', fromId: 'a', toId: 'b' }]] });
      const ctl = new AbortController();
      const run = computeLinksLayout(base as never, { signal: ctl.signal, onProgress: (p) => { if (p.phase === 'links') ctl.abort(); } });
      await expect(run).rejects.toMatchObject({ name: 'AbortError' });
      expect(await linksLayoutState(base as never)).toBe('none');
    } finally {
      base.close();
    }
  });

  it('computed again: never an empty layout while it is written, the places of elements gone removed, cancelled midway out of date', async () => {
    const { deleteFromDataLake } = await import('./dataLakeEmpty');
    const base = await memoryBase();
    try {
      const n = 45_000;
      const els = Array.from({ length: n }, (_, i) => ({ id: `e${String(i).padStart(5, '0')}`, label: `E${i}` }));
      const links = Array.from({ length: n - 1 }, (_, i) => ({ id: `l${i}`, fromId: 'e00000', toId: els[i + 1]!.id }));
      await writeRows(base, { elements: [els], links: [links] });
      await computeLinksLayout(base as never);
      const all = { minX: -1e9, minY: -1e9, maxX: 1e9, maxY: 1e9 };
      const count = async () => (await base.gridCount(LINKS_LAYOUT_COLLECTION, LINKS_LAYOUT_INDEX, all, { cols: 1, rows: 1 })).total;
      expect(await count()).toBe(n);

      // An element linked to the second half of the others: they move inwards on the rings; at every batch written, every element
      // still has a place (the former or the new)
      await writeRows(base, { links: [els.slice(n / 2).map((e) => ({ id: `x${e.id}`, fromId: 'e00001', toId: e.id }))] });
      // Counted right after each write of places, one request after the other (as the Worker serves them)
      const seen: number[] = [];
      const watched = new Proxy(base, {
        get(target, key) {
          const v = Reflect.get(target, key) as unknown;
          if (key !== 'putMany' || typeof v !== 'function') return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(target) : v;
          return async (collection: string, docs: unknown[]) => {
            await (v as (c: string, d: unknown[]) => Promise<void>).call(target, collection, docs);
            if (collection === LINKS_LAYOUT_COLLECTION) seen.push(await count());
          };
        },
      });
      await computeLinksLayout(watched as never);
      expect(seen.length).toBeGreaterThan(1);
      expect(seen.every((c) => c === n)).toBe(true);
      expect(await linksLayoutState(base as never)).toBe('ready');

      // An element removed: its place goes at the next computation
      await deleteFromDataLake(base as never, ['e00009']);
      await computeLinksLayout(base as never);
      expect(await base.get(LINKS_LAYOUT_COLLECTION, 'e00009')).toBeNull();
      expect(await count()).toBe(n - 1);

      // Cancelled once writing: the places kept (part former, part new), the layout out of date
      await writeRows(base, { links: [[{ id: 'y', fromId: 'e00003', toId: 'e00004' }]] });
      const ctl = new AbortController();
      await expect(computeLinksLayout(base as never, { signal: ctl.signal, onProgress: (p) => { if (p.phase === 'write') ctl.abort(); } })).rejects.toMatchObject({ name: 'AbortError' });
      expect(await count()).toBe(n - 1);
      expect(await linksLayoutState(base as never)).toBe('stale');
    } finally {
      base.close();
    }
  }, 60_000);

  it('the links layout read as a plane: places drawn with their elements\' labels, a removed element not drawn', async () => {
    const { queryMass, pickMassOnCanvas, canvasExtent } = await import('./massView');
    const { zonePage } = await import('./dataLakeZone');
    const { deleteFromDataLake } = await import('./dataLakeEmpty');
    const base = await memoryBase();
    try {
      await writeRows(base, {
        elements: [[{ id: 'h', label: 'Centre', kind: 'k' }, { id: 'a', label: 'Alpha' }, { id: 'b', label: 'Bêta' }]],
        links: [[{ id: 'ha', fromId: 'h', toId: 'a' }, { id: 'hb', fromId: 'h', toId: 'b' }]],
      });
      await computeLinksLayout(base as never);
      const box = (await canvasExtent(base as never, 'links'))!;
      expect(box.maxY - box.minY).toBeGreaterThan(200);
      const all = { minX: -1000, minY: -1000, maxX: 1000, maxY: 1000 };
      const f = await queryMass(base as never, all, 1, [], undefined, 'links');
      expect(f.kind).toBe('detail');
      if (f.kind !== 'detail') return;
      expect([...f.labels].sort()).toEqual(['Alpha', 'Bêta', 'Centre']);
      expect(f.tags[f.ids.indexOf('h')]).toBe('k');
      expect(f.links?.a.length).toBe(2);
      expect(await pickMassOnCanvas(base as never, 0, 0, 10, null, 'links')).toEqual({ id: 'h', label: 'Centre' });
      // A rectangle of the links layout lists the elements themselves
      const ring: [number, number][] = [[-1000, -1000], [1000, -1000], [1000, 1000], [-1000, 1000]];
      const page = await zonePage(base as never, ring, null, 10, 'links');
      expect(page.docs.map((d) => d.label).sort()).toEqual(['Alpha', 'Bêta', 'Centre']);
      // Removed since the layout: not drawn, not picked, not listed, and the layout out of date
      await deleteFromDataLake(base as never, ['h']);
      const g = await queryMass(base as never, all, 1, [], undefined, 'links');
      expect(g.kind === 'detail' ? [...g.labels].sort() : null).toEqual(['Alpha', 'Bêta']);
      expect(await pickMassOnCanvas(base as never, 0, 0, 10, null, 'links')).toBeNull();
      expect((await zonePage(base as never, ring, null, 10, 'links')).docs).toHaveLength(2);
      expect(await linksLayoutState(base as never)).toBe('stale');
    } finally {
      base.close();
    }
  });
});
