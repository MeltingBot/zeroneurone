// Parcours des prototypes de banc (bench/engines), sur la copie figée de leur CSR (./csr).
// Parcours sur le CSR temporel (BIGDATA.md §4.1) : voisinage à k sauts, voisins communs, plus court
// chemin. L'expansion d'un niveau est un produit matrice creuse × vecteur masqué (x' = A_w·x ∧ ¬visités),
// mené dans le sens le moins coûteux (Beamer, Asanović et Patterson, 2012) :
// - « pousser » : on parcourt les arêtes du front ;
// - « tirer » : on parcourt les nœuds non visités et l'on s'arrête au premier voisin trouvé dans le front.
// On tire quand les arêtes du front dépassent 1/ALPHA des arêtes non explorées (nœuds très connectés).

import { coversAll, degree, keyAt, lowerBound, type TemporalCsr, type Window } from './csr';

export type Direction = 'auto' | 'push' | 'pull';

export interface TraverseOptions {
  /** `auto` par défaut ; `push` et `pull` forcent un sens (tests, mesures). */
  direction?: Direction;
  /** Reçoit le sens et la taille du front de chaque niveau, pour les mesures. */
  onLevel?: (mode: 'push' | 'pull', frontier: number) => void;
}

/** Valeur de Beamer et al. pour le passage de « pousser » à « tirer ». */
const ALPHA = 14;

/** Plage [start, end) des arêtes de v dans la fenêtre. */
function windowRange(g: TemporalCsr, v: number, w: Window, all: boolean, out: Uint32Array): void {
  if (all) {
    out[0] = g.offsets[v]!;
    out[1] = g.offsets[v + 1]!;
    return;
  }
  const start = lowerBound(g, v, w[0]);
  let lo = start;
  let hi = g.offsets[v + 1]!;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (keyAt(g, mid) <= w[1]) lo = mid + 1;
    else hi = mid;
  }
  out[0] = start;
  out[1] = lo;
}

function choosePull(direction: Direction, frontierEdges: number, remainingEdges: number): boolean {
  if (direction === 'push') return false;
  if (direction === 'pull') return true;
  return frontierEdges * ALPHA > remainingEdges;
}

function inGraph(g: TemporalCsr, v: number): boolean {
  return Number.isInteger(v) && v >= 0 && v < g.n;
}

/** Nœuds atteints en au plus `depth` sauts depuis `start`, par des arêtes de la fenêtre (start exclu). */
export function neighborhood(g: TemporalCsr, start: number, depth: number, w: Window, opts: TraverseOptions = {}): Uint32Array {
  if (!inGraph(g, start)) return new Uint32Array(0);
  const direction = opts.direction ?? 'auto';
  const all = coversAll(g, w);
  const range = new Uint32Array(2);
  const level = new Int32Array(g.n).fill(-1);
  level[start] = 0;
  const reached: number[] = [];
  let frontier: number[] = [start];
  let frontierEdges = degree(g, start);
  let remaining = g.offsets[g.n]! - frontierEdges;
  for (let d = 0; d < depth && frontier.length > 0; d++) {
    const pull = choosePull(direction, frontierEdges, remaining);
    opts.onLevel?.(pull ? 'pull' : 'push', frontier.length);
    const next: number[] = [];
    let nextEdges = 0;
    if (!pull) {
      for (const u of frontier) {
        windowRange(g, u, w, all, range);
        for (let i = range[0]!; i < range[1]!; i++) {
          const v = g.nbr[i]!;
          if (level[v] !== -1) continue;
          level[v] = d + 1;
          next.push(v);
          nextEdges += degree(g, v);
        }
      }
    } else {
      for (let v = 0; v < g.n; v++) {
        if (level[v] !== -1) continue;
        windowRange(g, v, w, all, range);
        for (let i = range[0]!; i < range[1]!; i++) {
          if (level[g.nbr[i]!] === d) {
            level[v] = d + 1;
            next.push(v);
            nextEdges += degree(g, v);
            break;
          }
        }
      }
    }
    for (const v of next) reached.push(v);
    remaining -= nextEdges;
    frontier = next;
    frontierEdges = nextEdges;
  }
  return Uint32Array.from(reached);
}

