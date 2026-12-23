// Matrice d'adjacence temporelle en CSR (BIGDATA.md §4.1) : pour chaque nœud, une plage contiguë
// de voisins triée par horodatage. Les arêtes sont rangées dans les deux sens (graphe non orienté),
// ce qui donne la même sémantique que l'union appelant → appelé et appelé → appelant.
//
// Horodatage d'une entrée : millisecondes en f64 (format 3), entières, sur toute la plage des dates de
// JavaScript (avant 1970 comprises), ou `UNDATED` pour une arête sans date : 12 octets par entrée
// (voisin u32 et horodatage). Le format 3 rangeait des secondes u32 et des millisecondes u16, d'où
// aucune date avant 1970 ni après 2106 (copie figée pour les bancs : bench/engines/csr.ts).

export type Window = readonly [number, number];

export interface TemporalCsr {
  /** Nombre de nœuds (ids denses 0..n-1). */
  readonly n: number;
  /** `offsets[v]..offsets[v+1]` : plage des voisins de v. Longueur n + 1. */
  readonly offsets: Uint32Array;
  readonly nbr: Uint32Array;
  /** Horodatage de chaque entrée, en ms. */
  readonly t: Float64Array;
  /** Clés extrêmes (ms), pour reconnaître une fenêtre qui couvre toute la période. */
  readonly minKey: number;
  readonly maxKey: number;
}

/** Arêtes accumulées à l'import, dans des tableaux typés qui grandissent par doublement. */
export class EdgeBuffer {
  length = 0;
  src = new Uint32Array(1024);
  dst = new Uint32Array(1024);
  t = new Float64Array(1024);

  /** `tsMs` : entier sûr (validé par l'appelant). */
  push(src: number, dst: number, tsMs: number): void {
    if (this.length === this.src.length) this.grow();
    const i = this.length++;
    this.src[i] = src;
    this.dst[i] = dst;
    this.t[i] = tsMs;
  }

  private grow(): void {
    const cap = this.src.length * 2;
    const src = new Uint32Array(cap);
    src.set(this.src);
    const dst = new Uint32Array(cap);
    dst.set(this.dst);
    const t = new Float64Array(cap);
    t.set(this.t);
    this.src = src;
    this.dst = dst;
    this.t = t;
  }
}

const WORD = 2 ** 32;
/** Mot haut d'un entier sûr (≥ −2^21), décalé pour être positif : clé triable sur 54 bits, en deux mots. */
const HIGH_SHIFT = 2 ** 21;

/** Ordre des arêtes par horodatage croissant, par tri radix stable (LSD, 4 passes de 16 bits) ; identité si déjà trié. */
export function chronologicalOrder(e: EdgeBuffer): Uint32Array {
  const m = e.length;
  let order = new Uint32Array(m);
  for (let i = 0; i < m; i++) order[i] = i;
  let sorted = true;
  for (let i = 1; i < m && sorted; i++) if (e.t[i]! < e.t[i - 1]!) sorted = false;
  if (sorted) return order;
  const lo = new Uint32Array(m);
  const hi = new Uint32Array(m);
  for (let i = 0; i < m; i++) {
    // Découpé sans dépasser 2^53 : t + 2^53 ne serait pas exact (au-delà de 2^53, une f64 ne représente
    // que les entiers pairs, et deux dates voisines prendraient la même clé). h·2^32 et t − h·2^32 sont
    // exacts pour |t| < 2^53 ; t − h·2^32 est dans [0, 2^32).
    const t = e.t[i]!;
    const h = Math.floor(t / WORD);
    hi[i] = h + HIGH_SHIFT;
    lo[i] = t - h * WORD;
  }
  let tmp = new Uint32Array(m);
  const count = new Uint32Array(0x10001);
  const pass = (key: (i: number) => number) => {
    count.fill(0);
    for (let k = 0; k < m; k++) count[key(order[k]!) + 1]!++;
    for (let b = 0; b < 0x10000; b++) count[b + 1]! += count[b]!;
    for (let k = 0; k < m; k++) {
      const i = order[k]!;
      tmp[count[key(i)]!++] = i;
    }
    [order, tmp] = [tmp, order];
  };
  pass((i) => lo[i]! & 0xffff);
  pass((i) => lo[i]! >>> 16);
  pass((i) => hi[i]! & 0xffff);
  pass((i) => hi[i]! >>> 16);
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
  const t = new Float64Array(total);
  const cursor = offsets.slice(0, n);
  // Remplissage dans l'ordre chronologique : le remplissage par comptage est stable,
  // donc chaque plage est triée par horodatage sans tri supplémentaire.
  const order = chronologicalOrder(e);
  for (let k = 0; k < m; k++) {
    const i = order[k]!;
    const a = e.src[i]!;
    const b = e.dst[i]!;
    const ts = e.t[i]!;
    let p = cursor[a]!++;
    if (positions !== undefined) positions[i] = p;
    nbr[p] = b;
    t[p] = ts;
    p = cursor[b]!++;
    nbr[p] = a;
    t[p] = ts;
  }
  const minKey = m > 0 ? e.t[order[0]!]! : Infinity;
  const maxKey = m > 0 ? e.t[order[m - 1]!]! : -Infinity;
  return { n, offsets, nbr, t, minKey, maxKey };
}

/** Premier indice de la plage de v dont l'horodatage est >= ts (recherche dichotomique). */
export function lowerBound(g: TemporalCsr, v: number, ts: number): number {
  let lo = g.offsets[v]!;
  let hi = g.offsets[v + 1]!;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (g.t[mid]! < ts) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}
