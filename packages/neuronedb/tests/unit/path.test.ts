// Plus court chemin (path) contre un parcours en largeur naïf : longueur minimale, chemin valide
// (arêtes de la fenêtre), sur un seul segment et sur plusieurs segments avec delta et masques.

import { describe, expect, it } from 'vitest';
import { createRng, randInt } from '../../generator/rng';
import { DEFAULT_EDGE_FIELDS, Engine, type EdgeInput } from '../../src/engine';
import { MemoryDir } from '../../src/storage/fs';

type Win = readonly [number, number];

function adjacency(edges: Map<string, EdgeInput>, w: Win): Map<string, Set<string>> {
  const adj = new Map<string, Set<string>>();
  for (const e of edges.values()) {
    if (e.at < w[0] || e.at > w[1]) continue;
    for (const [x, y] of [
      [e.from, e.to],
      [e.to, e.from],
    ] as const) {
      if (!adj.has(x)) adj.set(x, new Set());
      adj.get(x)!.add(y);
    }
  }
  return adj;
}

function distance(adj: Map<string, Set<string>>, a: string, b: string, max: number): number | null {
  if (!adj.has(a) || !adj.has(b)) return null;
  if (a === b) return 0;
  const seen = new Set([a]);
  let frontier = [a];
  for (let d = 1; d <= max; d++) {
    const next: string[] = [];
    for (const u of frontier) for (const v of adj.get(u) ?? []) if (!seen.has(v)) (seen.add(v), next.push(v));
    if (seen.has(b)) return d;
    frontier = next;
  }
  return null;
}

async function expectPaths(db: Engine, edges: Map<string, EdgeInput>, rng: () => number, nodes: number): Promise<number> {
  let found = 0;
  for (const w of [
    [-Infinity, Infinity],
    [50_000, 150_000],
  ] as const) {
    const adj = adjacency(edges, w);
    for (let i = 0; i < 60; i++) {
      const a = `n${randInt(rng, nodes)}`;
      const b = i === 0 ? 'hub' : `n${randInt(rng, nodes)}`;
      for (const max of [2, 4]) {
        const want = distance(adj, a, b, max);
        const got = await db.path('c', a, b, { maxDepth: max, window: w });
        if (want === null) {
          expect(got, `${a} → ${b} en ${max}`).toBeNull();
          continue;
        }
        found++;
        expect(got, `${a} → ${b}`).not.toBeNull();
        expect(got!.length - 1).toBe(want);
        expect(got![0]).toBe(a);
        expect(got![got!.length - 1]).toBe(b);
        for (let k = 1; k < got!.length; k++) expect(adj.get(got![k - 1]!)?.has(got![k]!), `arête ${got![k - 1]}–${got![k]}`).toBe(true);
      }
    }
  }
  return found;
}

describe('path', () => {
  it('un segment, puis plusieurs segments avec delta et masques : longueur minimale et chemin valide', async () => {
    const rng = createRng('path');
    const nodes = 400;
    const edges = new Map<string, EdgeInput>();
    const mk = (id: string): EdgeInput => ({ id, from: randInt(rng, 6) === 0 ? 'hub' : `n${randInt(rng, nodes)}`, to: `n${randInt(rng, nodes)}`, at: 1000 * randInt(rng, 200) });
    for (let i = 0; i < 900; i++) edges.set(`e${i}`, mk(`e${i}`));
    const db = await Engine.open(new MemoryDir(), { key: Uint8Array.from({ length: 32 }, (_, i) => i), blockBytes: 256, cacheBytes: 8192, deltaMaxRows: 60, maxSegments: 100 });
    const l = await db.bulkLoad('c', { edges: DEFAULT_EDGE_FIELDS });
    await l.add([...edges.values()]);
    await l.commit();
    expect(await expectPaths(db, edges, rng, nodes)).toBeGreaterThan(50);
    // Écritures : nouvelles arêtes, retouches et suppressions (masques), en plusieurs segments.
    for (let r = 0; r < 4; r++) {
      const puts = [...Array.from({ length: 40 }, (_, i) => mk(`p${r}-${i}`)), ...Array.from({ length: 20 }, () => mk(`e${randInt(rng, 900)}`))];
      await db.putMany('c', puts);
      for (const e of puts) edges.set(e.id, e);
      const dels = Array.from({ length: 30 }, () => `e${randInt(rng, 900)}`);
      await db.deleteMany('c', dels);
      for (const id of dels) edges.delete(id);
    }
    expect(db.stats().collections['c']!.segments).toBeGreaterThan(1);
    expect(await expectPaths(db, edges, rng, nodes)).toBeGreaterThan(50);
    await db.compact('c');
    expect(await expectPaths(db, edges, rng, nodes)).toBeGreaterThan(50);
    expect(await db.path('c', 'absent', 'n1')).toBeNull();
    await expect(db.path('c', 'n1', 'n2', { maxDepth: 0 })).rejects.toMatchObject({ code: 'INVALID' });
    db.close();
  });
});
