// Moteur « segments » (BIGDATA.md §9, banc 1) : un segment immuable unique, en colonnes, avec ses
// index statiques, écrit dans OPFS après l'import puis relu (ouverture mesurée).
// - Appels : colonnes complètes sur disque, lues à la demande (matérialisation tardive) ; seul le
//   CSR temporel est chargé en mémoire.
// - Positions : colonnes chargées (sauf précision et cellule), index de Hilbert par blocs, index
//   (numéro, temps).
// - Messages : expéditeur et horodatage chargés, index inversé ; texte, destinataire et application
//   restent sur disque.
// - Chiffrement optionnel (BIGDATA.md §6) : chaque fichier, en-tête compris, est scellé par blocs
//   de 256 Kio (AES-256-GCM via WebCrypto, ou XChaCha20-Poly1305 en Rust/WASM). Ce qui est chargé à
//   l'ouverture est déchiffré une fois et reste en clair en mémoire ; les lectures par id passent par
//   un petit cache de blocs déchiffrés.
// Pas encore de partitions par période, de delta, de hiérarchie de clés ni de sous-clés par fichier.

import type { CallRecord, MessageRecord, PositionRecord } from '../../generator/types';
import { buildSymmetricCsr, coversAll, csrBytes, EdgeBuffer, lowerBound, type TemporalCsr } from './csr';
import { InvertedIndexBuilder, postingsOf, type InvertedIndex } from './inverted';
import { buildHilbertIndex, DEFAULT_BLOCK, searchBox, type HilbertIndex } from '../../src/indexes/spatial/hilbert';
import { buildGroupedIndex, rowsInWindow, type GroupedIndex } from './grouped';
import {
  bytesPerValue,
  decodeNumbers,
  Dictionary,
  encodeNumbers,
  GrowableF64,
  GrowableU32,
  IdColumnBuilder,
  idAt,
  NONE,
  numberAt,
  numberColumnFromBytes,
  rowOfId,
  StringBlockBuilder,
  TimestampBuffer,
  type IdColumn,
  type NumberCodec,
  type NumberColumn,
} from './columns';
import { blockAad, blockRange, PROTOTYPE_BLOCK_BYTES, openFile, sealedLayout, sealFile, type SealedLayout } from '../../src/crypto/blocks';
import { aesGcm, DecryptError, xchacha, type BlockCipher } from '../../src/crypto/cipher';
import { CsrGraph, csrKernel } from './csrGraph';
import { tokenize, WrongKeyError, type Box, type EngineInfo, type GraphKernel, type Histogram, type Kind, type PositionRow, type QueryEngine, type RecordOf, type Window } from './types';

const DIR = 'segments-bench';
export const FORMAT_VERSION = 3;

export type IdMeta = { kind: 'implicit'; prefix: string; width: number; length: number } | { kind: 'strings'; length: number };

export interface Meta {
  formatVersion: typeof FORMAT_VERSION;
  n: number;
  counts: Record<Kind, number>;
  minKey: number;
  maxKey: number;
  /** Encodage de chaque colonne numérique, par nom de fichier. */
  codecs: Record<string, NumberCodec>;
  ids: Record<Kind, IdMeta>;
  enums: { callType: string[]; source: string[]; app: string[] };
  blockSize: number;
  /** Taille des blocs de scellement (et de pagination) des fichiers de données ; l'en-tête est toujours en PROTOTYPE_BLOCK_BYTES. */
  sealBlockBytes: number;
  /** v3 : lignes des positions rangées dans l'ordre de Hilbert ; `positions.orig.u32` donne la ligne d'import (identifiant). */
  positionsOrder: 'hilbert';
}

// ---------- OPFS ----------

export async function benchDir(create: boolean): Promise<FileSystemDirectoryHandle> {
  const root = await navigator.storage.getDirectory();
  return root.getDirectoryHandle(DIR, { create });
}

async function writeRaw(dir: FileSystemDirectoryHandle, name: string, data: Uint8Array): Promise<number> {
  const handle = await (await dir.getFileHandle(name, { create: true })).createSyncAccessHandle();
  try {
    handle.truncate(0);
    const written = handle.write(data, { at: 0 });
    if (written !== data.byteLength) throw new Error(`${name} : ${written} octets écrits sur ${data.byteLength}`);
    handle.flush();
    return written;
  } finally {
    handle.close();
  }
}

async function readRaw(dir: FileSystemDirectoryHandle, name: string): Promise<Uint8Array> {
  const handle = await (await dir.getFileHandle(name)).createSyncAccessHandle();
  try {
    const buf = new Uint8Array(handle.getSize());
    const read = handle.read(buf, { at: 0 });
    if (read !== buf.byteLength) throw new Error(`${name} : ${read} octets lus sur ${buf.byteLength}`);
    return buf;
  } finally {
    handle.close();
  }
}

