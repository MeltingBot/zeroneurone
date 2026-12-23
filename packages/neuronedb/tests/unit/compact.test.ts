// Compaction : segments de vidage et de chargement réunis en un seul, versions masquées écartées.
// Référence : le modèle logique (voisins, parcours, get, find), avant et après réouverture.

import { describe, expect, it } from 'vitest';
import { createRng, randInt } from '../../generator/rng';
import { DEFAULT_EDGE_FIELDS, Engine, type Doc, type EngineOptions } from '../../src/engine';
import { MemoryDir } from '../../src/storage/fs';
import { FILE_ROLES } from '../../src/storage/segment';

const KEY = Uint8Array.from({ length: 32 }, (_, i) => (i * 17 + 9) & 0xff);


type Win = readonly [number, number];

function neighborsOf(model: Map<string, Doc>, x: string, w: Win): Set<string> {
  const out = new Set<string>();
  for (const e of model.values()) {
    const at = typeof e.at === 'number' ? e.at : Infinity;
    if (at < w[0] || at > w[1]) continue;
    if (e.from === x) out.add(e.to as string);
    if (e.to === x) out.add(e.from as string);
  }
  return out;
}

async function expectModel(db: Engine, model: Map<string, Doc>, nodes: string[]): Promise<void> {
  for (const w of [
    [-Infinity, Infinity],
    [100_000, 250_000],
  ] as const) {
    for (const x of nodes) expect(new Set((await db.adjacent('c', [x], w)).map(([, v]) => v)), `${x} ${w}`).toEqual(neighborsOf(model, x, w));
  }
  const ids = [...model.keys()];
  const got = await db.getMany('c', ids);
  ids.forEach((id, i) => expect(got[i], id).toEqual(model.get(id)));
  expect(await db.get('c', 'supprimé-jamais-là')).toBeNull();
  const heavy = [...model.values()].filter((d) => d.kind === 'b').map((d) => d.id).sort();
  const found: string[] = [];
  let after: string | null = null;
  do {
    const page: { docs: Doc[]; next: string | null } = await db.find('c', { where: { kind: 'b' }, limit: 41, after });
    found.push(...page.docs.map((d) => d.id));
    after = page.next;
  } while (after !== null);
  expect(found).toEqual(heavy);
  expect(db.stats().collections['c']!.docs).toBe(model.size);
}

function edge(rng: () => number, id: string): Doc {
  const d: Doc = { id, from: `n${randInt(rng, 50)}`, to: `n${randInt(rng, 50)}`, kind: ['a', 'b', 'c'][randInt(rng, 3)]! };
  if (randInt(rng, 6) !== 0) d.at = 1000 * randInt(rng, 400); // un sur six sans date
  return d;
}

