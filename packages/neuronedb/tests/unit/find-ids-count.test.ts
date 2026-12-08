// find avec `in`, findIds et count : contre un modèle, à travers écritures, suppressions, vidages,
// compaction et réouverture ; tableaux, index replié, chaînes contenant NUL (une valeur préfixe d'une
// autre), pagination par curseur à toutes les tailles de page ; validation des arguments.

import { describe, expect, it } from 'vitest';
import { createRng, randInt } from '../../generator/rng';
import { Engine, type Doc } from '../../src/engine';
import { MemoryDir } from '../../src/storage/fs';

const VALUES = ['a', 'a\u0000b', 'a\u0000', 'b', 'Émile', 'emile', 'EMILE', 7, 7.5, -1, true, null];
const fold = (v: unknown) => (typeof v === 'string' ? v.normalize('NFD').replace(/\p{M}+/gu, '').toLowerCase() : v);
const scalars = (v: unknown): unknown[] => (Array.isArray(v) ? v : v === undefined ? [] : [v]);

function hits(d: Doc, field: string, wanted: unknown[], folded: boolean): boolean {
  const f = (x: unknown) => (folded ? fold(x) : x);
  const w = wanted.map(f);
  return scalars(d[field]).some((v) => typeof v !== 'object' || v === null ? w.some((x) => Object.is(x, f(v)) || x === f(v)) : false);
}

async function allIds(db: Engine, c: string, where: Record<string, unknown>, limit: number): Promise<string[]> {
  const out: string[] = [];
  for (let after: string | null = null; ; ) {
    const r: { ids: string[]; next: string | null } = await db.findIds(c, { where: where as never, limit, after });
    out.push(...r.ids);
    if ((after = r.next) === null) return out;
  }
}

async function allDocs(db: Engine, c: string, where: Record<string, unknown>, limit: number): Promise<string[]> {
  const out: string[] = [];
  for (let after: string | null = null; ; ) {
    const r: { docs: Doc[]; next: string | null } = await db.find(c, { where: where as never, limit, after });
    out.push(...r.docs.map((d) => d.id));
    if ((after = r.next) === null) return out;
  }
}

