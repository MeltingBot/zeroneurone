// Petit ensemble d'ids (ID_SET_SPARSE) : inBox et gridCount lisent ses points gardés, pris une fois par
// segment en relisant ses documents ou en parcourant l'index (le moins coûteux) ; mêmes résultats que le
// parcours de l'index à chaque appel (idSetSparse = 0), que la relecture forcée (idSetByCost = false) et
// que le calcul direct sur l'état courant (plusieurs segments, delta, retouches, suppressions, index
// filtré par `where`).

import { describe, expect, it } from 'vitest';
import { createRng, randInt } from '../../generator/rng';

/** Entier de lo à hi compris. */
const between = (rng: () => number, lo: number, hi: number) => lo + randInt(rng, hi - lo + 1);
import { Engine, type Doc } from '../../src/engine';
import { MemoryDir } from '../../src/storage/fs';

type Rect = { minX: number; minY: number; maxX: number; maxY: number };

const pointIn = (d: Doc, kind: string | null) => {
  if (kind !== null && d.kind !== kind) return null;
  const p = d.p as { x?: unknown; y?: unknown } | undefined;
  return typeof p?.x === 'number' && typeof p.y === 'number' ? { x: p.x, y: p.y } : null;
};

function brute(model: Map<string, Doc>, ids: Set<string>, kind: string | null, r: Rect, cols: number, rows: number) {
  const counts = new Array<number>(cols * rows).fill(0);
  const inside: string[] = [];
  const sx = r.maxX > r.minX ? cols / (r.maxX - r.minX) : 0;
  const sy = r.maxY > r.minY ? rows / (r.maxY - r.minY) : 0;
  for (const d of model.values()) {
    if (!ids.has(d.id)) continue;
    const p = pointIn(d, kind);
    if (p === null || p.x < r.minX || p.x > r.maxX || p.y < r.minY || p.y > r.maxY) continue;
    counts[Math.min(rows - 1, Math.floor((p.y - r.minY) * sy)) * cols + Math.min(cols - 1, Math.floor((p.x - r.minX) * sx))]!++;
    inside.push(d.id);
  }
  return { counts, total: inside.length, ids: inside.sort() };
}