const bytesOf = (v: ArrayBufferView) => new Uint8Array(v.buffer, v.byteOffset, v.byteLength);

/** Fichiers du segment, scellés par blocs quand un chiffre est fourni. L'id d'un fichier est son nom. */
export class FileStore {
  constructor(
    readonly dir: FileSystemDirectoryHandle,
    private readonly cipher: BlockCipher | null,
    readonly blockBytes = PROTOTYPE_BLOCK_BYTES,
  ) {}

  async write(name: string, data: ArrayBufferView): Promise<number> {
    const plain = bytesOf(data);
    return writeRaw(this.dir, name, this.cipher === null ? plain : await sealFile(this.cipher, name, plain, this.blockBytes));
  }

  /** Contenu en clair ; l'ArrayBuffer rendu ne contient que ce fichier (utilisable par un tableau typé). */
  async read(name: string): Promise<ArrayBuffer> {
    const raw = await readRaw(this.dir, name);
    const plain = this.cipher === null ? raw : await openFile(this.cipher, name, raw, this.blockBytes);
    return plain.buffer as ArrayBuffer;
  }
}

/** Lit et authentifie l'en-tête (témoin de clé), toujours scellé en PROTOTYPE_BLOCK_BYTES. */
export async function readMeta(dir: FileSystemDirectoryHandle, cipher: BlockCipher | null): Promise<Meta> {
  let meta: Meta;
  try {
    meta = JSON.parse(decoder.decode(await new FileStore(dir, cipher).read('meta.json'))) as Meta;
  } catch (err) {
    if (err instanceof DecryptError) throw new WrongKeyError("Clé refusée : l'en-tête du segment ne s'authentifie pas");
    throw err;
  }
  if (meta.formatVersion !== FORMAT_VERSION) throw new Error(`Format de segment inconnu : ${meta.formatVersion}`);
  return meta;
}

/** Lecture de quelques octets d'un fichier, par bloc déchiffré mis en cache (lectures par id). */
class RandomReader {
  private handles = new Map<string, { h: FileSystemSyncAccessHandle; layout: SealedLayout | null }>();
  private cache = new Map<string, Uint8Array>();
  static readonly CACHE_BLOCKS = 32;
  decryptedBlocks = 0;

  constructor(
    private readonly dir: FileSystemDirectoryHandle,
    private readonly cipher: BlockCipher | null,
    private readonly blockBytes: number,
  ) {}

  private async file(name: string) {
    let f = this.handles.get(name);
    if (f === undefined) {
      const h = await (await this.dir.getFileHandle(name)).createSyncAccessHandle();
      f = { h, layout: this.cipher === null ? null : sealedLayout(this.cipher, this.blockBytes, h.getSize()) };
      this.handles.set(name, f);
    }
    return f;
  }

  /** `len` octets à partir de `at` (dans le clair) ; ne franchit pas une limite de bloc. */
  async read(name: string, at: number, len: number): Promise<Uint8Array> {
    const { h, layout } = await this.file(name);
    if (layout === null) {
      const out = new Uint8Array(len);
      if (h.read(out, { at }) !== len) throw new Error(`${name} : lecture courte en ${at}`);
      return out;
    }
    const b = Math.floor(at / layout.blockBytes);
    const off = at - b * layout.blockBytes;
    if (off + len > layout.blockBytes) throw new RangeError('Lecture à cheval sur deux blocs');
    const key = `${name}#${b}`;
    let block = this.cache.get(key);
    if (block === undefined) {
      const r = blockRange(layout, b);
      const sealed = new Uint8Array(r.sealedLen);
      if (h.read(sealed, { at: r.at }) !== r.sealedLen) throw new Error(`${name} : bloc ${b} illisible`);
      block = new Uint8Array(r.plainLen);
      await this.cipher!.open(sealed, blockAad(name, b, layout.count), block);
      this.decryptedBlocks++;
      if (this.cache.size >= RandomReader.CACHE_BLOCKS) this.cache.delete(this.cache.keys().next().value!);
    } else this.cache.delete(key);
    this.cache.set(key, block);
    return block.subarray(off, off + len);
  }

  close(): void {
    for (const f of this.handles.values()) f.h.close();
    this.handles.clear();
    this.cache.clear();
  }
}

export type SegmentsCipher = 'none' | 'aes-gcm' | 'xchacha20-poly1305';

export interface SegmentsOptions {
  cipher: SegmentsCipher;
  /** Clé brute de 32 octets, obligatoire avec un chiffre. */
  key?: Uint8Array;
  /** Mode paginé (segmentsPaged.ts) : budget du cache de blocs en clair, en octets. */
  cacheBytes?: number;
  /** Taille des blocs de scellement des fichiers de données, choisie à l'import (PROTOTYPE_BLOCK_BYTES par défaut). */
  blockBytes?: number;
}

