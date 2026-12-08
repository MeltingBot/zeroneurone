// Index spatial statique d'un segment (BIGDATA.md §5) : points triés selon une courbe de Hilbert,
// regroupés en blocs consécutifs avec leur rectangle englobant exact (flottants 64 bits).
// C'est le premier niveau d'un R-tree empaqueté de type Flatbush ; à quelques millions de points,
// parcourir les rectangles des blocs coûte moins qu'un niveau supplémentaire (non mesuré au-delà).

export interface SpatialBox {
  minLat: number;
  maxLat: number;
  minLon: number;
  maxLon: number;
}

export interface HilbertIndex {
  /** Lignes du segment, dans l'ordre de la courbe. */
  readonly order: Uint32Array;
  readonly blockSize: number;
  /** Par bloc : minLat, maxLat, minLon, maxLon. */
  readonly bounds: Float64Array;
}

export const DEFAULT_BLOCK = 128;
const GRID = 0xffff;

/** Distance le long de la courbe de Hilbert d'ordre 16 (x, y dans 0..65535). */
export function hilbertD(x: number, y: number): number {
  let d = 0;
  for (let s = 1 << 15; s > 0; s >>>= 1) {
    const rx = (x & s) > 0 ? 1 : 0;
    const ry = (y & s) > 0 ? 1 : 0;
    d += s * s * ((3 * rx) ^ ry);
    if (ry === 0) {
      if (rx === 1) {
        x = s - 1 - x;
        y = s - 1 - y;
      }
      const t = x;
      x = y;
      y = t;
    }
  }
  return d;
}

export function buildHilbertIndex(lat: Float64Array, lon: Float64Array, blockSize = DEFAULT_BLOCK): HilbertIndex {
  const n = lat.length;
  let minLat = Infinity;
  let maxLat = -Infinity;
  let minLon = Infinity;
  let maxLon = -Infinity;
  for (let i = 0; i < n; i++) {
    if (lat[i]! < minLat) minLat = lat[i]!;
    if (lat[i]! > maxLat) maxLat = lat[i]!;
    if (lon[i]! < minLon) minLon = lon[i]!;
    if (lon[i]! > maxLon) maxLon = lon[i]!;
  }
  const sx = maxLon > minLon ? GRID / (maxLon - minLon) : 0;
  const sy = maxLat > minLat ? GRID / (maxLat - minLat) : 0;
  const keys = new Float64Array(n);
  for (let i = 0; i < n; i++) keys[i] = hilbertD(Math.floor((lon[i]! - minLon) * sx), Math.floor((lat[i]! - minLat) * sy));
  const order = Uint32Array.from({ length: n }, (_, i) => i).sort((a, b) => keys[a]! - keys[b]! || a - b);

  const blocks = Math.ceil(n / blockSize);
  const bounds = new Float64Array(blocks * 4);
  for (let b = 0; b < blocks; b++) {
    let a0 = Infinity;
    let a1 = -Infinity;
    let o0 = Infinity;
    let o1 = -Infinity;
    for (let k = b * blockSize, end = Math.min(n, k + blockSize); k < end; k++) {
      const r = order[k]!;
      if (lat[r]! < a0) a0 = lat[r]!;
      if (lat[r]! > a1) a1 = lat[r]!;
      if (lon[r]! < o0) o0 = lon[r]!;
      if (lon[r]! > o1) o1 = lon[r]!;
    }
    bounds.set([a0, a1, o0, o1], b * 4);
  }
  return { order, blockSize, bounds };
}

/**
 * Appelle `visit(ligne)` pour chaque point du rectangle (bornes comprises), filtre exact compris.
 * `visit` renvoie true pour arrêter le parcours.
 */
export function searchBox(
  idx: HilbertIndex,
  lat: Float64Array,
  lon: Float64Array,
  box: SpatialBox,
  visit: (row: number) => boolean,
): void {
  const { order, blockSize, bounds } = idx;
  const blocks = bounds.length / 4;
  for (let b = 0; b < blocks; b++) {
    const o = b * 4;
    if (bounds[o + 1]! < box.minLat || bounds[o]! > box.maxLat || bounds[o + 3]! < box.minLon || bounds[o + 2]! > box.maxLon) continue;
    for (let k = b * blockSize, end = Math.min(order.length, k + blockSize); k < end; k++) {
      const r = order[k]!;
      const y = lat[r]!;
      const x = lon[r]!;
      if (y >= box.minLat && y <= box.maxLat && x >= box.minLon && x <= box.maxLon && visit(r)) return;
    }
  }
}