describe('petit ensemble d\'ids', () => {
  it('inBox et gridCount égaux au parcours de l\'index et au calcul direct', async () => {
    const rng = createRng('id-set-sparse', 'mix');
    const db = await Engine.open(new MemoryDir(), { deltaMaxRows: 300, maxSegments: 50 });
    await db.ensureCollection('c');
    await db.ensurePointIndex('c', 'pt', { x: 'p.x', y: 'p.y' });
    await db.ensurePointIndex('c', 'pt-a', { x: 'p.x', y: 'p.y', where: { path: 'kind', equals: 'A' } });
    const model = new Map<string, Doc>();
    const kinds = ['A', 'B', ['A'], 1, undefined];
    const make = (i: number): Doc => {
      const kind = kinds[between(rng, 0, kinds.length - 1)];
      const d: Doc = { id: `d${String(i).padStart(5, '0')}`, ...(kind === undefined ? {} : { kind }) };
      // Un sur huit sans coordonnées, valeurs en bord de case comprises
      if (between(rng, 0, 7) > 0) d.p = { x: between(rng, -50, 50) * 2, y: between(rng, -50, 50) * 2 };
      return d;
    };
    for (let round = 0; round < 6; round++) {
      const batch = Array.from({ length: 700 }, (_, i) => make(round * 700 + i));
      await db.putMany('c', batch);
      batch.forEach((d) => model.set(d.id, d));
      await db.flush();
      // Retouches (versions masquées) et suppressions
      const moved = [...model.values()].filter(() => between(rng, 0, 9) === 0).map((d) => ({ ...d, p: { x: between(rng, -50, 50), y: between(rng, -50, 50) } }));
      await db.putMany('c', moved);
      moved.forEach((d) => model.set(d.id, d));
      const gone = [...model.keys()].filter(() => between(rng, 0, 19) === 0);
      await db.deleteMany('c', gone);
      gone.forEach((id) => model.delete(id));
      if (round < 5) await db.flush(); // le dernier tour reste dans le delta
    }
    expect(db.stats().collections.c!.segments).toBeGreaterThan(3);
    const all = [...model.keys()];
    const picked = new Set([...all.filter(() => between(rng, 0, 4) === 0), 'absent', 'd00003']);
    const set = db.idSet([...picked]);
    const rects: Rect[] = [
      { minX: -100, minY: -100, maxX: 100, maxY: 100 },
      { minX: -10, minY: 0, maxX: 30, maxY: 44 },
      { minX: 7, minY: 7, maxX: 7, maxY: 7 },
    ];
    const grid = { cols: 7, rows: 5 };
    for (const [name, kind] of [['pt', null], ['pt-a', 'A']] as const) {
      for (const r of rects) {
        const want = brute(model, picked, kind, r, grid.cols, grid.rows);
        db.idSetSparse = 0;
        const denseGrid = await db.gridCount('c', name, r, grid, { idSet: set });
        const denseBox = await db.inBox('c', name, r, { limit: 100_000, idSet: set });
        db.idSetSparse = 50_000;
        const byCostGrid = await db.gridCount('c', name, r, grid, { idSet: set });
        const byCostBox = await db.inBox('c', name, r, { limit: 100_000, idSet: set });
        db.idSetByCost = false;
        const sparseGrid = await db.gridCount('c', name, r, grid, { idSet: set });
        const sparseBox = await db.inBox('c', name, r, { limit: 100_000, idSet: set });
        db.idSetByCost = true;
        expect([...byCostGrid.counts]).toEqual(want.counts);
        expect(byCostBox.docs.map((d) => d.id).sort()).toEqual(want.ids);
        expect(sparseGrid.total).toBe(want.total);
        expect([...sparseGrid.counts]).toEqual(want.counts);
        expect([...sparseGrid.counts]).toEqual([...denseGrid.counts]);
        expect(sparseBox.docs.map((d) => d.id).sort()).toEqual(want.ids);
        expect(sparseBox.docs.map((d) => d.id).sort()).toEqual(denseBox.docs.map((d) => d.id).sort());
        expect(sparseBox.truncated).toBe(false);
        // Les documents rendus sont les versions courantes
        for (const d of sparseBox.docs) expect(d).toEqual(model.get(d.id));
      }
    }
    // Tronqué : au plus `limit`, tous dans le rectangle et dans l'ensemble
    const cut = await db.inBox('c', 'pt', rects[0]!, { limit: 10, idSet: set });
    expect(cut.truncated).toBe(true);
    expect(cut.docs).toHaveLength(10);
    for (const d of cut.docs) expect(picked.has(d.id)).toBe(true);
    db.close();
  });

  it('inBox reprend les documents relus pour les points (sans relire leurs blocs), copiés', async () => {
    const db = await Engine.open(new MemoryDir(), { deltaMaxRows: 100_000, maxSegments: 50, cacheBytes: 1 << 16 });
    await db.ensureCollection('c');
    await db.ensurePointIndex('c', 'pt', { x: 'p.x', y: 'p.y' });
    // Des documents assez gros pour que le petit cache ne garde pas leurs blocs
    const pad = 'x'.repeat(400);
    for (let s = 0; s < 3; s++) {
      await db.putMany('c', Array.from({ length: 2000 }, (_, i) => ({ id: `s${s}-${String(i).padStart(5, '0')}`, p: { x: i % 100, y: s }, pad: `${pad}${i}` })));
      await db.flush();
    }
    const ids = Array.from({ length: 300 }, (_, k) => `s${k % 3}-${String((k * 37) % 2000).padStart(5, '0')}`);
    const r = { minX: -1, minY: -1, maxX: 200, maxY: 200 };
    const run = async () => {
      const set = db.idSet(ids);
      await db.gridCount('c', 'pt', r, { cols: 4, rows: 4 }, { idSet: set });
      db.stats(); // compteurs remis à zéro
      const box = await db.inBox('c', 'pt', r, { limit: 4000, idSet: set });
      const read = db.stats().cache.blocksRead;
      db.dropIdSet(set);
      return { box, read };
    };
    db.idSetByCost = false; // relecture des documents, même si le parcours coûterait moins
    const kept = await run();
    expect(kept.box.docs).toHaveLength(new Set(ids).size);
    expect(kept.read).toBe(0);
    db.idSetDocs = 0;
    const reread = await run();
    expect(reread.read).toBeGreaterThan(0);
    expect(reread.box.docs.map((d) => d.id).sort()).toEqual(kept.box.docs.map((d) => d.id).sort());
    db.idSetDocs = 4096;
    // Un document rendu, modifié par l'appelant, ne change pas ceux de l'appel suivant
    const set = db.idSet(ids);
    await db.gridCount('c', 'pt', r, { cols: 1, rows: 1 }, { idSet: set });
    const first = await db.inBox('c', 'pt', r, { limit: 4000, idSet: set });
    (first.docs[0] as unknown as { pad: string }).pad = 'changé';
    const second = await db.inBox('c', 'pt', r, { limit: 4000, idSet: set });
    expect(second.docs.find((d) => d.id === first.docs[0]!.id)!.pad).not.toBe('changé');
    db.close();
  });

  it('parcourt l\'index quand relire les documents de l\'ensemble coûterait plus de blocs, et garde ses points', async () => {
    const db = await Engine.open(new MemoryDir(), { deltaMaxRows: 100_000, maxSegments: 50, cacheBytes: 1 << 16 });
    await db.ensureCollection('c');
    await db.ensurePointIndex('c', 'pt', { x: 'p.x', y: 'p.y' });
    const pad = 'x'.repeat(400);
    await db.putMany('c', Array.from({ length: 6000 }, (_, i) => ({ id: `d${String(i).padStart(5, '0')}`, p: { x: i % 100, y: Math.floor(i / 100) }, pad: `${pad}${i}` })));
    await db.flush();
    // Un document sur trois : bien plus de documents que de blocs de points (6 000 × 20 octets)
    const ids = Array.from({ length: 2000 }, (_, k) => `d${String(3 * k).padStart(5, '0')}`);
    const r = { minX: -1, minY: -1, maxX: 200, maxY: 200 };
    const count = async () => {
      const set = db.idSet(ids);
      db.stats();
      const { total } = await db.gridCount('c', 'pt', r, { cols: 4, rows: 4 }, { idSet: set });
      const read = db.stats().cache.blocksRead;
      // Une autre image : les points gardés, sans lecture
      const part = await db.gridCount('c', 'pt', { minX: 10, minY: 10, maxX: 40, maxY: 30 }, { cols: 3, rows: 2 }, { idSet: set });
      const box = await db.inBox('c', 'pt', { minX: 10, minY: 10, maxX: 40, maxY: 30 }, { limit: 10_000, idSet: set });
      expect(db.stats().cache.blocksRead).toBeLessThanOrEqual(box.docs.length);
      db.dropIdSet(set);
      return { total, read, part: part.total, box: box.docs.map((d) => d.id).sort() };
    };
    const byCost = await count();
    db.idSetByCost = false;
    const reread = await count();
    expect(byCost.total).toBe(2000);
    expect(reread.total).toBe(2000);
    expect(byCost.read).toBeLessThan(reread.read / 4);
    expect(byCost.part).toBe(reread.part);
    expect(byCost.box).toEqual(reread.box);
    expect(byCost.part).toBe(byCost.box.length);
    db.close();
  });

  it('suit les écritures faites après la première lecture de l\'ensemble', async () => {
    const db = await Engine.open(new MemoryDir(), { deltaMaxRows: 50, maxSegments: 50 });
    await db.ensureCollection('c');
    await db.ensurePointIndex('c', 'pt', { x: 'p.x', y: 'p.y' });
    await db.putMany('c', Array.from({ length: 200 }, (_, i) => ({ id: `e${i}`, p: { x: i, y: i } })));
    await db.flush();
    const set = db.idSet(['e1', 'e2', 'e150']);
    const r = { minX: 0, minY: 0, maxX: 10, maxY: 10 };
    expect((await db.gridCount('c', 'pt', r, { cols: 1, rows: 1 }, { idSet: set })).total).toBe(2);
    // e2 sort du rectangle, e150 y entre, e1 est supprimé
    await db.putMany('c', [{ id: 'e2', p: { x: 99, y: 99 } }, { id: 'e150', p: { x: 5, y: 5 } }]);
    await db.deleteMany('c', ['e1']);
    await db.flush();
    expect((await db.gridCount('c', 'pt', r, { cols: 1, rows: 1 }, { idSet: set })).total).toBe(1);
    expect((await db.inBox('c', 'pt', r, { idSet: set })).docs.map((d) => d.id)).toEqual(['e150']);
    db.close();
  });
});
