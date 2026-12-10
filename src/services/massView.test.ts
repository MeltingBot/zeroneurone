// The imported mass seen through the canvas (massView): density when the area
// holds too many elements, each element below that, the links between them
// when fewer still; the area fetched covers the view. The engine runs
// in-process (NeuroneDB checkout next to this copy, test only).
import { describe, it, expect } from 'vitest';
import { DETAIL_LIMIT, fetchRect, frameServes, geoFrame, gridFor, linkPairs, LINK_NODE_LIMIT, massSize, queryMass, type Rect } from './massView';
import { canvasToGeo } from './massGeoLayout';
import { CANVAS_INDEX, GEO_FIELDS, GEO_INDEX, IMPORTED_EDGES, IMPORTED_ELEMENTS, IMPORTED_LINKS } from '../db/importedData';
import type { NeuroneDBHandle } from '../db/neuronedbStorage';

const SOURCES = new URL('../../packages/neuronedb/src', import.meta.url).href;
const SIDE = 100; // 100 × 100 elements, 10 000, one every 10 units
const STEP = 10;

async function massBase(): Promise<NeuroneDBHandle & { close(): void }> {
  const [{ Engine }, { MemoryDir }] = (await Promise.all([
    import(/* @vite-ignore */ `${SOURCES}/engine.ts`),
    import(/* @vite-ignore */ `${SOURCES}/storage/fs.ts`),
  ])) as [{ Engine: { open(dir: unknown): Promise<NeuroneDBHandle & { close(): void }> } }, { MemoryDir: new () => unknown }];
  const b = await Engine.open(new MemoryDir());
  await b.ensureCollection(IMPORTED_ELEMENTS);
  await b.ensurePointIndex(IMPORTED_ELEMENTS, CANVAS_INDEX, { x: 'position.x', y: 'position.y' });
  const el = await b.bulkLoad(IMPORTED_ELEMENTS);
  await el.add(Array.from({ length: SIDE * SIDE }, (_, i) => ({ id: `n${i}`, label: `+33 ${i}`, position: { x: (i % SIDE) * STEP, y: Math.floor(i / SIDE) * STEP } })));
  await el.commit();
  // Each element calls its right neighbour twice (one pair drawn once)
  const ln = await b.bulkLoad(IMPORTED_LINKS, { edges: IMPORTED_EDGES });
  const calls = [];
  for (let i = 0; i < SIDE * SIDE; i++) if (i % SIDE < SIDE - 1) for (const k of [0, 1]) calls.push({ id: `c${i}-${k}`, fromId: `n${i}`, toId: `n${i + 1}`, at: i });
  await ln.add(calls);
  await ln.commit();
  return b;
}

const rect = (minX: number, minY: number, maxX: number, maxY: number): Rect => ({ minX, minY, maxX, maxY });

