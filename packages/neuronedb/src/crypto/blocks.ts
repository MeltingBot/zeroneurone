// Fichier chiffré par blocs (BIGDATA.md §6) : le clair est découpé en blocs de taille fixe (le
// dernier peut être plus court), chacun scellé indépendamment. Un bloc se relit seul, sans
// déchiffrer le reste du fichier.
//
// Format scellé 2 (prototypes des bancs seulement, bench/engines : le moteur ne le lit plus) : blocs
// scellés à la suite, de taille fixe. Données associées de chaque bloc : version du format, id du fichier, index du bloc et
// drapeau « dernier bloc ». Un bloc déplacé, échangé entre fichiers ou réordonné est refusé (index,
// id) ; un fichier tronqué de blocs entiers aussi (son nouveau dernier bloc n'a pas été scellé comme
// dernier), de même qu'un fichier allongé (l'ancien dernier bloc l'a été).
//
// Format scellé 3 (écrit depuis le format 9 de la base, DESIGN décision 18) : chaque bloc de clair est
// compressé (deflate brut, CompressionStream) avant d'être scellé, et gardé brut quand la compression
// ne gagne rien ; les blocs scellés ont donc des tailles variables. Disposition :
//   [bloc 0][bloc 1]…[bloc n-1][table scellée][fin]
// - fin, en clair, FOOTER_BYTES octets : longueur de la table scellée (u32), puis la marque MAGIC ;
// - table, scellée à part : version (3), taille de bloc, nombre de blocs, puis par bloc sa longueur
//   scellée (u32, bit de poids fort : compressé) et la longueur de son clair (u32) ;
// - données associées d'un bloc : version, id du fichier, index, longueur du clair, drapeau compressé ;
//   de la table : version, id, marqueur de table et nombre de blocs. La table authentifie le nombre de
//   blocs et leurs longueurs : un bloc retiré, ajouté, échangé ou tronqué est refusé.
// Le moteur ne lit que le format 3 : un fichier sans la marque, ou dont la table est refusée, est
// refusé (CORRUPT). La longueur d'un bloc compressé dit combien son clair se compresse (fuite connue et
// acceptée, du type CRIME : DESIGN décision 18).

import { DecryptError, type BlockCipher } from './cipher';
import { compressElsewhere, inflateElsewhere } from './deflatePool';

export const SEALED_FORMAT_VERSION = 2;
/** Taille de bloc par défaut : celle des segments du moteur (DESIGN, décision 2). */
export const DEFAULT_BLOCK_BYTES = 64 * 1024;

/** Taille de bloc des prototypes du banc (bench/engines), gardée pour que leurs résultats restent comparables. */
export const PROTOTYPE_BLOCK_BYTES = 256 * 1024;

const encoder = new TextEncoder();

/** Données associées du bloc `index` d'un fichier ; `final` : c'est son dernier bloc. */
export function blockAadFinal(fileId: string, index: number, final: boolean): Uint8Array {
  const id = encoder.encode(fileId);
  const aad = new Uint8Array(4 + 4 + id.length + 4 + 1);
  const v = new DataView(aad.buffer);
  v.setUint32(0, SEALED_FORMAT_VERSION, true);
  v.setUint32(4, id.length, true);
  aad.set(id, 8);
  v.setUint32(8 + id.length, index, true);
  aad[12 + id.length] = final ? 1 : 0;
  return aad;
}

/** Données associées du bloc `index` d'un fichier de `count` blocs. */
export function blockAad(fileId: string, index: number, count: number): Uint8Array {
  return blockAadFinal(fileId, index, index === count - 1);
}

export interface SealedLayout {
  blockBytes: number;
  overhead: number;
  /** Nombre de blocs et taille du clair, déduits de la taille du fichier scellé. */
  count: number;
  plainBytes: number;
}

export function sealedLayout(cipher: BlockCipher, blockBytes: number, sealedBytes: number): SealedLayout {
  const overhead = cipher.nonceBytes + cipher.tagBytes;
  const full = blockBytes + overhead;
  // Un fichier vide est scellé en un bloc vide, pour que sa longueur soit authentifiée aussi.
  const count = Math.max(1, Math.ceil(sealedBytes / full));
  const plainBytes = sealedBytes - count * overhead;
  if (plainBytes < 0 || sealedBytes - (count - 1) * full < overhead) throw new DecryptError('Taille de fichier scellé incohérente');
  return { blockBytes, overhead, count, plainBytes };
}