/** Module WASM du chiffre XChaCha20-Poly1305 (rust/neuronedb-crypto, npm run build:crypto). */
const XCHACHA_WASM = new URL('../../rust/neuronedb-crypto/neuronedb_crypto.wasm', import.meta.url);

export async function makeCipher(kind: SegmentsCipher, key: Uint8Array | undefined): Promise<BlockCipher | null> {
  if (kind === 'none') return null;
  if (key === undefined) throw new Error('Clé requise pour un segment chiffré');
  if (kind === 'aes-gcm') return aesGcm(key);
  const res = await fetch(XCHACHA_WASM);
  if (!res.ok) throw new Error(`Module XChaCha20 introuvable (${res.status}) : lancer npm run build:crypto`);
  return xchacha(key, await res.arrayBuffer());
}

const encoder = new TextEncoder();
export const decoder = new TextDecoder();
const json = (x: unknown) => encoder.encode(JSON.stringify(x));

// ---------- import ----------

/** Colonnes accumulées pendant l'import, avant la construction du segment. */
class Staging {
  readonly names = new Dictionary();
  readonly cells = new Dictionary();
  readonly imeis = new Dictionary();
  readonly callType = new Dictionary();
  readonly source = new Dictionary();
  readonly app = new Dictionary();

  // Appels : appelant, appelé et horodatage sont ceux du tampon d'arêtes (même ordre).
  readonly edges = new EdgeBuffer();
  readonly callIds = new IdColumnBuilder();
  readonly callTypes = new GrowableU32();
  readonly durations = new GrowableF64();
  readonly callCells = new GrowableU32();
  readonly callImeis = new GrowableU32();

  readonly posIds = new IdColumnBuilder();
  readonly posMsisdn = new GrowableU32();
  readonly posTs = new TimestampBuffer();
  readonly lat = new GrowableF64();
  readonly lon = new GrowableF64();
  readonly acc = new GrowableF64();
  readonly posSource = new GrowableU32();
  readonly posCell = new GrowableU32();

  readonly msgIds = new IdColumnBuilder();
  readonly from = new GrowableU32();
  readonly to = new GrowableU32();
  readonly msgTs = new TimestampBuffer();
  readonly msgApp = new GrowableU32();
  readonly text = new StringBlockBuilder();
  readonly fts = new InvertedIndexBuilder();

  calls(rows: CallRecord[]): void {
    for (const c of rows) {
      this.edges.push(this.names.intern(c.caller), this.names.intern(c.callee), c.ts);
      this.callIds.push(c.id);
      this.callTypes.push(this.callType.intern(c.type));
      this.durations.push(c.duration);
      this.callCells.push(this.cells.intern(c.cell));
      this.callImeis.push(c.imei === null ? NONE : this.imeis.intern(c.imei));
    }
  }

  positions(rows: PositionRecord[]): void {
    for (const p of rows) {
      this.posIds.push(p.id);
      this.posMsisdn.push(this.names.intern(p.msisdn));
      this.posTs.push(p.ts);
      this.lat.push(p.lat);
      this.lon.push(p.lon);
      this.acc.push(p.acc);
      this.posSource.push(this.source.intern(p.source));
      this.posCell.push(p.cell === undefined ? NONE : this.cells.intern(p.cell));
    }
  }

  messages(rows: MessageRecord[]): void {
    for (const m of rows) {
      const row = this.msgIds.length;
      this.msgIds.push(m.id);
      this.from.push(this.names.intern(m.from));
      this.to.push(this.names.intern(m.to));
      this.msgTs.push(m.ts);
      this.msgApp.push(this.app.intern(m.app));
      this.text.push(m.text);
      this.fts.add(row, tokenize(m.text));
    }
  }
}

// ---------- segment ouvert ----------

interface Loaded {
  meta: Meta;
  view: CsrGraph;
  pos: {
    ids: IdColumn;
    /** Ligne d'import de chaque ligne (rangée dans l'ordre de Hilbert) : sert aux identifiants. */
    orig: Uint32Array;
    msisdn: Uint32Array;
    sec: Uint32Array;
    ms: Uint16Array;
    lat: Float64Array;
    lon: Float64Array;
    source: NumberColumn;
    spatial: HilbertIndex;
    byMsisdn: GroupedIndex;
  };
  msg: { ids: IdColumn; from: Uint32Array; sec: Uint32Array; ms: Uint16Array; fts: InvertedIndex };
  loadedBytes: number;
}

export type SegmentsName = 'segments' | 'segments-aes' | 'segments-xchacha' | 'segments-paged' | 'segments-aes-paged' | 'segments-xchacha-paged';

export class SegmentsEngine implements QueryEngine {
  readonly name: SegmentsName;
  readonly kinds = ['calls', 'positions', 'messages'] as const;
  /** Absent en mode paginé : le noyau lirait des tableaux creux sans les rendre présents. */
  readonly kernel?: GraphKernel;