/** Voisins (dans la fenêtre) à la fois de a et de b, a et b exclus. */
export function commonNeighbors(g: TemporalCsr, a: number, b: number, w: Window): Uint32Array {
  if (!inGraph(g, a) || !inGraph(g, b)) return new Uint32Array(0);
  const all = coversAll(g, w);
  const range = new Uint32Array(2);
  const mark = new Uint8Array(g.n);
  windowRange(g, a, w, all, range);
  for (let i = range[0]!; i < range[1]!; i++) mark[g.nbr[i]!] = 1;
  mark[a] = 0;
  mark[b] = 0;
  const out: number[] = [];
  windowRange(g, b, w, all, range);
  for (let i = range[0]!; i < range[1]!; i++) {
    const v = g.nbr[i]!;
    if (mark[v] === 1) {
      mark[v] = 2;
      out.push(v);
    }
  }
  return Uint32Array.from(out);
}

interface Side {
  level: Int32Array;
  parent: Int32Array;
  frontier: number[];
  depth: number;
  frontierEdges: number;
  remaining: number;
}

function side(g: TemporalCsr, root: number): Side {
  const level = new Int32Array(g.n).fill(-1);
  const parent = new Int32Array(g.n).fill(-1);
  level[root] = 0;
  parent[root] = root;
  const edges = degree(g, root);
  return { level, parent, frontier: [root], depth: 0, frontierEdges: edges, remaining: g.offsets[g.n]! - edges };
}

/**
 * Plus court chemin de a à b (au plus `maxDepth` sauts) par des arêtes de la fenêtre, ou null.
 * Parcours bidirectionnel : on avance chaque fois le côté dont le front porte le moins d'arêtes,
 * et l'on s'arrête à la première rencontre, vérifiée au moment où un nœud est visité.
 */
export function shortestPath(g: TemporalCsr, a: number, b: number, maxDepth: number, w: Window, opts: TraverseOptions = {}): number[] | null {
  if (!inGraph(g, a) || !inGraph(g, b)) return null;
  if (a === b) return [a];
  const direction = opts.direction ?? 'auto';
  const all = coversAll(g, w);
  const range = new Uint32Array(2);
  const A = side(g, a);
  const B = side(g, b);
  while (A.depth + B.depth < maxDepth && A.frontier.length > 0 && B.frontier.length > 0) {
    const [s, o] = A.frontierEdges <= B.frontierEdges ? [A, B] : [B, A];
    const pull = choosePull(direction, s.frontierEdges, s.remaining);
    opts.onLevel?.(pull ? 'pull' : 'push', s.frontier.length);
    const d = s.depth;
    const next: number[] = [];
    let nextEdges = 0;
    let meet = -1;
    if (!pull) {
      outer: for (const u of s.frontier) {
        windowRange(g, u, w, all, range);
        for (let i = range[0]!; i < range[1]!; i++) {
          const v = g.nbr[i]!;
          if (s.level[v] !== -1) continue;
          s.level[v] = d + 1;
          s.parent[v] = u;
          if (o.level[v] !== -1) {
            meet = v;
            break outer;
          }
          next.push(v);
          nextEdges += degree(g, v);
        }
      }
    } else {
      outer: for (let v = 0; v < g.n; v++) {
        if (s.level[v] !== -1) continue;
        windowRange(g, v, w, all, range);
        for (let i = range[0]!; i < range[1]!; i++) {
          const u = g.nbr[i]!;
          if (s.level[u] !== d) continue;
          s.level[v] = d + 1;
          s.parent[v] = u;
          if (o.level[v] !== -1) {
            meet = v;
            break outer;
          }
          next.push(v);
          nextEdges += degree(g, v);
          break;
        }
      }
    }
    if (meet !== -1) {
      const path: number[] = [];
      for (let x = meet; x !== a; x = A.parent[x]!) path.push(x);
      path.push(a);
      path.reverse();
      for (let x = meet; x !== b; ) {
        x = B.parent[x]!;
        path.push(x);
      }
      return path;
    }
    s.remaining -= nextEdges;
    s.frontier = next;
    s.frontierEdges = nextEdges;
    s.depth = d + 1;
  }
  return null;
}
