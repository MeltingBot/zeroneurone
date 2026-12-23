import { describe, expect, it } from 'vitest';
import { communities, layoutByIslands } from './dataLakeIslands';
import type { LayoutGraph } from './dataLakeLinksLayout';

/** A graph of n nodes from its edges (both directions). */
function graph(n: number, edges: [number, number][]): LayoutGraph {
  const lists: number[][] = Array.from({ length: n }, () => []);
  for (const [a, b] of edges) {
    lists[a]!.push(b);
    lists[b]!.push(a);
  }
  const offsets = new Uint32Array(n + 1);
  lists.forEach((l, i) => (offsets[i + 1] = offsets[i]! + l.length));
  return { n, offsets, targets: Uint32Array.from(lists.flat()) };
}

/** Every edge of a clique over these nodes. */
const clique = (nodes: number[]) => nodes.flatMap((a, i) => nodes.slice(i + 1).map((b) => [a, b] as [number, number]));

describe('islands', () => {
  // Two cliques of five joined by one edge, a pair, two nodes linked to nothing
  const g = graph(14, [...clique([0, 1, 2, 3, 4]), ...clique([5, 6, 7, 8, 9]), [4, 5], [10, 11]]);

  it('finds the communities: each clique, the pair, each node alone', () => {
    const c = communities(g);
    const of = (i: number) => c[i];
    expect(new Set([0, 1, 2, 3, 4].map(of)).size).toBe(1);
    expect(new Set([5, 6, 7, 8, 9].map(of)).size).toBe(1);
    expect(of(0)).not.toBe(of(5));
    expect(of(10)).toBe(of(11));
    expect(new Set([of(0), of(5), of(10), of(12), of(13)]).size).toBe(5);
  });

  it('lays out one island per community, the largest first, apart, the isolated ones under them', () => {
    const r = layoutByIslands(g, 10);
    expect(r.islands.map((i) => i.size)).toEqual([5, 5, 2]);
    // The boxes of the islands do not overlap
    const box = (ids: number[]) => ({ minX: Math.min(...ids.map((i) => r.x[i]!)), maxX: Math.max(...ids.map((i) => r.x[i]!)), minY: Math.min(...ids.map((i) => r.y[i]!)), maxY: Math.max(...ids.map((i) => r.y[i]!)) });
    const boxes = [box([0, 1, 2, 3, 4]), box([5, 6, 7, 8, 9]), box([10, 11])];
    for (let a = 0; a < boxes.length; a++) {
      for (let b = a + 1; b < boxes.length; b++) {
        const A = boxes[a]!;
        const B = boxes[b]!;
        expect(A.maxX < B.minX || B.maxX < A.minX || A.maxY < B.minY || B.maxY < A.minY).toBe(true);
      }
    }
    const lowest = Math.max(...boxes.map((x) => x.maxY));
    expect(r.y[12]!).toBeGreaterThan(lowest);
    expect(r.y[13]!).toBeGreaterThan(lowest);
    // Its most linked element names an island (4 and 5 have one link more)
    expect([4, 5]).toContain(r.islands[0]!.hub);
    for (let i = 0; i < 14; i++) expect(Number.isFinite(r.x[i]!) && Number.isFinite(r.y[i]!)).toBe(true);
  });

  it('is deterministic', () => {
    const a = layoutByIslands(g, 10);
    const b = layoutByIslands(g, 10);
    expect([...a.x]).toEqual([...b.x]);
    expect([...a.y]).toEqual([...b.y]);
  });

  it('holds on a large sparse graph', () => {
    const n = 20_000;
    const edges: [number, number][] = [];
    // 400 stars of 40, a link between consecutive stars
    for (let s = 0; s < 400; s++) {
      for (let k = 1; k < 40; k++) edges.push([s * 50, s * 50 + k]);
      if (s > 0) edges.push([s * 50, (s - 1) * 50]);
    }
    const t0 = performance.now();
    const r = layoutByIslands(graph(n, edges), 10);
    expect(performance.now() - t0).toBeLessThan(10_000);
    expect(r.islands.length).toBeGreaterThan(50);
    expect(r.islands.reduce((a, i) => a + i.size, 0)).toBe(400 * 40);
  });
});
