// The elements of the imported mass inside a zone of the map (dataLakeZone.ts):
// counted and read page by page from the geographic index, checked against a
// test of every point. The engine runs in-process on a memory directory, from
// the NeuroneDB checkout next to this copy (test only).
import { describe, expect, it } from 'vitest';
import { CANVAS_INDEX, GEO_FIELDS, GEO_INDEX, IMPORTED_ELEMENTS, IMPORTED_TEXT } from '../db/importedData';
import type { NeuroneDBHandle } from '../db/neuronedbStorage';
import { pointInPolygon } from '../utils/geo';
import { boxZone, LEAF_POINTS, tileAgainst, zoneBounds, zoneCount, zonePage, zoneSearchPage, type Ring, type ZoneCursor, type ZoneSpace } from './dataLakeZone';
import { project } from './massGeoLayout';

const SOURCES = new URL('../../packages/neuronedb/src', import.meta.url).href;

type Doc = { id: string; label: string; position: { x: number; y: number }; geo?: { lat: number; lng: number } };

async function base(docs: Doc[]): Promise<NeuroneDBHandle & { close(): void }> {
  const [{ Engine }, { MemoryDir }] = (await Promise.all([
    import(/* @vite-ignore */ `${SOURCES}/engine.ts`),
    import(/* @vite-ignore */ `${SOURCES}/storage/fs.ts`),
  ])) as [{ Engine: { open(dir: unknown): Promise<NeuroneDBHandle & { close(): void }> } }, { MemoryDir: new () => unknown }];
  const b = await Engine.open(new MemoryDir());
  await b.ensureCollection(IMPORTED_ELEMENTS);
  await b.ensurePointIndex(IMPORTED_ELEMENTS, GEO_INDEX, GEO_FIELDS);
  await b.ensurePointIndex(IMPORTED_ELEMENTS, CANVAS_INDEX, { x: 'position.x', y: 'position.y' });
  await b.ensureTextIndex(IMPORTED_ELEMENTS, IMPORTED_TEXT, ['label']);
  if (docs.length > 0) await b.putMany(IMPORTED_ELEMENTS, docs);
  return b;
}

/**
 * Sites on a 0.01° lattice over [2, 3] × [45, 46] (exact hundredths: some fall
 * on the cuts of the tiles), every tenth without coordinates, and 600 sites at
 * the very same place (a tile that cannot be cut).
 */
function lattice(): Doc[] {
  const docs: Doc[] = [];
  let k = 0;
  for (let i = 0; i <= 100; i++) {
    for (let j = 0; j <= 100; j++) {
      const id = `s${String(k).padStart(6, '0')}`;
      docs.push({ id, label: `Site ${k} ${k % 3 === 0 ? 'nord' : 'sud'}`, position: { x: i, y: j }, ...(k % 10 === 9 ? {} : { geo: { lng: 2 + i / 100, lat: 45 + j / 100 } }) });
      k++;
    }
  }
  for (let n = 0; n < 600; n++) docs.push({ id: `p${String(n).padStart(4, '0')}`, label: `Pylone ${n} nord`, position: { x: 0, y: 0 }, geo: { lng: 2.333, lat: 45.111 } });
  return docs;
}

/** The ids inside the ring, by a test of every point. */
const inside = (docs: Doc[], ring: Ring) => new Set(docs.filter((d) => d.geo && pointInPolygon(ring as [number, number][], [d.geo.lng, d.geo.lat])).map((d) => d.id));

/** Every page of a zone, `limit` at a time. */
async function allPages(b: NeuroneDBHandle, ring: Ring, limit: number, space: ZoneSpace = 'geo'): Promise<{ ids: string[]; pages: number }> {
  const ids: string[] = [];
  let cursor: ZoneCursor | null = null;
  let pages = 0;
  do {
    const page: { docs: { id: string }[]; next: ZoneCursor | null } = await zonePage(b, ring, cursor, limit, space);
    expect(page.docs.length).toBeLessThanOrEqual(limit);
    ids.push(...page.docs.map((d) => d.id));
    // A cursor stays small: a few tiles per level of the cut
    if (page.next) expect(page.next.tiles.length).toBeLessThan(80);
    cursor = page.next;
    pages++;
  } while (cursor !== null);
  return { ids, pages };
}

