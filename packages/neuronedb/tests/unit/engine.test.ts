// Moteur de src/ sous Node, sur un répertoire en mémoire : cache borné, manifeste, clés, segment
// d'arêtes, parcours. Les tailles de bloc et de cache sont minuscules pour forcer les lectures à
// cheval sur plusieurs blocs, les évictions et les lots plus grands que l'arène.

import { describe, expect, it } from 'vitest';
import { createRng, randInt } from '../../generator/rng';
import { aesGcm, CHECKSUM } from '../../src/crypto/cipher';
import { sealFileV3 } from '../../src/crypto/blocks';
import { DEFAULT_EDGE_FIELDS, Engine, type EdgeInput } from '../../src/engine';
import { NeuroneDBError, WrongKeyError } from '../../src/errors';
import { buildSymmetricCsr, EdgeBuffer, lowerBound } from '../../src/indexes/adjacency/csr';
import { BlockCache } from '../../src/storage/cache';
import { MemoryDir } from '../../src/storage/fs';
import { FORMAT_VERSION, Manifest } from '../../src/storage/manifest';

const KEY = Uint8Array.from({ length: 32 }, (_, i) => (i * 13 + 5) & 0xff);
const OTHER = Uint8Array.from(KEY, (b) => b ^ 0x5a);

const pattern = (n: number, seed = 1) => Uint8Array.from({ length: n }, (_, i) => (i * 31 + seed * 7) & 0xff);

describe('BlockCache', () => {
  for (const sealed of [false, true]) {
    it(`${sealed ? 'scellé' : 'en clair'} : plages à cheval, plus grandes que l'arène, évictions`, async () => {
      const B = 100;
      const dir = new MemoryDir();
      const plain = pattern(1037);
      const cipher = sealed ? await aesGcm(KEY) : CHECKSUM;
      const f = await dir.open('f', true);
      const bytes = await sealFileV3(cipher, 'f', plain, B);
      f.write(bytes, 0);
      const cache = new BlockCache(2 * B, B); // deux emplacements
      const pf = await cache.add(f, cipher, 'f');
      expect(pf.bytes).toBe(plain.length);
      const rng = createRng('cache', String(sealed));
      for (let t = 0; t < 200; t++) {
        const reads = Array.from({ length: 1 + randInt(rng, 4) }, () => {
          const from = randInt(rng, plain.length);
          const to = from + randInt(rng, plain.length - from + 1);
          return { file: pf, from, to, out: new Uint8Array(to - from), outAt: 0 };
        });
        await cache.read(reads);
        for (const r of reads) expect(r.out).toEqual(plain.subarray(r.from, r.to));
      }
      expect(cache.allocatedBytes).toBeLessThanOrEqual(2 * B + BlockCache.scratchBytes(B, 28)); // arène, plus la zone de travail
      const s = cache.takeStats();
      expect(s.blocksRead).toBeGreaterThan(0);
      expect(s.hits).toBeGreaterThan(0);
    });
  }

  it('mémoire bornée : une lecture de tout un gros fichier ne dépasse pas le budget plus la zone de travail', async () => {
    const B = 1024;
    const dir = new MemoryDir();
    const plain = pattern(300 * B + 17);
    const cipher = await aesGcm(KEY);
    const f = await dir.open('f', true);
    f.write(await sealFileV3(cipher, 'f', plain, B), 0);
    const budget = 64 * B; // 64 emplacements, bien moins que les 301 blocs du fichier
    const cache = new BlockCache(budget, B);
    const pf = await cache.add(f, cipher, 'f');
    const out = new Uint8Array(plain.length);
    await cache.read([{ file: pf, from: 0, to: plain.length, out, outAt: 0 }]);
    expect(out).toEqual(plain);
    expect(cache.allocatedBytes).toBeLessThanOrEqual(budget + BlockCache.scratchBytes(B, 28));
    // Lot de 64 blocs distincts à la fois (un par emplacement) : la zone de travail reste à 16 blocs.
    const many = Array.from({ length: 64 }, (_, i) => ({ file: pf, from: (4 * i + 1) * B, to: (4 * i + 1) * B + 10, out: new Uint8Array(10), outAt: 0 }));
    await cache.read(many);
    for (const r of many) expect(r.out).toEqual(plain.subarray(r.from, r.to));
    expect(cache.allocatedBytes).toBeLessThanOrEqual(budget + BlockCache.scratchBytes(B, 28));
  });

  for (const sealed of [false, true]) it(`${sealed ? 'scellé' : 'en clair'} : bloc altéré, CORRUPT, et le cache reste utilisable`, async () => {
    const B = 64;
    const dir = new MemoryDir();
    const plain = pattern(300);
    const cipher = sealed ? await aesGcm(KEY) : CHECKSUM;
    const f = await dir.open('f', true);
    const bytes = await sealFileV3(cipher, 'f', plain, B);
    bytes[B + cipher.nonceBytes + cipher.tagBytes + 20]! ^= 1; // dans le bloc 1
    f.write(bytes, 0);
    const cache = new BlockCache(4 * B, B);
    const pf = await cache.add(f, cipher, 'f');
    await expect(cache.read([{ file: pf, from: B, to: B + 10, out: new Uint8Array(10), outAt: 0 }])).rejects.toMatchObject({ code: 'CORRUPT' });
    const out = new Uint8Array(B);
    await cache.read([{ file: pf, from: 0, to: B, out, outAt: 0 }]);
    expect(out).toEqual(plain.subarray(0, B));
  });
});