export async function sealFile(cipher: BlockCipher, fileId: string, plain: Uint8Array, blockBytes = DEFAULT_BLOCK_BYTES): Promise<Uint8Array> {
  const count = Math.max(1, Math.ceil(plain.length / blockBytes));
  const overhead = cipher.nonceBytes + cipher.tagBytes;
  const out = new Uint8Array(plain.length + count * overhead);
  for (let i = 0; i < count; i++) {
    const sealed = await cipher.seal(plain.subarray(i * blockBytes, Math.min(plain.length, (i + 1) * blockBytes)), blockAad(fileId, i, count));
    out.set(sealed, i * (blockBytes + overhead));
  }
  return out;
}

export async function openFile(cipher: BlockCipher, fileId: string, sealed: Uint8Array, blockBytes = DEFAULT_BLOCK_BYTES): Promise<Uint8Array> {
  const l = sealedLayout(cipher, blockBytes, sealed.length);
  const out = new Uint8Array(l.plainBytes);
  for (let i = 0; i < l.count; i++) {
    const from = i * (blockBytes + l.overhead);
    const plainLen = Math.min(blockBytes, l.plainBytes - i * blockBytes);
    await cipher.open(sealed.subarray(from, from + plainLen + l.overhead), blockAad(fileId, i, l.count), out.subarray(i * blockBytes, i * blockBytes + plainLen));
  }
  return out;
}

/** Position et longueur du bloc `i` dans le fichier scellé. */
export function blockRange(l: SealedLayout, i: number): { at: number; sealedLen: number; plainLen: number } {
  const plainLen = Math.min(l.blockBytes, l.plainBytes - i * l.blockBytes);
  return { at: i * (l.blockBytes + l.overhead), sealedLen: plainLen + l.overhead, plainLen };
}

// ---------- format scellé 3 : blocs compressés de taille variable ----------

export const SEALED_V3 = 3;
/** Marque de fin d'un fichier au format scellé 3. */
const MAGIC = new Uint8Array([0x4e, 0x44, 0x42, 0x53, 0x45, 0x41, 0x4c, 0x33]); // « NDBSEAL3 »
/** Fin de fichier : longueur de la table scellée (u32) et marque. */
export const FOOTER_BYTES = 4 + MAGIC.length;
/** Bit de poids fort de la longueur scellée d'un bloc dans la table : bloc compressé. */
const COMPRESSED = 0x80000000;
const TABLE_INDEX = 0xffffffff;

function aadV3(fileId: string, index: number, a: number, b: number): Uint8Array {
  const id = encoder.encode(fileId);
  const aad = new Uint8Array(4 + 4 + id.length + 4 + 4 + 1);
  const v = new DataView(aad.buffer);
  v.setUint32(0, SEALED_V3, true);
  v.setUint32(4, id.length, true);
  aad.set(id, 8);
  v.setUint32(8 + id.length, index, true);
  v.setUint32(12 + id.length, a, true);
  aad[16 + id.length] = b;
  return aad;
}

/** Données associées du bloc `index` (format 3) : longueur de son clair, et s'il est compressé. */
export function blockAadV3(fileId: string, index: number, plainLen: number, compressed: boolean): Uint8Array {
  return aadV3(fileId, index, plainLen, compressed ? 1 : 0);
}

/** Données associées de la table d'un fichier de `count` blocs (format 3). */
export function tableAadV3(fileId: string, count: number): Uint8Array {
  return aadV3(fileId, TABLE_INDEX, count, 0);
}

/** Un bloc tel que la table le décrit. */
export interface BlockEntry {
  sealedLen: number;
  plainLen: number;
  compressed: boolean;
}

export function encodeTable(blockBytes: number, entries: readonly BlockEntry[]): Uint8Array {
  const out = new Uint8Array(12 + 8 * entries.length);
  const v = new DataView(out.buffer);
  v.setUint32(0, SEALED_V3, true);
  v.setUint32(4, blockBytes, true);
  v.setUint32(8, entries.length, true);
  entries.forEach((e, i) => {
    v.setUint32(12 + 8 * i, (e.sealedLen | (e.compressed ? COMPRESSED : 0)) >>> 0, true);
    v.setUint32(16 + 8 * i, e.plainLen, true);
  });
  return out;
}

export function encodeFooter(tableSealedLen: number): Uint8Array {
  const out = new Uint8Array(FOOTER_BYTES);
  new DataView(out.buffer).setUint32(0, tableSealedLen, true);
  out.set(MAGIC, 4);
  return out;
}