// An L, concave: its box holds a whole quarter of elements outside it
const L: Ring = [[2.105, 45.105], [2.705, 45.105], [2.705, 45.405], [2.405, 45.405], [2.405, 45.905], [2.105, 45.905]];

describe('the elements of the mass inside a zone', () => {
  it('tells a tile inside, outside, or crossed by the edge of a concave polygon', () => {
    expect(zoneBounds(L)).toEqual({ minX: 2.105, minY: 45.105, maxX: 2.705, maxY: 45.905 });
    expect(zoneBounds([[0, 0], [1, 1]])).toBeNull();
    expect(tileAgainst(L, { minX: 2.2, minY: 45.2, maxX: 2.3, maxY: 45.3 })).toBe('in');
    // In the box, in the hollow of the L
    expect(tileAgainst(L, { minX: 2.5, minY: 45.6, maxX: 2.6, maxY: 45.7 })).toBe('out');
    expect(tileAgainst(L, { minX: 2.35, minY: 45.35, maxX: 2.45, maxY: 45.45 })).toBe('edge');
    // A polygon wholly inside the tile: its edges are in it
    expect(tileAgainst(L, { minX: 0, minY: 40, maxX: 10, maxY: 50 })).toBe('edge');
  });

  it('counts and reads, page by page, the elements inside a concave polygon: each once, none outside', async () => {
    const docs = lattice();
    const b = await base(docs);
    try {
      const want = inside(docs, L);
      expect(want.size).toBeGreaterThan(LEAF_POINTS * 10);
      expect(want.has('p0000')).toBe(true);
      expect(await zoneCount(b, L)).toBe(want.size);
      const { ids, pages } = await allPages(b, L, 97);
      expect(pages).toBeGreaterThan(20);
      expect(ids.length).toBe(new Set(ids).size);
      expect(new Set(ids)).toEqual(want);
    } finally {
      b.close();
    }
  });

  it('puts a point on the cut of two tiles in one of them only', async () => {
    const docs = lattice();
    const b = await base(docs);
    try {
      // A square whose box is cut on exact hundredths, where sites stand
      const square: Ring = [[2, 45], [3, 45], [3, 46], [2, 46]];
      const want = inside(docs, square);
      expect(await zoneCount(b, square)).toBe(want.size);
      const { ids } = await allPages(b, square, 1500);
      expect(ids.length).toBe(want.size);
      expect(new Set(ids)).toEqual(want);
    } finally {
      b.close();
    }
  });

  it('finds nothing in an empty zone, nor in a zone of an empty mass', async () => {
    const docs = lattice();
    const b = await base(docs);
    const none = await base([]);
    try {
      const sea: Ring = [[-30, 40], [-20, 40], [-25, 45]];
      expect(await zoneCount(b, sea)).toBe(0);
      expect(await zonePage(b, sea, null, 50)).toEqual({ docs: [], next: null });
      expect(await zoneCount(none, L)).toBe(0);
      expect(await zonePage(none, L, null, 50)).toEqual({ docs: [], next: null });
      expect(await zoneCount(b, [[2.1, 45.1], [2.2, 45.2]])).toBe(0);
    } finally {
      b.close();
      none.close();
    }
  });

  it('keeps to the zone the elements a search finds', async () => {
    const docs = lattice();
    const b = await base(docs);
    try {
      const want = new Set([...inside(docs, L)].filter((id) => docs.find((d) => d.id === id)!.label.endsWith('nord')));
      const ids: string[] = [];
      let after: string | null = null;
      do {
        const page: { docs: { id: string }[]; next: string | null } = await zoneSearchPage(b, L, 'nord', after, 300);
        ids.push(...page.docs.map((d) => d.id));
        after = page.next;
      } while (after !== null);
      expect(ids.length).toBe(want.size);
      expect(new Set(ids)).toEqual(want);
      expect((await zoneSearchPage(b, L, '   ', null, 10)).docs).toEqual([]);
    } finally {
      b.close();
    }
  });
});

