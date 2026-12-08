// Index de vecteurs d'un segment (`ensureVectorIndex`) : une ligne par document, dans l'ordre des
// documents du segment. Ligne : un octet de présence (1 : vecteur, 0 : aucun), puis `dims` composantes
// k du vecteur normalisé, × 127, en int8. Le produit d'une ligne par la requête quantifiée classe les
// candidats ; les meilleurs sont renotés par le cosinus exact de leur ligne (src/engine.ts, `similar`).
// La colonne est la seule copie du vecteur (DESIGN, décision 29) : il est retiré du corps du document
// et rendu sous sa forme canonique k / 127, qui se requantifie à l'identique.
// Fichier : `rows` ((dims + 1) × documents octets), lu par le cache, jamais résident.

import { fileCipher, type KeyRing } from '../crypto/keys';
import { NeuroneDBError } from '../errors';
import type { BlockCache, PagedFile } from './cache';
import type { Dir, SyncFile } from './fs';
import { opaqueName } from './segment';
import { StreamWriter } from './writer';

export interface VectorFiles {
  kind: 'vector';
  rows: string;
  dims: number;
  /** Lignes : une par document du segment. */
  count: number;
}

/** Dimensions au plus d'un index de vecteurs. */
export const MAX_DIMS = 4096;

/**
 * Le vecteur `v` normalisé, quantifié dans `out` à partir de `at` (octet de présence, puis `dims`
 * octets) ; faux, et la ligne laissée absente, si `v` n'est pas un vecteur de `dims` nombres finis non
 * tous nuls.
 */
export function quantize(v: unknown, dims: number, out: Int8Array, at: number): boolean {
  out.fill(0, at, at + dims + 1);
  const n = readVector(v, dims);
  if (n === null) return false;
  out[at] = 1;
  const k = onGrid(v as ArrayLike<number>, dims);
  if (k !== null) out.set(k, at + 1);
  else for (let i = 0; i < dims; i++) out[at + 1 + i] = Math.round(n[i]! * 127);
  return true;
}

/**
 * Les composantes k d'un vecteur déjà canonique (chaque composante vaut k / 127, k entier de -127 à
 * 127, et la norme de k est celle d'un vecteur normalisé quantifié), ou null. Une forme canonique se
 * requantifie ainsi à l'identique (export puis import, vidage, fusion).
 */
function onGrid(v: ArrayLike<number>, dims: number): Int8Array | null {
  const k = new Int8Array(dims);
  let sq = 0;
  for (let i = 0; i < dims; i++) {
    const x = v[i]! * 127;
    const r = Math.round(x);
    if (Math.abs(x - r) > 1e-9 || r < -127 || r > 127) return null;
    k[i] = r;
    sq += r * r;
  }
  // Arrondi de chaque composante d'au plus 1/2 : la norme reste à 0,5 × √dims de 127
  return Math.abs(Math.sqrt(sq) - 127) <= 0.5 * Math.sqrt(dims) + 1e-9 ? k : null;
}

/** Forme canonique (k / 127) d'un vecteur valide, ou null s'il n'en est pas un. */
export function canonical(v: unknown, dims: number): number[] | null {
  const row = new Int8Array(dims + 1);
  if (!quantize(v, dims, row, 0)) return null;
  return rowValue(row, 0, dims);
}

/** Le vecteur d'une ligne présente, sous sa forme canonique (k / 127). */
export function rowValue(rows: Int8Array, at: number, dims: number): number[] {
  const out = new Array<number>(dims);
  for (let i = 0; i < dims; i++) out[i] = rows[at + 1 + i]! / 127;
  return out;
}

/** Cosinus exact entre la ligne `at` (présente) et la requête normalisée `q`. */
export function cosineRow(rows: Int8Array, at: number, q: ArrayLike<number>, dims: number): number {
  let dot = 0;
  let sq = 0;
  for (let i = 0; i < dims; i++) {
    const k = rows[at + 1 + i]!;
    dot += k * q[i]!;
    sq += k * k;
  }
  return sq === 0 ? 0 : dot / Math.sqrt(sq);
}

/** Le vecteur `v` normalisé (norme 1), ou null s'il n'a pas `dims` nombres finis non tous nuls. */
export function readVector(v: unknown, dims: number): Float64Array | null {
  if (!(Array.isArray(v) || ArrayBuffer.isView(v)) || (v as ArrayLike<unknown>).length !== dims) return null;
  const a = v as ArrayLike<unknown>;
  const out = new Float64Array(dims);
  let sq = 0;
  for (let i = 0; i < dims; i++) {
    const x = a[i];
    if (typeof x !== 'number' || !Number.isFinite(x)) return null;
    out[i] = x;
    sq += x * x;
  }
  if (sq === 0) return null;
  const inv = 1 / Math.sqrt(sq);
  for (let i = 0; i < dims; i++) out[i]! *= inv;
  return out;
}

/** Produit de la ligne `at` de `rows` (sans son octet de présence) par la requête quantifiée `q`. */
export function dotRow(rows: Int8Array, at: number, q: Int8Array, dims: number): number {
  let s = 0;
  for (let i = 0; i < dims; i++) s += rows[at + 1 + i]! * q[i]!;
  return s;
}

/** Écrit un index de vecteurs d'un coup : `rows` tient les lignes dans l'ordre des documents. */
export async function writeVectorIndex(dir: Dir, ring: KeyRing | null, blockBytes: number, rows: Int8Array, dims: number): Promise<VectorFiles> {
  const w = await VectorWriter.create(dir, ring, blockBytes, dims);
  try {
    await w.push(rows);
    return await w.close();
  } catch (err) {
    w.abort();
    throw err;
  }
}

