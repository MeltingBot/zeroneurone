// Index de champ et find : encodage des clés, égalité, intervalles, tableaux, chemins imbriqués,
// pagination, sur segments (chargement en masse, vidages) et delta, avant et après réouverture.
// Référence : filtre et tri du modèle logique.

import { describe, expect, it } from 'vitest';
import { createRng, randInt } from '../../generator/rng';
import { Engine, type Doc, type EngineOptions } from '../../src/engine';
import { encodeValue, matches, valuesAt, type Condition, type Scalar } from '../../src/indexes/fields';
import { MemoryDir } from '../../src/storage/fs';

const KEY = Uint8Array.from({ length: 32 }, (_, i) => (i * 7 + 1) & 0xff);


describe('Clés d\'index', () => {
  it("l'ordre des clés est celui des valeurs : types, nombres, chaînes", () => {
    const nums = [-1e300, -1e10, -1, -0.5, -Number.MIN_VALUE, 0, Number.MIN_VALUE, 0.5, 1, 2, 1e10, 1e300];
    const shuffled = [...nums].sort(() => 0.5 - Math.random());
    expect(shuffled.sort((a, b) => (encodeValue(a) < encodeValue(b) ? -1 : 1))).toEqual(nums);
    expect(encodeValue(-0)).toBe(encodeValue(0));
    const mixed: Scalar[] = ['b', 3, null, true, 'a', false, -2];
    expect(mixed.sort((a, b) => (encodeValue(a) < encodeValue(b) ? -1 : 1))).toEqual([null, false, true, -2, 3, 'a', 'b']);
    expect(['é', 'e', 'z', 'ab', 'a'].sort((a, b) => (encodeValue(a) < encodeValue(b) ? -1 : 1))).toEqual(['a', 'ab', 'e', 'z', 'é']);
  });

  it('valeurs indexables, revérification', () => {
    const d: Doc = { id: 'x', a: { b: [1, 'deux', { non: 1 }, [3], NaN, null] }, n: Infinity, s: 'a\u0000b' };
    expect(valuesAt(d, ['a', 'b'])).toEqual([1, 'deux', null]);
    expect(valuesAt(d, ['n'])).toEqual([]);
    expect(valuesAt(d, ['absent', 'x'])).toEqual([]);
    expect(matches(d, ['s'], 'a\u0000b')).toBe(true);
    expect(matches(d, ['a', 'b'], { gte: 1, lt: 2 })).toBe(true);
    expect(matches(d, ['a', 'b'], { gt: 1 })).toBe(false);
  });
});

const PAYS = ['FR', 'BE', 'CH', 'CA', 'SN'];
function doc(rng: () => number, id: string): Doc {
  return {
    id,
    pays: PAYS[randInt(rng, PAYS.length)]!,
    score: randInt(rng, 3) === 0 ? -randInt(rng, 50) : randInt(rng, 1000) / 8,
    tags: Array.from({ length: randInt(rng, 3) }, () => ['urgent', 'suivi', 'clos'][randInt(rng, 3)]!),
    pos: { x: randInt(rng, 200) - 100 },
    ...(randInt(rng, 5) === 0 ? {} : { date: 1_700_000_000_000 + randInt(rng, 1e6) }),
  };
}

/** Tous les résultats d'une requête, page par page. */
async function findAll(db: Engine, coll: string, where: Record<string, Condition>, limit: number): Promise<string[]> {
  const out: string[] = [];
  let after: string | null = null;
  for (let pages = 0; pages < 10_000; pages++) {
    const r: { docs: Doc[]; next: string | null } = await db.find(coll, { where, limit, after });
    expect(r.docs.length).toBeLessThanOrEqual(limit);
    out.push(...r.docs.map((d) => d.id));
    if (r.next === null) return out;
    after = r.next;
  }
  throw new Error('pagination sans fin');
}

/** Résultat attendu : documents du modèle qui satisfont la condition, triés par (valeur, id) ; champ scalaire. */
function expected(model: Map<string, Doc>, path: string, cond: Condition): string[] {
  const parts = path.split('.');
  return [...model.values()]
    .filter((d) => matches(d, parts, cond))
    .map((d) => ({ id: d.id, k: encodeValue(valuesAt(d, parts).find((v) => matches({ id: d.id, v } as Doc, ['v'], cond))!) }))
    .sort((a, b) => (a.k < b.k ? -1 : a.k > b.k ? 1 : a.id < b.id ? -1 : 1))
    .map((x) => x.id);
}

