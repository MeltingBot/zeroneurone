// Graphe des appels en mémoire, partagé par les moteurs qui offrent un noyau natif (GraphKernel) :
// dictionnaire d'identifiants (entiers denses) + CSR temporel + parcours de src/indexes/adjacency.
// Le moteur « segments » le persiste tel quel ; la variante « sqlite-csr » le reconstruit depuis SQLite.

import { buildSymmetricCsr, EdgeBuffer, type TemporalCsr } from './csr';
import { commonNeighbors, neighborhood, shortestPath } from './traverse';
import type { GraphKernel } from './types';

export class CsrGraph {
  readonly ids: Map<string, number>;
  readonly names: string[];
  readonly g: TemporalCsr;

  constructor(names: string[], g: TemporalCsr, ids?: Map<string, number>) {
    this.names = names;
    this.g = g;
    this.ids = ids ?? new Map(names.map((s, i) => [s, i]));
  }

  /** Construit le graphe à partir d'un flux d'appels (appelant, appelé, horodatage en ms). */
  static build(fill: (add: (caller: string, callee: string, ts: number) => void) => void): CsrGraph {
    const ids = new Map<string, number>();
    const names: string[] = [];
    const intern = (s: string) => {
      let id = ids.get(s);
      if (id === undefined) {
        id = names.length;
        ids.set(s, id);
        names.push(s);
      }
      return id;
    };
    const edges = new EdgeBuffer();
    fill((caller, callee, ts) => edges.push(intern(caller), intern(callee), ts));
    return new CsrGraph(names, buildSymmetricCsr(names.length, edges), ids);
  }
}

/** Noyau natif lisant le graphe courant du moteur (qui peut changer à la réouverture). */
export function csrKernel(current: () => CsrGraph): GraphKernel {
  return {
    neighborhood(start, depth, w) {
      const { ids, names, g } = current();
      const id = ids.get(start);
      return new Set(id === undefined ? [] : Array.from(neighborhood(g, id, depth, w), (v) => names[v]!));
    },
    commonNeighbors(a, b, w) {
      const { ids, names, g } = current();
      const ia = ids.get(a);
      const ib = ids.get(b);
      if (ia === undefined || ib === undefined) return [];
      return Array.from(commonNeighbors(g, ia, ib, w), (v) => names[v]!);
    },
    shortestPath(a, b, maxDepth, w) {
      const { ids, names, g } = current();
      const ia = ids.get(a);
      const ib = ids.get(b);
      if (ia === undefined || ib === undefined) return null;
      const path = shortestPath(g, ia, ib, maxDepth, w);
      return path === null ? null : path.map((v) => names[v]!);
    },
  };
}
