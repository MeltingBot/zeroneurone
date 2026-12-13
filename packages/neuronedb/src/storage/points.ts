// Index de points d'un segment (`ensurePointIndex`) : points rangés selon une courbe de Hilbert
// (src/indexes/spatial/hilbert.ts), par blocs avec leur rectangle englobant exact.
// Fichiers : `pts` (x, y en f64, dans l'ordre de la courbe), `pos` (position du document dans le
// segment, u32), `bounds` (par bloc : minY, maxY, minX, maxX en f64, résident).

import { fileCipher, type KeyRing } from '../crypto/keys';
import { NeuroneDBError } from '../errors';
import { buildHilbertIndex, DEFAULT_BLOCK } from '../indexes/spatial/hilbert';
import type { BlockCache, PagedFile } from './cache';
import type { Dir, SyncFile } from './fs';
import { opaqueName } from './segment';
import { StreamWriter } from './writer';

export interface PointFiles {
  kind: 'point';
  pts: string;
  pos: string;
  bounds: string;
  count: number;
  blockSize: number;
  /** Plusieurs points par document possibles (index géographique) : plus de points que de documents. */
  multi?: true;
}

/** Rectangle de recherche, bornes comprises. */
export interface Rect {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

/** Bit `p` levé dans `bits` (un octet pour huit positions). */
export const hasBit = (bits: Uint8Array, p: number) => (bits[p >>> 3]! & (1 << (p & 7))) !== 0;

const bytesOf = (v: ArrayBufferView) => new Uint8Array(v.buffer, v.byteOffset, v.byteLength);

async function whole(dir: Dir, ring: KeyRing | null, blockBytes: number, data: Uint8Array): Promise<string> {
  const w = await StreamWriter.create(dir, ring, blockBytes, opaqueName());
  try {
    await w.write(data);
    await w.close();
  } catch (err) {
    w.abort(); // fichier fermé : l'appelant (ou la purge) peut le supprimer
    throw err;
  }
  return w.name;
}

/** Écrit l'index des points (x[i], y[i]) des documents aux positions `positions[i]`. */
export async function writePointIndex(
  dir: Dir,
  ring: KeyRing | null,
  blockBytes: number,
  xs: ArrayLike<number>,
  ys: ArrayLike<number>,
  positions: ArrayLike<number>,
  multi = false,
): Promise<PointFiles> {
  const n = xs.length;
  const x = Float64Array.from(xs);
  const y = Float64Array.from(ys);
  const idx = buildHilbertIndex(y, x, DEFAULT_BLOCK);
  const pts = new Float64Array(2 * n);
  const pos = new Uint32Array(n);
  for (let k = 0; k < n; k++) {
    const r = idx.order[k]!;
    pts[2 * k] = x[r]!;
    pts[2 * k + 1] = y[r]!;
    pos[k] = positions[r]!;
  }
  return {
    kind: 'point',
    pts: await whole(dir, ring, blockBytes, bytesOf(pts)),
    pos: await whole(dir, ring, blockBytes, bytesOf(pos)),
    bounds: await whole(dir, ring, blockBytes, bytesOf(idx.bounds)),
    count: n,
    blockSize: idx.blockSize,
    ...(multi ? { multi: true as const } : {}),
  };
}

export class PointIndex {
  private constructor(
    private readonly cache: BlockCache,
    private readonly pts: PagedFile,
    private readonly pos: PagedFile,
    /** Résident : par bloc, minY, maxY, minX, maxX. */
    private readonly bounds: Float64Array,
    readonly count: number,
    private readonly blockSize: number,
    private readonly handles: SyncFile[],
    private readonly docs: number,
  ) {}

