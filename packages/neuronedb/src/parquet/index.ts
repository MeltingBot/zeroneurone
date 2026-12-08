// Lecture de fichiers Parquet, point d'entrée séparé (`neuronedb/parquet`) : rien n'est chargé tant que
// l'hôte ne l'importe pas, et l'import de `neuronedb` ne le charge jamais. Les lignes sortent en
// documents JSON (ce que le moteur range), par lots, groupe de lignes après groupe de lignes : on ne lit
// jamais le fichier entier en mémoire, seulement les colonnes du groupe en cours.
//
// Lecteur : hyparquet (JavaScript, sans WASM). Compressions : sans, Snappy (hyparquet), gzip (fflate),
// zstd (fzstd). Brotli, LZ4 et LZO sont refusées (INVALID, le codec nommé).

import { parquetMetadataAsync, parquetRead, parquetSchema, type ColumnData, type AsyncBuffer, type CompressionCodec, type Compressors, type FileMetaData, type ParquetParsers, type SchemaTree } from 'hyparquet';
import { gunzipSync } from 'fflate';
import { decompress as zstdDecompress } from 'fzstd';
import { NeuroneDBError } from '../errors';

/** Un fichier Parquet : un Blob (File), ses octets, ou tout objet qui en rend des tranches. */
export type ParquetSource =
  | Blob
  | ArrayBuffer
  | Uint8Array
  | { byteLength: number; slice(start: number, end?: number): ArrayBuffer | Promise<ArrayBuffer> };

/** Une colonne de premier niveau du fichier. */
export interface ParquetColumn {
  name: string;
  /**
   * Type lu : le type logique s'il y en a un (STRING, TIMESTAMP, DATE, DECIMAL, JSON, UUID, LIST, MAP,
   * GEOMETRY…), sinon STRUCT pour un groupe, sinon le type physique (INT32, INT64, DOUBLE, BOOLEAN…).
   */
  type: string;
  nullable: boolean;
}

export interface ParquetInfo {
  columns: ParquetColumn[];
  rows: number;
  rowGroups: number;
  /** Compressions employées dans le fichier. */
  codecs: string[];
}

/** Un lot de lignes : `done` lignes lues sur `total` après lui. */
export interface ParquetBatch {
  rows: Record<string, unknown>[];
  done: number;
  total: number;
}

export interface ParquetReadOptions {
  /** Colonnes à lire (défaut : toutes). Les autres ne sont pas décodées. */
  columns?: readonly string[];
  /** Lignes au plus par lot (défaut 5 000). Un groupe de lignes est décodé d'un coup, puis rendu par lots. */
  batchRows?: number;
  /** Interrompt la lecture (AbortError au lot suivant). */
  signal?: AbortSignal;
}

/** Tranche lue d'un grand groupe de lignes qui a un index des pages. */
const SPAN_ROWS = 100_000;

const SUPPORTED: readonly CompressionCodec[] = ['UNCOMPRESSED', 'SNAPPY', 'GZIP', 'ZSTD'];

const COMPRESSORS: Compressors = {
  GZIP: (input) => gunzipSync(input),
  ZSTD: (input, outputLength) => zstdDecompress(input, new Uint8Array(outputLength)),
};

const pad = (n: number, w = 2) => String(n).padStart(w, '0');