  private staging: Staging | null = new Staging();
  protected seg: Loaded | null = null;
  private store: FileStore | null = null;
  /** Colonnes d'appels, lues à la demande à partir de la première lecture par id. */
  private reader: RandomReader | null = null;
  protected cipher: BlockCipher | null = null;
  protected readonly opts: SegmentsOptions;
  readonly verifyWrongKey?: () => Promise<void>;
  private callIdColumn: IdColumn | null = null;
  private callEnums: { cells: string[]; imeis: string[] } | null = null;
  protected stamp = new Int32Array(0);
  protected stampValue = 0;
  protected rowStamp = new Int32Array(0);
  protected rowStampValue = 0;
  protected notes: Record<string, unknown> = {};

  constructor(opts: SegmentsOptions = { cipher: 'none' }) {
    this.opts = opts;
    const base = opts.cipher === 'none' ? 'segments' : opts.cipher === 'aes-gcm' ? 'segments-aes' : 'segments-xchacha';
    this.name = opts.cacheBytes === undefined ? base : `${base}-paged`;
    if (opts.cacheBytes === undefined) this.kernel = csrKernel(() => this.open_().view);
    if (opts.cipher !== 'none') this.verifyWrongKey = () => this.checkWrongKey();
  }

  async init(): Promise<void> {
    this.cipher = await makeCipher(this.opts.cipher, this.opts.key);
  }

  private async checkWrongKey(): Promise<void> {
    await this.close();
    const good = this.cipher;
    this.cipher = await makeCipher(this.opts.cipher, Uint8Array.from(this.opts.key!, (b) => b ^ 0xff));
    let refused = false;
    try {
      await this.open();
    } catch (err) {
      if (!(err instanceof WrongKeyError)) throw err;
      refused = true;
    } finally {
      this.cipher = good;
    }
    if (!refused) throw new Error('Mauvaise clé acceptée par le segment');
    await this.open();
  }

  /** Débit du chiffre seul (banc 4 du §9), en Mo/s, sur 64 Mio par taille de bloc. */
  async cipherThroughput(): Promise<{ blockBytes: number; sealMBps: number; openMBps: number }[]> {
    const c = this.cipher;
    if (c === null) return [];
    const TOTAL = 64 << 20;
    const out: { blockBytes: number; sealMBps: number; openMBps: number }[] = [];
    for (const blockBytes of [64 << 10, 256 << 10, 1 << 20]) {
      // getRandomValues est limité à 64 Kio par appel ; le contenu n'influe pas sur le débit.
      const plain = Uint8Array.from({ length: blockBytes }, (_, i) => (i * 131 + 7) & 0xff);
      const aad = blockAad('banc', 0, 1);
      const n = TOTAL / blockBytes;
      const sealed: Uint8Array[] = [];
      let t0 = performance.now();
      for (let i = 0; i < n; i++) sealed.push(await c.seal(plain, aad));
      const sealMs = performance.now() - t0;
      const back = new Uint8Array(blockBytes);
      t0 = performance.now();
      for (const b of sealed) await c.open(b, aad, back);
      const openMs = performance.now() - t0;
      const mb = TOTAL / 2 ** 20;
      out.push({ blockBytes, sealMBps: Math.round(mb / (sealMs / 1000)), openMBps: Math.round(mb / (openMs / 1000)) });
    }
    return out;
  }

  async recreate(): Promise<void> {
    await this.close();
    const root = await navigator.storage.getDirectory();
    await root.removeEntry(DIR, { recursive: true }).catch(() => {});
    this.staging = new Staging();
    this.notes = {};
  }

  private open_(): Loaded {
    if (this.seg === null) throw new Error('Segment non ouvert');
    return this.seg;
  }

