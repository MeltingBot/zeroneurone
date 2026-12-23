// extent, gridCount (blocs comptés sans lecture) et inBox (documents relus depuis leur position) :
// mêmes résultats que le calcul direct sur l'état courant (plusieurs segments, delta, retouches,
// suppressions, collection d'arêtes).

import { describe, expect, it } from 'vitest';
import { createRng, randInt } from '../../generator/rng';
import { Engine, type Doc } from '../../src/engine';
import { DEFAULT_EDGE_FIELDS } from '../../src/shared';
import { MemoryDir } from '../../src/storage/fs';

type Rect = { minX: number; minY: number; maxX: number; maxY: number };
const pt = (d: Doc) => {
  const p = d.p as { x?: unknown; y?: unknown } | undefined;
  return typeof p?.x === 'number' && typeof p.y === 'number' ? { x: p.x, y: p.y } : null;
};

/** Comptage direct, avec la formule de case du moteur. */
function brute(model: Map<string, Doc>, r: Rect, cols: number, rows: number): { counts: number[]; total: number } {
  const counts = new Array<number>(cols * rows).fill(0);
  const sx = r.maxX > r.minX ? cols / (r.maxX - r.minX) : 0;
  const sy = r.maxY > r.minY ? rows / (r.maxY - r.minY) : 0;
  let total = 0;
  for (const d of model.values()) {
    const p = pt(d);
    if (p === null || p.x < r.minX || p.x > r.maxX || p.y < r.minY || p.y > r.maxY) continue;
    counts[Math.min(rows - 1, Math.floor((p.y - r.minY) * sy)) * cols + Math.min(cols - 1, Math.floor((p.x - r.minX) * sx))]!++;
    total++;
  }
  return { counts, total };
}

describe('extent', () => {
  it('null sans point, puis rectangle des segments et du delta ; majorant après une suppression', async () => {
    const db = await Engine.open(new MemoryDir(), { deltaMaxRows: 1000, maxSegments: 4 });
    await db.ensureCollection('c');
    await db.ensurePointIndex('c', 'pt', { x: 'p.x', y: 'p.y' });
    expect(await db.extent('c', 'pt')).toBeNull();
    await db.putMany('c', [{ id: 'sans' }]);
    expect(await db.extent('c', 'pt')).toBeNull();
    await db.putMany('c', [
      { id: 'a', p: { x: 5, y: -3 } },
      { id: 'b', p: { x: 40, y: 8 } },
    ]);
    expect(await db.extent('c', 'pt')).toEqual({ minX: 5, minY: -3, maxX: 40, maxY: 8 }); // delta seul
    await db.flush();
    await db.putMany('c', [{ id: 'z', p: { x: -100, y: 77 } }]);
    expect(await db.extent('c', 'pt')).toEqual({ minX: -100, minY: -3, maxX: 40, maxY: 77 }); // segment + delta
    await db.deleteMany('c', ['b']);
    expect(await db.extent('c', 'pt')).toEqual({ minX: -100, minY: -3, maxX: 40, maxY: 77 }); // version masquée comptée
    await db.flush();
    await db.compact('c');
    expect(await db.extent('c', 'pt')).toEqual({ minX: -100, minY: -3, maxX: 5, maxY: 77 }); // exact après compaction
    await expect(db.extent('c', 'autre')).rejects.toMatchObject({ code: 'INVALID' });
    await expect(db.extent('inconnue', 'pt')).rejects.toBeDefined();
    db.close();
  });

  it('égal aux bornes du calcul direct sur un grand jeu sans retouche', async () => {
    const rng = createRng('extent', 'big');
    const db = await Engine.open(new MemoryDir(), { deltaMaxRows: 400, maxSegments: 3 });
    await db.ensureCollection('c');
    await db.ensurePointIndex('c', 'pt', { x: 'p.x', y: 'p.y' });
    const docs = Array.from({ length: 1500 }, (_, i) => ({ id: `d${i}`, p: { x: randInt(rng, 2001) - 1000, y: randInt(rng, 501) - 250 } }));
    await db.putMany('c', docs);
    const xs = docs.map((d) => d.p.x);
    const ys = docs.map((d) => d.p.y);
    expect(await db.extent('c', 'pt')).toEqual({ minX: Math.min(...xs), minY: Math.min(...ys), maxX: Math.max(...xs), maxY: Math.max(...ys) });
    db.close();
  });
});