describe('imported mass on the canvas', () => {
  it('shows the density of a crowded area, each element of a small one, and links among few', async () => {
    const b = await massBase();
    expect(await massSize(b)).toEqual({ elements: 10_000, links: 19_800, geo: 0 });

    // The whole mass: too many to draw one by one
    const all = await queryMass(b, rect(0, 0, 999, 999), 0.5);
    expect(all.kind).toBe('density');
    if (all.kind !== 'density') return;
    expect(all.total).toBe(10_000);
    expect(all.counts.reduce((n, c) => n + c, 0)).toBe(10_000);
    expect([all.cols, all.rows]).toEqual([84, 84]);

    // 60 × 60 elements (3 600 ≤ DETAIL_LIMIT): each one, and their links (drawn as long as the dots are)
    const mid = await queryMass(b, rect(0, 0, 599, 599), 1);
    expect(mid.kind).toBe('detail');
    if (mid.kind !== 'detail') return;
    expect(mid.ids).toHaveLength(3600);
    expect(mid.links?.a.length).toBe(60 * 59);

    // 20 × 20 elements: each one, and the links whose both ends are shown, once each
    const small = await queryMass(b, rect(0, 0, 195, 195), 2);
    expect(small.kind).toBe('detail');
    if (small.kind !== 'detail') return;
    expect(small.ids).toHaveLength(400);
    expect(small.links?.a.length).toBe(20 * 19);
    const at = (i: number) => [small.x[i], small.y[i]];
    for (let k = 0; k < small.links!.a.length; k++) {
      const [ax, ay] = at(small.links!.a[k]!);
      const [bx, by] = at(small.links!.b[k]!);
      expect(ay).toBe(by);
      expect(Math.abs(ax! - bx!)).toBe(STEP);
    }
    b.close();
  });

  it('gives each element\'s date with whether it is a calendar day (the marker, not the value)', async () => {
    const b = await massBase();
    await b.putMany(IMPORTED_ELEMENTS, [
      { id: 'n0', label: 'jour', position: { x: 0, y: 0 }, t: Date.UTC(2024, 0, 1), tDay: true },
      { id: 'n1', label: 'instant', position: { x: STEP, y: 0 }, t: Date.UTC(2024, 0, 1) },
    ] as never);
    const frame = await queryMass(b, rect(0, 0, 195, 195), 2);
    expect(frame.kind).toBe('detail');
    if (frame.kind !== 'detail') return;
    const i0 = frame.ids.indexOf('n0');
    const i1 = frame.ids.indexOf('n1');
    expect([frame.times[i0], frame.days![i0]]).toEqual([Date.UTC(2024, 0, 1), true]);
    expect([frame.times[i1], frame.days![i1]]).toEqual([Date.UTC(2024, 0, 1), false]);
    b.close();
  });

  it('an emptied mass is no mass (no DataLake to show)', async () => {
    const b = await massBase();
    const ids = Array.from({ length: SIDE * SIDE }, (_, i) => `n${i}`);
    const calls = [];
    for (let i = 0; i < SIDE * SIDE; i++) if (i % SIDE < SIDE - 1) for (const k of [0, 1]) calls.push(`c${i}-${k}`);
    await b.deleteMany(IMPORTED_LINKS, calls);
    expect(await massSize(b)).toMatchObject({ elements: 10_000, links: 0 });
    await b.deleteMany(IMPORTED_ELEMENTS, ids);
    expect(await massSize(b)).toBeNull();
  });

  it('thresholds stay in the order the canvas relies on', () => {
    expect(LINK_NODE_LIMIT).toBeLessThanOrEqual(DETAIL_LIMIT);
  });

  it('pairs: unordered, each once, both ends shown', () => {
    const got = linkPairs(['a', 'b', 'c'], [['a', 'b'], ['b', 'a'], ['a', 'z'], ['c', 'c'], ['c', 'a']]);
    expect([...got.a]).toEqual([0, 0]);
    expect([...got.b]).toEqual([1, 2]);
  });

  it('the area fetched covers the view with room to pan, and serves it until it leaves or the scale changes', () => {
    const view = rect(100, 200, 900, 600);
    const r = fetchRect(view);
    expect(r.minX).toBeLessThanOrEqual(-300);
    expect(r.maxX).toBeGreaterThanOrEqual(1300);
    expect(fetchRect(rect(101, 201, 901, 601))).toEqual(r); // a small move: the same area
    const frame = { kind: 'density', rect: r, cols: 1, rows: 1, counts: new Uint32Array(1), max: 0, total: 0 } as const;
    expect(frameServes(frame, rect(0, 300, 800, 700), 1, 1)).toBe(true);
    expect(frameServes(frame, rect(1000, 300, 1800, 700), 1, 1)).toBe(false);
    expect(frameServes(frame, view, 2.5, 1)).toBe(false);
    expect(gridFor(rect(0, 0, 1e9, 10), 1)).toEqual({ cols: 1024, rows: 2 });
  });
});

describe('the geographic layout framed', () => {
  it('on every element when they fit, else where they are densest (the mainland, not the sea between it and overseas)', async () => {
    const [{ Engine }, { MemoryDir }] = (await Promise.all([
      import(/* @vite-ignore */ `${SOURCES}/engine.ts`),
      import(/* @vite-ignore */ `${SOURCES}/storage/fs.ts`),
    ])) as [{ Engine: { open(dir: unknown): Promise<NeuroneDBHandle & { close(): void }> } }, { MemoryDir: new () => unknown }];
    const b = await Engine.open(new MemoryDir());
    try {
      await b.ensureCollection(IMPORTED_ELEMENTS);
      await b.ensurePointIndex(IMPORTED_ELEMENTS, GEO_INDEX, GEO_FIELDS);
      // 2 000 sites in mainland France, 50 on Réunion, 20 in New Caledonia
      const docs = [
        ...Array.from({ length: 2000 }, (_, i) => ({ id: `m${i}`, geo: { lat: 43 + (i % 40) / 5, lng: -4 + Math.floor(i / 40) / 4 } })),
        ...Array.from({ length: 50 }, (_, i) => ({ id: `r${i}`, geo: { lat: -21 + i / 100, lng: 55.5 } })),
        ...Array.from({ length: 20 }, (_, i) => ({ id: `n${i}`, geo: { lat: -22 + i / 100, lng: 166.5 } })),
      ];
      await b.putMany(IMPORTED_ELEMENTS, docs as never);
      // A view of 1 200 × 800 pixels at zoom 0.005 at least: 2.4 M × 1.6 M canvas units, 24 degrees of longitude
      const frame = (await geoFrame(b, 1200, 800, 0.005))!;
      const g = canvasToGeo(frame);
      expect(g.minX).toBeLessThan(-4);
      expect(g.maxX).toBeGreaterThan(8.25);
      expect(g.minY).toBeLessThan(43);
      expect(g.maxY).toBeGreaterThan(50.8);
      expect(g.maxX).toBeLessThan(55); // not stretched toward Réunion
      // Everything fits a wider view (zoom 0.0001): the whole extent
      const whole = canvasToGeo((await geoFrame(b, 1200, 800, 0.0001))!);
      expect(whole.maxX).toBeGreaterThan(166);
      expect(whole.minY).toBeLessThan(-21.9);
    } finally {
      b.close();
    }
  });
});