  async open(): Promise<void> {
    const t0 = performance.now();
    const dir = await benchDir(false);
    // L'en-tête est le témoin de clé : il est lu et authentifié avant toute donnée.
    const meta = await readMeta(dir, this.cipher);
    const store = new FileStore(dir, this.cipher, meta.sealBlockBytes);
    let loaded = 0;
    const raw = async (name: string) => {
      const b = await store.read(name);
      loaded += b.byteLength;
      return b;
    };
    const u32 = async (name: string) => new Uint32Array(await raw(name));
    const u16 = async (name: string) => new Uint16Array(await raw(name));
    const num = async (name: string) => numberColumnFromBytes(meta.codecs[name]!, await raw(name));
    const ids = async (kind: Kind): Promise<IdColumn> => {
      const m = meta.ids[kind];
      if (m.kind === 'implicit') return m;
      return {
        kind: 'strings',
        block: { bytes: new Uint8Array(await raw(`${kind}.id.bytes`)), offsets: await u32(`${kind}.id.offsets.u32`) },
        sorted: await u32(`${kind}.id.sorted.u32`),
      };
    };

    const names = JSON.parse(decoder.decode(await raw('names.json'))) as string[];
    const g: TemporalCsr = {
      n: meta.n,
      offsets: await u32('csr.offsets.u32'),
      nbr: await u32('csr.nbr.u32'),
      sec: await u32('csr.sec.u32'),
      ms: await u16('csr.ms.u16'),
      minKey: meta.minKey,
      maxKey: meta.maxKey,
    };
    if (g.offsets.length !== meta.n + 1 || g.nbr.length !== 2 * meta.counts.calls) throw new Error('Segment incohérent avec son en-tête');

    // Coordonnées décodées en flottants 64 bits : le filtre exact compare les mêmes doubles que SQLite.
    const coords = async (name: string) => {
      const d = decodeNumbers(numberColumnFromBytes(meta.codecs[name]!, await store.read(name)));
      loaded += d.byteLength;
      return d;
    };
    const lat = await coords('positions.lat');
    const lon = await coords('positions.lon');
    const nPos = meta.counts.positions;
    const pos: Loaded['pos'] = {
      ids: await ids('positions'),
      orig: await u32('positions.orig.u32'),
      msisdn: await u32('positions.msisdn.u32'),
      sec: await u32('positions.sec.u32'),
      ms: await u16('positions.ms.u16'),
      lat,
      lon,
      source: await num('positions.source'),
      // Lignes déjà dans l'ordre de Hilbert : l'ordre de l'index est l'identité (non stocké).
      spatial: { order: Uint32Array.from({ length: nPos }, (_, i) => i), blockSize: meta.blockSize, bounds: new Float64Array(await raw('positions.hilbert.bounds.f64')) },
      byMsisdn: { offsets: await u32('positions.bymsisdn.offsets.u32'), rows: await u32('positions.bymsisdn.rows.u32') },
    };
    const msg: Loaded['msg'] = {
      ids: await ids('messages'),
      from: await u32('messages.from.u32'),
      sec: await u32('messages.sec.u32'),
      ms: await u16('messages.ms.u16'),
      fts: {
        terms: JSON.parse(decoder.decode(await raw('messages.fts.terms.json'))) as string[],
        offsets: await u32('messages.fts.offsets.u32'),
        postings: await u32('messages.fts.postings.u32'),
      },
    };
    if (pos.msisdn.length !== meta.counts.positions || msg.from.length !== meta.counts.messages) throw new Error('Segment incohérent avec son en-tête');

    this.store = store;
    this.reader = new RandomReader(store.dir, this.cipher, meta.sealBlockBytes);
    this.seg = { meta, view: new CsrGraph(names, g), pos, msg, loadedBytes: loaded };
    this.stamp = new Int32Array(meta.n);
    this.rowStamp = new Int32Array(meta.counts.messages);
    this.notes['openMs'] = Math.round(performance.now() - t0);
    this.notes['loadedBytes'] = loaded;
  }

  async close(): Promise<void> {
    this.reader?.close();
    this.reader = null;
    this.store = null;
    this.callIdColumn = null;
    this.callEnums = null;
    this.seg = null;
  }

  async insert<K extends Kind>(kind: K, rows: RecordOf<K>[]): Promise<void> {
    const s = this.staging;
    if (s === null) throw new Error("Segment déjà construit : il est immuable (les écritures relèvent du delta, banc 6)");
    if (kind === 'calls') s.calls(rows as CallRecord[]);
    else if (kind === 'positions') s.positions(rows as PositionRecord[]);
    else s.messages(rows as MessageRecord[]);
  }