  /** `docs` : documents du segment, borne des positions rangées. */
  static async open(dir: Dir, ring: KeyRing | null, cache: BlockCache, files: PointFiles, docs: number): Promise<PointIndex> {
    const handles: SyncFile[] = [];
    try {
      const paged: PagedFile[] = [];
      for (const name of [files.pts, files.pos, files.bounds]) {
        const f = await dir.open(name, false);
        handles.push(f);
        paged.push(await cache.add(f, await fileCipher(ring, name), name));
      }
      const [pts, pos, b] = paged as [PagedFile, PagedFile, PagedFile];
      const most = files.multi === true ? 2 ** 31 - 1 : docs;
      if (!Number.isSafeInteger(files.count) || files.count < 0 || files.count > most || !Number.isSafeInteger(files.blockSize) || files.blockSize < 1) {
        throw new NeuroneDBError('CORRUPT', 'Index de points incohérent avec le manifeste');
      }
      const blocks = Math.ceil(files.count / files.blockSize);
      if (pts.bytes !== 16 * files.count || pos.bytes !== 4 * files.count || b.bytes !== 32 * blocks) throw new NeuroneDBError('CORRUPT', 'Index de points incohérent avec le manifeste');
      const bounds = new Float64Array(4 * blocks);
      if (blocks > 0) await cache.read([{ file: b, from: 0, to: b.bytes, out: bytesOf(bounds), outAt: 0 }]);
      return new PointIndex(cache, pts, pos, bounds, files.count, files.blockSize, handles, docs);
    } catch (err) {
      for (const h of handles) h.close();
      throw err;
    }
  }

  /**
   * Positions (sans doublon) des documents dont un point est gardé : les blocs dont le rectangle passe
   * `touch` (minY, maxY, minX, maxX), puis chaque point par `keep(x, y)`.
   */
  async visit(touch: (minY: number, maxY: number, minX: number, maxX: number) => boolean, keep: (x: number, y: number) => boolean): Promise<Set<number>> {
    const blocks = this.bounds.length / 4;
    const runs: [number, number][] = [];
    for (let b = 0; b < blocks; b++) {
      const o = 4 * b;
      if (!touch(this.bounds[o]!, this.bounds[o + 1]!, this.bounds[o + 2]!, this.bounds[o + 3]!)) continue;
      const last = runs[runs.length - 1];
      if (last !== undefined && last[1] === b) last[1] = b + 1;
      else runs.push([b, b + 1]);
    }
    const out = new Set<number>();
    for (const [b0, b1] of runs) {
      const k0 = b0 * this.blockSize;
      const k1 = Math.min(this.count, b1 * this.blockSize);
      const pts = new Float64Array(2 * (k1 - k0));
      const pos = new Uint32Array(k1 - k0);
      await this.cache.read([
        { file: this.pts, from: 16 * k0, to: 16 * k1, out: bytesOf(pts), outAt: 0 },
        { file: this.pos, from: 4 * k0, to: 4 * k1, out: bytesOf(pos), outAt: 0 },
      ]);
      for (let k = 0; k < k1 - k0; k++) {
        if (pos[k]! >= this.docs) throw new NeuroneDBError('CORRUPT', 'Position de point hors du segment');
        if (keep(pts[2 * k]!, pts[2 * k + 1]!)) out.add(pos[k]!);
      }
      pts.fill(0);
    }
    return out;
  }

  /**
   * Blocs du cache que lirait un parcours du rectangle avec un filtre de positions (`search`, `countGrid`
   * avec `only`) : ceux des coordonnées et des positions des blocs de points qui le touchent, comptés sur
   * les bornes résidentes (aucune E/S). Le coût d'un parcours, comparé à celui de relire des documents.
   */
  cacheBlocksIn(r: Rect): number {
    const blocks = this.bounds.length / 4;
    const bb = this.cache.blockBytes;
    let n = 0;
    const last = [-1, -1]; // dernier bloc du cache compté, coordonnées puis positions
    for (let b = 0; b < blocks; b++) {
      const o = 4 * b;
      if (this.bounds[o + 1]! < r.minY || this.bounds[o]! > r.maxY || this.bounds[o + 3]! < r.minX || this.bounds[o + 2]! > r.maxX) continue;
      const k0 = b * this.blockSize;
      const k1 = Math.min(this.count, k0 + this.blockSize);
      [16, 4].forEach((width, f) => {
        const first = Math.max(Math.floor((width * k0) / bb), last[f]! + 1);
        const end = Math.floor((width * k1 - 1) / bb);
        if (end >= first) {
          n += end - first + 1;
          last[f] = end;
        }
      });
    }
    return n;
  }