describe('gridCount : blocs comptés sans lecture', () => {
  for (const masked of [false, true]) {
    it(`égal au comptage direct (${masked ? 'avec' : 'sans'} versions masquées)`, async () => {
      const rng = createRng('grid-fast', String(masked));
      const db = await Engine.open(new MemoryDir(), { deltaMaxRows: 500, maxSegments: 12, cacheBytes: 1 << 20 });
      await db.ensureCollection('c');
      await db.ensurePointIndex('c', 'pt', { x: 'p.x', y: 'p.y' });
      const model = new Map<string, Doc>();
      // Grappes serrées (des blocs entiers dans une case) et points éparpillés ; coordonnées entières : bords des cases
      const make = (id: string): Doc => {
        const k = randInt(rng, 3);
        if (k === 0) return { id, p: { x: randInt(rng, 1001), y: randInt(rng, 1001) } };
        const cx = randInt(rng, 5) * 200;
        const cy = randInt(rng, 5) * 200;
        return { id, p: { x: cx + randInt(rng, 6), y: cy + randInt(rng, 6) } };
      };
      for (let round = 0; round < 4; round++) {
        const docs = Array.from({ length: 900 }, () => make(`d${masked ? randInt(rng, 2500) : model.size + round * 10_000 + randInt(rng, 1_000_000)}`));
        await db.putMany('c', docs);
        for (const d of docs) model.set(d.id, d);
        if (masked) {
          const gone = Array.from({ length: 30 }, () => `d${randInt(rng, 2500)}`);
          await db.deleteMany('c', gone);
          for (const id of gone) model.delete(id);
        }
      }
      expect(db.stats().collections.c!.segments).toBeGreaterThan(1);
      const rects: Rect[] = [
        { minX: 0, minY: 0, maxX: 1000, maxY: 1000 },
        { minX: -5, minY: -5, maxX: 1005, maxY: 1005 },
        { minX: 0, minY: 0, maxX: 205, maxY: 205 },
        { minX: 190, minY: 190, maxX: 610, maxY: 410 },
        { minX: 200, minY: 0, maxX: 200, maxY: 1000 }, // largeur nulle
        { minX: 3, minY: 3, maxX: 3, maxY: 3 }, // un point
        { minX: 2000, minY: 2000, maxX: 3000, maxY: 3000 }, // vide
      ];
      for (const r of rects) {
        for (const [cols, rows] of [[1, 1], [4096, 1], [1, 4096], [7, 5], [5, 5], [64, 64], [1000, 3]]) {
          const got = await db.gridCount('c', 'pt', r, { cols: cols!, rows: rows! });
          const want = brute(model, r, cols!, rows!);
          expect(got.total).toBe(want.total);
          expect([...got.counts]).toEqual(want.counts);
        }
      }
      db.close();
    });
  }
});

describe('inBox : documents relus depuis leur position', () => {
  for (const edges of [false, true]) {
    it(`égal au calcul direct et à getMany (${edges ? "collection d'arêtes" : 'documents'})`, async () => {
      const rng = createRng('inbox-fast', String(edges));
      const db = await Engine.open(new MemoryDir(), { deltaMaxRows: 120, maxSegments: 4, cacheBytes: 1 << 20 });
      await db.ensureCollection('c', edges ? { edges: DEFAULT_EDGE_FIELDS } : {});
      await db.ensurePointIndex('c', 'pt', { x: 'p.x', y: 'p.y' });
      const model = new Map<string, Doc>();
      const make = (id: string): Doc => {
        const d: Doc = randInt(rng, 15) === 0 ? { id, tag: 'sans point' } : { id, tag: `t${randInt(rng, 5)}`, p: { x: randInt(rng, 101), y: randInt(rng, 101) } };
        if (edges) Object.assign(d, { from: `n${randInt(rng, 6)}`, to: `n${randInt(rng, 6)}`, at: randInt(rng, 9) * 1000 });
        return d;
      };
      for (let round = 0; round < 8; round++) {
        // Beaucoup de retouches (le point change) et de suppressions : versions masquées dans les segments
        const docs = Array.from({ length: 150 }, () => make(`d${randInt(rng, 400)}`));
        await db.putMany('c', docs);
        for (const d of docs) model.set(d.id, d);
        const gone = Array.from({ length: 15 }, () => `d${randInt(rng, 400)}`);
        await db.deleteMany('c', gone);
        for (const id of gone) model.delete(id);
        for (const r of [
          { minX: 0, minY: 0, maxX: 100, maxY: 100 },
          { minX: 20, minY: 30, maxX: 60, maxY: 70 },
          { minX: 50, minY: 50, maxX: 50, maxY: 50 },
          { minX: 500, minY: 500, maxX: 600, maxY: 600 },
        ] as Rect[]) {
          const want = [...model.values()].filter((d) => {
            const p = pt(d);
            return p !== null && p.x >= r.minX && p.x <= r.maxX && p.y >= r.minY && p.y <= r.maxY;
          });
          const all = await db.inBox('c', 'pt', r, { limit: 100_000 });
          expect(all.truncated).toBe(false);
          expect(all.docs.map((d) => d.id).sort()).toEqual(want.map((d) => d.id).sort());
          for (const d of all.docs) expect(d).toEqual(model.get(d.id));
          // Même résultat, dans le même ordre, que l'ancien chemin : ids puis getMany
          expect(all.docs).toEqual((await db.getMany('c', all.docs.map((d) => d.id))).filter((d) => d !== null));
          const limit = 7;
          const page = await db.inBox('c', 'pt', r, { limit });
          expect(page.truncated).toBe(want.length > limit);
          expect(page.docs.length).toBe(Math.min(limit, want.length));
          for (const d of page.docs) expect(d).toEqual(model.get(d.id));
          expect(new Set(page.docs.map((d) => d.id)).size).toBe(page.docs.length);
        }
      }
      expect(db.stats().collections.c!.segments).toBeGreaterThan(1);
      expect(db.stats().collections.c!.masks).toBeGreaterThan(0);
      db.close();
    });
  }
});