describe('Manifest', () => {
  for (const key of [null, KEY]) {
    const label = key === null ? 'en clair' : 'chiffré';
    it(`${label} : générations alternées, écriture interrompue, emplacement corrompu`, async () => {
      const dir = new MemoryDir();
      const m = await Manifest.create<{ v: number }>(dir, key);
      await m.publish({ v: 1 });
      await m.publish({ v: 2 });
      expect((await Manifest.open<{ v: number }>(dir, key))!.body).toEqual({ v: 2 });
      // Panne au milieu de la génération 3 : la 2 reste lisible.
      dir.writeBudget = 20;
      await expect(m.publish({ v: 3 })).rejects.toThrow();
      dir.writeBudget = null;
      const back = (await Manifest.open<{ v: number }>(dir, key))!;
      expect(back.body).toEqual({ v: 2 });
      expect(back.manifest.currentGeneration).toBe(2);
      // On repart de la génération 2 : la 3 réécrit l'emplacement interrompu.
      await back.manifest.publish({ v: 3 });
      expect((await Manifest.open<{ v: number }>(dir, key))!.body).toEqual({ v: 3 });
      // Un octet altéré dans le plus récent : on retombe sur l'autre.
      const slot = dir.bytes('manifest-1');
      slot[slot.length - 5]! ^= 1;
      expect((await Manifest.open<{ v: number }>(dir, key))!.body).toEqual({ v: 2 });
      dir.bytes('manifest-0')[dir.bytes('manifest-0').length - 5]! ^= 1;
      await expect(Manifest.open(dir, key)).rejects.toMatchObject({ code: 'CORRUPT' });
    });
  }

  it('mauvaise clé, clé absente, clé en trop', async () => {
    const dir = new MemoryDir();
    await (await Manifest.create(dir, KEY)).publish({});
    await expect(Manifest.open(dir, OTHER)).rejects.toBeInstanceOf(WrongKeyError);
    await expect(Manifest.open(dir, null)).rejects.toBeInstanceOf(WrongKeyError);
    const plain = new MemoryDir();
    await (await Manifest.create(plain, null)).publish({});
    await expect(Manifest.open(plain, KEY)).rejects.toBeInstanceOf(WrongKeyError);
  });

  it('base vide : null ; format plus récent : FORMAT', async () => {
    const dir = new MemoryDir();
    expect(await Manifest.open(dir, null)).toBeNull();
    // Une base écrite par un moteur plus récent
    await (await Manifest.create(dir, null, FORMAT_VERSION + 1)).publish({});
    await expect(Manifest.open(dir, null)).rejects.toMatchObject({ code: 'FORMAT' });
  });
});

/** Graphe aléatoire à graine fixe, avec un nœud très connecté et des horodatages égaux. */
function randomGraph(seed: string, nodes: number, edges: number): EdgeInput[] {
  const rng = createRng('graph', seed);
  const out: EdgeInput[] = [];
  for (let i = 0; i < edges; i++) {
    const hub = randInt(rng, 5) === 0;
    out.push({ id: `e${i}`, from: hub ? 'hub' : `n${randInt(rng, nodes)}`, to: `n${randInt(rng, nodes)}`, at: 1_000 * randInt(rng, 400) + randInt(rng, 3) * 500 });
  }
  return out;
}