/** Écrit un index de vecteurs ligne après ligne (fusion des segments : documents dans l'ordre final). */
export class VectorWriter {
  private buf: Int8Array;
  private n = 0;
  private rows = 0;

  private constructor(
    private readonly w: StreamWriter,
    readonly dims: number,
  ) {
    this.buf = new Int8Array((dims + 1) * 1024);
  }

  static async create(dir: Dir, ring: KeyRing | null, blockBytes: number, dims: number): Promise<VectorWriter> {
    return new VectorWriter(await StreamWriter.create(dir, ring, blockBytes, opaqueName()), dims);
  }

  get name(): string {
    return this.w.name;
  }

  /** Une ligne pour le vecteur `v` (absente s'il n'en est pas un). */
  async add(v: unknown): Promise<void> {
    quantize(v, this.dims, this.buf, this.n);
    this.n += this.dims + 1;
    this.rows++;
    if (this.n === this.buf.length) await this.flush();
  }

  /** Une ligne déjà quantifiée : `rows` à partir de `at` (dims + 1 octets ; fusion des segments). */
  async addRow(rows: Int8Array, at: number): Promise<void> {
    this.buf.set(rows.subarray(at, at + this.dims + 1), this.n);
    this.n += this.dims + 1;
    this.rows++;
    if (this.n === this.buf.length) await this.flush();
  }

  /** Lignes déjà quantifiées. */
  async push(rows: Int8Array): Promise<void> {
    await this.flush();
    if (rows.length % (this.dims + 1) !== 0) throw new NeuroneDBError('INTERNAL', 'Lignes de vecteurs incomplètes');
    await this.w.write(new Uint8Array(rows.buffer, rows.byteOffset, rows.byteLength));
    this.rows += rows.length / (this.dims + 1);
  }

  private async flush(): Promise<void> {
    if (this.n === 0) return;
    await this.w.write(new Uint8Array(this.buf.buffer, 0, this.n).slice());
    this.n = 0;
  }

  async close(): Promise<VectorFiles> {
    await this.flush();
    await this.w.close();
    return { kind: 'vector', rows: this.w.name, dims: this.dims, count: this.rows };
  }

  abort(): void {
    this.w.abort();
  }
}

export class VectorIndex {
  private constructor(
    private readonly cache: BlockCache,
    private readonly file: PagedFile,
    readonly dims: number,
    readonly count: number,
    private readonly handles: SyncFile[],
  ) {}

  static async open(dir: Dir, ring: KeyRing | null, cache: BlockCache, files: VectorFiles, docs: number): Promise<VectorIndex> {
    const f = await dir.open(files.rows, false);
    try {
      const paged = await cache.add(f, await fileCipher(ring, files.rows), files.rows);
      if (!Number.isSafeInteger(files.dims) || files.dims < 1 || files.dims > MAX_DIMS || files.count !== docs || paged.bytes !== (files.dims + 1) * files.count) {
        throw new NeuroneDBError('CORRUPT', 'Index de vecteurs incohérent avec le manifeste');
      }
      return new VectorIndex(cache, paged, files.dims, files.count, [f]);
    } catch (err) {
      f.close();
      throw err;
    }
  }

  /** Lignes [from, to) : (dims + 1) octets chacune. */
  async range(from: number, to: number): Promise<Int8Array> {
    const row = this.dims + 1;
    const out = new Int8Array((to - from) * row);
    if (to > from) await this.cache.read([{ file: this.file, from: from * row, to: to * row, out: new Uint8Array(out.buffer), outAt: 0 }]);
    return out;
  }

  /** Lignes des positions données, dans leur ordre. */
  async at(positions: readonly number[]): Promise<Int8Array> {
    const row = this.dims + 1;
    const out = new Int8Array(positions.length * row);
    const bytes = new Uint8Array(out.buffer);
    if (positions.length > 0) await this.cache.read(positions.map((p, i) => ({ file: this.file, from: p * row, to: (p + 1) * row, out: bytes, outAt: i * row })));
    return out;
  }

  get residentBytes(): number {
    return 0;
  }

  close(): void {
    for (const h of this.handles) h.close();
    this.handles.length = 0;
  }
}

/** Chemin d'un index de vecteurs, découpé, et ses dimensions. */
export interface VectorPath {
  parts: readonly string[];
  dims: number;
}

/**
 * Le document sans les vecteurs valides de ces chemins (la colonne en garde la seule copie). Les objets
 * traversés sont copiés, jamais modifiés ; un objet parent resté vide est gardé, pour être recomposé à
 * l'identique. Un vecteur invalide (non quantifiable) reste dans le corps.
 */
export function stripVectors(doc: Record<string, unknown>, paths: readonly VectorPath[]): Record<string, unknown> {
  let out = doc;
  for (const { parts, dims } of paths) {
    let v: unknown = out;
    for (const p of parts) v = v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>)[p] : undefined;
    if (readVector(v, dims) === null) continue;
    const copy = (o: Record<string, unknown>, i: number): Record<string, unknown> => {
      const c = { ...o };
      if (i === parts.length - 1) delete c[parts[i]!];
      else c[parts[i]!] = copy(o[parts[i]!] as Record<string, unknown>, i + 1);
      return c;
    };
    out = copy(out, 0);
  }
  return out;
}

/** Remet un vecteur à son chemin (document fraîchement relu : modifié sur place, parents créés au besoin). */
export function setVector(doc: Record<string, unknown>, parts: readonly string[], value: number[]): void {
  let o = doc;
  for (let i = 0; i < parts.length - 1; i++) {
    const next = o[parts[i]!];
    if (next === null || typeof next !== 'object' || Array.isArray(next)) o[parts[i]!] = {};
    o = o[parts[i]!] as Record<string, unknown>;
  }
  o[parts[parts.length - 1]!] = value;
}