  async afterImport(): Promise<void> {
    const s = this.staging;
    if (s === null) throw new Error('Rien à construire');
    let t0 = performance.now();
    const n = s.names.values.length;
    const e = s.edges;
    const g = buildSymmetricCsr(n, e);
    const calls = e.length;
    const pTs = s.posTs.finish();
    const posKey = (r: number) => pTs.sec[r]! * 1000 + pTs.ms[r]!;
    const lat = s.lat.view();
    const lon = s.lon.view();
    const spatial = buildHilbertIndex(lat, lon, DEFAULT_BLOCK);
    const posMsisdn = s.posMsisdn.view();
    const byMsisdn = buildGroupedIndex(posMsisdn, n, posKey);
    const fts = s.fts.finish();
    const mTs = s.msgTs.finish();
    this.notes['buildMs'] = Math.round(performance.now() - t0);

    t0 = performance.now();
    const dir = await benchDir(true);
    const blockBytes = this.opts.blockBytes ?? PROTOTYPE_BLOCK_BYTES;
    const store = new FileStore(dir, this.cipher, blockBytes);
    const codecs: Record<string, NumberCodec> = {};
    const bytes: Record<Kind | 'graph' | 'dictionaries', number> = { calls: 0, positions: 0, messages: 0, graph: 0, dictionaries: 0 };
    const put = async (group: keyof typeof bytes, name: string, data: ArrayBufferView) => {
      bytes[group] += await store.write(name, data);
    };
    const putNum = async (group: keyof typeof bytes, name: string, values: Float64Array | Uint32Array) => {
      const col = encodeNumbers(values instanceof Float64Array ? values : Float64Array.from(values));
      codecs[name] = col.codec;
      await put(group, name, col.data);
    };
    const idFallback: Record<string, number> = {};
    const putIds = async (kind: Kind, b: IdColumnBuilder): Promise<IdMeta> => {
      idFallback[kind] = b.stringBytes;
      const col = b.finish();
      if (col.kind === 'implicit') return col;
      await put(kind, `${kind}.id.bytes`, col.block.bytes);
      await put(kind, `${kind}.id.offsets.u32`, col.block.offsets);
      await put(kind, `${kind}.id.sorted.u32`, col.sorted);
      return { kind: 'strings', length: b.length };
    };

    await put('graph', 'csr.offsets.u32', g.offsets);
    await put('graph', 'csr.nbr.u32', g.nbr);
    await put('graph', 'csr.sec.u32', g.sec);
    await put('graph', 'csr.ms.u16', g.ms);

    const callIds = await putIds('calls', s.callIds);
    await put('calls', 'calls.caller.u32', e.src.subarray(0, calls));
    await put('calls', 'calls.callee.u32', e.dst.subarray(0, calls));
    await put('calls', 'calls.sec.u32', e.sec.subarray(0, calls));
    await put('calls', 'calls.ms.u16', e.ms.subarray(0, calls));
    await putNum('calls', 'calls.type', s.callTypes.view());
    await putNum('calls', 'calls.duration', s.durations.view());
    await put('calls', 'calls.cell.u32', s.callCells.view());
    await put('calls', 'calls.imei.u32', s.callImeis.view());

    // v3 : lignes des positions rangées dans l'ordre de Hilbert (localité des requêtes spatiales).
    // `perm[nouvelle] = ligne d'import`, `inv[ligne d'import] = nouvelle`. L'index (numéro, temps) est
    // construit sur les lignes d'import puis renuméroté : même ordre, égalités comprises.
    const perm = spatial.order;
    const inv = new Uint32Array(perm.length);
    for (let k = 0; k < perm.length; k++) inv[perm[k]!] = k;
    const permute = <A extends Uint32Array | Uint16Array | Float64Array>(src: A): A => {
      const out = new (src.constructor as new (n: number) => A)(perm.length);
      for (let k = 0; k < perm.length; k++) out[k] = src[perm[k]!]!;
      return out;
    };
    const byRows = new Uint32Array(byMsisdn.rows.length);
    for (let k = 0; k < byRows.length; k++) byRows[k] = inv[byMsisdn.rows[k]!]!;
    const posIds = await putIds('positions', s.posIds);
    await put('positions', 'positions.orig.u32', perm);
    await put('positions', 'positions.msisdn.u32', permute(posMsisdn));
    await put('positions', 'positions.sec.u32', permute(pTs.sec));
    await put('positions', 'positions.ms.u16', permute(pTs.ms));
    await putNum('positions', 'positions.lat', permute(lat));
    await putNum('positions', 'positions.lon', permute(lon));
    await putNum('positions', 'positions.acc', permute(s.acc.view()));
    await putNum('positions', 'positions.source', permute(s.posSource.view()));
    await put('positions', 'positions.cell.u32', permute(s.posCell.view()));
    await put('positions', 'positions.hilbert.bounds.f64', spatial.bounds);
    await put('positions', 'positions.bymsisdn.offsets.u32', byMsisdn.offsets);
    await put('positions', 'positions.bymsisdn.rows.u32', byRows);

    const msgIds = await putIds('messages', s.msgIds);
    const text = s.text.finish();
    await put('messages', 'messages.from.u32', s.from.view());
    await put('messages', 'messages.to.u32', s.to.view());
    await put('messages', 'messages.sec.u32', mTs.sec);
    await put('messages', 'messages.ms.u16', mTs.ms);
    await putNum('messages', 'messages.app', s.msgApp.view());
    await put('messages', 'messages.text.bytes', text.bytes);
    await put('messages', 'messages.text.offsets.u32', text.offsets);
    await put('messages', 'messages.fts.terms.json', json(fts.terms));
    await put('messages', 'messages.fts.offsets.u32', fts.offsets);
    await put('messages', 'messages.fts.postings.u32', fts.postings);

    await put('dictionaries', 'names.json', json(s.names.values));
    await put('dictionaries', 'cells.json', json(s.cells.values));
    await put('dictionaries', 'imeis.json', json(s.imeis.values));

    const meta: Meta = {
      formatVersion: FORMAT_VERSION,
      n,
      counts: { calls, positions: s.posIds.length, messages: s.msgIds.length },
      minKey: g.minKey,
      maxKey: g.maxKey,
      codecs,
      ids: { calls: callIds, positions: posIds, messages: msgIds },
      enums: { callType: s.callType.values, source: s.source.values, app: s.app.values },
      blockSize: spatial.blockSize,
      sealBlockBytes: blockBytes,
      positionsOrder: 'hilbert',
    };
    // L'en-tête est écrit en dernier (toujours en PROTOTYPE_BLOCK_BYTES) : un segment sans en-tête est incomplet.
    await new FileStore(dir, this.cipher).write('meta.json', json(meta));
    this.notes['persistMs'] = Math.round(performance.now() - t0);
    this.notes['bytesOnDisk'] = bytes;
    this.notes['idStringFallbackBytes'] = idFallback;
    this.notes['codecs'] = codecs;
    this.staging = null;
    // On relit depuis OPFS : les requêtes portent sur ce qu'une ouverture réelle charge.
    await this.open();
  }

