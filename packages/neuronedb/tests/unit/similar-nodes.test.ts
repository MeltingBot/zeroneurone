// similarNodes : un nouveau numéro qui reprend les correspondants d'un ancien sort en tête ; un
// voisin très connecté (un standard) ne compte pas ; la fenêtre restreint les liens lus.

import { describe, expect, it } from 'vitest';
import { DEFAULT_EDGE_FIELDS, Engine } from '../../src/engine';
import { MemoryDir } from '../../src/storage/fs';

describe('similarNodes', () => {
  it('le nouveau numéro d’abord, avec ses correspondants communs ; standard ignoré ; fenêtre', async () => {
    const db = await Engine.open(new MemoryDir(), { deltaMaxRows: 200 });
    await db.ensureCollection('appels', { edges: DEFAULT_EDGE_FIELDS });
    let n = 0;
    const call = (from: string, to: string, at: number) => ({ id: `c${n++}`, from, to, at });
    const calls = [];
    // L'ancien numéro parle à c0..c7 jusqu'à t = 100, le nouveau à c0..c5 ensuite
    for (let i = 0; i < 8; i++) calls.push(call('ancien', `c${i}`, 10 + i));
    for (let i = 0; i < 6; i++) calls.push(call('nouveau', `c${i}`, 200 + i));
    // Un voisin partageant deux correspondants, et un autre un seul
    calls.push(call('cousin', 'c0', 50), call('cousin', 'c1', 51), call('passant', 'c7', 52));
    // Un standard joint par tous, et par 1 200 autres numéros
    for (const x of ['ancien', 'nouveau', 'cousin']) calls.push(call(x, 'standard', 60));
    for (let i = 0; i < 1200; i++) calls.push(call(`client${i}`, 'standard', 70));
    for (let i = 0; i < calls.length; i += 300) await db.putMany('appels', calls.slice(i, i + 300));
    const r = await db.similarNodes('appels', 'ancien');
    expect(r[0]).toMatchObject({ id: 'nouveau', common: 6 });
    expect(r.map((x) => x.id)).toEqual(['nouveau', 'cousin', 'passant']);
    // Avant t = 100 : le nouveau numéro n'existe pas encore
    expect((await db.similarNodes('appels', 'ancien', { window: [0, 100] })).map((x) => x.id)).toEqual(['cousin', 'passant']);
    expect(await db.similarNodes('appels', 'inconnu')).toEqual([]);
    db.close();
  });
});