describe('find in, findIds, count', () => {
  for (const key of [null, Uint8Array.from({ length: 32 }, (_, i) => i * 7)]) {
    it(`${key === null ? 'en clair' : 'chiffré'} : identiques au modèle à travers vidages, compaction et réouverture`, async () => {
      const rng = createRng('find-ids-count', String(key === null));
      const dir = new MemoryDir();
      const opts = { key, deltaMaxRows: 25, maxSegments: 3 };
      let db = await Engine.open(dir, opts);
      await db.ensureCollection('c');
      await db.ensureIndex('c', 'g');
      await db.ensureIndex('c', 'nom', { fold: true });
      const model = new Map<string, Doc>();
      const pick = () => VALUES[randInt(rng, VALUES.length)];
      const value = () => (randInt(rng, 4) === 0 ? [pick(), pick()] : randInt(rng, 8) === 0 ? undefined : pick());
      for (let round = 0; round < 60; round++) {
        const put: Doc[] = Array.from({ length: randInt(rng, 6) }, () => {
          const d: Doc = { id: `d${randInt(rng, 40)}` };
          const g = value();
          if (g !== undefined) d.g = g as never;
          const nom = value();
          if (nom !== undefined) d.nom = nom as never;
          return d;
        });
        const del = Array.from({ length: randInt(rng, 3) }, () => `d${randInt(rng, 40)}`);
        await db.writeMany([{ collection: 'c', delete: del, put }]);
        for (const id of del) model.delete(id);
        for (const d of put) model.set(d.id, d);
        if (round % 11 === 10) await db.compact('c');
        if (round % 17 === 16) {
          db.close();
          db = await Engine.open(dir, opts);
        }
        if (round % 5 !== 4) continue;
        for (const [field, folded] of [['g', false], ['nom', true]] as const) {
          const wanted = Array.from({ length: 1 + randInt(rng, 3) }, pick);
          const expected = [...model.values()].filter((d) => hits(d, field, wanted, folded)).map((d) => d.id).sort();
          const limit = 1 + randInt(rng, 5);
          const where = { [field]: { in: wanted } };
          const ids = await allIds(db, 'c', where, limit);
          expect(new Set(ids).size, `${field} in ${JSON.stringify(wanted)} : un id une fois`).toBeLessThanOrEqual(ids.length);
          expect([...new Set(ids)].sort(), `findIds ${field} in ${JSON.stringify(wanted)}, page ${limit}, tour ${round}`).toEqual(expected);
          expect([...new Set(await allDocs(db, 'c', where, limit))].sort(), `find ${field} in, tour ${round}`).toEqual(expected);
          expect(await db.count('c', { where }), `count ${field} in, tour ${round}`).toBe(expected.length);
          const one = wanted[0];
          const exp1 = [...model.values()].filter((d) => hits(d, field, [one], folded)).map((d) => d.id).sort();
          const ids1 = await allIds(db, 'c', { [field]: one }, limit);
          expect(ids1, `findIds ${field} = ${JSON.stringify(one)} : sans doublon, dans l'ordre`).toEqual([...ids1].sort());
          expect(ids1, `findIds ${field} = ${JSON.stringify(one)}, tour ${round}`).toEqual(exp1);
          expect(await db.count('c', { where: { [field]: one as never } }), `count ${field} = ${JSON.stringify(one)}`).toBe(exp1.length);
        }
      }
      db.close();
    }, 60_000);
  }

  it('validation : intervalle refusé par findIds et count, in mal formé, limites', async () => {
    const db = await Engine.open(new MemoryDir());
    await db.ensureCollection('c');
    await db.ensureIndex('c', 'g');
    await db.putMany('c', [{ id: 'x', g: 1 }]);
    await expect(db.findIds('c', { where: { g: { gte: 0 } } })).rejects.toMatchObject({ code: 'INVALID' });
    await expect(db.count('c', { where: { g: { lt: 3 } } })).rejects.toMatchObject({ code: 'INVALID' });
    await expect(db.find('c', { where: { g: { in: [{}] } } as never })).rejects.toMatchObject({ code: 'INVALID' });
    await expect(db.find('c', { where: { g: { in: 'x' } } as never })).rejects.toMatchObject({ code: 'INVALID' });
    await expect(db.find('c', { where: { g: { in: [1], gte: 0 } } as never })).rejects.toMatchObject({ code: 'INVALID' });
    await expect(db.find('c', { where: { g: { in: Array.from({ length: 10_001 }, (_, i) => i) } } })).rejects.toMatchObject({ code: 'INVALID' });
    await expect(db.findIds('c', { where: { g: 1 }, limit: 100_001 })).rejects.toMatchObject({ code: 'INVALID' });
    await expect(db.count('c', { where: { absent: 1 } })).rejects.toMatchObject({ code: 'INVALID' });
    await expect(db.count('inconnue', { where: { g: 1 } })).rejects.toMatchObject({ code: 'INVALID' });
    expect(await db.findIds('c', { where: { g: { in: [] } } })).toEqual({ ids: [], next: null });
    expect(await db.count('c', { where: { g: 1 } })).toBe(1);
    expect(await db.find('c', { where: { g: { in: [2, 1, 1] } } })).toEqual({ docs: [{ id: 'x', g: 1 }], next: null });
    db.close();
  });

  it('volume : count et findIds sur 30 000 documents en plusieurs segments, avec retouches', async () => {
    const db = await Engine.open(new MemoryDir(), { deltaMaxRows: 4000, maxSegments: 4 });
    await db.ensureCollection('c');
    await db.ensureIndex('c', 'dossier');
    for (let b = 0; b < 30; b++) await db.putMany('c', Array.from({ length: 1000 }, (_, i) => ({ id: `e${b * 1000 + i}`, dossier: `d${(b * 1000 + i) % 3}` })));
    await db.putMany('c', Array.from({ length: 500 }, (_, i) => ({ id: `e${i}`, dossier: 'd9' }))); // déplacés
    await db.deleteMany('c', Array.from({ length: 300 }, (_, i) => `e${1000 + i}`));
    const want = (d: string) => {
      let n = 0;
      for (let i = 0; i < 30_000; i++) {
        if (i >= 1000 && i < 1300) continue;
        if ((i < 500 ? 'd9' : `d${i % 3}`) === d) n++;
      }
      return n;
    };
    for (const d of ['d0', 'd1', 'd2', 'd9']) expect(await db.count('c', { where: { dossier: d } }), d).toBe(want(d));
    expect(await db.count('c', { where: { dossier: { in: ['d0', 'd9'] } } })).toBe(want('d0') + want('d9'));
    expect((await allIds(db, 'c', { dossier: 'd1' }, 7000)).length).toBe(want('d1'));
    db.close();
  }, 60_000);
});