  async count(kind: Kind): Promise<number> {
    if (this.seg !== null) return this.seg.meta.counts[kind];
    const s = this.staging;
    if (s === null) return 0;
    return kind === 'calls' ? s.edges.length : kind === 'positions' ? s.posIds.length : s.msgIds.length;
  }

  async expand(frontier: string[], w: Window): Promise<[string, string][]> {
    const { ids, names, g } = this.open_().view;
    const out: [string, string][] = [];
    const all = coversAll(g, w);
    for (const name of frontier) {
      const u = ids.get(name);
      if (u === undefined) continue;
      // Un tampon par nœud du front : chaque voisin n'est rendu qu'une fois, comme l'UNION de SQLite.
      if (++this.stampValue === 0x7fffffff) (this.stamp.fill(0), (this.stampValue = 1));
      const mark = this.stampValue;
      const end = g.offsets[u + 1]!;
      for (let i = all ? g.offsets[u]! : lowerBound(g, u, w[0]); i < end; i++) {
        if (!all && g.sec[i]! * 1000 + g.ms[i]! > w[1]) break;
        const v = g.nbr[i]!;
        if (this.stamp[v] === mark) continue;
        this.stamp[v] = mark;
        out.push([name, names[v]!]);
      }
    }
    return out;
  }

  // ---------- lecture par id (colonnes d'appels sur disque) ----------

  private async readValue(name: string, codec: NumberCodec, row: number): Promise<number> {
    if (this.reader === null) throw new Error('Segment non ouvert');
    const size = bytesPerValue(codec);
    const bytes = await this.reader.read(name, row * size, size);
    return numberAt(numberColumnFromBytes(codec, bytes.slice().buffer), 0);
  }

  async getCall(id: string): Promise<CallRecord | undefined> {
    const { meta } = this.open_();
    if (this.callIdColumn === null) {
      const m = meta.ids.calls;
      const store = this.store!;
      this.callIdColumn =
        m.kind === 'implicit'
          ? m
          : {
              kind: 'strings',
              block: { bytes: new Uint8Array(await store.read('calls.id.bytes')), offsets: new Uint32Array(await store.read('calls.id.offsets.u32')) },
              sorted: new Uint32Array(await store.read('calls.id.sorted.u32')),
            };
    }
    const row = rowOfId(this.callIdColumn, id);
    if (row < 0) return undefined;
    if (this.callEnums === null) {
      const store = this.store!;
      this.callEnums = {
        cells: JSON.parse(decoder.decode(await store.read('cells.json'))) as string[],
        imeis: JSON.parse(decoder.decode(await store.read('imeis.json'))) as string[],
      };
    }
    const { names } = this.open_().view;
    const imei = await this.readValue('calls.imei.u32', 'u32', row);
    return {
      id,
      type: meta.enums.callType[await this.readValue('calls.type', meta.codecs['calls.type']!, row)] as CallRecord['type'],
      caller: names[await this.readValue('calls.caller.u32', 'u32', row)]!,
      callee: names[await this.readValue('calls.callee.u32', 'u32', row)]!,
      ts: (await this.readValue('calls.sec.u32', 'u32', row)) * 1000 + (await this.readValue('calls.ms.u16', 'u16', row)),
      duration: await this.readValue('calls.duration', meta.codecs['calls.duration']!, row),
      cell: this.callEnums.cells[await this.readValue('calls.cell.u32', 'u32', row)]!,
      imei: imei === NONE ? null : this.callEnums.imeis[imei]!,
    };
  }

  // ---------- positions ----------

  private positionRow(r: number): PositionRow {
    const { meta, view, pos } = this.open_();
    return {
      id: idAt(pos.ids, pos.orig[r]!),
      msisdn: view.names[pos.msisdn[r]!]!,
      ts: pos.sec[r]! * 1000 + pos.ms[r]!,
      lat: pos.lat[r]!,
      lon: pos.lon[r]!,
      source: meta.enums.source[numberAt(pos.source, r)] as PositionRow['source'],
    };
  }

