// Parcours complet (scan) contre le modèle logique : tous les documents visibles, une fois chacun, dans
// l'ordre des ids, à travers chargement en masse, retouches, suppressions, vidages, compaction par
// niveaux et réouverture ; collection d'arêtes et documents simples ; plusieurs tailles de page.

import { describe, expect, it } from 'vitest';
import { createRng, randInt } from '../../generator/rng';
import { DEFAULT_EDGE_FIELDS, Engine, type Doc, type EngineOptions } from '../../src/engine';
import { MemoryDir } from '../../src/storage/fs';

const KEY = Uint8Array.from({ length: 32 }, (_, i) => (i * 41 + 9) & 0xff);
const canon = (d: Doc | null) => JSON.stringify(Object.fromEntries(Object.entries(d ?? {}).sort(([a], [b]) => (a < b ? -1 : 1))));

async function scanAll(db: Engine, c: string, limit: number): Promise<{ docs: Doc[]; pages: number }> {
  const docs: Doc[] = [];
  let after: string | null = null;
  let pages = 0;
  do {
    const page: { docs: Doc[]; next: string | null } = await db.scan(c, { limit, after });
    expect(page.docs.length).toBeLessThanOrEqual(limit);
    if (page.next !== null) expect(page.docs.length).toBe(limit);
    docs.push(...page.docs);
    after = page.next;
    pages++;
  } while (after !== null);
  return { docs, pages };
}

async function expectModel(db: Engine, c: string, model: Map<string, Doc>): Promise<void> {
  const want = [...model.keys()].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  for (const limit of [1, 7, 100, 10_000]) {
    const { docs, pages } = await scanAll(db, c, limit);
    expect(docs.map((d) => d.id), `limit ${limit}`).toEqual(want);
    for (const d of docs) expect(canon(d)).toBe(canon(model.get(d.id)!));
    expect(pages).toBeLessThanOrEqual(Math.max(1, Math.ceil(want.length / limit)) + 1); // au plus une page vide à la fin
  }
}

describe('scan', () => {
  for (const key of [null, KEY]) {
    for (const edges of [true, false]) {
      it(`${key === null ? 'en clair' : 'chiffré'}, ${edges ? "collection d'arêtes" : 'documents simples'} : identique au modèle à travers tout le cycle de vie`, async () => {
        const rng = createRng('scan', `${key === null}-${edges}`);
        const dir = new MemoryDir();
        const opts: EngineOptions = { key, blockBytes: 512, deltaMaxRows: 60, maxSegments: 3, bulkChunkDocs: 150 };
        const make = (id: string): Doc => (edges ? { id, from: `n${randInt(rng, 30)}`, to: `n${randInt(rng, 30)}`, ...(randInt(rng, 5) === 0 ? {} : { at: 1000 * randInt(rng, 500) }), v: randInt(rng, 100) } : { id, v: randInt(rng, 100), texte: 'é'.repeat(randInt(rng, 4)) });
        let db = await Engine.open(dir, opts);
        await db.ensureCollection('c', { edges: edges ? DEFAULT_EDGE_FIELDS : null });
        const model = new Map<string, Doc>();
        const base = Array.from({ length: 400 }, (_, i) => make(`d${String((i * 37) % 400).padStart(3, '0')}`));
        const l = await db.bulkLoad('c', { edges: edges ? DEFAULT_EDGE_FIELDS : null });
        await l.add(base);
        await l.commit();
        for (const d of base) model.set(d.id, d);
        await expectModel(db, 'c', model);
        let fresh = 0;
        for (let round = 0; round < 6; round++) {
          const ids = [...model.keys()];
          const puts = [...Array.from({ length: 30 }, () => make(`n${fresh++}`)), ...Array.from({ length: 25 }, () => make(ids[randInt(rng, ids.length)]!))];
          await db.putMany('c', puts);
          for (const d of puts) model.set(d.id, d);
          const now = [...model.keys()];
          const dels = Array.from({ length: 15 }, () => now[randInt(rng, now.length)]!);
          await db.deleteMany('c', dels);
          for (const id of dels) model.delete(id);
          await expectModel(db, 'c', model);
          if (round % 2 === 1) {
            db.close();
            db = await Engine.open(dir, opts);
            await expectModel(db, 'c', model);
          }
        }
        expect(db.stats().collections['c']!.segments).toBeGreaterThan(1);
        await db.compact('c');
        await expectModel(db, 'c', model);
        db.close();
      }, 60_000);
    }
  }

  it('collection vide, collection inconnue, after au-delà de tout, limite invalide ; collections()', async () => {
    const db = await Engine.open(new MemoryDir());
    await db.ensureCollection('vide');
    expect(await db.scan('vide')).toEqual({ docs: [], next: null });
    await expect(db.scan('absente')).rejects.toMatchObject({ code: 'INVALID' });
    await db.putMany('c', [{ id: 'a' }, { id: 'b' }]);
    expect(await db.scan('c', { after: 'zzz' })).toEqual({ docs: [], next: null });
    expect((await db.scan('c', { after: 'a' })).docs.map((d) => d.id)).toEqual(['b']);
    await expect(db.scan('c', { limit: 0 })).rejects.toMatchObject({ code: 'INVALID' });
    await db.ensureCollection('liens', { edges: DEFAULT_EDGE_FIELDS });
    await db.ensureIndex('liens', 'type', { fold: true });
    await db.ensureTextIndex('c', 'texte', ['nom']);
    expect(db.collections()).toEqual([
      { name: 'vide', edges: null, indexes: [] },
      { name: 'c', edges: null, indexes: [{ kind: 'text', name: 'texte', paths: ['nom'] }] },
      { name: 'liens', edges: DEFAULT_EDGE_FIELDS, indexes: [{ kind: 'field', path: 'type', fold: true }] },
    ]);
    db.close();
  });
});
