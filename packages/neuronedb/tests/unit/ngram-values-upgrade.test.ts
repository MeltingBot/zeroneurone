// Index de morceaux de mots écrit sans colonne des valeurs (avant la 3.0) : ensureNgramIndex refait les
// segments qui ne l'ont pas, et seulement eux ; l'index reste servi (candidats revérifiés) jusque-là, la
// réponse devient exacte après, et survit à la réouverture.

import { describe, expect, it, vi } from 'vitest';
import { Engine, type Doc } from '../../src/engine';
import { MemoryDir } from '../../src/storage/fs';

const legacy = vi.hoisted(() => ({ on: false, written: 0 }));
vi.mock('../../src/storage/ngrams', async (original) => {
  const m = await original<typeof import('../../src/storage/ngrams')>();
  return {
    ...m,
    writeNgramIndex: (...args: Parameters<typeof m.writeNgramIndex>) => {
      legacy.written++;
      return m.writeNgramIndex(args[0], args[1], args[2], args[3], legacy.on ? undefined : args[4]);
    },
  };
});

describe('mise à niveau d\'un index de morceaux de mots sans colonne', () => {
  it('refait ses segments sans colonne, réponses inchangées, exactes ensuite', async () => {
    const dir = new MemoryDir();
    let db = await Engine.open(dir, { deltaMaxRows: 100_000, maxSegments: 50 });
    await db.ensureCollection('c');
    legacy.on = true;
    await db.ensureNgramIndex('c', 'label', { fold: true });
    const words = ['rue de la mairie', 'mai rie', 'place', 'MAIRIE'];
    for (let s = 0; s < 2; s++) {
      await db.putMany('c', Array.from({ length: 300 }, (_, i) => ({ id: `s${s}-${String(i).padStart(3, '0')}`, label: words[i % words.length]! })));
      await db.flush();
    }
    legacy.on = false;
    // Un segment écrit depuis : avec sa colonne
    await db.putMany('c', Array.from({ length: 100 }, (_, i) => ({ id: `s2-${String(i).padStart(3, '0')}`, label: words[i % words.length]! })));
    await db.flush();
    const expr = { path: 'label', op: 'contains' as const, value: 'mairie', fold: 'all' as const };
    const want = (await db.query('c', expr, { limit: 10_000, indexOnly: true })).ids;
    expect(want).toHaveLength(350);
    expect(db.collections()[0]!.outdated).toEqual([0]);
    const reread = vi.spyOn(db as unknown as { materialize: () => Promise<Doc[]> }, 'materialize');
    legacy.written = 0;
    await db.ensureNgramIndex('c', 'label', { fold: true });
    expect(legacy.written).toBe(2); // les deux segments sans colonne
    expect(db.collections()[0]!.outdated).toBeUndefined();
    await db.putMany('c', [{ id: 'zz', label: 'x' }]); // réponse gardée oubliée
    reread.mockClear();
    expect((await db.query('c', expr, { limit: 10_000, indexOnly: true })).ids).toEqual(want);
    expect(reread).not.toHaveBeenCalled();
    legacy.written = 0;
    await db.ensureNgramIndex('c', 'label', { fold: true }); // déjà à jour : rien
    expect(legacy.written).toBe(0);
    db.close();
    db = await Engine.open(dir, { deltaMaxRows: 100_000, maxSegments: 50 });
    const again = vi.spyOn(db as unknown as { materialize: () => Promise<Doc[]> }, 'materialize');
    expect((await db.query('c', expr, { limit: 10_000, indexOnly: true })).ids).toEqual(want);
    expect(again).not.toHaveBeenCalled();
    db.close();
  });
});
