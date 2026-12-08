// writeMany : écritures et suppressions sur plusieurs collections en une seule transaction du delta.
// Contre le modèle logique (ordre, dernière action), à travers vidages, compaction et réouverture ;
// tout ou rien quand l'écriture de la trame est coupée à n'importe quel octet ; validation du lot.

import { describe, expect, it } from 'vitest';
import { createRng, randInt } from '../../generator/rng';
import { DEFAULT_EDGE_FIELDS, Engine, type Doc, type EngineOptions, type WriteOp } from '../../src/engine';
import { MemoryDir } from '../../src/storage/fs';

const KEY = Uint8Array.from({ length: 32 }, (_, i) => (i * 61 + 13) & 0xff);
type Model = Record<'liens' | 'fiches', Map<string, Doc>>;

/** Applique un lot au modèle, avec la même règle : entrées dans l'ordre, suppressions puis écritures. */
function apply(model: Model, ops: WriteOp[]): void {
  for (const op of ops) {
    const m = model[op.collection as keyof Model];
    for (const id of op.delete ?? []) m.delete(id);
    for (const d of op.put ?? []) m.set(d.id, d);
  }
}

async function expectModel(db: Engine, model: Model): Promise<void> {
  for (const name of ['liens', 'fiches'] as const) {
    const docs: Doc[] = [];
    for (let after: string | null = null; ; ) {
      const page: { docs: Doc[]; next: string | null } = await db.scan(name, { limit: 500, after });
      docs.push(...page.docs);
      if ((after = page.next) === null) break;
    }
    const want = [...model[name].values()].sort((a, b) => (a.id < b.id ? -1 : 1));
    expect(docs, name).toEqual(want);
  }
  const pairs = new Set<string>();
  for (const e of model.liens.values()) for (const [a, b] of [[e.from, e.to], [e.to, e.from]]) if (a === 'n0') pairs.add(`${a}>${b}`);
  expect((await db.adjacent('liens', ['n0'])).map((p) => p.join('>')).sort()).toEqual([...pairs].sort());
}

describe('writeMany', () => {
  for (const key of [null, KEY]) {
    it(`${key === null ? 'en clair' : 'chiffré'} : lots sur deux collections identiques au modèle, à travers vidages, compaction et réouverture`, async () => {
      const rng = createRng('writeMany', String(key === null));
      const dir = new MemoryDir();
      const opts: EngineOptions = { key, deltaMaxRows: 50, maxSegments: 3 };
      let db = await Engine.open(dir, opts);
      await db.ensureCollection('liens', { edges: DEFAULT_EDGE_FIELDS });
      const model: Model = { liens: new Map(), fiches: new Map() };
      const id = (p: string) => `${p}${randInt(rng, 60)}`;
      for (let round = 0; round < 40; round++) {
        const ops: WriteOp[] = [];
        for (let k = 1 + randInt(rng, 4); k > 0; k--) {
          const coll = randInt(rng, 2) === 0 ? 'liens' : 'fiches';
          const put = Array.from({ length: randInt(rng, 6) }, () => {
            const d = coll === 'liens' ? { id: id('l'), from: `n${randInt(rng, 5)}`, to: `n${randInt(rng, 5)}`, at: 1000 * randInt(rng, 100) } : { id: id('f'), v: randInt(rng, 1000) };
            return d as Doc;
          });
          const del = Array.from({ length: randInt(rng, 4) }, () => id(coll === 'liens' ? 'l' : 'f'));
          ops.push({ collection: coll, put, delete: del });
        }
        await db.writeMany(ops);
        apply(model, ops);
        if (round % 7 === 6) await expectModel(db, model);
        if (round % 13 === 12) {
          db.close();
          db = await Engine.open(dir, opts);
          await expectModel(db, model);
        }
      }
      await db.compact('liens');
      await db.compact('fiches');
      await expectModel(db, model);
      db.close();
    }, 60_000);
  }

  it('tout ou rien : écriture de la trame coupée à chaque octet, les deux collections restent à l’état d’avant', async () => {
    const make = async () => {
      const dir = new MemoryDir();
      const db = await Engine.open(dir);
      await db.ensureCollection('liens', { edges: DEFAULT_EDGE_FIELDS });
      await db.writeMany([
        { collection: 'fiches', put: [{ id: 'e1', nom: 'Élément' }] },
        { collection: 'liens', put: [{ id: 'l1', from: 'e1', to: 'e2' }] },
      ]);
      db.close();
      return dir;
    };
    const batch: WriteOp[] = [
      { collection: 'liens', delete: ['l1'] },
      { collection: 'fiches', delete: ['e1'], put: [{ id: 'e3', nom: 'Nouveau' }] },
    ];
    let full = 0;
    {
      // Taille de la trame : le budget qui suffit tout juste.
      const dir = await make();
      const db = await Engine.open(dir);
      const before = (await dir.list()).reduce((n, f) => n + dir.bytes(f).length, 0);
      await db.writeMany(batch);
      full = (await dir.list()).reduce((n, f) => n + dir.bytes(f).length, 0) - before;
      db.close();
    }
    expect(full).toBeGreaterThan(0);
    for (let budget = 0; budget < full; budget++) {
      const dir = await make();
      const db = await Engine.open(dir);
      dir.writeBudget = budget;
      await expect(db.writeMany(batch)).rejects.toThrow();
      db.close();
      dir.writeBudget = null;
      const again = await Engine.open(dir);
      expect(await again.getMany('fiches', ['e1', 'e3']), `budget ${budget}`).toEqual([{ id: 'e1', nom: 'Élément' }, null]);
      expect(await again.get('liens', 'l1'), `budget ${budget}`).toEqual({ id: 'l1', from: 'e1', to: 'e2' });
      again.close();
    }
  });

  it('ordre et validation : suppression puis écriture, dernière action, lot invalide refusé en entier, collection inconnue', async () => {
    const db = await Engine.open(new MemoryDir());
    await db.ensureCollection('liens', { edges: DEFAULT_EDGE_FIELDS });
    await db.writeMany([{ collection: 'c', put: [{ id: 'a', v: 1 }], delete: ['a'] }]); // dans une entrée : suppression d'abord
    expect(await db.get('c', 'a')).toEqual({ id: 'a', v: 1 });
    await db.writeMany([{ collection: 'c', put: [{ id: 'b', v: 1 }] }, { collection: 'c', delete: ['b'] }, { collection: 'c', put: [{ id: 'b', v: 2 }, { id: 'b', v: 3 }] }]);
    expect(await db.get('c', 'b')).toEqual({ id: 'b', v: 3 });
    // Un document invalide (arête sans extrémité) dans la deuxième entrée : rien n'est écrit.
    await expect(db.writeMany([{ collection: 'c', put: [{ id: 'z', v: 9 }] }, { collection: 'liens', put: [{ id: 'l', from: 'x' }] }])).rejects.toMatchObject({ code: 'INVALID' });
    expect(await db.get('c', 'z')).toBeNull();
    await expect(db.writeMany([{ collection: '', put: [] }])).rejects.toMatchObject({ code: 'INVALID' });
    await expect(db.writeMany('x' as unknown as WriteOp[])).rejects.toMatchObject({ code: 'INVALID' });
    await db.writeMany([{ collection: 'inconnue', delete: ['a'] }]); // ignorée, et pas créée
    expect(db.collections().map((c) => c.name)).not.toContain('inconnue');
    await db.writeMany([]);
    db.close();
  });
});