/** Valeurs rendues JSON dès le décodage : instants en ISO 8601 (UTC, à la milliseconde), dates en AAAA-MM-JJ. */
const PARSERS: Partial<ParquetParsers> = {
  timestampFromMilliseconds: (v) => isoOf(Number(v)),
  timestampFromMicroseconds: (v) => isoOf(Number(v / 1000n)),
  timestampFromNanoseconds: (v) => isoOf(Number(v / 1000000n)),
  dateFromDays: (days) => {
    const d = new Date(days * 86_400_000);
    return Number.isNaN(d.getTime()) ? null : `${pad(d.getUTCFullYear(), 4)}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
  },
};

function isoOf(ms: number): string | null {
  const d = new Date(ms);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

function asyncBufferOf(source: ParquetSource): AsyncBuffer {
  if (typeof Blob !== 'undefined' && source instanceof Blob) {
    // Jamais le fichier entier : des tranches, à la demande
    return { byteLength: source.size, slice: (start, end) => source.slice(start, end).arrayBuffer() };
  }
  if (source instanceof ArrayBuffer) return source;
  if (source instanceof Uint8Array) {
    return { byteLength: source.byteLength, slice: (start, end) => source.slice(start, end).buffer as ArrayBuffer };
  }
  const any = source as { byteLength?: unknown; slice?: unknown };
  if (typeof any === 'object' && any !== null && typeof any.byteLength === 'number' && typeof any.slice === 'function') {
    return source as AsyncBuffer;
  }
  throw new NeuroneDBError('INVALID', 'Parquet : source illisible (Blob, ArrayBuffer, Uint8Array ou { byteLength, slice })');
}

async function metadataOf(file: AsyncBuffer): Promise<FileMetaData> {
  if (file.byteLength < 12) throw new NeuroneDBError('INVALID', 'Parquet : fichier trop court');
  try {
    return await parquetMetadataAsync(file, { parsers: PARSERS });
  } catch (err) {
    throw new NeuroneDBError('INVALID', `Parquet : métadonnées illisibles (${err instanceof Error ? err.message : String(err)})`);
  }
}

function typeOf(tree: SchemaTree): string {
  const e = tree.element;
  if (e.logical_type) return e.logical_type.type;
  if (e.converted_type === 'UTF8') return 'STRING';
  if (e.converted_type) return e.converted_type;
  if (tree.children.length > 0) return 'STRUCT';
  return e.type ?? 'UNKNOWN';
}

function codecsOf(meta: FileMetaData, columns: readonly string[] | null): Set<CompressionCodec> {
  const out = new Set<CompressionCodec>();
  for (const rg of meta.row_groups) {
    for (const cc of rg.columns) {
      const m = cc.meta_data;
      if (m === undefined) continue;
      if (columns !== null && !columns.includes(m.path_in_schema[0]!)) continue;
      out.add(m.codec);
    }
  }
  return out;
}

/** Colonnes, nombre de lignes, groupes et compressions d'un fichier Parquet (seul son pied est lu). */
export async function parquetInfo(source: ParquetSource): Promise<ParquetInfo> {
  const meta = await metadataOf(asyncBufferOf(source));
  const root = parquetSchema(meta);
  return {
    columns: root.children.map((c) => ({ name: c.element.name, type: typeOf(c), nullable: c.element.repetition_type !== 'REQUIRED' })),
    rows: Number(meta.num_rows),
    rowGroups: meta.row_groups.length,
    codecs: [...codecsOf(meta, null)],
  };
}

/**
 * Valeur décodée rendue JSON : un entier 64 bits en nombre s'il est exact, sinon en chaîne ; un nombre
 * non fini en null ; des octets bruts en texte ou en base64 (bytesValue) ; les listes et structures,
 * récursivement.
 */
export function jsonValue(v: unknown): unknown {
  if (v === null || v === undefined) return null;
  switch (typeof v) {
    case 'string':
    case 'boolean':
      return v;
    case 'number':
      return Number.isFinite(v) ? v : null;
    case 'bigint':
      return v >= BigInt(Number.MIN_SAFE_INTEGER) && v <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(v) : v.toString();
    case 'object':
      break;
    default:
      return null;
  }
  if (v instanceof Date) return isoOf(v.getTime());
  if (v instanceof Uint8Array) return bytesValue(v);
  if (Array.isArray(v)) return v.map(jsonValue);
  if (ArrayBuffer.isView(v)) return Array.from(v as unknown as ArrayLike<number | bigint>, jsonValue);
  const out: Record<string, unknown> = {};
  for (const [k, x] of Object.entries(v as Record<string, unknown>)) out[k] = jsonValue(x);
  return out;
}

const strictUtf8 = new TextDecoder('utf-8', { fatal: true });
// Caractères de contrôle, hors tabulation et fins de ligne
const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;

/**
 * Octets d'une colonne binaire sans type texte : du texte s'ils sont de l'UTF-8 valide sans caractère de
 * contrôle (des écrivains anciens n'annotent pas leurs chaînes), sinon du base64.
 */
function bytesValue(bytes: Uint8Array): string {
  try {
    const text = strictUtf8.decode(bytes);
    if (!CONTROL.test(text)) return text;
  } catch {
    // pas de l'UTF-8 : base64
  }
  return base64(bytes);
}

function base64(bytes: Uint8Array): string {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

function aborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted) throw signal.reason instanceof Error ? signal.reason : new DOMException('Lecture interrompue', 'AbortError');
}

/**
 * Lignes d'un fichier Parquet, par lots, dans l'ordre du fichier. Un groupe de lignes est décodé d'un
 * coup (la mémoire tenue est celle d'un groupe, des colonnes demandées), puis rendu par lots de
 * `batchRows`. Sortir de la boucle (`break`) arrête la lecture.
 */
export async function* parquetRows(source: ParquetSource, opts: ParquetReadOptions = {}): AsyncGenerator<ParquetBatch, void, undefined> {
  const batchRows = opts.batchRows ?? 5000;
  if (!Number.isInteger(batchRows) || batchRows < 1) throw new NeuroneDBError('INVALID', 'Parquet : batchRows doit être un entier positif');
  const file = asyncBufferOf(source);
  const meta = await metadataOf(file);
  const names = parquetSchema(meta).children.map((c) => c.element.name);
  const columns = opts.columns ? [...opts.columns] : null;
  if (columns !== null) {
    const missing = columns.filter((c) => !names.includes(c));
    if (missing.length > 0) throw new NeuroneDBError('INVALID', `Parquet : colonnes absentes du fichier : ${missing.join(', ')}`);
  }
  const refused = [...codecsOf(meta, columns)].filter((c) => !SUPPORTED.includes(c));
  if (refused.length > 0) throw new NeuroneDBError('INVALID', `Parquet : compression non prise en charge : ${refused.join(', ')}`);

  const total = Number(meta.num_rows);
  const wanted = columns ?? names;
  let done = 0;
  let start = 0;
  for (const rg of meta.row_groups) {
    const n = Number(rg.num_rows);
    const groupEnd = start + n;
    // Un grand groupe dont chaque colonne lue a un index des pages : lu par tranches (seules les pages
    // de la tranche sont décodées). Sans index des pages, le groupe entier.
    const indexed = rg.columns.every((cc) => {
      const m = cc.meta_data;
      if (m !== undefined && columns !== null && !columns.includes(m.path_in_schema[0]!)) return true;
      return cc.offset_index_offset !== undefined && cc.offset_index_length !== undefined;
    });
    const span = indexed ? SPAN_ROWS : n;
    for (let spanStart = start; spanStart < groupEnd; spanStart += span) {
      const end = Math.min(groupEnd, spanStart + span);
      aborted(opts.signal);
      yield* rowsOf(spanStart, end);
    }
    start = groupEnd;
  }

  /**
   * Les lignes [from, end) décodées en colonnes (valeurs en tableaux, pas d'objet par ligne) ; les
   * documents ne sont construits que lot par lot : la mémoire tenue est celle de ces colonnes plus un lot.
   */
  async function* rowsOf(from: number, end: number): AsyncGenerator<ParquetBatch, void, undefined> {
    const chunks = new Map<string, ColumnData[]>(wanted.map((c) => [c, []]));
    await parquetRead({
      file,
      metadata: meta,
      rowStart: from,
      rowEnd: end,
      compressors: COMPRESSORS,
      parsers: PARSERS,
      utf8: false, // texte seulement pour les colonnes déclarées texte ; les autres octets : bytesValue
      useOffsetIndex: true,
      ...(columns !== null ? { columns } : {}),
      onChunk: (c) => chunks.get(c.columnName)?.push(c),
    });
    const cursors = wanted.map((name) => new ColumnCursor(chunks.get(name)!.sort((a, b) => a.rowStart - b.rowStart)));
    chunks.clear();
    for (let row = from; row < end; ) {
      aborted(opts.signal);
      const stop = Math.min(end, row + batchRows);
      const rows: Record<string, unknown>[] = new Array(stop - row);
      for (let r = row; r < stop; r++) {
        const doc: Record<string, unknown> = {};
        for (let k = 0; k < wanted.length; k++) doc[wanted[k]!] = jsonValue(cursors[k]!.at(r));
        rows[r - row] = doc;
      }
      done += rows.length;
      row = stop;
      yield { rows, done, total };
    }
  }
}

/** Valeurs d'une colonne, lues dans l'ordre des lignes à travers ses morceaux (pages) décodés. */
class ColumnCursor {
  private i = 0;
  constructor(private readonly chunks: ColumnData[]) {}

  at(row: number): unknown {
    while (this.i < this.chunks.length && this.chunks[this.i]!.rowEnd <= row) {
      this.chunks[this.i] = undefined as never; // morceau passé : rendu au ramasse-miettes
      this.i++;
    }
    const c = this.chunks[this.i];
    if (c === undefined || row < c.rowStart) throw new NeuroneDBError('INTERNAL', `Parquet : ligne ${row} absente de la colonne ${c?.columnName ?? ''}`);
    return c.columnData[row - c.rowStart];
  }
}