/** Référence : `expand` du prototype, sur un CSR en mémoire (même construction, même ordre). */
function reference(edges: EdgeInput[]) {
  const ids = new Map<string, number>();
  const names: string[] = [];
  const intern = (s: string) => {
    let id = ids.get(s);
    if (id === undefined) (id = names.length), ids.set(s, id), names.push(s);
    return id;
  };
  const buf = new EdgeBuffer();
  for (const e of edges) buf.push(intern(e.from), intern(e.to), e.at);
  const g = buildSymmetricCsr(names.length, buf);
  return (frontier: string[], w: readonly [number, number]): [string, string][] => {
    const out: [string, string][] = [];
    const all = w[0] <= g.minKey && w[1] >= g.maxKey;
    for (const name of frontier) {
      const u = ids.get(name);
      if (u === undefined) continue;
      const seen = new Set<number>();
      for (let i = all ? g.offsets[u]! : lowerBound(g, u, w[0]); i < g.offsets[u + 1]!; i++) {
        if (!all && g.t[i]! > w[1]) break;
        const v = g.nbr[i]!;
        if (seen.has(v)) continue;
        seen.add(v);
        out.push([name, names[v]!]);
      }
    }
    return out;
  };
}

/** Voisinage naïf, par ensembles, à partir des arêtes brutes (indépendant du CSR). */
function naiveNeighbors(edges: EdgeInput[], start: string, depth: number, w: readonly [number, number]): Set<string> {
  const adj = new Map<string, Set<string>>();
  for (const e of edges) {
    if (e.at < w[0] || e.at > w[1]) continue;
    for (const [a, b] of [
      [e.from, e.to],
      [e.to, e.from],
    ] as const) {
      if (!adj.has(a)) adj.set(a, new Set());
      adj.get(a)!.add(b);
    }
  }
  const seen = new Set([start]);
  let frontier = [start];
  for (let d = 0; d < depth; d++) {
    const next: string[] = [];
    for (const u of frontier) for (const v of adj.get(u) ?? []) if (!seen.has(v)) (seen.add(v), next.push(v));
    frontier = next;
  }
  seen.delete(start);
  return seen;
}

