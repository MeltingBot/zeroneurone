// Delta du moteur sous Node (journal chiffré en ajout seul, src/delta) : écritures courantes, fusion à la
// lecture, vidage en segments, masques, réouverture et pannes. La référence est le modèle logique : une
// table id → arête.

import { describe, expect, it } from 'vitest';
import { createRng, randInt } from '../../generator/rng';
import { DEFAULT_EDGE_FIELDS, Engine, type EdgeInput, type EngineOptions } from '../../src/engine';
import { MemoryDir } from '../../src/storage/fs';

const KEY = Uint8Array.from({ length: 32 }, (_, i) => (i * 13 + 5) & 0xff);


type Win = readonly [number, number];
const ALL: Win = [-Infinity, Infinity];

/** Voisins de `x` dans la fenêtre, d'après le modèle logique. */
function modelNeighbors(model: Map<string, EdgeInput>, x: string, w: Win): Set<string> {
  const out = new Set<string>();
  for (const e of model.values()) {
    if (e.at < w[0] || e.at > w[1]) continue;
    if (e.from === x) out.add(e.to);
    if (e.to === x) out.add(e.from);
  }
  return out;
}

function modelBfs(model: Map<string, EdgeInput>, start: string, depth: number, w: Win): Set<string> {
  const seen = new Set([start]);
  let frontier = [start];
  for (let d = 0; d < depth; d++) {
    const next: string[] = [];
    for (const u of frontier) for (const v of modelNeighbors(model, u, w)) if (!seen.has(v)) (seen.add(v), next.push(v));
    frontier = next;
  }
  seen.delete(start);
  return seen;
}

/** Compare le moteur au modèle : voisins par nœud (ensembles), parcours, get, nombre d'arêtes. */
async function expectModel(db: Engine, model: Map<string, EdgeInput>, nodes: string[], probeIds: string[]): Promise<void> {
  const windows: Win[] = [ALL, [100_000, 250_000]];
  for (const w of windows) {
    const pairs = await db.adjacent('c', nodes, w);
    const got = nodes.map(() => new Set<string>());
    let k = 0;
    // Les paires viennent dans l'ordre des nœuds demandés.
    for (const [x, v] of pairs) {
      while (nodes[k] !== x) k++;
      got[k]!.add(v);
    }
    nodes.forEach((x, i) => expect(got[i], `voisins de ${x}`).toEqual(modelNeighbors(model, x, w)));
    expect(pairs.length).toBe(got.reduce((n, s) => n + s.size, 0)); // chaque voisin une fois par nœud
  }
  for (const start of nodes.slice(0, 3)) expect(new Set(await db.neighbors('c', start, { depth: 2 }))).toEqual(modelBfs(model, start, 2, ALL));
  for (const id of probeIds) expect(await db.get('c', id), `get ${id}`).toEqual(model.get(id) ?? null);
  expect(db.stats().collections['c']?.docs).toBe(model.size);
}

function edge(rng: () => number, id: string, nodes: number): EdgeInput {
  return { id, from: `n${randInt(rng, nodes)}`, to: `n${randInt(rng, nodes)}`, at: 1000 * randInt(rng, 400) };
}

