// Ordre chronologique du CSR du moteur (src/indexes/adjacency/csr.ts) : le tri radix rend l'ordre d'un tri
// stable par horodatage, sur toute la plage des dates (avant 1970, ±8,64e15 ms, UNDATED), entiers pairs
// et impairs voisins compris ; et une suite d'écritures, vidages et compactions garde des plages triées.
// (tests/unit/adjacency.test.ts éprouve la copie figée des bancs, pas ce code.)

import { describe, expect, it } from 'vitest';
import { createRng, randInt } from '../../generator/rng';
import { buildSymmetricCsr, chronologicalOrder, EdgeBuffer } from '../../src/indexes/adjacency/csr';
import { DEFAULT_EDGE_FIELDS, Engine, UNDATED } from '../../src/engine';
import { MemoryDir } from '../../src/storage/fs';

const MAX_DATE = 8.64e15;

describe('CSR du moteur : ordre chronologique', () => {
  it('égal à un tri stable, sur toute la plage des dates', () => {
    const rng = createRng('csr-order', 'radix');
    const pools = [
      () => randInt(rng, 10_000), // petits entiers : pairs et impairs voisins
      () => randInt(rng, 2 * MAX_DATE + 1) - MAX_DATE,
      () => (randInt(rng, 2) === 0 ? -MAX_DATE : MAX_DATE) + (randInt(rng, 2) === 0 ? 1 : -1) * randInt(rng, 5),
      () => (randInt(rng, 8) === 0 ? UNDATED : randInt(rng, 1000) - 500),
    ];
    for (let trial = 0; trial < 300; trial++) {
      const pick = pools[trial % pools.length]!;
      const e = new EdgeBuffer();
      const m = 1 + randInt(rng, 400);
      for (let i = 0; i < m; i++) {
        let t = pick();
        if (t > MAX_DATE && t !== UNDATED) t = MAX_DATE;
        if (t < -MAX_DATE) t = -MAX_DATE;
        e.push(randInt(rng, 16), randInt(rng, 16), t);
      }
      const want = Array.from({ length: m }, (_, i) => i).sort((a, b) => e.t[a]! - e.t[b]! || a - b);
      expect([...chronologicalOrder(e)]).toEqual(want);
      const csr = buildSymmetricCsr(16, e);
      for (let v = 0; v < 16; v++) for (let x = csr.offsets[v]! + 1; x < csr.offsets[v + 1]!; x++) expect(csr.t[x]!).toBeGreaterThanOrEqual(csr.t[x - 1]!);
    }
  });

  it('écritures, versions réécrites, suppressions, vidages et compactions : plages lues sans refus', async () => {
    const rng = createRng('csr-order', 'engine');
    const db = await Engine.open(new MemoryDir(), { deltaMaxRows: 200, maxSegments: 3 });
    await db.ensureCollection('calls', { edges: DEFAULT_EDGE_FIELDS });
    for (let round = 0; round < 10; round++) {
      await db.putMany('calls', Array.from({ length: 150 }, () => ({ id: `c${randInt(rng, 1500)}`, from: `n${randInt(rng, 12)}`, to: `n${randInt(rng, 12)}`, at: randInt(rng, 10_000) })));
      await db.deleteMany('calls', Array.from({ length: 15 }, () => `c${randInt(rng, 1500)}`));
    }
    await db.compact('calls');
    expect((await db.adjacent('calls', ['n0'])).length).toBeGreaterThan(0);
    db.close();
  });
});
