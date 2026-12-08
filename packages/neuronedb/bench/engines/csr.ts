// Copie figée du CSR des prototypes (secondes u32 et millisecondes u16), gardée pour les bancs de
// bench/engines : le moteur de src/ range ses horodatages autrement (src/indexes/adjacency/csr.ts).
// Matrice d'adjacence temporelle en CSR (BIGDATA.md §4.1) : pour chaque nœud, une plage contiguë
// de voisins triée par horodatage. Les arêtes sont rangées dans les deux sens (graphe non orienté),
// ce qui donne la même sémantique que l'union appelant → appelé et appelé → appelant.
//
// Horodatage d'une entrée : secondes (u32, exact jusqu'en 2106) + millisecondes (u16), soit une clé
// exacte `sec * 1000 + ms` sans flottant 64 bits par entrée : 10 octets par entrée au total.

export type Window = readonly [number, number];

export interface TemporalCsr {
  /** Nombre de nœuds (ids denses 0..n-1). */
  readonly n: number;
  /** `offsets[v]..offsets[v+1]` : plage des voisins de v. Longueur n + 1. */
  readonly offsets: Uint32Array;
  readonly nbr: Uint32Array;
  readonly sec: Uint32Array;
  readonly ms: Uint16Array;
  /** Clés extrêmes (ms), pour reconnaître une fenêtre qui couvre toute la période. */
  readonly minKey: number;
  readonly maxKey: number;
}

/** Arêtes accumulées à l'import, dans des tableaux typés qui grandissent par doublement. */
export class EdgeBuffer {
  length = 0;
  src = new Uint32Array(1024);
  dst = new Uint32Array(1024);
  sec = new Uint32Array(1024);
  ms = new Uint16Array(1024);

  push(src: number, dst: number, tsMs: number): void {
    if (this.length === this.src.length) this.grow();
    const i = this.length++;
    this.src[i] = src;
    this.dst[i] = dst;
    const s = Math.floor(tsMs / 1000);
    if (s < 0 || s > 0xffffffff) throw new RangeError(`Horodatage hors plage : ${tsMs}`);
    this.sec[i] = s;
    this.ms[i] = tsMs - s * 1000;
  }

  private grow(): void {
    const cap = this.src.length * 2;
    const resize = <T extends Uint32Array | Uint16Array>(a: T, make: (n: number) => T): T => {
      const b = make(cap);
      b.set(a);
      return b;
    };
    this.src = resize(this.src, (n) => new Uint32Array(n));
    this.dst = resize(this.dst, (n) => new Uint32Array(n));
    this.sec = resize(this.sec, (n) => new Uint32Array(n));
    this.ms = resize(this.ms, (n) => new Uint16Array(n));
  }
}

/** Ordre des arêtes par (sec, ms) croissants, par tri radix stable (LSD) ; identité si déjà trié. */
export function chronologicalOrder(e: EdgeBuffer): Uint32Array {
  const m = e.length;
  let order = new Uint32Array(m);
  for (let i = 0; i < m; i++) order[i] = i;
  let sorted = true;
  for (let i = 1; i < m && sorted; i++) {
    if (e.sec[i]! < e.sec[i - 1]! || (e.sec[i] === e.sec[i - 1] && e.ms[i]! < e.ms[i - 1]!)) sorted = false;
  }
  if (sorted) return order;
  let tmp = new Uint32Array(m);
  const pass = (key: (i: number) => number, buckets: number) => {
    const count = new Uint32Array(buckets + 1);
    for (let k = 0; k < m; k++) count[key(order[k]!) + 1]!++;
    for (let b = 0; b < buckets; b++) count[b + 1]! += count[b]!;
    for (let k = 0; k < m; k++) {
      const i = order[k]!;
      tmp[count[key(i)]!++] = i;
    }
    [order, tmp] = [tmp, order];
  };
  pass((i) => e.ms[i]!, 1000);
  pass((i) => e.sec[i]! & 0xffff, 0x10000);
  pass((i) => e.sec[i]! >>> 16, 0x10000);
  return order;
}

/**
 * Construit le CSR symétrique : chaque arête (a, b, t) donne a → b et b → a, plages triées par t.
 * `positions`, s'il est fourni (longueur e.length), reçoit pour chaque arête i l'indice de son entrée
 * a → b dans `nbr` (une boucle a → a y occupe deux entrées consécutives ou non : la première).
 */
export function buildSymmetricCsr(n: number, e: EdgeBuffer, positions?: Uint32Array): TemporalCsr {
  const m = e.length;
  const offsets = new Uint32Array(n + 1);
  for (let i = 0; i < m; i++) {
    offsets[e.src[i]! + 1]!++;
    offsets[e.dst[i]! + 1]!++;
  }
  for (let v = 0; v < n; v++) offsets[v + 1]! += offsets[v]!;
  const total = offsets[n]!;
  const nbr = new Uint32Array(total);
  const sec = new Uint32Array(total);
  const ms = new Uint16Array(total);
  const cursor = offsets.slice(0, n);
  // Remplissage dans l'ordre chronologique : le remplissage par comptage est stable,
  // donc chaque plage est triée par horodatage sans tri supplémentaire.
  const order = chronologicalOrder(e);
  for (let k = 0; k < m; k++) {
    const i = order[k]!;
    const a = e.src[i]!;
    const b = e.dst[i]!;
    const s = e.sec[i]!;
    const t = e.ms[i]!;
    let p = cursor[a]!++;
    if (positions !== undefined) positions[i] = p;
    nbr[p] = b;
    sec[p] = s;
    ms[p] = t;
    p = cursor[b]!++;
    nbr[p] = a;
    sec[p] = s;
    ms[p] = t;
  }
  let minKey = Infinity;
  let maxKey = -Infinity;
  if (m > 0) {
    const first = order[0]!;
    const last = order[m - 1]!;
    minKey = e.sec[first]! * 1000 + e.ms[first]!;
    maxKey = e.sec[last]! * 1000 + e.ms[last]!;
  }
  return { n, offsets, nbr, sec, ms, minKey, maxKey };
}

export function keyAt(g: TemporalCsr, i: number): number {
  return g.sec[i]! * 1000 + g.ms[i]!;
}

/** Vrai si la fenêtre couvre toutes les arêtes : aucune recherche ni aucun filtre n'est alors utile. */
export function coversAll(g: TemporalCsr, w: Window): boolean {
  return w[0] <= g.minKey && w[1] >= g.maxKey;
}

/** Premier indice de la plage de v dont la clé est >= t (recherche dichotomique). */
export function lowerBound(g: TemporalCsr, v: number, t: number): number {
  let lo = g.offsets[v]!;
  let hi = g.offsets[v + 1]!;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (keyAt(g, mid) < t) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** Degré sur toute la période (somme des multiplicités), pour les heuristiques de parcours. */
export function degree(g: TemporalCsr, v: number): number {
  return g.offsets[v + 1]! - g.offsets[v]!;
}

/** Octets occupés par le CSR en mémoire. */
export function csrBytes(g: TemporalCsr): number {
  return g.offsets.byteLength + g.nbr.byteLength + g.sec.byteLength + g.ms.byteLength;
}
