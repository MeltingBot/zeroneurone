// Chargement en masse par lots (mémoire bornée) : un segment tous les `bulkChunkDocs` documents,
// publiés d'un coup à la validation ; ids en double d'un lot à l'autre ; panne et abandon.

import { describe, expect, it } from 'vitest';
import { createRng, randInt } from '../../generator/rng';
import { DEFAULT_EDGE_FIELDS, Engine, type CommitProgress, type Doc, type EdgeInput, type EngineOptions } from '../../src/engine';
import { MemoryDir } from '../../src/storage/fs';

const KEY = Uint8Array.from({ length: 32 }, (_, i) => (i * 3 + 11) & 0xff);

function edges(seed: string, n: number, nodes: number, ids: (i: number) => string): EdgeInput[] {
  const rng = createRng('bulk', seed);
  return Array.from({ length: n }, (_, i) => ({ id: ids(i), from: `n${randInt(rng, nodes)}`, to: `n${randInt(rng, nodes)}`, at: 1000 * randInt(rng, 300), poids: randInt(rng, 10) }));
}

function neighborsOf(list: EdgeInput[], x: string, w: readonly [number, number]): Set<string> {
  const out = new Set<string>();
  for (const e of list) {
    if (e.at < w[0] || e.at > w[1]) continue;
    if (e.from === x) out.add(e.to);
    if (e.to === x) out.add(e.from);
  }
  return out;
}