  /**
   * Tous les points des positions dont le bit est levé dans `only` (un ensemble d'ids, `idSet`), lus par
   * paquets de blocs, dans l'ordre de l'index : un document à plusieurs points y figure plusieurs fois.
   */
  async pointsWith(only: Uint8Array): Promise<{ pos: Uint32Array; x: Float64Array; y: Float64Array }> {
    const pos: number[] = [];
    const xs: number[] = [];
    const ys: number[] = [];
    const step = 512 * this.blockSize;
    for (let k0 = 0; k0 < this.count; k0 += step) {
      const k1 = Math.min(this.count, k0 + step);
      const pts = new Float64Array(2 * (k1 - k0));
      const at = new Uint32Array(k1 - k0);
      await this.cache.read([
        { file: this.pts, from: 16 * k0, to: 16 * k1, out: bytesOf(pts), outAt: 0 },
        { file: this.pos, from: 4 * k0, to: 4 * k1, out: bytesOf(at), outAt: 0 },
      ]);
      for (let k = 0; k < k1 - k0; k++) {
        const p = at[k]!;
        if (p >= this.docs) throw new NeuroneDBError('CORRUPT', 'Position de point hors du segment');
        if (!hasBit(only, p)) continue;
        pos.push(p);
        xs.push(pts[2 * k]!);
        ys.push(pts[2 * k + 1]!);
      }
      pts.fill(0);
    }
    return { pos: Uint32Array.from(pos), x: Float64Array.from(xs), y: Float64Array.from(ys) };
  }

  /**
   * Positions des documents dont le point est dans le rectangle (bornes comprises), au plus `limit` ;
   * `only` : seulement les positions dont le bit y est levé (un ensemble d'ids, `idSet`).
   */
  async search(r: Rect, limit = Infinity, only: Uint8Array | null = null): Promise<number[]> {
    const blocks = this.bounds.length / 4;
    // Blocs dont le rectangle touche la zone, regroupés en plages de blocs voisins.
    const runs: [number, number][] = [];
    for (let b = 0; b < blocks; b++) {
      const o = 4 * b;
      if (this.bounds[o + 1]! < r.minY || this.bounds[o]! > r.maxY || this.bounds[o + 3]! < r.minX || this.bounds[o + 2]! > r.maxX) continue;
      const last = runs[runs.length - 1];
      if (last !== undefined && last[1] === b) last[1] = b + 1;
      else runs.push([b, b + 1]);
    }
    const out: number[] = [];
    for (const [b0, b1] of runs) {
      const k0 = b0 * this.blockSize;
      const k1 = Math.min(this.count, b1 * this.blockSize);
      const pts = new Float64Array(2 * (k1 - k0));
      const pos = new Uint32Array(k1 - k0);
      await this.cache.read([
        { file: this.pts, from: 16 * k0, to: 16 * k1, out: bytesOf(pts), outAt: 0 },
        { file: this.pos, from: 4 * k0, to: 4 * k1, out: bytesOf(pos), outAt: 0 },
      ]);
      for (let k = 0; k < k1 - k0; k++) if (pos[k]! >= this.docs) throw new NeuroneDBError('CORRUPT', 'Position de point hors du segment');
      for (let k = 0; k < k1 - k0; k++) {
        const x = pts[2 * k]!;
        const y = pts[2 * k + 1]!;
        if (x >= r.minX && x <= r.maxX && y >= r.minY && y <= r.maxY && (only === null || hasBit(only, pos[k]!))) {
          out.push(pos[k]!);
          if (out.length >= limit) return out;
        }
      }
      pts.fill(0);
    }
    return out;
  }

