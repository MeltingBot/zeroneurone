// Points de pause des opérations longues (setPause) : pendant une compaction de plusieurs segments
// (la validation d'un chargement en masse, compact) et la construction d'un index sur une collection
// existante, l'hôte fait des lectures ; elles voient l'état d'avant l'opération, sans erreur du cache
// (une lecture à la fois), et l'opération aboutit au même résultat.

import { describe, expect, it } from 'vitest';
import { Engine } from '../../src/engine';
import { MemoryDir } from '../../src/storage/fs';

const doc = (i: number) => ({ id: `d${String(i).padStart(6, '0')}`, k: i % 7, label: `site ${i}`, x: i % 100, y: Math.floor(i / 100) });

describe('points de pause', () => {
  it('lectures pendant la compaction d’un chargement en masse de plusieurs lots', async () => {
    const db = await Engine.open(new MemoryDir(), { key: new Uint8Array(32).fill(3), bulkChunkDocs: 5000 });
    await db.ensureCollection('c');
    await db.ensureIndex('c', 'k');
    await db.ensurePointIndex('c', 'p', { x: 'x', y: 'y' });
    await db.ensureTextIndex('c', 't', ['label']);
    const seen: { during: number; ids: number; first: string | null }[] = [];
    let pauses = 0;
    db.setPause(async () => {
      pauses++;
      // Une lecture de chaque sorte, à chaque pause
      const q = await db.query('c', { path: 'k', op: 'eq', value: 3 }, { limit: 100_000 });
      const box = await db.inBox('c', 'p', { minX: 0, minY: 0, maxX: 10, maxY: 10 }, { limit: 10_000 });
      const s = await db.search('c', 't', 'site 12345', { limit: 5 });
      const one = await db.get('c', 'd012345');
      seen.push({ during: q.ids.length, ids: box.docs.length, first: one?.id ?? s.docs[0]?.id ?? null });
    });
    const load = await db.bulkLoad('c');
    for (let s = 0; s < 30_000; s += 1000) await load.add(Array.from({ length: 1000 }, (_, k) => doc(s + k)));
    const r = await load.commit();
    expect(r.segments).toBe(1);
    expect(pauses).toBeGreaterThan(5);
    // Pendant la fusion, les six lots publiés répondent comme le segment fusionné ensuite
    const after = await db.query('c', { path: 'k', op: 'eq', value: 3 }, { limit: 100_000 });
    expect(new Set(seen.map((x) => x.during))).toEqual(new Set([after.ids.length]));
    expect(seen.every((x) => x.ids === 121 && x.first === 'd012345')).toBe(true);
    db.close();
  });

  it('lectures pendant la construction d’un index et pendant compact ; aucune pause sans crochet', async () => {
    const db = await Engine.open(new MemoryDir(), { deltaMaxRows: 4000 });
    await db.ensureCollection('c');
    for (let s = 0; s < 20_000; s += 2000) await db.putMany('c', Array.from({ length: 2000 }, (_, k) => doc(s + k)));
    await db.deleteMany('c', ['d000007', 'd019999']);
    let pauses = 0;
    const counts: number[] = [];
    db.setPause(async () => {
      pauses++;
      counts.push((await db.scan('c', { limit: 10_000 })).docs.length);
    });
    await db.ensureIndex('c', 'k');
    const duringIndex = pauses;
    expect(duringIndex).toBeGreaterThan(0);
    await db.compact('c');
    expect(pauses).toBeGreaterThan(duringIndex);
    expect(new Set(counts)).toEqual(new Set([10_000]));
    expect(db.stats().collections.c!.segments).toBe(1);
    expect((await db.query('c', { path: 'k', op: 'eq', value: 0 }, { limit: 100_000 })).ids).toHaveLength(2856); // 2 858 multiples de 7, moins d000007 et d019999 supprimés
    // Sans crochet : rien n'est appelé
    db.setPause(null);
    await db.ensureIndex('c', 'label');
    expect(pauses).toBeGreaterThan(duringIndex);
    db.close();
  });

  it('lectures pendant la compaction par niveaux qu’une écriture déclenche ; elles voient cette écriture', async () => {
    const db = await Engine.open(new MemoryDir(), { key: new Uint8Array(32).fill(5), deltaMaxRows: 2000, maxSegments: 4 });
    await db.ensureCollection('c');
    await db.ensureIndex('c', 'k');
    const seen: { k3: number; last: string | null }[] = [];
    db.setPause(async () => {
      const q = await db.query('c', { path: 'k', op: 'eq', value: 3 }, { limit: 100_000 });
      const last = await db.get('c', 'd007999');
      seen.push({ k3: q.ids.length, last: last?.id ?? null });
    });
    // Quatre lots de 2 000 : quatre vidages, le quatrième fusionne les quatre segments de niveau 0
    for (let s = 0; s < 8000; s += 2000) await db.putMany('c', Array.from({ length: 2000 }, (_, k) => doc(s + k)));
    expect(db.stats().collections.c!.segments).toBe(1);
    expect(seen.length).toBeGreaterThan(0);
    // L'écriture qui déclenche la fusion est validée avant elle : les lectures servies la voient
    const k3 = (await db.query('c', { path: 'k', op: 'eq', value: 3 }, { limit: 100_000 })).ids.length;
    expect(seen.every((x) => x.k3 === k3 && x.last === 'd007999')).toBe(true);
    db.close();
  });

  it('une lecture qui en chevauche une autre est refusée par le cache', async () => {
    const db = await Engine.open(new MemoryDir(), { deltaMaxRows: 100 });
    await db.ensureCollection('c');
    await db.putMany('c', Array.from({ length: 500 }, (_, k) => doc(k)));
    await db.flush();
    // Deux lectures lancées ensemble, sans attendre la première : le second appel au cache lève INTERNAL
    const both = Promise.all([db.getMany('c', ['d000001', 'd000400']), db.getMany('c', ['d000002', 'd000300'])]);
    await expect(both).rejects.toMatchObject({ code: 'INTERNAL' });
    db.close();
  });
});
