// Index (entité, temps) d'un segment : pour chaque entité, la plage de ses lignes triées par
// horodatage. Même forme qu'un CSR : `offsets[e]..offsets[e+1]` dans `rows`. Une fenêtre se
// trouve par recherche dichotomique dans la plage.

export interface GroupedIndex {
  readonly offsets: Uint32Array;
  readonly rows: Uint32Array;
}

/** `entity[i]` : entité de la ligne i (0..n-1) ; `key(i)` : horodatage de la ligne i, en ms. */
export function buildGroupedIndex(entity: Uint32Array, n: number, key: (row: number) => number): GroupedIndex {
  const m = entity.length;
  const offsets = new Uint32Array(n + 1);
  for (let i = 0; i < m; i++) offsets[entity[i]! + 1]!++;
  for (let v = 0; v < n; v++) offsets[v + 1]! += offsets[v]!;
  const keys = new Float64Array(m);
  for (let i = 0; i < m; i++) keys[i] = key(i);
  // Lignes triées par horodatage, puis réparties par entité : le comptage est stable, donc chaque
  // plage reste triée.
  const byTime = Uint32Array.from({ length: m }, (_, i) => i).sort((a, b) => keys[a]! - keys[b]! || a - b);
  const rows = new Uint32Array(m);
  const cursor = offsets.slice(0, n);
  for (let k = 0; k < m; k++) {
    const r = byTime[k]!;
    rows[cursor[entity[r]!]!++] = r;
  }
  return { offsets, rows };
}

/** Lignes de l'entité dont l'horodatage est dans [w0, w1], dans l'ordre chronologique. */
export function rowsInWindow(idx: GroupedIndex, e: number, w0: number, w1: number, key: (row: number) => number): Uint32Array {
  const { offsets, rows } = idx;
  let lo = offsets[e]!;
  let hi = offsets[e + 1]!;
  const end = hi;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (key(rows[mid]!) < w0) lo = mid + 1;
    else hi = mid;
  }
  let stop = lo;
  while (stop < end && key(rows[stop]!) <= w1) stop++;
  return rows.subarray(lo, stop);
}