describe('writeMany conditionnel (expect)', () => {
  it('n’écrit que si les documents attendus sont tels quels (null : absent) ; sinon CONFLICT et rien d’écrit', async () => {
    const db = await Engine.open(new MemoryDir(), { key: KEY, deltaMaxRows: 3 });
    await db.ensureCollection('fiches');
    await db.putMany('fiches', [{ id: 'a', nom: 'Dupont', p: { ville: 'Lyon' } }, { id: 'b', nom: 'Martin' }]);
    await db.flush();
    const [a] = await db.getMany('fiches', ['a']);
    // Tel que lu (segment), et un absent attendu absent : écrit
    await db.writeMany([{ collection: 'fiches', put: [{ ...a!, nom: 'Dupond' }, { id: 'c', nom: 'Neuf' }], expect: [{ id: 'a', doc: a! }, { id: 'c', doc: null }] }]);
    expect((await db.getMany('fiches', ['a', 'c'])).map((d) => d?.nom)).toEqual(['Dupond', 'Neuf']);
    // L'ancienne version attendue : refusé en entier, l'autre collection comprise
    const stale = db.writeMany([
      { collection: 'fiches', put: [{ id: 'a', nom: 'Durand' }], expect: [{ id: 'a', doc: a! }] },
      { collection: 'liens', put: [{ id: 'l1' }] },
    ]);
    await expect(stale).rejects.toMatchObject({ code: 'CONFLICT', info: { ids: ['a'] } });
    expect((await db.getMany('fiches', ['a']))[0]?.nom).toBe('Dupond');
    expect(db.collections().map((c) => c.name)).not.toContain('liens');
    // Attendu absent mais présent ; attendu présent dans une collection inconnue
    await expect(db.writeMany([{ collection: 'fiches', put: [{ id: 'b', nom: 'X' }], expect: [{ id: 'b', doc: null }] }])).rejects.toMatchObject({ code: 'CONFLICT' });
    await expect(db.writeMany([{ collection: 'inconnue', put: [{ id: 'z' }], expect: [{ id: 'z', doc: { id: 'z' } }] }])).rejects.toMatchObject({ code: 'CONFLICT' });
    // L'ordre des clés ne compte pas ; un expect mal formé est refusé
    const [b] = await db.getMany('fiches', ['b']);
    await db.writeMany([{ collection: 'fiches', delete: ['b'], expect: [{ id: 'b', doc: { nom: b!.nom, id: 'b' } as Doc }] }]);
    expect((await db.getMany('fiches', ['b']))[0]).toBeNull();
    await expect(db.writeMany([{ collection: 'fiches', put: [], expect: [{ id: 1 as never, doc: null }] }])).rejects.toMatchObject({ code: 'INVALID' });
    db.close();
  });
});
