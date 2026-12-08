// idSet : inBox et gridCount limités à un ensemble d'ids gardé dans le moteur, égaux au comptage brut
// sur l'état courant restreint à ces ids (plusieurs segments, fusions, delta, versions retouchées et
// supprimées) ; inBox filtré pendant la recherche (une zone dense et peu d'ids : tous, non tronqué).

import { describe, expect, it } from 'vitest';
import { createRng, randInt } from '../../generator/rng';
import { Engine, ID_SET_MAX, type Doc } from '../../src/engine';
import { MemoryDir } from '../../src/storage/fs';

const KEY = Uint8Array.from({ length: 32 }, (_, i) => (i * 7 + 3) & 0xff);
type Rect = { minX: number; minY: number; maxX: number; maxY: number };

function brute(model: Map<string, Doc>, among: Set<string>, r: Rect, cols: number, rows: number): { counts: number[]; ids: string[] } {
  const counts = new Array<number>(cols * rows).fill(0);
  const ids: string[] = [];
  for (const d of model.values()) {
    if (!among.has(d.id)) continue;
    const p = d.p as { x?: unknown; y?: unknown } | undefined;
    const x = p?.x;
    const y = p?.y;
    if (typeof x !== 'number' || typeof y !== 'number') continue;
    if (x < r.minX || x > r.maxX || y < r.minY || y > r.maxY) continue;
    const i = r.maxX > r.minX ? Math.min(cols - 1, Math.floor(((x - r.minX) * cols) / (r.maxX - r.minX))) : 0;
    const j = r.maxY > r.minY ? Math.min(rows - 1, Math.floor(((y - r.minY) * rows) / (r.maxY - r.minY))) : 0;
    counts[j * cols + i]!++;
    ids.push(d.id);
  }
  return { counts, ids: ids.sort() };
}

describe('idSet', () => {
  for (const key of [null, KEY]) {
    it(`${key === null ? 'en clair' : 'chiffré'} : inBox et gridCount restreints aux ids, segments, fusions et delta compris`, async () => {
      const rng = createRng('id-set', String(key === null));
      const db = await Engine.open(new MemoryDir(), { key, deltaMaxRows: 300, maxSegments: 3, cacheBytes: 1 << 20 });
      await db.ensureCollection('c');
      await db.ensurePointIndex('c', 'pt', { x: 'p.x', y: 'p.y' });
      const model = new Map<string, Doc>();
      // Un id sur trois dans l'ensemble, dont certains jamais écrits
      const among = new Set(Array.from({ length: 2000 }, (_, i) => `d${i}`).filter((id, i) => i % 3 === 0));
      const set = db.idSet([...among]);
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
          [{ minX: 200, minY: 200, maxX: 300, maxY: 300 }, 3, 3], // vide
        ] as [Rect, number, number][]) {
          const want = brute(model, among, r, cols, rows);
          const got = await db.gridCount('c', 'pt', r, { cols, rows }, { idSet: set });
          expect(got.total).toBe(want.ids.length);
          expect([...got.counts]).toEqual(want.counts);
          const box = await db.inBox('c', 'pt', r, { limit: 100_000, idSet: set });
          expect(box.docs.map((d) => d.id).sort()).toEqual(want.ids);
          expect(box.truncated).toBe(false);
        }
      }
      expect(db.stats().collections.c!.segments).toBeGreaterThan(1);
      db.close();
    });
  }

  it('filtre pendant la recherche : une zone dense, peu d\'ids, tous rendus sans troncature', async () => {
    const db = await Engine.open(new MemoryDir(), { deltaMaxRows: 1000 });
    await db.ensureCollection('c');
    await db.ensurePointIndex('c', 'pt', { x: 'x', y: 'y' });
    await db.putMany('c', Array.from({ length: 5000 }, (_, i) => ({ id: `n${String(i).padStart(5, '0')}`, x: i % 100, y: Math.floor(i / 100) })));
    await db.flush();
    const few = ['n04999', 'n02500', 'n00000', 'absent'];
    const set = db.idSet(few);
    const r = { minX: 0, minY: 0, maxX: 100, maxY: 100 };
    const box = await db.inBox('c', 'pt', r, { limit: 3, idSet: set });
    expect(box.docs.map((d) => d.id).sort()).toEqual(['n00000', 'n02500', 'n04999']);
    expect(box.truncated).toBe(false);
    const two = await db.inBox('c', 'pt', r, { limit: 2, idSet: set });
    expect(two.docs).toHaveLength(2);
    expect(two.truncated).toBe(true);
    // Le même ensemble sur une autre collection : les ids n'y sont liés à aucune
    await db.ensureCollection('autre');
    await db.ensurePointIndex('autre', 'pt', { x: 'x', y: 'y' });
    await db.putMany('autre', [{ id: 'n00000', x: 1, y: 1 }, { id: 'zz', x: 1, y: 1 }]);
    expect((await db.gridCount('autre', 'pt', r, { cols: 1, rows: 1 }, { idSet: set })).total).toBe(1);
    db.close();
  });

  it('se libère, refuse un ensemble inconnu et au-delà de ID_SET_MAX', async () => {
    const db = await Engine.open(new MemoryDir());
    await db.ensureCollection('c');
    await db.ensurePointIndex('c', 'pt', { x: 'x', y: 'y' });
    const r = { minX: 0, minY: 0, maxX: 1, maxY: 1 };
    await expect(db.inBox('c', 'pt', r, { idSet: 'inconnu' })).rejects.toMatchObject({ code: 'INVALID' });
    await expect(db.gridCount('c', 'pt', r, { cols: 1, rows: 1 }, { idSet: 'inconnu' })).rejects.toMatchObject({ code: 'INVALID' });
    expect(() => db.idSet([1 as unknown as string])).toThrow(expect.objectContaining({ code: 'INVALID' }));
    const sets = Array.from({ length: ID_SET_MAX }, () => db.idSet(['a']));
    expect(() => db.idSet(['a'])).toThrow(expect.objectContaining({ code: 'INVALID' }));
    expect(db.dropIdSet(sets[0]!)).toBe(true);
    expect(db.dropIdSet(sets[0]!)).toBe(false);
    await expect(db.inBox('c', 'pt', r, { idSet: sets[0] })).rejects.toMatchObject({ code: 'INVALID' });
    expect(db.idSet(['a'])).not.toBe(sets[0]);
    db.close();
  });
});