/** Si ces derniers octets d'un fichier sont la fin d'un fichier au format 3 : la longueur de sa table scellée. */
export function footerTableLength(tail: Uint8Array): number | null {
  if (tail.length !== FOOTER_BYTES) return null;
  for (let i = 0; i < MAGIC.length; i++) if (tail[4 + i] !== MAGIC[i]) return null;
  return new DataView(tail.buffer, tail.byteOffset, tail.byteLength).getUint32(0, true);
}

/** Disposition d'un fichier au format 3, d'après sa table. */
export interface SealedLayoutV3 {
  version: 3;
  blockBytes: number;
  overhead: number;
  count: number;
  plainBytes: number;
  /** Position du bloc i dans le fichier (count + 1 valeurs : la dernière est celle de la table). */
  at: Float64Array;
  sealedLen: Uint32Array;
  plainLen: Uint32Array;
  compressed: Uint8Array;
}

/**
 * Disposition d'un fichier au format 3 à partir de sa table en clair ; lève DecryptError si elle ne
 * tient pas : version, taille de bloc, longueurs (blocs pleins sauf le dernier, scellés dans leur
 * borne), et somme des blocs, table et fin égale à la taille du fichier.
 */
export function layoutFromTable(table: Uint8Array, cipher: BlockCipher, blockBytes: number, fileBytes: number, tableSealedLen: number): SealedLayoutV3 {
  if (table.length < 12) throw new DecryptError('Table de blocs trop courte');
  const v = new DataView(table.buffer, table.byteOffset, table.byteLength);
  if (v.getUint32(0, true) !== SEALED_V3) throw new DecryptError('Table de blocs : version inconnue');
  if (v.getUint32(4, true) !== blockBytes) throw new DecryptError(`Taille de bloc ${v.getUint32(4, true)}, ${blockBytes} attendue`);
  const count = v.getUint32(8, true);
  if (table.length !== 12 + 8 * count) throw new DecryptError('Table de blocs : longueur incohérente');
  const overhead = cipher.nonceBytes + cipher.tagBytes;
  const l: SealedLayoutV3 = {
    version: 3, blockBytes, overhead, count, plainBytes: 0,
    at: new Float64Array(count + 1), sealedLen: new Uint32Array(count), plainLen: new Uint32Array(count), compressed: new Uint8Array(count),
  };
  let at = 0;
  for (let i = 0; i < count; i++) {
    const raw = v.getUint32(12 + 8 * i, true);
    const sealedLen = raw & ~COMPRESSED;
    const plainLen = v.getUint32(16 + 8 * i, true);
    const compressed = (raw & COMPRESSED) !== 0;
    if (plainLen === 0 || plainLen > blockBytes || (i < count - 1 && plainLen !== blockBytes)) throw new DecryptError(`Bloc ${i} : longueur de clair incohérente`);
    if (sealedLen < overhead + (compressed ? 1 : plainLen) || sealedLen > overhead + blockBytes || (!compressed && sealedLen !== overhead + plainLen)) {
      throw new DecryptError(`Bloc ${i} : longueur scellée incohérente`);
    }
    l.at[i] = at;
    l.sealedLen[i] = sealedLen;
    l.plainLen[i] = plainLen;
    l.compressed[i] = compressed ? 1 : 0;
    at += sealedLen;
    l.plainBytes += plainLen;
  }
  l.at[count] = at;
  if (at + tableSealedLen + FOOTER_BYTES !== fileBytes) throw new DecryptError('Taille de fichier scellé incohérente');
  return l;
}

/**
 * Bloc compressé seulement à partir de cette taille : en dessous, la mise en route d'un flux de
 * compression coûte plus que le gain (le dernier bloc d'un fichier, les petits fichiers).
 */
export const MIN_COMPRESS_BYTES = 1024;

/** Clair compressé (deflate brut), ou null quand il est trop petit ou n'y gagne rien. */
export async function deflateBlock(plain: Uint8Array): Promise<Uint8Array | null> {
  if (plain.length < MIN_COMPRESS_BYTES) return null;
  // Dans un Worker auxiliaire quand c'est possible (le thread du moteur reste libre), sinon sur place
  let out: Uint8Array | null = null;
  const elsewhere = compressElsewhere(plain);
  if (elsewhere !== null) out = await elsewhere.catch(() => null);
  out ??= await collect(new Blob([plain as Uint8Array<ArrayBuffer>]).stream().pipeThrough(new CompressionStream('deflate-raw')));
  return out.length < plain.length ? out : null;
}