  async positionsInBox(box: Box, window: Window | null, limit?: number): Promise<PositionRow[]> {
    const { pos } = this.open_();
    const rows: number[] = [];
    const max = limit ?? Infinity;
    if (max <= 0) return [];
    searchBox(pos.spatial, pos.lat, pos.lon, box, (r) => {
      if (window !== null) {
        const t = pos.sec[r]! * 1000 + pos.ms[r]!;
        if (t < window[0] || t > window[1]) return false;
      }
      rows.push(r);
      return rows.length >= max;
    });
    return rows.map((r) => this.positionRow(r));
  }

  async positionsOf(msisdn: string, window: Window): Promise<PositionRow[]> {
    const { view, pos } = this.open_();
    const e = view.ids.get(msisdn);
    if (e === undefined) return [];
    const key = (r: number) => pos.sec[r]! * 1000 + pos.ms[r]!;
    return Array.from(rowsInWindow(pos.byMsisdn, e, window[0], window[1], key), (r) => this.positionRow(r));
  }

  // ---------- agrégats ----------

  async histogram(msisdn: string, periodStart: number): Promise<Histogram> {
    const { view } = this.open_();
    const { g } = view;
    const h: Histogram = { byHour: new Array<number>(24).fill(0), byDay: new Array<number>(365).fill(0) };
    const u = view.ids.get(msisdn);
    if (u === undefined) return h;
    // Le CSR range chaque appel une fois par extrémité : un appel vers soi-même compte deux fois,
    // comme l'UNION ALL appelant / appelé de SQLite.
    for (let i = g.offsets[u]!, end = g.offsets[u + 1]!; i < end; i++) {
      const ts = g.sec[i]! * 1000 + g.ms[i]!;
      h.byHour[Math.floor(ts / 3_600_000) % 24]! += 1;
      h.byDay[Math.trunc((ts - periodStart) / 86_400_000)]! += 1;
    }
    return h;
  }

  // ---------- texte ----------

  async messagesMatching(terms: string[], senders: string[], window: Window): Promise<string[]> {
    const { view, msg } = this.open_();
    if (++this.stampValue === 0x7fffffff) (this.stamp.fill(0), (this.stampValue = 1));
    const from = this.stampValue;
    for (const s of senders) {
      const id = view.ids.get(s);
      if (id !== undefined) this.stamp[id] = from;
    }
    if (++this.rowStampValue === 0x7fffffff) (this.rowStamp.fill(0), (this.rowStampValue = 1));
    const seen = this.rowStampValue;
    const out: string[] = [];
    for (const term of terms) {
      const list = postingsOf(msg.fts, term);
      for (let k = 0; k < list.length; k++) {
        const r = list[k]!;
        if (this.rowStamp[r] === seen || this.stamp[msg.from[r]!] !== from) continue;
        const t = msg.sec[r]! * 1000 + msg.ms[r]!;
        if (t < window[0] || t > window[1]) continue;
        this.rowStamp[r] = seen;
        out.push(idAt(msg.ids, r));
      }
    }
    return out;
  }

  info(): EngineInfo {
    const g = this.seg?.view.g ?? null;
    return {
      name: this.name,
      version: '0.0.0-banc1',
      notes: {
        model: `segment unique immuable, en colonnes, ${this.cipher === null ? 'en clair' : 'chiffré'}, TypeScript`,
        encrypted: this.cipher !== null,
        ...(this.cipher === null
          ? {}
          : {
              cipher: this.cipher.name,
              cipherImpl: this.cipher.name === 'aes-256-gcm' ? 'WebCrypto' : 'Rust/WASM (chacha20poly1305 de RustCrypto, sans SIMD)',
              blockBytes: PROTOTYPE_BLOCK_BYTES,
              aad: 'version du format, id du fichier, index du bloc, nombre de blocs',
              plaintextInMemory: "tout ce qu'ouvre open() (CSR, colonnes des positions, index et colonnes des messages) ; plus 32 blocs déchiffrés au plus pour les lectures par id",
              randomReadBlocksDecrypted: this.reader?.decryptedBlocks ?? null,
            }),
        nodes: g?.n ?? null,
        csrEntries: g?.nbr.length ?? null,
        csrBytes: g === null ? null : csrBytes(g),
        traversal: 'direction optimisée (Beamer), ALPHA = 14 ; plus court chemin bidirectionnel',
        spatial: `Hilbert d'ordre 16, blocs de ${DEFAULT_BLOCK} points avec rectangle englobant exact, un seul niveau`,
        text: 'index inversé (termes triés, listes de lignes en u32), tokenisation identique à FTS5 unicode61',
        histogram: 'parcours de la plage du numéro dans le CSR',
        lateMaterialization: 'appels : colonnes lues sur disque à la demande ; texte, destinataire, application, précision et cellule jamais chargés',
        ...this.notes,
      },
    };
  }
}