describe('Engine', () => {
  const edges = randomGraph('e1', 300, 6000);
  const ref = reference(edges);
  const windows: [number, number][] = [
    [-Infinity, Infinity],
    [50_000, 120_000],
    [200_500, 200_500],
    [399_999, 500_000],
  ];

  for (const [key, nameCacheEntries] of [
    [null, 16],
    [KEY, 16],
    [KEY, 0],
    [KEY, 1 << 16],
  ] as const) {
    it(`${key === null ? 'en clair' : 'chiffré'}, cache d'identifiants de ${nameCacheEntries} : adjacent et neighbors identiques à la référence, avant et après réouverture`, async () => {
      const dir = new MemoryDir();
      // Blocs de 256 octets et 8 Kio de cache : plages à cheval, évictions, lots plus grands que l'arène.
      const opts = { key, cacheBytes: 8192, blockBytes: 256, nameCacheEntries };
      let db = await Engine.open(dir, opts);
      const loader = (await db.bulkLoad('calls', { edges: DEFAULT_EDGE_FIELDS }));
      for (let i = 0; i < edges.length; i += 1000) await loader.add(edges.slice(i, i + 1000));
      expect(await loader.commit()).toEqual({ nodes: new Set(edges.flatMap((e) => [e.from, e.to])).size, docs: edges.length, segments: 1 });
      const frontier = ['hub', 'n0', 'inconnu', 'n17', 'n0', 'n299', ...Array.from({ length: 50 }, (_, i) => `n${(i * 7) % 300}`)];
      for (let round = 0; round < 2; round++) {
        for (const w of windows) expect(await db.adjacent('calls', frontier, w)).toEqual(ref(frontier, w));
        expect(ref(frontier, windows[0]!).length).toBeGreaterThan(1000);
        expect(ref(frontier, windows[1]!).length).toBeGreaterThan(100);
        for (const [start, depth, w] of [
          ['n3', 2, windows[1]!],
          ['hub', 1, windows[0]!],
          ['n42', 3, windows[1]!],
        ] as const) {
          const got = await db.neighbors('calls', start, { depth, window: w });
          expect(new Set(got)).toEqual(naiveNeighbors(edges, start, depth, w));
          expect(got.length).toBe(new Set(got).size);
        }
        for (const i of [0, 1, 777, edges.length - 1]) expect(await db.get('calls', edges[i]!.id)).toEqual(edges[i]);
        expect(await db.get('calls', 'absent')).toBeNull();
        expect(await db.get('calls', '')).toBeNull();
        const st = db.stats();
        expect(st.cachedNames).toBeLessThanOrEqual(nameCacheEntries);
        expect(st.cache.blocksRead).toBeGreaterThan(st.cacheAllocatedBytes / 256); // plus de blocs lus que d'emplacements : évictions
        expect(st.cacheAllocatedBytes).toBeLessThanOrEqual(8192 + BlockCache.scratchBytes(256, 64)); // budget et zone de travail
        expect(st.encrypted).toBe(key !== null);
        db.close();
        db = await Engine.open(dir, opts);
      }
      expect(await db.neighbors('calls', 'inconnu', { depth: 2 })).toEqual([]);
      expect(await db.neighbors('calls', 'n3', { depth: 2, limit: 5 })).toHaveLength(5);
      db.close();
      await expect(db.adjacent('calls', ['n0'])).rejects.toMatchObject({ code: 'CLOSED' });
    });
  }

  it('chiffré : aucun identifiant ni horodatage en clair sur le disque, noms opaques, mauvaise clé', async () => {
    const dir = new MemoryDir();
    const db = await Engine.open(dir, { key: KEY, blockBytes: 512 });
    const l = (await db.bulkLoad('calls', { edges: DEFAULT_EDGE_FIELDS }));
    await l.add([{ id: 'ID-SECRET', from: '+33612345678', to: 'MARQUEUR-SECRET', at: 1_700_000_000_000 }]);
    await l.commit();
    db.close();
    const names = await dir.list();
    expect(names.every((n) => /^manifest-[01]$|^[0-9a-f]{16}$/.test(n))).toBe(true);
    const latin1 = new TextDecoder('latin1');
    for (const n of names) {
      const text = latin1.decode(dir.bytes(n));
      expect(text).not.toContain('MARQUEUR-SECRET');
      expect(text).not.toContain('ID-SECRET');
      expect(text).not.toContain('33612345678');
      expect(text).not.toContain('calls');
    }
    await expect(Engine.open(dir, { key: OTHER })).rejects.toBeInstanceOf(WrongKeyError);
    await expect(Engine.open(dir, {})).rejects.toBeInstanceOf(WrongKeyError);
    const again = await Engine.open(dir, { key: KEY });
    expect(await again.adjacent('calls', ['MARQUEUR-SECRET'])).toEqual([['MARQUEUR-SECRET', '+33612345678']]);
    expect(await again.get('calls', 'ID-SECRET')).toEqual({ id: 'ID-SECRET', from: '+33612345678', to: 'MARQUEUR-SECRET', at: 1_700_000_000_000 });
    again.close();
  });

  it('chargement interrompu : la base reste à la génération précédente, les fichiers orphelins sont supprimés', async () => {
    const dir = new MemoryDir();
    let db = await Engine.open(dir, { key: KEY, blockBytes: 256 });
    const a = (await db.bulkLoad('a', { edges: DEFAULT_EDGE_FIELDS }));
    await a.add(edges.slice(0, 500));
    await a.commit();
    const before = new Set(await dir.list());
    const b = (await db.bulkLoad('b', { edges: DEFAULT_EDGE_FIELDS }));
    await b.add(edges);
    dir.writeBudget = 30_000; // panne au milieu des fichiers du segment « b »
    await expect(b.commit()).rejects.toThrow();
    dir.writeBudget = null;
    db.close();
    db = await Engine.open(dir, { key: KEY });
    // « b » reste déclarée (la déclaration est publiée avant le chargement), sans aucun document.
    expect(db.stats().collections['b']).toMatchObject({ segments: 0, docs: 0 });
    expect(db.stats().collections['a']).toMatchObject({ segments: 1, docs: 500 });
    expect(new Set(await dir.list())).toEqual(before);
    expect(await db.adjacent('a', ['hub'])).toEqual(reference(edges.slice(0, 500))(['hub'], [-Infinity, Infinity]));
    db.close();
  });

  it('get : toutes les arêtes relues par id (boucles, triplets en double, ids non triés)', async () => {
    const edges: EdgeInput[] = [
      ...randomGraph('get', 40, 2000).map((e, i) => ({ ...e, id: `z${(i * 7919) % 2000}-${i}` })),
      { id: 'boucle', from: 'n1', to: 'n1', at: 5_000 },
      { id: 'double-a', from: 'n2', to: 'n3', at: 7_000 },
      { id: 'double-b', from: 'n2', to: 'n3', at: 7_000 },
      { id: 'idé-😀', from: 'nœud-é', to: '日本語', at: 9_000 },
      { id: 'zz-ascii-après', from: 'nœud-é', to: 'n4', at: 9_500 },
    ];
    for (const key of [null, KEY]) {
      const dir = new MemoryDir();
      let db = await Engine.open(dir, { key, blockBytes: 256, cacheBytes: 4096 });
      const l = (await db.bulkLoad('c', { edges: DEFAULT_EDGE_FIELDS }));
      await l.add(edges);
      await l.commit();
      db.close();
      db = await Engine.open(dir, { key, blockBytes: 256, cacheBytes: 4096 });
      for (const e of edges) expect(await db.get('c', e.id)).toEqual(e);
      expect(new Set((await db.adjacent('c', ['nœud-é'])).map(([, v]) => v))).toEqual(new Set(['日本語', 'n4']));
      db.close();
    }
  });

  it('cache alloué au fur et à mesure : une petite base ne réserve pas tout le budget', async () => {
    const db = await Engine.open(new MemoryDir(), { key: KEY }); // budget par défaut : 64 Mio
    const l = await db.bulkLoad('c', { edges: DEFAULT_EDGE_FIELDS });
    await l.add(edges.slice(0, 2000));
    await l.commit();
    await db.adjacent('c', ['hub', 'n1', 'n2']);
    const st = db.stats();
    expect(st.cacheBudgetBytes).toBe(64 * 2 ** 20);
    expect(st.cacheAllocatedBytes).toBeLessThan(4 * 2 ** 20);
    db.close();
  });

  it('erreurs typées', async () => {
    const db = await Engine.open(new MemoryDir());
    await expect(db.bulkLoad('')).rejects.toBeInstanceOf(NeuroneDBError);
    const l = (await db.bulkLoad('c', { edges: DEFAULT_EDGE_FIELDS }));
    await expect(db.bulkLoad('c', { edges: DEFAULT_EDGE_FIELDS })).rejects.toThrow(/déjà/);
    await expect(l.add([{ id: 'x', from: 'a', to: 'b', at: 1.5 }])).rejects.toThrow(/Horodatage/);
    await expect(l.add([{ id: 'x', from: 'a', to: 'b', at: 9e15 }])).rejects.toThrow(/Horodatage/); // au-delà des dates de JavaScript
    await expect(l.add([{ id: 'x', from: '', to: 'b', at: 1 }])).rejects.toThrow(/Arête/);
    await expect(l.add([{ id: '', from: 'a', to: 'b', at: 1 }])).rejects.toThrow(/id/);
    expect(l.count).toBe(0);
    await l.add([{ id: 'x', from: 'a', to: 'b', at: 1 }]);
    await l.commit();
    const dup = (await db.bulkLoad('d', { edges: DEFAULT_EDGE_FIELDS }));
    await dup.add([{ id: 'same', from: 'a', to: 'b', at: 1 }, { id: 'same', from: 'b', to: 'c', at: 2 }]);
    await expect(dup.commit()).rejects.toMatchObject({ code: 'INVALID' });
    await expect(db.adjacent('autre', ['a'])).rejects.toMatchObject({ code: 'INVALID' });
    await expect(db.adjacent('c', ['a'], [5, 1])).rejects.toMatchObject({ code: 'INVALID' });
    await expect(Engine.open(new MemoryDir(), { key: new Uint8Array(3) })).rejects.toMatchObject({ code: 'INVALID' });
    db.close();
  });
});