  /**
   * Points du rectangle comptés par case d'une grille `cols` × `rows` posée sur lui (case (i, j) en
   * `counts[j * cols + i]`, x croissant avec i, y avec j ; les bords droit et bas comptent dans la
   * dernière case), ajoutés à `counts`. Seuls les blocs qui touchent le rectangle sont lus, et seulement
   * leurs coordonnées (et leurs positions si `skip`, positions des versions masquées, n'est pas vide, ou
   * si `only`, bits des positions gardées : un ensemble d'ids, `idSet`).
   */
  async countGrid(r: Rect, cols: number, rows: number, counts: Uint32Array, skip: ReadonlySet<number> | null, only: Uint8Array | null = null): Promise<number> {
    const blocks = this.bounds.length / 4;
    const sx = r.maxX > r.minX ? cols / (r.maxX - r.minX) : 0;
    const sy = r.maxY > r.minY ? rows / (r.maxY - r.minY) : 0;
    let total = 0;
    for (let b = 0; b < blocks; b++) {
      const o = 4 * b;
      if (this.bounds[o + 1]! < r.minY || this.bounds[o]! > r.maxY || this.bounds[o + 3]! < r.minX || this.bounds[o + 2]! > r.maxX) continue;
      const k0 = b * this.blockSize;
      const k1 = Math.min(this.count, k0 + this.blockSize);
      // Sans filtre de positions, un bloc entier dans le rectangle et dont les deux coins opposés tombent
      // dans la même case y compte tous ses points : la case est monotone en x et en y (même formule que
      // la boucle par point), les points du bloc n'en ont pas d'autre. Aucune lecture.
      if (skip === null || skip.size === 0) {
        if (only === null && this.bounds[o]! >= r.minY && this.bounds[o + 1]! <= r.maxY && this.bounds[o + 2]! >= r.minX && this.bounds[o + 3]! <= r.maxX) {
          const i0 = Math.min(cols - 1, Math.floor((this.bounds[o + 2]! - r.minX) * sx));
          const j0 = Math.min(rows - 1, Math.floor((this.bounds[o]! - r.minY) * sy));
          const i1 = Math.min(cols - 1, Math.floor((this.bounds[o + 3]! - r.minX) * sx));
          const j1 = Math.min(rows - 1, Math.floor((this.bounds[o + 1]! - r.minY) * sy));
          if (i0 === i1 && j0 === j1) {
            counts[j0 * cols + i0]! += k1 - k0;
            total += k1 - k0;
            continue;
          }
        }
      }
      const pts = new Float64Array(2 * (k1 - k0));
      const reads = [{ file: this.pts, from: 16 * k0, to: 16 * k1, out: bytesOf(pts), outAt: 0 }];
      const pos = (skip !== null && skip.size > 0) || only !== null ? new Uint32Array(k1 - k0) : null;
      if (pos !== null) reads.push({ file: this.pos, from: 4 * k0, to: 4 * k1, out: bytesOf(pos), outAt: 0 });
      await this.cache.read(reads);
      for (let k = 0; k < k1 - k0; k++) {
        const x = pts[2 * k]!;
        const y = pts[2 * k + 1]!;
        if (x < r.minX || x > r.maxX || y < r.minY || y > r.maxY) continue;
        if (pos !== null && ((skip !== null && skip.has(pos[k]!)) || (only !== null && !hasBit(only, pos[k]!)))) continue;
        const i = Math.min(cols - 1, Math.floor((x - r.minX) * sx));
        const j = Math.min(rows - 1, Math.floor((y - r.minY) * sy));
        counts[j * cols + i]!++;
        total++;
      }
      pts.fill(0);
    }
    return total;
  }

  /**
   * Rectangle englobant des points, lu dans les bornes résidentes des blocs (aucune E/S) ; null s'il
   * n'y a aucun point. Les points de versions masquées y comptent : c'est un majorant.
   */
  extent(): Rect | null {
    const blocks = this.bounds.length / 4;
    if (blocks === 0) return null;
    let minY = Infinity;
    let maxY = -Infinity;
    let minX = Infinity;
    let maxX = -Infinity;
    for (let b = 0; b < blocks; b++) {
      const o = 4 * b;
      if (this.bounds[o]! < minY) minY = this.bounds[o]!;
      if (this.bounds[o + 1]! > maxY) maxY = this.bounds[o + 1]!;
      if (this.bounds[o + 2]! < minX) minX = this.bounds[o + 2]!;
      if (this.bounds[o + 3]! > maxX) maxX = this.bounds[o + 3]!;
    }
    return { minX, minY, maxX, maxY };
  }

  get residentBytes(): number {
    return this.bounds.byteLength;
  }

  close(): void {
    for (const h of this.handles) h.close();
    this.handles.length = 0;
  }
}
