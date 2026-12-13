// Avancement de la construction d'un index sur des segments existants (`onProgress` des ensure…Index) :
// étape `build`, documents relus sur total, monotone, fin à total ; rien quand l'index existe déjà.

import { describe, expect, it } from 'vitest';
import { Engine, type CommitProgress } from '../../src/engine';
import { MemoryDir } from '../../src/storage/fs';

const doc = (i: number) => ({ id: `d${String(i).padStart(6, '0')}`, k: i % 7, label: `site ${i}`, x: i % 100, y: Math.floor(i / 100), pos: { lat: 40 + (i % 10) / 10, lng: 2 }, t: i });

async function build(): Promise<Engine> {
  const db = await Engine.open(new MemoryDir(), { deltaMaxRows: 4000 });
  await db.ensureCollection('c');
  for (let s = 0; s < 20_000; s += 2000) await db.putMany('c', Array.from({ length: 2000 }, (_, k) => doc(s + k)));
  await db.flush();
  return db;
}

function check(seen: CommitProgress[], total: number): void {
  expect(seen.length).toBeGreaterThan(2);
  expect(seen.every((p) => p.step === 'build' && p.total === total)).toBe(true);
  expect(seen[0]!.done).toBe(0);
  for (let i = 1; i < seen.length; i++) expect(seen[i]!.done).toBeGreaterThanOrEqual(seen[i - 1]!.done);
  expect(seen[seen.length - 1]!.done).toBe(total);
}

describe('avancement des index construits après coup', () => {
  it('chaque sorte d’index remonte done / total, monotone, final = total', async () => {
    const db = await build();
    const total = 20_000; // tout est en segments (flush)
    const runs: [string, (onProgress: (p: CommitProgress) => void) => Promise<void>][] = [
      ['field', (onProgress) => db.ensureIndex('c', 'k', { onProgress })],
      ['ngram', (onProgress) => db.ensureNgramIndex('c', 'label', { fold: true, onProgress })],
      ['words', (onProgress) => db.ensureWordIndex('c', 'label', { onProgress })],
      ['geo', (onProgress) => db.ensureGeoIndex('c', 'pos', { onProgress })],
      ['interval', (onProgress) => db.ensureIntervalIndex('c', 'chrono', { start: 't', onProgress })],
      ['point', (onProgress) => db.ensurePointIndex('c', 'p', { x: 'x', y: 'y', where: { path: 'label', equals: 'site 1' }, onProgress })],
      ['text', (onProgress) => db.ensureTextIndex('c', 'txt', ['label'], { onProgress })],
    ];
    for (const [, run] of runs) {
      const seen: CommitProgress[] = [];
      await run((p) => seen.push({ ...p }));
      check(seen, total);
    }
    db.close();
  });

  it('index déjà déclaré : aucun avancement ; sans onProgress : inchangé', async () => {
    const db = await build();
    await db.ensureIndex('c', 'k');
    const seen: CommitProgress[] = [];
    await db.ensureIndex('c', 'k', { onProgress: (p) => seen.push(p) });
    expect(seen).toEqual([]);
    expect((await db.query('c', { path: 'k', op: 'eq', value: 3 }, { limit: 100_000 })).ids.length).toBeGreaterThan(2000);
    db.close();
  });

  it('collection sans segment : aucun avancement ; un onProgress qui lève fait échouer l’index sans le déclarer', async () => {
    const db = await Engine.open(new MemoryDir());
    await db.ensureCollection('v');
    const seen: CommitProgress[] = [];
    await db.ensureIndex('v', 'k', { onProgress: (p) => seen.push(p) });
    expect(seen).toEqual([]);
    const full = await build();
    await expect(full.ensureIndex('c', 'k', { onProgress: () => { throw new Error('ui'); } })).rejects.toThrow('ui');
    const seen2: CommitProgress[] = [];
    await full.ensureIndex('c', 'k', { onProgress: (p) => seen2.push(p) }); // pas déclaré : se construit
    expect(seen2.length).toBeGreaterThan(0);
    db.close();
    full.close();
  });
});