/**
 * Décompresse `packed` dans `out`, qui doit être rempli exactement ; lève DecryptError sinon. `elsewhere` :
 * dans un Worker auxiliaire quand il y en a (une lecture de nombreux blocs), sur place sinon ou s'il échoue.
 */
export async function inflateBlock(packed: Uint8Array, out: Uint8Array, elsewhere = false): Promise<void> {
  if (elsewhere) {
    const plain = await inflateElsewhere(packed, out.length)?.catch(() => null);
    if (plain && plain.length === out.length) {
      out.set(plain);
      plain.fill(0);
      return;
    }
  }
  let n = 0;
  try {
    const reader = new Blob([packed as Uint8Array<ArrayBuffer>]).stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (n + value.length > out.length) throw new DecryptError('Bloc compressé plus long que son clair');
      out.set(value, n);
      n += value.length;
    }
  } catch (err) {
    if (err instanceof DecryptError) throw err;
    throw new DecryptError(`Bloc compressé illisible : ${(err as Error)?.message ?? err}`);
  }
  if (n !== out.length) throw new DecryptError('Bloc compressé plus court que son clair');
}

async function collect(stream: ReadableStream<Uint8Array>): Promise<Uint8Array> {
  const parts: Uint8Array[] = [];
  let n = 0;
  const reader = stream.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    parts.push(value);
    n += value.length;
  }
  if (parts.length === 1) return parts[0]!;
  const out = new Uint8Array(n);
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

/**
 * Un fichier entier au format scellé 3, en mémoire (tests et bancs ; le moteur écrit en flux,
 * storage/writer.ts) : blocs compressés quand `compress` et que la compression gagne, table, fin.
 */
export async function sealFileV3(cipher: BlockCipher, fileId: string, plain: Uint8Array, blockBytes = DEFAULT_BLOCK_BYTES, compress = true): Promise<Uint8Array> {
  const parts: Uint8Array[] = [];
  const entries: BlockEntry[] = [];
  for (let i = 0, at = 0; at < plain.length; i++, at += blockBytes) {
    const block = plain.subarray(at, Math.min(plain.length, at + blockBytes));
    const packed = compress ? await deflateBlock(block) : null;
    const sealed = await cipher.seal(packed ?? block, blockAadV3(fileId, i, block.length, packed !== null));
    parts.push(sealed);
    entries.push({ sealedLen: sealed.length, plainLen: block.length, compressed: packed !== null });
  }
  const table = await cipher.seal(encodeTable(blockBytes, entries), tableAadV3(fileId, entries.length));
  parts.push(table, encodeFooter(table.length));
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

/** Le clair d'un fichier entier au format scellé 3 (tests et bancs) ; lève DecryptError s'il est refusé. */
export async function openFileV3(cipher: BlockCipher, fileId: string, sealed: Uint8Array, blockBytes = DEFAULT_BLOCK_BYTES): Promise<Uint8Array> {
  const tableLen = footerTableLength(sealed.subarray(Math.max(0, sealed.length - FOOTER_BYTES)));
  if (tableLen === null) throw new DecryptError('Fichier sans table de blocs');
  const overhead = cipher.nonceBytes + cipher.tagBytes;
  const count = (tableLen - overhead - 12) / 8;
  if (!Number.isInteger(count) || count < 0 || tableLen > sealed.length - FOOTER_BYTES) throw new DecryptError('Table de blocs : longueur incohérente');
  const table = new Uint8Array(tableLen - overhead);
  const tableAt = sealed.length - FOOTER_BYTES - tableLen;
  await cipher.open(sealed.subarray(tableAt, tableAt + tableLen), tableAadV3(fileId, count), table);
  const l = layoutFromTable(table, cipher, blockBytes, sealed.length, tableLen);
  const out = new Uint8Array(l.plainBytes);
  for (let i = 0; i < l.count; i++) {
    const block = sealed.subarray(l.at[i]!, l.at[i]! + l.sealedLen[i]!);
    const dest = out.subarray(i * blockBytes, i * blockBytes + l.plainLen[i]!);
    const aad = blockAadV3(fileId, i, l.plainLen[i]!, l.compressed[i] === 1);
    if (l.compressed[i] === 1) {
      const packed = new Uint8Array(l.sealedLen[i]! - overhead);
      await cipher.open(block, aad, packed);
      await inflateBlock(packed, dest);
    } else await cipher.open(block, aad, dest);
  }
  return out;
}
