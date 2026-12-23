// Documents JSON sans schéma : collections simples et collections d'arêtes à champs déclarés, en
// chargement en masse, dans le delta et dans les segments de vidage. Référence : le modèle logique.

import { describe, expect, it } from 'vitest';
import { createRng, randInt } from '../../generator/rng';
import { Engine, type Doc, type EngineOptions } from '../../src/engine';
import { MemoryDir } from '../../src/storage/fs';

const KEY = Uint8Array.from({ length: 32 }, (_, i) => (i * 29 + 3) & 0xff);


/** Document simple aléatoire : imbrication, tableaux, Unicode, flottants, null, booléens. */
function randomDoc(rng: () => number, id: string): Doc {
  const tags = ['rouge', 'vert', 'élément', '日本', '😀'];
  return {
    id,
    label: `objet ${randInt(rng, 1000)} « ${tags[randInt(rng, tags.length)]} »`,
    score: randInt(rng, 2) === 0 ? randInt(rng, 100) / 7 : -randInt(rng, 1e6),
    actif: randInt(rng, 2) === 0,
    vide: null,
    tags: Array.from({ length: randInt(rng, 4) }, () => tags[randInt(rng, tags.length)]!),
    pos: { x: randInt(rng, 2000) - 1000, y: randInt(rng, 2000) / 3, z: { profond: [1, [2, { trois: 'é' }]] } },
  };
}

async function expectDocs(db: Engine, coll: string, model: Map<string, Doc>, probe: string[]): Promise<void> {
  const got = await db.getMany(coll, probe);
  probe.forEach((id, i) => expect(got[i], `get ${id}`).toEqual(model.get(id) ?? null));
  expect(db.stats().collections[coll]?.docs).toBe(model.size);
}