/**
 * The same lattice on the DataLake's grid, far from the degrees of the map
 * (x from -5 000 to 20 000, y from 0 to 25 000: a box kept within ±180 / ±90
 * would lose most of it), and 600 elements at one position.
 */
function grid(): Doc[] {
  return lattice().map((d) => (d.id.startsWith('p') ? { ...d, position: { x: 7500, y: 7500 } } : { ...d, position: { x: d.position.x * 250 - 5000, y: d.position.y * 250 } }));
}

/** The ids inside the ring on the grid, by a test of every position. */
const onGrid = (docs: Doc[], ring: Ring) => new Set(docs.filter((d) => pointInPolygon(ring as [number, number][], [d.position.x, d.position.y])).map((d) => d.id));

describe('the elements of the mass inside a rectangle drawn on the canvas', () => {
  it('reads a rectangle of the grid from the canvas index, elements without coordinates included', async () => {
    const docs = grid();
    const b = await base(docs);
    try {
      const { ring, space } = boxZone({ minX: -1100, minY: 1000, maxX: 12_345, maxY: 20_000 }, 'grid');
      expect(space).toBe('canvas');
      expect(zoneBounds(ring, 'canvas')).toEqual({ minX: -1100, minY: 1000, maxX: 12_345, maxY: 20_000 });
      const want = onGrid(docs, ring);
      expect(want.size).toBeGreaterThan(LEAF_POINTS * 10);
      expect(want.has('p0000')).toBe(true);
      // Every tenth has no coordinates: on the grid, still in the rectangle
      expect([...want].some((id) => !docs.find((d) => d.id === id)!.geo)).toBe(true);
      expect(await zoneCount(b, ring, 'canvas')).toBe(want.size);
      const { ids, pages } = await allPages(b, ring, 211, 'canvas');
      expect(pages).toBeGreaterThan(20);
      expect(ids.length).toBe(new Set(ids).size);
      expect(new Set(ids)).toEqual(want);
      // Edges on the lattice's positions (multiples of 250): each point on them in or out as a map zone's
      const edges = boxZone({ minX: 0, minY: 0, maxX: 2500, maxY: 2500 }, 'grid');
      expect(await zoneCount(b, edges.ring, 'canvas')).toBe(onGrid(docs, edges.ring).size);
      expect(new Set((await allPages(b, edges.ring, 50, 'canvas')).ids)).toEqual(onGrid(docs, edges.ring));
      expect(await zoneCount(b, boxZone({ minX: 30_000, minY: 0, maxX: 40_000, maxY: 10 }, 'grid').ring, 'canvas')).toBe(0);
    } finally {
      b.close();
    }
  });

  it('reads a rectangle of the geographic layout from the coordinates it covers', async () => {
    const docs = lattice();
    const b = await base(docs);
    try {
      // The canvas rectangle drawn over [2.105, 2.705] × [45.105, 45.405] once projected
      const nw = project(2.105, 45.405);
      const se = project(2.705, 45.105);
      const { ring, space } = boxZone({ minX: nw.x, minY: nw.y, maxX: se.x, maxY: se.y }, 'geo');
      expect(space).toBe('geo');
      const box = zoneBounds(ring)!;
      expect(box.minX).toBeCloseTo(2.105, 9);
      expect(box.maxX).toBeCloseTo(2.705, 9);
      expect(box.minY).toBeCloseTo(45.105, 9);
      expect(box.maxY).toBeCloseTo(45.405, 9);
      const want = inside(docs, [[2.105, 45.105], [2.705, 45.105], [2.705, 45.405], [2.105, 45.405]]);
      expect(await zoneCount(b, ring)).toBe(want.size);
      expect(new Set((await allPages(b, ring, 500)).ids)).toEqual(want);
    } finally {
      b.close();
    }
  });
});
