// Ensemble d'ids fait d'une réponse de requête (idSetOfQuery) : toute la réponse, sans limite de page ; un
// texte (index de trigrammes) vérifié depuis les positions de ses candidats donne aussi ses positions par
// segment, reprises par inBox et gridCount sans chercher les ids. Mêmes résultats que la requête paginée et
// qu'un ensemble fait des mêmes ids (idSet), sur plusieurs segments, delta, retouches et suppressions.

import { describe, expect, it, vi } from 'vitest';
import { createRng, randInt } from '../../generator/rng';
import { Engine, type Doc } from '../../src/engine';
import { MemoryDir } from '../../src/storage/fs';
import { Segment } from '../../src/storage/segment';

const between = (rng: () => number, lo: number, hi: number) => lo + randInt(rng, hi - lo + 1);
const WORDS = ['rue de la mairie', 'place de l eglise', 'mairie annexe', 'chemin', 'mai rie', 'rie mai', 'impasse marie', 'airie'];

async function allIds(db: Engine, expr: Parameters<Engine['query']>[1], limit: number): Promise<string[]> {
  const out: string[] = [];
  for (let after: string | null = null; ; ) {
    const page = await db.query('c', expr, { limit, after, indexOnly: true });
    out.push(...page.ids);
    if ((after = page.next) === null) return out;
  }
}

describe('ensemble fait d\'une requête', () => {
  it('toute la réponse d\'un CONTAINS, égale à la requête paginée et à un ensemble des mêmes ids', async () => {
    const rng = createRng('id-set-query', 'mix');
    const db = await Engine.open(new MemoryDir(), { deltaMaxRows: 400, maxSegments: 50 });
    await db.ensureCollection('c');
    await db.ensureNgramIndex('c', 'label', { fold: true });
    await db.ensurePointIndex('c', 'pt', { x: 'p.x', y: 'p.y' });
    const model = new Map<string, Doc>();
    const make = (i: number): Doc => ({ id: `d${String(i).padStart(5, '0')}`, label: WORDS[between(rng, 0, WORDS.length - 1)]!, p: { x: between(rng, -50, 50), y: between(rng, -50, 50) } });
    for (let round = 0; round < 5; round++) {
      const batch = Array.from({ length: 600 }, (_, i) => make(round * 600 + i));
      await db.putMany('c', batch);
      batch.forEach((d) => model.set(d.id, d));
      await db.flush();
      // Retouches (libellé et point) et suppressions ; le dernier tour reste dans le delta
      const moved = [...model.values()].filter(() => between(rng, 0, 9) === 0).map((d) => ({ ...d, label: WORDS[between(rng, 0, WORDS.length - 1)]!, p: { x: between(rng, -50, 50), y: between(rng, -50, 50) } }));
      await db.putMany('c', moved);
      moved.forEach((d) => model.set(d.id, d));
      const gone = [...model.keys()].filter(() => between(rng, 0, 19) === 0);
      await db.deleteMany('c', gone);
      gone.forEach((id) => model.delete(id));
      if (round < 4) await db.flush();
    }
    expect(db.stats().collections.c!.segments).toBeGreaterThan(2);
    const expr = { path: 'label', op: 'contains' as const, value: 'Mairie', fold: 'all' as const };
    const want = [...model.values()].filter((d) => (d.label as string).includes('mairie')).map((d) => d.id).sort();
    expect(want.length).toBeGreaterThan(500);
    // Des candidats écartés à la vérification (« mai rie », « airie » ont des trigrammes de « mairie »)
    expect(await allIds(db, expr, 100)).toEqual(want);
    expect(await allIds(db, expr, 100_000)).toEqual(want);

    // Vérifiée depuis ses positions : l'ensemble ne cherche pas de positions par id (seulement celles des
    // versions masquées, comme tout comptage)
    const lookups = vi.spyOn(Segment.prototype, 'positions');
    const fromQuery = await db.idSetOfQuery('c', expr);
    expect(fromQuery.total).toBe(want.length);
    db.idSetSparse = 0;
    const whole = { minX: -50, minY: -50, maxX: 50, maxY: 50 };
    await db.gridCount('c', 'pt', whole, { cols: 2, rows: 2 }, { idSet: fromQuery.set });
    const byQuery = lookups.mock.calls.length;
    const plain = db.idSet(want);
    await db.gridCount('c', 'pt', whole, { cols: 2, rows: 2 }, { idSet: plain });
    expect(lookups.mock.calls.length - byQuery).toBe(byQuery + db.stats().collections.c!.segments);
    lookups.mockRestore();
    for (const sparse of [0, 50_000]) {
      db.idSetSparse = sparse;
      for (const r of [{ minX: -50, minY: -50, maxX: 50, maxY: 50 }, { minX: -10, minY: 0, maxX: 30, maxY: 44 }]) {
        const a = await db.gridCount('c', 'pt', r, { cols: 6, rows: 4 }, { idSet: fromQuery.set });
        const b = await db.gridCount('c', 'pt', r, { cols: 6, rows: 4 }, { idSet: plain });
        expect([...a.counts]).toEqual([...b.counts]);
        const boxA = await db.inBox('c', 'pt', r, { limit: 100_000, idSet: fromQuery.set });
        const boxB = await db.inBox('c', 'pt', r, { limit: 100_000, idSet: plain });
        expect(boxA.docs.map((d) => d.id).sort()).toEqual(boxB.docs.map((d) => d.id).sort());
        for (const d of boxA.docs) expect(d).toEqual(model.get(d.id));
      }
    }
    db.idSetSparse = 50_000;
    // Suit les écritures faites ensuite : un id de la réponse retouché hors du rectangle, un autre supprimé
    const [moved, removed] = want;
    await db.putMany('c', [{ ...model.get(moved!)!, p: { x: 999, y: 999 } }]);
    await db.deleteMany('c', [removed!]);
    await db.flush();
    const all = { minX: -50, minY: -50, maxX: 50, maxY: 50 };
    const after = await db.inBox('c', 'pt', all, { limit: 100_000, idSet: fromQuery.set });
    expect(after.docs.map((d) => d.id).sort()).toEqual(want.filter((id) => id !== moved && id !== removed));
    // La requête, la collection ayant changé, est refaite
    expect(await allIds(db, expr, 1000)).toEqual(want.filter((id) => id !== removed));
    db.close();
  });

  it('une requête par un autre index : toute sa réponse, au-delà d\'une page', async () => {
    const db = await Engine.open(new MemoryDir(), { deltaMaxRows: 100_000, maxSegments: 50 });
    await db.ensureCollection('c');
    await db.ensureIndex('c', 'kind');
    await db.ensurePointIndex('c', 'pt', { x: 'p.x', y: 'p.y' });
    await db.putMany('c', Array.from({ length: 3000 }, (_, i) => ({ id: `e${String(i).padStart(4, '0')}`, kind: i % 3 === 0 ? 'A' : 'B', p: { x: i % 50, y: i % 40 } })));
    await db.flush();
    const made = await db.idSetOfQuery('c', { path: 'kind', op: 'eq', value: 'A' });
    expect(made.total).toBe(1000);
    const grid = await db.gridCount('c', 'pt', { minX: 0, minY: 0, maxX: 50, maxY: 40 }, { cols: 1, rows: 1 }, { idSet: made.set });
    expect(grid.total).toBe(1000);
    await expect(db.idSetOfQuery('c', { path: 'other', op: 'eq', value: 'x' })).rejects.toThrow(/index/);
    db.close();
  });
});