describe('Delta', () => {
  for (const key of [null, KEY]) {
    it(`${key === null ? 'en clair' : 'chiffré'} : écritures, vidages et réouvertures identiques au modèle logique`, async () => {
      const rng = createRng('delta', key === null ? 'clair' : 'clé');
      const dir = new MemoryDir();
      const opts: EngineOptions = { key, blockBytes: 256, cacheBytes: 8192, nameCacheEntries: 16, deltaMaxRows: 150 };
      let db = await Engine.open(dir, opts);
      const model = new Map<string, EdgeInput>();
      const base = Array.from({ length: 1500 }, (_, i) => edge(rng, `b${String(i).padStart(5, '0')}`, 60));
      const l = (await db.bulkLoad('c', { edges: DEFAULT_EDGE_FIELDS }));
      await l.add(base);
      await l.commit();
      for (const e of base) model.set(e.id, e);
      const nodes = ['n0', 'n1', 'n7', 'n13', 'n59', 'absent', ...Array.from({ length: 12 }, (_, i) => `n${(i * 11) % 60}`)];
      let fresh = 0;
      for (let round = 0; round < 10; round++) {
        const ids = [...model.keys()];
        // Écritures : nouveaux ids, retouches d'ids existants (segment ou delta), boucle, triplet en double.
        const puts: EdgeInput[] = [];
        for (let i = 0; i < 50; i++) puts.push(edge(rng, `p${fresh++}`, 60));
        for (let i = 0; i < 30; i++) puts.push(edge(rng, ids[randInt(rng, ids.length)]!, 60));
        puts.push({ id: `loop${round}`, from: 'n7', to: 'n7', at: 5_000 * round });
        const twin = model.get(ids[randInt(rng, ids.length)]!)!;
        puts.push({ ...twin, id: `twin${round}` });
        puts.push({ ...edge(rng, `p${fresh - 1}`, 60) }); // même id deux fois dans le lot : le dernier l'emporte
        await db.putMany('c', puts);
        for (const e of puts) model.set(e.id, { ...e });
        // Suppressions : ids existants (dont les jumeaux et les boucles), et un id inconnu.
        const now = [...model.keys()];
        const dels = [...Array.from({ length: 25 }, () => now[randInt(rng, now.length)]!), `twin${round}`, 'jamais-vu'];
        if (round % 3 === 1) dels.push(`loop${round - 1}`);
        await db.deleteMany('c', dels);
        for (const id of dels) model.delete(id);
        const probe = [...dels.slice(0, 5), ...puts.slice(0, 5).map((e) => e.id), `twin${round}`, twin.id, `loop${round}`];
        await expectModel(db, model, nodes, probe);
        if (round % 4 === 3) await db.flush();
        if (round % 2 === 1) {
          db.close();
          db = await Engine.open(dir, opts);
          await expectModel(db, model, nodes, probe);
        }
      }
      const st = db.stats();
      expect(st.collections['c']!.segments).toBeGreaterThan(3); // vidages automatiques et explicites
      expect(st.deltaRows).toBeLessThan(150);
      db.close();
    });
  }

  it('collection créée par putMany seul, puis vidée en segment', async () => {
    const opts: EngineOptions = {};
    const dir = new MemoryDir();
    let db = await Engine.open(dir, opts);
    await db.ensureCollection('c', { edges: DEFAULT_EDGE_FIELDS });
    await db.putMany('c', [
      { id: 'a', from: 'x', to: 'y', at: 1 },
      { id: 'b', from: 'y', to: 'z', at: 2 },
    ]);
    expect(await db.neighbors('c', 'x', { depth: 2 })).toEqual(['y', 'z']);
    await db.flush();
    await db.deleteMany('c', ['b']);
    db.close();
    db = await Engine.open(dir, opts);
    expect(await db.neighbors('c', 'x', { depth: 2 })).toEqual(['y']);
    expect(await db.get('c', 'b')).toBeNull();
    // Seul un masque reste dans le delta : le vidage écrit un segment sans arête.
    await db.flush();
    expect(db.stats().collections['c']).toMatchObject({ segments: 2, docs: 1, masks: 1, deltaDocs: 0 });
    db.close();
    db = await Engine.open(dir, opts);
    expect(await db.get('c', 'b')).toBeNull();
    expect(await db.get('c', 'a')).toEqual({ id: 'a', from: 'x', to: 'y', at: 1 });
    db.close();
  });

  for (const key of [null, KEY]) {
    const label = key === null ? 'en clair' : 'chiffré';
    it(`${label} : vidage interrompu avant la publication (écriture d'un segment) : rien n'est perdu`, async () => {
      const dir = new MemoryDir();
      const opts: EngineOptions = { key, blockBytes: 256 };
      let db = await Engine.open(dir, opts);
      const model = new Map<string, EdgeInput>();
      const rng = createRng('panne-a', label);
      const docs = Array.from({ length: 200 }, (_, i) => edge(rng, `d${i}`, 30));
      await db.ensureCollection('c', { edges: DEFAULT_EDGE_FIELDS });
      await db.putMany('c', docs);
      for (const e of docs) model.set(e.id, e);
      const before = (await dir.list()).length;
      dir.writeBudget = 3000;
      await expect(db.flush()).rejects.toThrow();
      dir.writeBudget = null;
      db.close();
      db = await Engine.open(dir, opts);
      expect((await dir.list()).length).toBe(before); // fichiers du vidage interrompu supprimés
      await expectModel(db, model, ['n0', 'n1', 'n2', 'n29'], ['d0', 'd199']);
      await db.flush();
      db.close();
      db = await Engine.open(dir, opts);
      await expectModel(db, model, ['n0', 'n1', 'n2', 'n29'], ['d0', 'd199']);
      db.close();
    });

    it(`${label} : vidage interrompu après la publication : l'ancien journal est purgé à l'ouverture`, async () => {
      const dir = new MemoryDir();
      const model = new Map<string, EdgeInput>();
      const rng = createRng('panne-b', label);
      const crashing: EngineOptions = {
        key,
        blockBytes: 256,
        afterFlushPublish: () => {
          throw new Error('panne simulée après publication');
        },
      };
      let db = await Engine.open(dir, crashing);
      const l = (await db.bulkLoad('c', { edges: DEFAULT_EDGE_FIELDS }));
      const base = Array.from({ length: 300 }, (_, i) => edge(rng, `b${i}`, 30));
      await l.add(base);
      await l.commit();
      for (const e of base) model.set(e.id, e);
      const puts = [...Array.from({ length: 50 }, (_, i) => edge(rng, `n${i}`, 30)), { ...edge(rng, 'b7', 30) }];
      await db.putMany('c', puts);
      await db.deleteMany('c', ['b1', 'b2', 'n3']);
      for (const e of puts) model.set(e.id, e);
      for (const id of ['b1', 'b2', 'n3']) model.delete(id);
      await expect(db.flush()).rejects.toThrow(/panne simulée/);
      db.close();
      const opts: EngineOptions = { ...crashing, afterFlushPublish: undefined };
      db = await Engine.open(dir, opts);
      expect(db.stats().deltaRows).toBe(0); // le journal courant est le nouveau, vide : les lignes sont dans le segment publié
      await expectModel(db, model, ['n0', 'n1', 'n5', 'n29'], ['b1', 'b2', 'b7', 'n3', 'n4']);
      // Écritures après la reprise, dans le nouveau journal.
      await db.putMany('c', [{ id: 'après', from: 'n0', to: 'n1', at: 9 }]);
      model.set('après', { id: 'après', from: 'n0', to: 'n1', at: 9 });
      db.close();
      db = await Engine.open(dir, opts);
      await expectModel(db, model, ['n0', 'n1'], ['après']);
      db.close();
    });
  }

  const journalOf = async (dir: MemoryDir) => (await dir.list()).filter((n) => !n.startsWith('manifest-'))[0]!;

  for (const key of [null, KEY]) {
    const label = key === null ? 'en clair' : 'chiffré';
    it(`${label} : fin de journal interrompue coupée ; trame invalide au milieu, journal manquant ou étranger : CORRUPT`, async () => {
      const dir = new MemoryDir();
      let db = await Engine.open(dir, { key });
      await db.ensureCollection('c', { edges: DEFAULT_EDGE_FIELDS });
      await db.putMany('c', [{ id: 'a', from: 'x', to: 'y', at: 1 }]);
      await db.putMany('c', [{ id: 'b', from: 'y', to: 'z', at: 2 }]);
      db.close();
      const name = await journalOf(dir);
      const full = dir.bytes(name).slice();
      // Dernière trame à moitié écrite (jamais annoncée) : coupée, la base reprend.
      for (const cut of [1, 5, 17]) {
        dir.store(name, full.subarray(0, full.length - cut));
        db = await Engine.open(dir, { key });
        expect(await db.get('c', 'a')).toEqual({ id: 'a', from: 'x', to: 'y', at: 1 });
        expect(await db.get('c', 'b')).toBeNull();
        await db.putMany('c', [{ id: 'c', from: 'z', to: 'x', at: 3 }]);
        db.close();
        db = await Engine.open(dir, { key });
        expect(await db.get('c', 'c')).toEqual({ id: 'c', from: 'z', to: 'x', at: 3 });
        db.close();
      }
      // Octet altéré dans la première trame de données (suivie d'une trame valide) : CORRUPT.
      const bad = full.slice();
      const firstData = full.length - 2 * Math.floor((full.length - 8) / 3); // dans le corps d'une trame du milieu
      bad[firstData]! ^= 0xff;
      dir.store(name, bad);
      await expect(Engine.open(dir, { key })).rejects.toMatchObject({ code: 'CORRUPT' });
      // Trame d'identité altérée : CORRUPT, jamais une coupure silencieuse.
      const id = full.slice();
      id[14]! ^= 0xff;
      dir.store(name, id);
      await expect(Engine.open(dir, { key })).rejects.toMatchObject({ code: 'CORRUPT' });
      // Journal manquant.
      dir.store(name, full);
      await dir.remove(name);
      await expect(Engine.open(dir, { key })).rejects.toMatchObject({ code: 'CORRUPT' });
      // Journal d'une autre base, mis à la place.
      const other = new MemoryDir();
      const o = await Engine.open(other, { key });
      await o.putMany('c', [{ id: 'z', v: 1 }]);
      o.close();
      dir.store(name, other.bytes(await journalOf(other)));
      if (key !== null) await expect(Engine.open(dir, { key })).rejects.toMatchObject({ code: 'CORRUPT' });
      dir.store(name, full);
      db = await Engine.open(dir, { key });
      expect(await db.getMany('c', ['a', 'b'])).toEqual([
        { id: 'a', from: 'x', to: 'y', at: 1 },
        { id: 'b', from: 'y', to: 'z', at: 2 },
      ]);
      db.close();
    });
  }

  it('journal chiffré : aucun identifiant ni contenu en clair sur le disque', async () => {
    const dir = new MemoryDir();
    const db = await Engine.open(dir, { key: KEY });
    await db.putMany('c', [{ id: 'SECRET-ID', from: 'SECRET-A', to: 'SECRET-B', at: 1, note: 'MARQUEUR-CLAIR' }]);
    await db.deleteMany('c', ['SECRET-ID']);
    db.close();
    const latin1 = new TextDecoder('latin1');
    for (const n of await dir.list()) {
      const text = latin1.decode(dir.bytes(n));
      for (const m of ['SECRET-ID', 'SECRET-A', 'MARQUEUR-CLAIR', '"c"']) expect(text, n).not.toContain(m);
    }
  });

  it('écritures refusées : documents invalides', async () => {
    const db = await Engine.open(new MemoryDir(), {});
    await db.ensureCollection('c', { edges: DEFAULT_EDGE_FIELDS });
    await expect(db.putMany('c', [{ id: '', from: 'x', to: 'y', at: 1 }])).rejects.toMatchObject({ code: 'INVALID' });
    await expect(db.putMany('c', [{ id: 'a', from: 'x', at: 1 }])).rejects.toMatchObject({ code: 'INVALID' });
    await expect(db.ensureCollection('c')).rejects.toMatchObject({ code: 'INVALID' }); // déclarée autrement
    await expect(db.putMany('c', [{ id: 'a', from: 'x', to: 'y', at: 0.5 }])).rejects.toMatchObject({ code: 'INVALID' });
    await expect(db.putMany('', [{ id: 'a', from: 'x', to: 'y', at: 1 }])).rejects.toMatchObject({ code: 'INVALID' });
    await db.deleteMany('inconnue', ['a']);
    expect(db.stats().deltaRows).toBe(0);
    db.close();
  });
});