describe('Chargement en masse par lots', () => {
  for (const key of [null, KEY]) {
    for (const order of ['croissants', 'mélangés'] as const) {
      it(`${key === null ? 'en clair' : 'chiffré'}, ids ${order} : plusieurs segments, mêmes résultats qu'un seul`, async () => {
        const dir = new MemoryDir();
        const opts: EngineOptions = { key, blockBytes: 256, cacheBytes: 8192, bulkChunkDocs: 250 };
        let db = await Engine.open(dir, opts);
        const list = edges(order, 2000, 120, order === 'croissants' ? (i) => `e${String(i).padStart(5, '0')}` : (i) => `e${(i * 7919) % 2000}-${i}`);
        await db.ensureCollection('c', { edges: DEFAULT_EDGE_FIELDS });
        await db.ensureIndex('c', 'poids');
        const l = await db.bulkLoad('c', { edges: DEFAULT_EDGE_FIELDS });
        for (let i = 0; i < list.length; i += 300) await l.add(list.slice(i, i + 300));
        const r = await l.commit();
        expect(r).toMatchObject({ docs: 2000, segments: 1, nodes: new Set(list.flatMap((e) => [e.from, e.to])).size }); // 8 lots, compactés à la validation
        for (let round = 0; round < 2; round++) {
          for (const w of [
            [-Infinity, Infinity],
            [50_000, 120_000],
          ] as const) {
            for (const x of ['n0', 'n5', 'n77', 'absent']) {
              expect(new Set((await db.adjacent('c', [x], w)).map(([, v]) => v)), `${x}`).toEqual(neighborsOf(list, x, w));
            }
          }
          for (const i of [0, 249, 250, 1999]) expect(await db.get('c', list[i]!.id)).toEqual(list[i]);
          const heavy = list.filter((e) => e.poids === 9).map((e) => e.id).sort();
          const found: string[] = [];
          let after: string | null = null;
          do {
            const page: { docs: Doc[]; next: string | null } = await db.find('c', { where: { poids: 9 }, limit: 37, after });
            found.push(...page.docs.map((d) => d.id));
            after = page.next;
          } while (after !== null);
          expect(found).toEqual(heavy);
          expect(db.stats().collections['c']).toMatchObject({ segments: 1, docs: 2000, masks: 0 });
          db.close();
          db = await Engine.open(dir, opts);
        }
        db.close();
      });
    }
  }

  for (const order of ['croissants', 'mélangés'] as const) {
    it(`id en double d'un lot à l'autre (ids ${order}) : refusé, rien de publié, fichiers supprimés`, async () => {
      const dir = new MemoryDir();
      const db = await Engine.open(dir, { bulkChunkDocs: 100 });
      const before = new Set(await dir.list());
      const list = edges('double', 450, 50, order === 'croissants' ? (i) => `d${String(i).padStart(4, '0')}` : (i) => `d${(i * 37) % 450}`);
      // Doublon dans le 4e lot d'un id du 1er lot (pour les ids croissants, il casse aussi l'ordre).
      list[350] = { ...list[350]!, id: list[10]!.id };
      const l = await db.bulkLoad('c', { edges: DEFAULT_EDGE_FIELDS });
      await expect(
        (async () => {
          await l.add(list);
          await l.commit();
        })(),
      ).rejects.toMatchObject({ code: 'INVALID' });
      await l.abort();
      expect(db.stats().collections['c']).toMatchObject({ segments: 0, docs: 0 });
      const left = (await dir.list()).filter((n) => !before.has(n) && !n.startsWith('manifest-'));
      expect(left).toEqual([]);
      db.close();
    });
  }

  it('avancement de la validation : dernier lot, ses index, fusion des lots, index fusionnés', async () => {
    const dir = new MemoryDir();
    const db = await Engine.open(dir, { key: KEY, blockBytes: 256, bulkChunkDocs: 5000 });
    await db.ensureCollection('d');
    await db.ensurePointIndex('d', 'pos', { x: 'x', y: 'y' });
    await db.ensureIndex('d', 'ville');
    const l = await db.bulkLoad('d');
    const N = 12_000;
    // Les lots complets écrits pendant l'ajout : leur avancement aussi
    const adding: CommitProgress[] = [];
    await l.add(Array.from({ length: N }, (_, i) => ({ id: `e${String(i).padStart(6, '0')}`, x: i % 100, y: Math.floor(i / 100), ville: ['Lyon', 'Lille'][i % 2]! })), { onProgress: (p) => adding.push({ ...p }) });
    expect(adding.filter((p) => p.step === 'write' && p.done === 1)).toHaveLength(2);
    expect(adding.filter((p) => p.step === 'index')).toHaveLength(4);
    const seen: CommitProgress[] = [];
    await l.commit({ onProgress: (p) => seen.push({ ...p }) });
    const steps = [...new Set(seen.map((p) => p.step))];
    expect(steps).toEqual(['write', 'index', 'check', 'merge', 'mergeIndex']);
    // Les ids de tous les lots comparés en une passe, avant de publier
    expect(seen.filter((p) => p.step === 'check').at(-1)).toEqual({ step: 'check', done: N, total: N });
    // Chaque étape avance sans reculer, dans ses bornes ; la fusion relit les 12 000 documents des 3 lots
    for (const step of steps) {
      const of = seen.filter((p) => p.step === step);
      for (let i = 1; i < of.length; i++) expect(of[i]!.done).toBeGreaterThanOrEqual(of[i - 1]!.done);
      for (const p of of) expect(p.done).toBeLessThanOrEqual(p.total);
    }
    expect(seen.filter((p) => p.step === 'merge').at(-1)).toEqual({ step: 'merge', done: N, total: N });
    expect(seen.filter((p) => p.step === 'merge').length).toBeGreaterThan(2);
    expect(seen.find((p) => p.step === 'mergeIndex')!.total).toBe(2);
    expect((await db.find('d', { where: { ville: 'Lyon' }, limit: 1 })).docs).toHaveLength(1);
    db.close();
  });

  it('panne pendant un lot, puis abandon : la base reste à la génération précédente', async () => {
    const dir = new MemoryDir();
    let db = await Engine.open(dir, { key: KEY, blockBytes: 256, bulkChunkDocs: 100 });
    const l = await db.bulkLoad('c', { edges: DEFAULT_EDGE_FIELDS });
    dir.writeBudget = 20_000;
    await expect(l.add(edges('panne', 1000, 40, (i) => `p${String(i).padStart(4, '0')}`))).rejects.toThrow();
    dir.writeBudget = null;
    await l.abort();
    db.close();
    db = await Engine.open(dir, { key: KEY });
    expect(db.stats().collections['c']).toMatchObject({ segments: 0, docs: 0 });
    // Il ne reste que les manifestes et le journal (vide) : aucun fichier de segment.
    expect((await dir.list()).filter((n) => !n.startsWith('manifest-'))).toHaveLength(1);
    db.close();
  });
});