describe('Documents', () => {
  for (const key of [null, KEY]) {
    it(`${key === null ? 'en clair' : 'chiffré'} : documents simples, chargement en masse, écritures, vidages, réouvertures`, async () => {
      const rng = createRng('docs', key === null ? 'clair' : 'clé');
      const dir = new MemoryDir();
      const opts: EngineOptions = { key, blockBytes: 256, cacheBytes: 8192, deltaMaxRows: 120 };
      let db = await Engine.open(dir, opts);
      const model = new Map<string, Doc>();
      const base = Array.from({ length: 800 }, (_, i) => randomDoc(rng, `o${String(i * 7919 % 800).padStart(4, '0')}-${i}`));
      // Un document sans autre champ que son id : corps vide.
      base.push({ id: 'nu' });
      const l = await db.bulkLoad('objets');
      await l.add(base);
      expect(await l.commit()).toEqual({ nodes: 0, docs: base.length, segments: 1 });
      for (const d of base) model.set(d.id, d);
      let fresh = 0;
      for (let round = 0; round < 8; round++) {
        const ids = [...model.keys()];
        const puts = [
          ...Array.from({ length: 40 }, () => randomDoc(rng, `n${fresh++}`)),
          ...Array.from({ length: 25 }, () => randomDoc(rng, ids[randInt(rng, ids.length)]!)),
        ];
        await db.putMany('objets', puts);
        for (const d of puts) model.set(d.id, d);
        const now = [...model.keys()];
        const dels = [...Array.from({ length: 20 }, () => now[randInt(rng, now.length)]!), 'inconnu'];
        await db.deleteMany('objets', dels);
        for (const id of dels) model.delete(id);
        const probe = [...puts.slice(0, 6).map((d) => d.id), ...dels.slice(0, 6), 'nu', base[3]!.id, 'inconnu'];
        await expectDocs(db, 'objets', model, probe);
        if (round % 3 === 2) await db.flush();
        if (round % 2 === 1) {
          db.close();
          db = await Engine.open(dir, opts);
          await expectDocs(db, 'objets', model, probe);
        }
      }
      // Relecture de tout le modèle à la fin.
      await expectDocs(db, 'objets', model, [...model.keys()]);
      expect(db.stats().collections['objets']).toMatchObject({ edges: false });
      expect(db.stats().collections['objets']!.segments).toBeGreaterThan(2);
      await expect(db.adjacent('objets', ['x'])).rejects.toMatchObject({ code: 'INVALID' });
      db.close();
    });
  }

  it("arêtes à champs déclarés (sans date) : documents complets, voisinage, arêtes sans date hors des fenêtres", async () => {
    const dir = new MemoryDir();
    const opts: EngineOptions = { key: KEY, blockBytes: 256 };
    let db = await Engine.open(dir, opts);
    const fields = { from: 'source', to: 'cible', at: 'date' };
    const l = await db.bulkLoad('liens', { edges: fields });
    const links: Doc[] = [
      { id: 'l1', source: 'A', cible: 'B', date: 1_000, label: 'appelle', poids: 0.5 },
      { id: 'l2', source: 'B', cible: 'C', label: 'connaît' }, // sans date
      { id: 'l3', source: 'A', cible: 'C', date: 5_000, props: { couleur: 'rouge' } },
      { id: 'l4', source: 'C', cible: 'C' }, // boucle sans date
    ];
    await l.add(links);
    await l.commit();
    const check = async () => {
      expect(await db.get('liens', 'l1')).toEqual(links[0]);
      expect(await db.get('liens', 'l2')).toEqual(links[1]);
      expect(await db.get('liens', 'l3')).toEqual(links[2]);
      const all = new Set((await db.adjacent('liens', ['B'])).map(([, v]) => v));
      expect(all).toEqual(new Set(['A', 'C']));
      // Fenêtre datée : l'arête sans date B–C n'y est pas.
      expect(new Set((await db.adjacent('liens', ['B'], [0, 10_000])).map(([, v]) => v))).toEqual(new Set(['A']));
      expect(new Set((await db.adjacent('liens', ['C'], [0, 10_000])).map(([, v]) => v))).toEqual(new Set(['A']));
      expect(new Set((await db.adjacent('liens', ['C'])).map(([, v]) => v))).toEqual(new Set(['A', 'B', 'C']));
    };
    await check();
    // Retouches et ajouts dans le delta, dont une arête qui perd sa date et une qui en gagne une.
    links[0] = { id: 'l1', source: 'A', cible: 'B', label: 'appelait' };
    links[1] = { id: 'l2', source: 'B', cible: 'C', date: 2_000, label: 'connaît' };
    links.push({ id: 'l5', source: 'D', cible: 'B', note: 'ajout' });
    await db.putMany('liens', [links[0]!, links[1]!, links[4]!]);
    const check2 = async () => {
      expect(await db.getMany('liens', ['l1', 'l2', 'l5', 'absent'])).toEqual([links[0], links[1], links[4], null]);
      expect(new Set((await db.adjacent('liens', ['B'], [0, 10_000])).map(([, v]) => v))).toEqual(new Set(['C']));
      expect(new Set((await db.adjacent('liens', ['B'])).map(([, v]) => v))).toEqual(new Set(['A', 'C', 'D']));
      expect(new Set(await db.neighbors('liens', 'D', { depth: 2 }))).toEqual(new Set(['B', 'A', 'C']));
    };
    await check2();
    await db.flush();
    await check2();
    db.close();
    db = await Engine.open(dir, opts);
    await check2();
    // Champs d'arête manquants : refusé.
    await expect(db.putMany('liens', [{ id: 'mauvais', source: 'A' }])).rejects.toMatchObject({ code: 'INVALID' });
    await expect(db.putMany('liens', [{ id: 'mauvais', source: 'A', cible: 'B', date: 'hier' }])).rejects.toMatchObject({ code: 'INVALID' });
    db.close();
  });

  it('déclarations : par défaut des documents simples ; champs invalides ; redéclaration', async () => {
    const db = await Engine.open(new MemoryDir(), {});
    await db.putMany('simple', [{ id: 'a', from: 'x', to: 'y' }]);
    await expect(db.adjacent('simple', ['x'])).rejects.toMatchObject({ code: 'INVALID' });
    expect(await db.get('simple', 'a')).toEqual({ id: 'a', from: 'x', to: 'y' });
    await expect(db.ensureCollection('simple', { edges: { from: 'from', to: 'to' } })).rejects.toMatchObject({ code: 'INVALID' });
    await expect(db.ensureCollection('e', { edges: { from: 'a', to: 'a' } })).rejects.toMatchObject({ code: 'INVALID' });
    await expect(db.ensureCollection('e', { edges: { from: 'id', to: 'b' } })).rejects.toMatchObject({ code: 'INVALID' });
    await db.ensureCollection('e', { edges: { from: 'a', to: 'b' } });
    await db.ensureCollection('e', { edges: { from: 'a', to: 'b' } }); // sans effet
    await expect(db.putMany('e', [{ id: 'x', a: 'p', b: 'q', at: 'non indexé : champ ordinaire' }])).resolves.toBeUndefined();
    expect(await db.get('e', 'x')).toEqual({ id: 'x', a: 'p', b: 'q', at: 'non indexé : champ ordinaire' });
    await expect(db.putMany('simple', [{ id: '' }])).rejects.toMatchObject({ code: 'INVALID' });
    await expect(db.putMany('simple', [null as unknown as Doc])).rejects.toMatchObject({ code: 'INVALID' });
    db.close();
  });
});