describe('delta borné en octets (deltaMaxBytes)', () => {
  it('gros documents : vidé dès que le texte écrit dépasse le seuil, bien avant deltaMaxRows ; rien de perdu', async () => {
    const dir = new MemoryDir();
    const opts: EngineOptions = { key: KEY, deltaMaxRows: 1_000_000, deltaMaxBytes: 50_000 };
    const db = await Engine.open(dir, opts);
    await db.ensureCollection('docs');
    const pad = 'x'.repeat(2_000);
    for (let i = 0; i < 100; i++) {
      await db.putMany('docs', [{ id: `d${i}`, pad, i }]);
      // Au plus ~25 documents de 2 000 caractères avant un vidage
      expect(db.stats().deltaRows).toBeLessThanOrEqual(25);
    }
    expect(db.stats().collections['docs']!.segments).toBeGreaterThan(1);
    await db.putMany('docs', [{ id: 'reste', pad, i: -1 }]);
    expect(db.stats().deltaRows).toBeGreaterThan(0); // un delta reste à rejouer
    db.close();
    // Seuil plus bas à la réouverture : le journal qui le dépasse est vidé à l'ouverture
    const db2 = await Engine.open(dir, { ...opts, deltaMaxBytes: 1_000 });
    expect(db2.stats().deltaRows).toBe(0);
    for (let i = 0; i < 100; i += 9) expect(await db2.get('docs', `d${i}`)).toEqual({ id: `d${i}`, pad, i });
    expect(await db2.get('docs', 'reste')).toEqual({ id: 'reste', pad, i: -1 });
    db2.close();
    await expect(Engine.open(new MemoryDir(), { deltaMaxBytes: 0 })).rejects.toMatchObject({ code: 'INVALID' });
  });
});