describe('Compaction', () => {
  for (const key of [null, KEY]) {
    it(`${key === null ? 'en clair' : 'chiffré'} : masques, boucles, triplets en double, arêtes sans date, réunis en un segment`, async () => {
      const rng = createRng('compact', key === null ? 'clair' : 'clé');
      const dir = new MemoryDir();
      const opts: EngineOptions = { key, blockBytes: 256, cacheBytes: 8192, deltaMaxRows: 90, maxSegments: 1000, bulkChunkDocs: 400 };
      let db = await Engine.open(dir, opts);
      await db.ensureCollection('c', { edges: DEFAULT_EDGE_FIELDS });
      await db.ensureIndex('c', 'kind');
      const model = new Map<string, Doc>();
      const l = await db.bulkLoad('c', { edges: DEFAULT_EDGE_FIELDS });
      const base = Array.from({ length: 1000 }, (_, i) => edge(rng, `b${String(i).padStart(4, '0')}`));
      await l.add(base);
      await l.commit();
      for (const d of base) model.set(d.id, d);
      let fresh = 0;
      for (let round = 0; round < 6; round++) {
        const ids = [...model.keys()];
        const puts = [...Array.from({ length: 40 }, () => edge(rng, `p${fresh++}`)), ...Array.from({ length: 30 }, () => edge(rng, ids[randInt(rng, ids.length)]!))];
        puts.push({ id: `loop${round}`, from: 'n3', to: 'n3', at: 5000 * round, kind: 'b' });
        const twin = model.get(ids[randInt(rng, ids.length)]!)!;
        puts.push({ ...twin, id: `twin${round}` });
        await db.putMany('c', puts);
        for (const d of puts) model.set(d.id, d);
        const now = [...model.keys()];
        const dels = [...Array.from({ length: 20 }, () => now[randInt(rng, now.length)]!), `twin${round}`];
        await db.deleteMany('c', dels);
        for (const id of dels) model.delete(id);
      }
      expect(db.stats().collections['c']!.segments).toBeGreaterThan(4);
      const nodes = ['n0', 'n3', 'n7', 'n49', 'absent'];
      await expectModel(db, model, nodes);
      await db.compact('c');
      expect(db.stats().collections['c']).toMatchObject({ segments: 1, masks: 0, deltaDocs: 0 });
      expect(db.stats().deltaRows).toBe(0);
      // L'index fusionné n'a plus d'entrée pour les versions masquées : une entrée par document (un « kind » chacun).
      const internal = db as unknown as { colls: Map<string, { segments: { indexes: Map<string, { count: number }> }[] }> };
      expect(internal.colls.get('c')!.segments[0]!.indexes.get('field:kind')!.count).toBe(model.size);
      await expectModel(db, model, nodes);
      db.close();
      db = await Engine.open(dir, opts);
      await expectModel(db, model, nodes);
      // Écritures après la compaction, puis nouvelle compaction.
      await db.putMany('c', [edge(rng, 'après-1'), edge(rng, base[5]!.id)]);
      model.set('après-1', (await db.get('c', 'après-1'))!);
      model.set(base[5]!.id, (await db.get('c', base[5]!.id))!);
      await db.deleteMany('c', [base[6]!.id]);
      model.delete(base[6]!.id);
      await db.compact('c');
      await expectModel(db, model, nodes);
      // Les fichiers des anciens segments sont supprimés : il ne reste que le segment, son index et les manifestes.
      expect((await dir.list()).length).toBe(2 + 1 + FILE_ROLES.length + 2 + 3); // manifestes, journal, segment, son index inverse (format 13), index
      db.close();
    });
  }

  it('compaction par niveaux : la base reste intacte, les masques passent de fusion en fusion', async () => {
    const rng = createRng('niveaux');
    const dir = new MemoryDir();
    const opts: EngineOptions = { deltaMaxRows: 20, maxSegments: 3, bulkChunkDocs: 100_000 };
    let db = await Engine.open(dir, opts);
    await db.ensureCollection('c', { edges: DEFAULT_EDGE_FIELDS });
    await db.ensureIndex('c', 'kind');
    const model = new Map<string, Doc>();
    const base = Array.from({ length: 800 }, (_, i) => edge(rng, `b${String(i).padStart(3, '0')}`));
    const l = await db.bulkLoad('c', { edges: DEFAULT_EDGE_FIELDS });
    await l.add(base);
    await l.commit();
    for (const d of base) model.set(d.id, d);
    type Internal = { colls: Map<string, { segments: { meta: { id: string; docs: number } }[] }> };
    const segs = () => (db as unknown as Internal).colls.get('c')!.segments;
    const baseId = segs()[0]!.meta.id;
    let maxSeen = 0;
    for (let i = 0; i < 40; i++) {
      // Nouveaux documents, retouches et suppressions de documents de la base (masques sur la base).
      const ids = [...model.keys()];
      const puts = [...Array.from({ length: 12 }, (_, j) => edge(rng, `a${i}-${j}`)), ...Array.from({ length: 4 }, () => edge(rng, ids[randInt(rng, ids.length)]!))];
      await db.putMany('c', puts);
      for (const d of puts) model.set(d.id, d);
      const dels = Array.from({ length: 3 }, () => ids[randInt(rng, ids.length)]!).filter((id) => model.has(id));
      await db.deleteMany('c', dels);
      for (const id of dels) model.delete(id);
      maxSeen = Math.max(maxSeen, segs().length);
      expect(segs()[0]!.meta.id).toBe(baseId); // jamais réécrite automatiquement
      if (i % 10 === 9) {
        await expectModel(db, model, ['n0', 'n1', 'n7', 'n49']);
        db.close();
        db = await Engine.open(dir, opts);
        await expectModel(db, model, ['n0', 'n1', 'n7', 'n49']);
      }
    }
    // Sans compaction par niveaux, plus de 40 segments ; avec, quelques-uns par niveau.
    expect(maxSeen).toBeLessThan(12);
    await db.compact('c');
    expect(segs().length).toBe(1);
    await expectModel(db, model, ['n0', 'n1', 'n7', 'n49']);
    db.close();
  });

  it('compaction par niveaux : vidages plus petits que deltaMaxRows, le segment fusionné monte d’un niveau', async () => {
    // Vidages de 30 documents (deltaMaxRows 100) : quatre font un segment de 120, au niveau 1. Il n'est
    // plus réécrit avant que quatre segments de ce niveau soient réunis (auparavant : refusionné avec les
    // trois vidages suivants, tant qu'il restait sous deltaMaxRows·maxSegments, d'où un coût quadratique).
    const db = await Engine.open(new MemoryDir(), { deltaMaxRows: 100, maxSegments: 4 });
    type Internal = { colls: Map<string, { segments: { meta: { id: string; docs: number } }[] }> };
    const segs = () => (db as unknown as Internal).colls.get('s')!.segments;
    const flushOf = async (k: number) => {
      await db.putMany('s', Array.from({ length: 30 }, (_, i) => ({ id: `d${k}-${i}`, v: i })));
      await db.flush();
    };
    for (let k = 0; k < 4; k++) await flushOf(k);
    expect(segs().map((x) => x.meta.docs)).toEqual([120]);
    const first = segs()[0]!.meta.id;
    for (let k = 4; k < 16; k++) {
      await flushOf(k);
      if (k < 15) expect(segs()[0]!.meta.id).toBe(first);
    }
    // Quatre segments de 120 : réunis en un de 480, au niveau 2
    expect(segs().map((x) => x.meta.docs)).toEqual([480]);
    expect((await db.scan('s', { limit: 1000 })).docs).toHaveLength(480);
    db.close();
  });

  it('documents simples ; collection entièrement supprimée', async () => {
    const dir = new MemoryDir();
    const opts: EngineOptions = { key: KEY, deltaMaxRows: 10 };
    let db = await Engine.open(dir, opts);
    const docs: Doc[] = Array.from({ length: 35 }, (_, i) => ({ id: `d${i}`, v: i, nested: { a: [i, 'x'] } }));
    await db.putMany('s', docs);
    await db.deleteMany('s', ['d3', 'd20']);
    await db.compact('s');
    expect(db.stats().collections['s']).toMatchObject({ segments: 1, docs: 33, masks: 0 });
    expect(await db.get('s', 'd4')).toEqual(docs[4]);
    expect(await db.get('s', 'd3')).toBeNull();
    await db.deleteMany(
      's',
      docs.map((d) => d.id),
    );
    await db.compact('s');
    // Plus rien de vivant : aucun segment
    expect(db.stats().collections['s']).toMatchObject({ segments: 0, docs: 0, masks: 0 });
    db.close();
    db = await Engine.open(dir, opts);
    expect(await db.get('s', 'd4')).toBeNull();
    db.close();
  });

  it('panne pendant la compaction : la base reste dans son état précédent', async () => {
    const rng = createRng('panne');
    const dir = new MemoryDir();
    const opts: EngineOptions = { key: KEY, blockBytes: 256, deltaMaxRows: 50, maxSegments: 1000 };
    let db = await Engine.open(dir, opts);
    await db.ensureCollection('c', { edges: DEFAULT_EDGE_FIELDS });
    await db.ensureIndex('c', 'kind');
    const model = new Map<string, Doc>();
    for (let i = 0; i < 5; i++) {
      const puts = Array.from({ length: 50 }, (_, j) => edge(rng, `x${i}-${j}`));
      await db.putMany('c', puts);
      for (const d of puts) model.set(d.id, d);
    }
    await db.deleteMany('c', ['x0-1', 'x2-7']);
    model.delete('x0-1');
    model.delete('x2-7');
    await db.flush();
    const before = new Set(await dir.list());
    dir.writeBudget = 4000;
    await expect(db.compact('c')).rejects.toThrow();
    dir.writeBudget = null;
    db.close();
    db = await Engine.open(dir, opts);
    expect(new Set(await dir.list())).toEqual(before);
    await expectModel(db, model, ['n0', 'n10']);
    await db.compact('c');
    await expectModel(db, model, ['n0', 'n10']);
    db.close();
  });
});