describe('find', () => {
  for (const key of [null, KEY]) {
    it(`${key === null ? 'en clair' : 'chiffré'} : égalité, intervalles, tableaux, chemins imbriqués, pagination, retouches, vidages, réouverture`, async () => {
      const rng = createRng('find', key === null ? 'clair' : 'clé');
      const dir = new MemoryDir();
      const opts: EngineOptions = { key, blockBytes: 256, cacheBytes: 8192, deltaMaxRows: 100 };
      let db = await Engine.open(dir, opts);
      await db.ensureCollection('fiches');
      await db.ensureIndex('fiches', 'pays'); // déclaré avant le chargement en masse
      const model = new Map<string, Doc>();
      const base = Array.from({ length: 600 }, (_, i) => doc(rng, `f${String((i * 37) % 600).padStart(3, '0')}-${i}`));
      const l = await db.bulkLoad('fiches');
      await l.add(base);
      await l.commit();
      for (const d of base) model.set(d.id, d);
      for (const p of ['score', 'tags', 'pos.x', 'date']) await db.ensureIndex('fiches', p); // déclarés après
      await db.ensureIndex('fiches', 'score'); // sans effet
      const queries: [string, Condition, number][] = [
        ['pays', 'FR', 13],
        ['pays', { gte: 'BE', lt: 'CH' }, 50],
        ['score', { gte: -10, lt: 40 }, 17],
        ['score', { gt: 100 }, 1000],
        ['score', { lte: 0 }, 9],
        ['pos.x', { gt: -20, lte: 20 }, 11],
        ['date', { gte: 1_700_000_200_000 }, 64],
        ['tags', 'urgent', 23],
      ];
      const checkAll = async () => {
        for (const [path, cond, limit] of queries) expect(await findAll(db, 'fiches', { [path]: cond }, limit), `${path} ${JSON.stringify(cond)}`).toEqual(expected(model, path, cond));
      };
      await checkAll();
      let fresh = 0;
      for (let round = 0; round < 6; round++) {
        const ids = [...model.keys()];
        const puts = [...Array.from({ length: 30 }, () => doc(rng, `n${fresh++}`)), ...Array.from({ length: 30 }, () => doc(rng, ids[randInt(rng, ids.length)]!))];
        await db.putMany('fiches', puts);
        for (const d of puts) model.set(d.id, d);
        const now = [...model.keys()];
        const dels = Array.from({ length: 15 }, () => now[randInt(rng, now.length)]!);
        await db.deleteMany('fiches', dels);
        for (const id of dels) model.delete(id);
        await checkAll();
        if (round % 2 === 1) {
          db.close();
          db = await Engine.open(dir, opts);
          await checkAll();
        }
      }
      expect(db.stats().collections['fiches']!.segments).toBeGreaterThan(2);
      // Une retouche change la valeur : l'ancienne ne sort plus.
      const victim = [...model.values()].find((d) => d.pays === 'SN')!;
      const changed = { ...victim, pays: 'XX' };
      await db.putMany('fiches', [changed]);
      model.set(victim.id, changed);
      expect((await findAll(db, 'fiches', { pays: 'SN' }, 1000)).includes(victim.id)).toBe(false);
      expect(await findAll(db, 'fiches', { pays: 'XX' }, 10)).toEqual([victim.id]);
      await db.flush();
      expect(await findAll(db, 'fiches', { pays: 'XX' }, 10)).toEqual([victim.id]);
      db.close();
    }, 60_000); // blocs de 256 octets et petit cache, comme search : ~7 s seul, 30 s dépassées sous charge
  }

  it("collection d'arêtes : find sur une extrémité et sur une propriété", async () => {
    const db = await Engine.open(new MemoryDir(), {});
    await db.ensureCollection('liens', { edges: { from: 'source', to: 'cible' } });
    await db.ensureIndex('liens', 'source');
    await db.ensureIndex('liens', 'nature');
    await db.putMany('liens', [
      { id: 'l1', source: 'A', cible: 'B', nature: 'famille' },
      { id: 'l2', source: 'A', cible: 'C', nature: 'travail' },
      { id: 'l3', source: 'B', cible: 'C', nature: 'famille' },
    ]);
    await db.flush();
    expect((await db.find('liens', { where: { source: 'A' } })).docs.map((d) => d.id)).toEqual(['l1', 'l2']);
    expect((await db.find('liens', { where: { nature: 'famille' } })).docs).toEqual([
      { id: 'l1', source: 'A', cible: 'B', nature: 'famille' },
      { id: 'l3', source: 'B', cible: 'C', nature: 'famille' },
    ]);
    db.close();
  });

  it("index replié (fold) : égalité et ordre sans accents ni majuscules, à travers chargement, delta, compaction et réouverture", async () => {
    const dir = new MemoryDir();
    const opts: EngineOptions = { key: KEY, bulkChunkDocs: 3 };
    let db = await Engine.open(dir, opts);
    await db.ensureCollection('personnes');
    await db.ensureIndex('personnes', 'nom', { fold: true });
    await db.ensureIndex('personnes', 'brut');
    const l = await db.bulkLoad('personnes');
    const gens = [
      { id: 'p1', nom: 'Zoé', brut: 'Zoé' },
      { id: 'p2', nom: 'Émilie', brut: 'Émilie' },
      { id: 'p3', nom: 'emilie', brut: 'emilie' },
      { id: 'p4', nom: 'DUPONT', brut: 'DUPONT' },
      { id: 'p5', nom: 'Dupont', brut: 'Dupont' },
      { id: 'p6', nom: 'Ålesund', brut: 'Ålesund' },
    ];
    await l.add(gens);
    await l.commit(); // deux lots, compactés
    await db.putMany('personnes', [{ id: 'p7', nom: 'dupont', brut: 'dupont' }]);
    const all = async (where: Record<string, Condition>) => (await db.find('personnes', { where })).docs.map((d) => d.id);
    const check = async () => {
      expect(await all({ nom: 'dupont' })).toEqual(['p4', 'p5', 'p7']);
      expect(await all({ nom: 'DUPONT' })).toEqual(['p4', 'p5', 'p7']);
      expect(await all({ nom: 'EMILIE' })).toEqual(['p2', 'p3']);
      // Ordre alphabétique : alesund, dupont ×3, emilie ×2, zoe.
      expect(await all({ nom: { gte: '' } })).toEqual(['p6', 'p4', 'p5', 'p7', 'p2', 'p3', 'p1']);
      expect(await all({ nom: { gte: 'd', lt: 'f' } })).toEqual(['p4', 'p5', 'p7', 'p2', 'p3']);
      // Index brut : comparaison stricte, inchangée.
      expect(await all({ brut: 'dupont' })).toEqual(['p7']);
    };
    await check();
    await db.flush();
    await db.compact('personnes');
    await check();
    db.close();
    db = await Engine.open(dir, opts);
    await check();
    await db.ensureIndex('personnes', 'nom', { fold: true }); // sans effet
    await expect(db.ensureIndex('personnes', 'nom')).rejects.toMatchObject({ code: 'INVALID' });
    await expect(db.ensureIndex('personnes', 'brut', { fold: true })).rejects.toMatchObject({ code: 'INVALID' });
    db.close();
  });

  it('index conservé à la réouverture (fichiers annexes hors de la purge) ; erreurs', async () => {
    const dir = new MemoryDir();
    const opts: EngineOptions = { key: KEY };
    let db = await Engine.open(dir, opts);
    const l = await db.bulkLoad('c');
    await l.add([{ id: 'a', v: 1 }, { id: 'b', v: 2 }, { id: 'c', v: 3 }]);
    await l.commit();
    await db.ensureIndex('c', 'v');
    db.close();
    db = await Engine.open(dir, opts);
    expect((await db.find('c', { where: { v: { gte: 2 } } })).docs.map((d) => d.id)).toEqual(['b', 'c']);
    const page = await db.find('c', { where: { v: { gte: 1 } }, limit: 2 });
    expect(page.docs.map((d) => d.id)).toEqual(['a', 'b']);
    expect((await db.find('c', { where: { v: { gte: 1 } }, limit: 2, after: page.next })).docs.map((d) => d.id)).toEqual(['c']);
    // Faux positif de l'index (chaîne qui contient NUL, rangée dans la plage de son préfixe) : écarté par la revérification.
    await db.ensureIndex('c', 's');
    await db.putMany('c', [{ id: 'p1', s: 'a' }, { id: 'p2', s: 'a\u0000b' }]);
    expect((await db.find('c', { where: { s: 'a' } })).docs.map((d) => d.id)).toEqual(['p1']);
    await db.flush();
    expect((await db.find('c', { where: { s: 'a' } })).docs.map((d) => d.id)).toEqual(['p1']);
    await expect(db.find('c', { where: { w: 1 } })).rejects.toMatchObject({ code: 'INVALID' }); // non indexé
    await expect(db.find('c', { where: { v: 1, w: 2 } })).rejects.toMatchObject({ code: 'INVALID' }); // deux champs
    await expect(db.find('c', { where: { v: { gte: 1, lt: 'z' } } })).rejects.toMatchObject({ code: 'INVALID' }); // types mêlés
    await expect(db.find('c', { where: { v: 1 }, limit: 0 })).rejects.toMatchObject({ code: 'INVALID' });
    await expect(db.ensureIndex('c', 'id')).rejects.toMatchObject({ code: 'INVALID' });
    await expect(db.ensureIndex('c', 'a..b')).rejects.toMatchObject({ code: 'INVALID' });
    await expect(db.putMany('c', [{ id: 'nul\u0000id' }])).rejects.toMatchObject({ code: 'INVALID' });
    db.close();
  });
});
