// Un id après le dernier id d'un segment n'y est pas cherché (dernier id gardé) : des ids donnés dans
// l'ordre d'un import (UUID v7) se trouvent sans lire les blocs des autres segments.

import { describe, expect, it } from 'vitest';
import { Engine } from '../../src/engine';
import { MemoryDir } from '../../src/storage/fs';

const id = (prefix: string, i: number) => `${prefix}${String(i).padStart(6, '0')}`;

describe('dernier id d\'un segment', () => {
  it('rend les mêmes documents, sans lire de bloc pour un id après tous ceux d\'un segment', async () => {
    // Petit cache : un bloc relu se relit vraiment (rien n'est gardé d'une lecture à l'autre)
    const db = await Engine.open(new MemoryDir(), { deltaMaxRows: 100_000, maxSegments: 50, cacheBytes: 1 << 16 });
    await db.ensureCollection('c');
    // Trois segments aux plages d'ids disjointes, dans l'ordre (comme un import en UUID v7)
    for (const prefix of ['a', 'b', 'c']) {
      await db.putMany('c', Array.from({ length: 20_000 }, (_, i) => ({ id: id(prefix, i), v: `${prefix}-${i}`, pad: 'x'.repeat(40) })));
      await db.flush();
    }
    expect(db.stats().collections.c!.segments).toBe(3);
    const wanted = [id('c', 5), id('c', 19_999), id('b', 7), id('a', 0), 'c999999', 'zz', '0'];
    const got = await db.getMany('c', wanted);
    expect(got.map((d) => d?.v ?? null)).toEqual(['c-5', 'c-19999', 'b-7', 'a-0', null, null, null]);
    // Chaque segment connaît désormais son dernier id : un id après tous ne fait lire aucun bloc
    db.stats();
    expect(await db.getMany('c', ['zz', 'zzz', 'c999999'])).toEqual([null, null, null]);
    expect(db.stats().cache.blocksRead).toBe(0);
    // Des ids du dernier segment seulement : les deux premiers ne sont pas lus (moins de blocs qu'avant)
    db.stats();
    const late = Array.from({ length: 200 }, (_, i) => id('c', i * 97));
    expect((await db.getMany('c', late)).every((d) => d !== null)).toBe(true);
    const onlyLast = db.stats().cache.blocksRead;
    db.stats();
    const spread = Array.from({ length: 200 }, (_, i) => id(['a', 'b', 'c'][i % 3]!, i * 97));
    expect((await db.getMany('c', spread)).every((d) => d !== null)).toBe(true);
    expect(onlyLast).toBeLessThan(db.stats().cache.blocksRead);
    db.close();
  });
});
