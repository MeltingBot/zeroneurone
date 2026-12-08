import { describe, expect, it } from 'vitest';
import { createRng, randInt, type Rng } from '../../generator/rng';
import { buildSymmetricCsr, chronologicalOrder, EdgeBuffer, lowerBound, type Window } from '../../bench/engines/csr';
import { commonNeighbors, neighborhood, shortestPath, type Direction } from '../../bench/engines/traverse';

interface Edge {
  a: number;
  b: number;
  t: number;
}

const T0 = 1_735_689_600_000; // 2025-01-01 UTC

/** Graphe aléatoire avec quelques nœuds très connectés, pour exercer le passage à « tirer ». */
function randomGraph(rng: Rng, n: number, m: number, hubs: number): Edge[] {
  const edges: Edge[] = [];
  for (let i = 0; i < m; i++) {
    const a = rng() < 0.3 ? randInt(rng, hubs) : randInt(rng, n);
    let b = randInt(rng, n);
    if (b === a) b = (b + 1) % n;
    // Horodatages non triés et avec des millisecondes, pour exercer le tri et les bornes exactes.
    edges.push({ a, b, t: T0 + randInt(rng, 30 * 86_400_000) });
  }
  return edges;
}

function build(n: number, edges: Edge[]) {
  const buf = new EdgeBuffer();
  for (const e of edges) buf.push(e.a, e.b, e.t);
  return buildSymmetricCsr(n, buf);
}

function naiveAdj(n: number, edges: Edge[], w: Window): Set<number>[] {
  const adj = Array.from({ length: n }, () => new Set<number>());
  for (const e of edges) {
    if (e.t < w[0] || e.t > w[1]) continue;
    adj[e.a]!.add(e.b);
    adj[e.b]!.add(e.a);
  }
  return adj;
}

function naiveNeighborhood(adj: Set<number>[], start: number, depth: number): Set<number> {
  const seen = new Set([start]);
  let frontier = [start];
  for (let d = 0; d < depth; d++) {
    const next: number[] = [];
    for (const u of frontier) for (const v of adj[u]!) if (!seen.has(v)) (seen.add(v), next.push(v));
    frontier = next;
  }
  seen.delete(start);
  return seen;
}

function naiveDistance(adj: Set<number>[], a: number, b: number, maxDepth: number): number | null {
  const dist = new Map([[a, 0]]);
  let frontier = [a];
  for (let d = 0; d < maxDepth; d++) {
    const next: number[] = [];
    for (const u of frontier) {
      for (const v of adj[u]!) {
        if (dist.has(v)) continue;
        dist.set(v, d + 1);
        if (v === b) return d + 1;
        next.push(v);
      }
    }
    frontier = next;
  }
  return a === b ? 0 : null;
}

const sorted = (xs: Iterable<number>) => [...xs].sort((x, y) => x - y);
const DIRECTIONS: Direction[] = ['auto', 'push', 'pull'];

describe('CSR temporel', () => {
  it('trie chaque plage par horodatage exact, au milliseconde près', () => {
    const rng = createRng('csr-sort');
    const n = 50;
    const edges = randomGraph(rng, n, 2_000, 3);
    const g = build(n, edges);
    expect(g.offsets[n]).toBe(2 * edges.length);
    for (let v = 0; v < n; v++) {
      for (let i = g.offsets[v]! + 1; i < g.offsets[v + 1]!; i++) {
        const prev = g.sec[i - 1]! * 1000 + g.ms[i - 1]!;
        expect(g.sec[i]! * 1000 + g.ms[i]!).toBeGreaterThanOrEqual(prev);
      }
    }
    expect(g.minKey).toBe(Math.min(...edges.map((e) => e.t)));
    expect(g.maxKey).toBe(Math.max(...edges.map((e) => e.t)));
  });

  it('donne un ordre chronologique stable', () => {
    const buf = new EdgeBuffer();
    for (const t of [5_000, 1_001, 1_000, 5_000, 1_001]) buf.push(0, 1, t);
    expect([...chronologicalOrder(buf)]).toEqual([2, 1, 4, 0, 3]);
  });

  it('borne inférieure exacte sur une clé en millisecondes', () => {
    const g = build(2, [
      { a: 0, b: 1, t: T0 + 999 },
      { a: 0, b: 1, t: T0 + 1_000 },
      { a: 0, b: 1, t: T0 + 1_001 },
    ]);
    expect(lowerBound(g, 0, T0 + 1_000) - g.offsets[0]!).toBe(1);
    expect(lowerBound(g, 0, T0 + 1_002) - g.offsets[0]!).toBe(3);
  });
});

describe('parcours', () => {
  const rng = createRng('traverse');
  const n = 300;
  const edges = randomGraph(rng, n, 1_500, 5);
  const g = build(n, edges);
  const windows: Window[] = [
    [0, 8.64e15],
    [T0 + 3 * 86_400_000, T0 + 10 * 86_400_000 + 500],
    [T0 + 12 * 86_400_000 + 1, T0 + 13 * 86_400_000],
  ];

  for (const w of windows) {
    const adj = naiveAdj(n, edges, w);
    for (const direction of DIRECTIONS) {
      it(`voisinage à 1, 2 et 3 sauts, fenêtre ${windows.indexOf(w)}, sens ${direction}`, () => {
        for (let k = 0; k < 20; k++) {
          const s = randInt(rng, n);
          for (const depth of [1, 2, 3]) {
            expect(sorted(neighborhood(g, s, depth, w, { direction }))).toEqual(sorted(naiveNeighborhood(adj, s, depth)));
          }
        }
      });

      it(`plus court chemin, fenêtre ${windows.indexOf(w)}, sens ${direction}`, () => {
        for (let k = 0; k < 40; k++) {
          const a = randInt(rng, n);
          const b = randInt(rng, n);
          const path = shortestPath(g, a, b, 4, w, { direction });
          const expected = naiveDistance(adj, a, b, 4);
          expect(path === null ? null : path.length - 1).toBe(expected);
          if (path !== null) {
            expect(path[0]).toBe(a);
            expect(path.at(-1)).toBe(b);
            for (let i = 1; i < path.length; i++) expect(adj[path[i - 1]!]!.has(path[i]!)).toBe(true);
          }
        }
      });
    }

    it(`voisins communs, fenêtre ${windows.indexOf(w)}`, () => {
      for (let k = 0; k < 40; k++) {
        const a = randInt(rng, n);
        const b = randInt(rng, n);
        const na = naiveNeighborhood(adj, a, 1);
        const nb = naiveNeighborhood(adj, b, 1);
        expect(sorted(commonNeighbors(g, a, b, w))).toEqual(sorted([...na].filter((x) => nb.has(x))));
      }
    });
  }

  it('passe à « tirer » sur un nœud très connecté', () => {
    const modes: string[] = [];
    neighborhood(g, 0, 3, windows[0]!, { onLevel: (mode) => modes.push(mode) });
    expect(modes).toContain('pull');
  });

  it('ignore un nœud inconnu', () => {
    expect(neighborhood(g, n + 5, 2, windows[0]!).length).toBe(0);
    expect(shortestPath(g, -1, 3, 4, windows[0]!)).toBeNull();
    expect(commonNeighbors(g, 0, n, windows[0]!).length).toBe(0);
  });
});
