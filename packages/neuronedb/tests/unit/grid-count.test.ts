// gridCount : la densité d'une zone, comptée par case sans relire les documents, égale au comptage brut
// sur l'état courant (plusieurs segments, delta, versions retouchées et supprimées, petit cache).

import { describe, expect, it } from 'vitest';
import { createRng, randInt } from '../../generator/rng';
import { Engine, type Doc } from '../../src/engine';
import { MemoryDir } from '../../src/storage/fs';

const KEY = Uint8Array.from({ length: 32 }, (_, i) => (i * 13 + 5) & 0xff);
type Rect = { minX: number; minY: number; maxX: number; maxY: number };

function brute(model: Map<string, Doc>, r: Rect, cols: number, rows: number): { counts: number[]; total: number } {
  const counts = new Array<number>(cols * rows).fill(0);
  let total = 0;
  for (const d of model.values()) {
    const p = d.p as { x?: unknown; y?: unknown } | undefined;
    const x = p?.x;
    const y = p?.y;
    if (typeof x !== 'number' || typeof y !== 'number') continue;
    if (x < r.minX || x > r.maxX || y < r.minY || y > r.maxY) continue;
    const i = r.maxX > r.minX ? Math.min(cols - 1, Math.floor(((x - r.minX) * cols) / (r.maxX - r.minX))) : 0;
    const j = r.maxY > r.minY ? Math.min(rows - 1, Math.floor(((y - r.minY) * rows) / (r.maxY - r.minY))) : 0;
    counts[j * cols + i]!++;
    total++;
  }
  return { counts, total };
}

describe('gridCount', () => {
  for (const key of [null, KEY]) {
    it(`${key === null ? 'en clair' : 'chiffré'} : égal au comptage brut, segments, delta et versions masquées compris`, async () => {
      const rng = createRng('grid-count', String(key === null));
      const db = await Engine.open(new MemoryDir(), { key, deltaMaxRows: 300, maxSegments: 3, cacheBytes: 1 << 20 });
      await db.ensureCollection('c');
      await db.ensurePointIndex('c', 'pt', { x: 'p.x', y: 'p.y' });
      const model = new Map<string, Doc>();
      // Coordonnées entières sur une petite grille : beaucoup de points sur les bords des cases
      const make = (id: string): Doc => (randInt(rng, 20) === 0 ? { id, other: 1 } : { id, p: { x: randInt(rng, 101), y: randInt(rng, 61) } });
      for (let round = 0; round < 12; round++) {
        const docs = Array.from({ length: 250 }, () => make(`d${randInt(rng, 2000)}`));
        await db.putMany('c', docs);
        for (const d of docs) model.set(d.id, d);
        const gone = Array.from({ length: 20 }, () => `d${randInt(rng, 2000)}`);
        await db.deleteMany('c', gone);
        for (const id of gone) model.delete(id);
        for (const [r, cols, rows] of [
          [{ minX: 0, minY: 0, maxX: 100, maxY: 60 }, 10, 6],
          [{ minX: 13, minY: 7, maxX: 57, maxY: 41 }, 7, 3],
          [{ minX: 20, minY: 0, maxX: 20, maxY: 60 }, 4, 5], // largeur nulle : une colonne
          [{ minX: -50, minY: -50, maxX: 500, maxY: 500 }, 1, 1],
          [{ minX: 200, minY: 200, maxX: 300, maxY: 300 }, 3, 3], // vide
        ] as [Rect, number, number][]) {
          const got = await db.gridCount('c', 'pt', r, { cols, rows });
          const want = brute(model, r, cols, rows);
          expect(got.total).toBe(want.total);
          expect([...got.counts]).toEqual(want.counts);
        }
      }
      expect(db.stats().collections.c!.segments).toBeGreaterThan(1);
      db.close();
    });
  }

  it('refuse un rectangle ou une grille invalides', async () => {
    const db = await Engine.open(new MemoryDir());
    await db.ensureCollection('c');
    await db.ensurePointIndex('c', 'pt', { x: 'x', y: 'y' });
    const r = { minX: 0, minY: 0, maxX: 1, maxY: 1 };
    await expect(db.gridCount('c', 'pt', { ...r, minX: 2 }, { cols: 1, rows: 1 })).rejects.toMatchObject({ code: 'INVALID' });
    await expect(db.gridCount('c', 'pt', { ...r, maxY: Infinity }, { cols: 1, rows: 1 })).rejects.toMatchObject({ code: 'INVALID' });
    await expect(db.gridCount('c', 'pt', r, { cols: 0, rows: 1 })).rejects.toMatchObject({ code: 'INVALID' });
    await expect(db.gridCount('c', 'pt', r, { cols: 2048, rows: 1024 })).rejects.toMatchObject({ code: 'INVALID' });
    await expect(db.gridCount('c', 'pt', r, { cols: 1.5, rows: 1 })).rejects.toMatchObject({ code: 'INVALID' });
    await expect(db.gridCount('c', 'autre', r, { cols: 1, rows: 1 })).rejects.toMatchObject({ code: 'INVALID' });
    db.close();
  });
});
