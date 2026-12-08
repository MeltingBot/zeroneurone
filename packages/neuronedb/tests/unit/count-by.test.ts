// countBy : nombre de documents par valeur d'un champ indexé, égal au comptage brut sur l'état courant
// (plusieurs segments, fusions, delta, versions retouchées et supprimées), restreint à un idSet ou non ;
// tableaux comptés par valeur, index replié (valeur relue telle qu'écrite), plafond de valeurs distinctes ;
// ordre croissant (les moins fréquentes d'abord).

import { describe, expect, it } from 'vitest';
import { createRng, randInt } from '../../generator/rng';
import { COUNT_BY_DISTINCT_MAX, Engine, type Doc } from '../../src/engine';
import { MemoryDir } from '../../src/storage/fs';
import { decodeValue, encodeValue } from '../../src/indexes/fields';

const KEY = Uint8Array.from({ length: 32 }, (_, i) => (i * 7 + 3) & 0xff);
const TOWNS = ['Lyon', 'Lille', 'Brest', 'Nantes', 'Metz'];

/** Comptage brut : par valeur (une fois par valeur distincte d'un document), les plus fréquentes d'abord */
function brute(model: Map<string, Doc>, among: Set<string> | null, order: 'desc' | 'asc' = 'desc'): { value: unknown; count: number }[] {
  const counts = new Map<string, number>();
  for (const d of model.values()) {
    if (among !== null && !among.has(d.id)) continue;
    const v = d.town;
    const values = Array.isArray(v) ? [...new Set(v)] : v === undefined ? [] : [v];
    for (const x of values) counts.set(encodeValue(x as never), (counts.get(encodeValue(x as never)) ?? 0) + 1);
  }
  return [...counts]
    .sort((a, b) => (order === 'asc' ? a[1] - b[1] : b[1] - a[1]) || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
    .map(([e, count]) => ({ value: decodeValue(e), count }));
}

describe('decodeValue', () => {
  it('rend la valeur encodée, nombres compris (négatifs, zéro, fractions)', () => {
    for (const v of [null, true, false, 0, -0.5, 3, -1e9, 1e-7, 2 ** 53, '', 'Lyon', 'a\u0000b']) {
      expect(decodeValue(encodeValue(v))).toBe(v === -0 ? 0 : v);
    }
  });
});

describe('countBy', () => {
  for (const key of [null, KEY]) {
    it(`${key === null ? 'en clair' : 'chiffré'} : égal au comptage brut, segments, fusions et delta compris, avec et sans idSet`, async () => {
      const rng = createRng('count-by', String(key === null));
      const db = await Engine.open(new MemoryDir(), { key, deltaMaxRows: 300, maxSegments: 3, cacheBytes: 1 << 20 });
      await db.ensureCollection('c');
      await db.ensureIndex('c', 'town', { fold: false });
      const model = new Map<string, Doc>();
      const among = new Set(Array.from({ length: 2000 }, (_, i) => `d${i}`).filter((_, i) => i % 3 === 0));
      const set = db.idSet([...among]);
      const make = (id: string): Doc => {
        const r = randInt(rng, 20);
        if (r === 0) return { id };
        if (r === 1) return { id, town: [TOWNS[randInt(rng, 5)]!, TOWNS[randInt(rng, 5)]!] };
        if (r === 2) return { id, town: randInt(rng, 3) };
        return { id, town: TOWNS[randInt(rng, 5)]! };
      };
      for (let round = 0; round < 12; round++) {
        const docs = Array.from({ length: 250 }, () => make(`d${randInt(rng, 2000)}`));
        await db.putMany('c', docs);
        for (const d of docs) model.set(d.id, d);
        const gone = Array.from({ length: 20 }, () => `d${randInt(rng, 2000)}`);
        await db.deleteMany('c', gone);
        for (const id of gone) model.delete(id);
        const all = await db.countBy('c', 'town', { limit: 10_000 });
        const want = brute(model, null);
        expect(all.groups).toEqual(want);
        expect(all.distinct).toBe(want.length);
        expect(all.total).toBe(want.reduce((n, g) => n + g.count, 0));
        expect(all.tooMany).toBe(false);
        expect(all.folded).toBe(false);
        const restricted = await db.countBy('c', 'town', { limit: 10_000, idSet: set });
        expect(restricted.groups).toEqual(brute(model, among));
        // limit : les premiers groupes seulement, distinct et total inchangés
        const two = await db.countBy('c', 'town', { limit: 2 });
        expect(two.groups).toEqual(want.slice(0, 2));
        expect(two.distinct).toBe(want.length);
        // order asc : les moins fréquentes d'abord, à égalité dans l'ordre des valeurs ; limit sur cet ordre
        const fewest = await db.countBy('c', 'town', { limit: 2, order: 'asc', idSet: set });
        expect(fewest.groups).toEqual(brute(model, among, 'asc').slice(0, 2));
      }
      await db.close();
    });
  }

  it('index replié : une valeur écrite de plusieurs façons forme un groupe, rendu tel qu\'écrit dans un document', async () => {
    const db = await Engine.open(new MemoryDir(), { key: null });
    await db.ensureCollection('c');
    await db.ensureIndex('c', 'town', { fold: true });
    await db.putMany('c', [{ id: 'a', town: 'Lyon' }, { id: 'b', town: 'LYON' }, { id: 'c', town: 'Brest' }]);
    const r = await db.countBy('c', 'town', { fold: true });
    expect(r.folded).toBe(true);
    expect(r.groups).toHaveLength(2);
    expect(r.groups[0]!.count).toBe(2);
    expect(['Lyon', 'LYON']).toContain(r.groups[0]!.value);
    expect(r.groups[1]).toEqual({ value: 'Brest', count: 1 });
    await db.close();
  });

  it('compte par l\'index que décrivent ses options : majuscules et nombres écrits en texte réunis comme une requête qui s\'en sert', async () => {
    const db = await Engine.open(new MemoryDir(), { key: null });
    await db.ensureCollection('c');
    await db.ensureIndex('c', 'code', { fold: false });
    await db.ensureIndex('c', 'code', { fold: 'case', cast: ['text'] });
    await db.putMany('c', [
      { id: 'a', code: 'Lyon' }, { id: 'b', code: 'LYON' }, { id: 'c', code: 30007 }, { id: 'd', code: '30007' }, { id: 'e', code: 'Brest' },
    ]);
    // L'index exact : chaque écriture à part
    const exact = await db.countBy('c', 'code');
    expect(exact.folded).toBe(false);
    expect(exact.distinct).toBe(5);
    // Celui d'une requête qui compare en texte, sans les majuscules : 3 groupes, comme elle les trouve
    const asQuery = await db.countBy('c', 'code', { fold: 'case', cast: ['text'] });
    expect(asQuery.folded).toBe(true);
    expect(asQuery.distinct).toBe(3);
    const byCount = Object.fromEntries(asQuery.groups.map((g) => [String(g.value).toLowerCase(), g.count]));
    expect(byCount).toEqual({ lyon: 2, '30007': 2, brest: 1 });
    // La valeur rendue : écrite comme dans un document (convertie en texte, majuscules gardées)
    expect(asQuery.groups.map((g) => g.value)).toEqual(expect.arrayContaining(['Brest', '30007']));
    expect(['Lyon', 'LYON']).toContain(asQuery.groups.find((g) => String(g.value).toLowerCase() === 'lyon')!.value);
    expect(await db.find('c', { where: { code: 'Lyon' } }).then((r) => r.docs.length)).toBe(1);
    // Un index aux options non déclarées : refusé, aucun autre pris à sa place
    await expect(db.countBy('c', 'code', { fold: true })).rejects.toMatchObject({ code: 'INVALID' });
    await db.close();
  });

  it('refuse un champ sans index, une limite hors bornes, un idSet inconnu et un ordre inconnu', async () => {
    const db = await Engine.open(new MemoryDir(), { key: null });
    await db.ensureCollection('c');
    await db.ensureIndex('c', 'town');
    await expect(db.countBy('c', 'other')).rejects.toMatchObject({ code: 'INVALID' });
    await expect(db.countBy('c', 'town', { limit: 0 })).rejects.toMatchObject({ code: 'INVALID' });
    await expect(db.countBy('c', 'town', { idSet: 'ids999' })).rejects.toMatchObject({ code: 'INVALID' });
    await expect(db.countBy('c', 'town', { order: 'up' as never })).rejects.toMatchObject({ code: 'INVALID' });
    await db.close();
  });

  it(`au-delà de ${COUNT_BY_DISTINCT_MAX} valeurs distinctes : tooMany, sans groupe`, async () => {
    const db = await Engine.open(new MemoryDir(), { key: null });
    await db.ensureCollection('c');
    await db.ensureIndex('c', 'n', { fold: false });
    const loader = await db.bulkLoad('c');
    await loader.add(Array.from({ length: COUNT_BY_DISTINCT_MAX + 1 }, (_, i) => ({ id: `d${i}`, n: i })));
    await loader.commit();
    const r = await db.countBy('c', 'n');
    expect(r.tooMany).toBe(true);
    expect(r.groups).toEqual([]);
    await db.close();
  }, 60_000);
});
