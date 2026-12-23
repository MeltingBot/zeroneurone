// Place des suppressions et des réécritures, rendue sans compaction explicite :
// - journal surtout mort (documents écrits puis supprimés ou réécrits dans le delta) : vidé ;
// - segment dont la moitié des lignes est supprimée : réécrit sans elles ;
// - en dessous des seuils, rien n'est réécrit ;
// - les données lues restent celles du modèle, avant et après réouverture, graphe compris.

import { describe, expect, it } from 'vitest';
import { createRng, randInt } from '../../generator/rng';
import { Engine, type Doc } from '../../src/engine';
import { MemoryDir } from '../../src/storage/fs';

const KEY = new Uint8Array(32).fill(3);
const id = (i: number) => `n${String(i).padStart(5, '0')}`;
const docs = (n: number, from = 0) => Array.from({ length: n }, (_, i) => ({ id: id(from + i), label: `Nœud ${from + i}`, notes: 'x'.repeat(300) }));

async function open(dir: MemoryDir) {
  const db = await Engine.open(dir, { key: KEY } as never);
  await db.ensureCollection('c');
  await db.ensureIndex('c', 'label');
  return db;
}

describe('place des suppressions', () => {
  it('écrits puis supprimés dans le delta : le journal est vidé', async () => {
    const dir = new MemoryDir();
    const db = await open(dir);
    const empty = dir.usedBytes;
    await db.putMany('c', docs(2000));
    expect(dir.usedBytes).toBeGreaterThan(empty + 500_000);
    await db.deleteMany('c', docs(2000).map((d) => d.id));
    expect(dir.usedBytes).toBeLessThan(empty + 20_000);
    db.close();
  });

  it('journal mort laissé par une version d’avant : rendu à la réouverture', async () => {
    const dir = new MemoryDir();
    let db = await open(dir);
    const empty = dir.usedBytes;
    // Comportement d'avant : pas de vidage d'un journal mort
    (db as unknown as { journalMostlyDead: () => boolean }).journalMostlyDead = () => false;
    await db.putMany('c', docs(2000));
    await db.deleteMany('c', docs(2000).map((d) => d.id));
    expect(dir.usedBytes).toBeGreaterThan(empty + 500_000);
    db.close();
    // Stockage plein : la base s'ouvre quand même, la place reste
    dir.quotaBytes = dir.usedBytes;
    db = await open(dir);
    expect((await db.scan('c', { limit: 10 })).docs).toEqual([]);
    db.close();
    dir.quotaBytes = null;
    db = await open(dir);
    expect(dir.usedBytes).toBeLessThan(empty + 20_000);
    expect((await db.scan('c', { limit: 10 })).docs).toEqual([]);
    await db.putMany('c', docs(3));
    db.close();
    db = await open(dir);
    expect((await db.scan('c', { limit: 10 })).docs.map((d) => d.id)).toEqual(docs(3).map((d) => d.id));
    db.close();
  });

  it('réécrits souvent dans le delta : le journal ne garde pas chaque version', async () => {
    const dir = new MemoryDir();
    const db = await open(dir);
    const base = docs(100);
    await db.putMany('c', base);
    for (let k = 0; k < 40; k++) await db.putMany('c', base.map((d) => ({ ...d, label: `${d.label} v${k}` })));
    // 4 100 versions écrites : sans vidage le journal en garderait ~1,3 Mo. Restent de petits segments
    // remplacés depuis (sous RECLAIM_ROWS), que la fusion par niveaux reprend par maxSegments.
    expect(dir.usedBytes).toBeLessThan(700_000);
    expect((await db.get('c', id(7)))?.label).toBe('Nœud 7 v39');
    db.close();
  });

  it('vidés en segment puis supprimés : le segment est réécrit sans eux, rien avant le seuil', async () => {
    const dir = new MemoryDir();
    let db = await open(dir);
    await db.putMany('c', docs(2000));
    await db.flush();
    const full = dir.usedBytes;
    // Un tiers : en dessous de la moitié, le segment reste
    await db.deleteMany('c', docs(600).map((d) => d.id));
    expect(dir.usedBytes).toBeGreaterThan(full * 0.9);
    // La moitié et plus : réécrit
    await db.deleteMany('c', docs(800, 600).map((d) => d.id));
    expect(dir.usedBytes).toBeLessThan(full * 0.55);
    const want = docs(600, 1400).map((d) => d.id);
    expect((await db.scan('c', { limit: 5000 })).docs.map((d) => d.id)).toEqual(want);
    expect((await db.find('c', { where: { label: 'Nœud 1500' } })).docs.map((d) => d.id)).toEqual([id(1500)]);
    expect((await db.find('c', { where: { label: 'Nœud 10' } })).docs).toEqual([]);
    db.close();
    db = await open(dir);
    expect((await db.scan('c', { limit: 5000 })).docs.map((d) => d.id)).toEqual(want);
    db.close();
  });

  it('tous supprimés, même peu nombreux : la collection reste, sans aucun segment ni fichier', async () => {
    const dir = new MemoryDir();
    let db = await open(dir);
    const empty = (await dir.list()).length;
    // Peu de documents (sous le seuil de réécriture), vidés en deux segments
    await db.putMany('c', docs(100));
    await db.flush();
    await db.putMany('c', docs(50, 100));
    await db.flush();
    expect((await dir.list()).length).toBeGreaterThan(empty + 20);
    await db.deleteMany('c', docs(150).map((d) => d.id));
    await db.flush();
    expect(db.stats().collections['c']).toMatchObject({ segments: 0, docs: 0, masks: 0 });
    expect((await dir.list()).length).toBe(empty);
    db.close();
    // Rouverte : vide, rien à nettoyer, réutilisable
    db = await open(dir);
    expect((await dir.list()).length).toBe(empty);
    expect((await db.scan('c', { limit: 10 })).docs).toEqual([]);
    expect((await db.find('c', { where: { label: 'Nœud 3' } })).docs).toEqual([]);
    await db.putMany('c', docs(3));
    await db.flush();
    expect((await db.find('c', { where: { label: 'Nœud 2' } })).docs.map((d) => d.id)).toEqual([id(2)]);
    db.close();
  });

  it('écritures et suppressions au hasard, graphe compris : les lectures suivent le modèle', async () => {
    const rng = createRng('reclaim', 'graphe');
    const dir = new MemoryDir();
    let db = await Engine.open(dir, { key: KEY, deltaMaxRows: 3000 } as never);
    await db.ensureCollection('e', { edges: { from: 'a', to: 'b' } });
    const model = new Map<string, Doc>();
    for (let round = 0; round < 12; round++) {
      if (round === 6) {
        db.close();
        db = await Engine.open(dir, { key: KEY, deltaMaxRows: 3000 } as never);
      }
      const put = Array.from({ length: 800 }, () => {
        const k = randInt(rng, 3000);
        return { id: `e${k}`, a: `p${randInt(rng, 60)}`, b: `p${randInt(rng, 60)}`, pad: 'y'.repeat(100) };
      });
      await db.putMany('e', put);
      for (const d of put) model.set(d.id, d);
      if (round % 3 === 2) await db.flush();
      // Grosses suppressions de temps en temps : de quoi passer les seuils
      const gone = [...model.keys()].filter(() => randInt(rng, round % 4 === 3 ? 2 : 10) === 0);
      await db.deleteMany('e', gone);
      for (const k of gone) model.delete(k);
      const got = new Map<string, Doc>();
      for (let after: string | null = null; ; ) {
        const page: { docs: Doc[]; next: string | null } = await db.scan('e', { limit: 700, after });
        for (const d of page.docs) got.set(d.id, d);
        if ((after = page.next) === null) break;
      }
      expect([...got.keys()].sort()).toEqual([...model.keys()].sort());
      for (const p of ['p1', 'p17', 'p42']) {
        const want = new Set<string>();
        for (const d of model.values()) {
          if (d.a === p && d.b !== p) want.add(d.b as string);
          if (d.b === p && d.a !== p) want.add(d.a as string);
        }
        const got1 = (await db.neighbors('e', p, { depth: 1 })) as unknown as string[] | { ids?: string[] };
        const ids = Array.isArray(got1) ? got1 : (got1.ids ?? []);
        expect(new Set(ids.filter((x) => x !== p)), `voisins de ${p}, tour ${round}`).toEqual(want);
      }
    }
    db.close();
  });
});