describe('compaction : arêtes de même triplet dont l’une est supprimée', () => {
  // Un masque saute une entrée de son triplet (nœud, voisin, date), pas forcément celle de l'arête
  // supprimée : les deux arêtes vivantes gardent chacune leur entrée, et leur sens.
  for (const gone of ['b', 'a', 'c'] as const) {
    it(`deux arêtes vivantes de n1 vers n2 à la même date, ${gone} supprimée : sens et sous-graphe exacts`, async () => {
      const db = await Engine.open(new MemoryDir(), { deltaMaxRows: 1000 });
      await db.ensureCollection('e', { edges: DEFAULT_EDGE_FIELDS });
      await db.putMany('e', ['a', 'b', 'c'].map((id) => ({ id, from: 'n1', to: 'n2', at: 5000 })));
      await db.flush();
      await db.deleteMany('e', [gone]);
      await db.flush();
      await db.compact('e');
      const live = ['a', 'b', 'c'].filter((x) => x !== gone);
      expect(await db.edgesAmong('e', ['n1', 'n2'])).toEqual(live);
      const out = await db.histogram('e', 'n1', { buckets: 1, direction: 'out' });
      const inn = await db.histogram('e', 'n1', { buckets: 1, direction: 'in' });
      expect([out.counts[0], inn.counts[0]]).toEqual([2, 0]);
      db.close();
    });
  }
});
