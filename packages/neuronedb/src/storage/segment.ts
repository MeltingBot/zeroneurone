// Segment immuable d'une collection (DESIGN §5) : les documents triés par id et, pour une collection
// d'arêtes, le dictionnaire des identifiants de nœuds et le CSR temporel symétrique. Écrit au
// chargement en masse ou au vidage du delta, puis lu à travers le cache borné.
//
// Fichiers (noms opaques, chacun scellé sous sa propre sous-clé, l'id du fichier étant son nom) :
// - `dictBytes` / `dictOffsets` : chaînes des nœuds par id dense (ordre de première apparition) ;
// - `sortedBytes` / `sortedOffsets` / `sortedIds` : les mêmes chaînes dans l'ordre trié, et leur id ;
// - `fence` : une chaîne triée sur FENCE (résidente) pour guider la recherche ;
// - `offsets` (n + 1 entiers, résident), `nbr` (u32), `t` (horodatages en ms, f64) : le CSR temporel ;
// - `docBytes` / `docOffsets` : les ids des arêtes (documents), triés ; `docFence` : un id sur FENCE
//   (résident) ; `docPos` : pour chaque id, la position de son entrée origine → extrémité dans le CSR.
//   L'extrémité et l'horodatage s'y lisent, l'origine se retrouve dans les offsets résidents ;
// - `masks` : les masques que ce segment porte sur des segments plus anciens (versions retouchées ou
//   supprimées depuis), en JSON ; vide pour un segment de chargement en masse ;
// - `bloom` : filtre de Bloom des identifiants de nœuds (résident), qui écarte les noms absents ;
// - `bodyBytes` / `bodyOffsets` : corps JSON des documents dans l'ordre des ids, sans l'id ni les
//   champs déclarés d'une arête (ils se reconstruisent) ; fichiers vides si aucun document n'a de corps.
// Collection sans arêtes : les fichiers du dictionnaire et du CSR sont vides.

import { buildSymmetricCsr, type EdgeBuffer } from '../indexes/adjacency/csr';
import { StreamWriter } from './writer';
import { fileCipher, type KeyRing } from '../crypto/keys';
import { NeuroneDBError } from '../errors';
import { MAX_DATE, UNDATED } from '../shared';
import { BloomFilter } from './bloom';
import { PointIndex, type PointFiles } from './points';
import { NgramIndex, type NgramFiles } from './ngrams';
import { VectorIndex, type VectorFiles } from './vectors';
import { BlockCache, type PagedFile } from './cache';
import { FileNotFoundError, type Dir, type SyncFile } from './fs';

/** Taille d'un groupe de l'index trié : une chaîne sur FENCE reste en mémoire. */
export const FENCE = 64;
/** Un repère sur FENCE_TOP reste résident ; les autres se relisent dans le fichier trié (PagedFence). */
export const FENCE_TOP = 64;
/** Blocs de repères (FENCE_TOP repères chacun) gardés après lecture, par fichier trié. */
export const FENCE_KEPT = 8;

/**
 * Offsets des blocs de chaînes (dictionnaire, ids, corps, index triés) : entiers rangés en f64, exacts
 * jusqu'à 2^53 octets. Des offsets u32 déborderaient en silence au-delà de 4 Gio par fichier (corps de
 * millions de documents, index plein texte), après compaction.
 */
export const OFFSET_BYTES = 8;

/**
 * Plus grand nombre de documents, de nœuds ou d'arêtes d'un segment. Positions, ids denses et
 * entrées du CSR (2 par arête) sont rangés en u32 : en deçà, aucun ne déborde. Vérifié avant d'écrire.
 */
export const MAX_ROWS = 2 ** 31 - 1;

/** Lectures d'arêtes par appel au cache dans edgesRange (borne le tableau des lectures). */
const EDGE_READS = 65_536;

export function checkRows(docs: number, nodes: number): void {
  if (docs > MAX_ROWS || nodes > MAX_ROWS) throw new NeuroneDBError('INVALID', `Segment trop grand : ${docs} documents et ${nodes} nœuds (au plus ${MAX_ROWS} chacun)`);
}

/** Vérifie que des entiers lus sur le disque (ids denses, positions) sont sous `limit` ; rend le tableau. */
export function checkBelow<T extends Uint32Array | Uint16Array>(xs: T, limit: number, what: string): T {
  for (let i = 0; i < xs.length; i++) if (xs[i]! >= limit) throw new NeuroneDBError('CORRUPT', what);
  return xs;
}

/**
 * Vérifie des horodatages lus sur le disque : ms entières, dates de JavaScript ou `UNDATED`, et, si
 * `starts` est donné, croissants dans chaque plage [starts[k], starts[k+1]) (celle d'un nœud).
 */
export function checkTimes(t: Float64Array, starts?: Uint32Array): void {
  for (let i = 0; i < t.length; i++) {
    const x = t[i]!;
    if (!(Number.isSafeInteger(x) && (Math.abs(x) <= MAX_DATE || x === UNDATED))) throw new NeuroneDBError('CORRUPT', 'Horodatage hors plage');
  }
  if (starts === undefined) return;
  for (let k = 0; k + 1 < starts.length; k++) {
    for (let i = starts[k]! + 1; i < starts[k + 1]!; i++) if (t[i]! < t[i - 1]!) throw new NeuroneDBError('CORRUPT', 'Horodatages du CSR non triés');
  }
}

const isCount = (x: unknown): x is number => Number.isSafeInteger(x) && (x as number) >= 0 && (x as number) <= MAX_ROWS;

/** Description d'un segment lue dans le manifeste : compteurs, bornes et noms de fichiers plausibles. */
/**
 * Données refusées à la lecture (CORRUPT) ou fichier absent : ce que la récupération saute et compte.
 * Toute autre erreur (stockage plein, erreur du moteur) l'arrête.
 */
export function isCorrupt(err: unknown): boolean {
  return (err instanceof NeuroneDBError && err.code === 'CORRUPT') || err instanceof FileNotFoundError;
}

function checkMeta(meta: SegmentMeta): void {
  const ok =
    typeof meta === 'object' &&
    meta !== null &&
    typeof meta.id === 'string' &&
    isCount(meta.n) &&
    isCount(meta.docs) &&
    isCount(meta.edges) &&
    typeof meta.hasBodies === 'boolean' &&
    Number.isFinite(meta.minKey) &&
    Number.isFinite(meta.maxKey) &&
    typeof meta.files === 'object' &&
    meta.files !== null &&
    FILE_ROLES.every((r) => typeof meta.files[r] === 'string') &&
    new Set(FILE_ROLES.map((r) => meta.files[r])).size === FILE_ROLES.length &&
    (meta.indexes === undefined || (typeof meta.indexes === 'object' && meta.indexes !== null)) &&
    (meta.stripped === undefined || (Array.isArray(meta.stripped) && meta.stripped.every((p) => typeof p === 'string' && p !== ''))) &&
    (meta.origins === undefined || meta.origins === null || (typeof meta.origins === 'object' && typeof meta.origins.bits === 'string' && typeof meta.origins.rows === 'string'));
  if (!ok) throw new NeuroneDBError('CORRUPT', 'Description de segment invalide dans le manifeste');
}

/**
 * Vérifie des offsets lus sur le disque : entiers, croissants (`pairs` : par paires [début, fin]) et
 * dans le fichier de `limit` octets. Une valeur altérée donne CORRUPT, jamais une lecture absurde.
 */
export function checkOffsets(offs: Float64Array, limit: number, pairs = false): void {
  const step = pairs ? 2 : 1;
  for (let i = 0; i < offs.length; i += step) {
    const a = offs[i]!;
    const b = pairs ? offs[i + 1]! : (offs[i + 1] ?? a);
    if (!Number.isInteger(a) || !Number.isInteger(b) || a < 0 || b < a || b > limit) throw new NeuroneDBError('CORRUPT', 'Offsets de chaînes incohérents');
  }
}

/** Entrées au plus du cache d'identifiants (nom ↔ id dense), par segment, par défaut : du clair borné en mémoire. */
export const NAME_CACHE_ENTRIES = 1 << 16;

export const FILE_ROLES = [
  'dictBytes',
  'dictOffsets',
  'sortedBytes',
  'sortedOffsets',
  'sortedIds',
  'fence',
  'offsets',
  'nbr',
  't',
  'docBytes',
  'docOffsets',
  'docFence',
  'docPos',
  'masks',
  'bloom',
  'bodyBytes',
  'bodyOffsets',
] as const;
export type FileRole = (typeof FILE_ROLES)[number];

/** Masque porté par un segment : la version `id` du segment `seg` est cachée. `u`, `v` : ids denses de ses extrémités dans `seg`. */
export interface SegmentMask {
  seg: string;
  id: string;
  u: number;
  v: number;
  at: number;
}

/** Description d'un segment, rangée dans le manifeste. */
export interface SegmentMeta {
  kind: 'edges';
  /** Identifiant du segment (opaque), auquel se réfèrent les masques des segments plus récents. */
  id: string;
  /** Nombre de nœuds (ids denses 0..n-1) et d'arêtes (0 pour une collection sans arêtes). */
  n: number;
  edges: number;
  /** Nombre de documents (égal à `edges` pour une collection d'arêtes). */
  docs: number;
  /** Faux : aucun document n'a de corps, les fichiers de corps sont vides. */
  hasBodies: boolean;
  /** Index déclarés : fichiers annexes par clé interne (`field:…`, `interval:…`, `point:…`) ; le segment lui-même ne change pas. */
  indexes?: Record<string, SegmentIndexFiles>;
  /**
   * Chemins des vecteurs retirés des corps (format 12, décision 29) : leur index de vecteurs en garde la
   * seule copie, recomposée à la lecture. Absent : corps complets (segments plus anciens, ou écrits
   * avant la déclaration de l'index).
   */
  stripped?: string[];
  minKey: number;
  maxKey: number;
  files: Record<FileRole, string>;
  /**
   * Index inverse des arêtes (format 13, décision 34) : `bits`, un bit par entrée du CSR (1 : l'entrée
   * origine d'une arête) ; `rows`, pour chaque entrée origine dans l'ordre du CSR, la ligne de son arête
   * (u32). Une arête se retrouve ainsi par son entrée sans relire `docPos`. Absent : segment sans arête,
   * ou d'avant le format 13 (l'index lui est écrit à l'ouverture, Engine.backfillOrigins). null : index
   * impossible (deux arêtes partagent une entrée, segment fusionné avant le correctif des triplets,
   * décision 32), le segment est relu par `docPos`.
   */
  origins?: { bits: string; rows: string } | null;
}

/** Fichiers d'un segment, index annexes compris : ceux que la base garde tant qu'il est publié. */
export function segmentFileNames(m: SegmentMeta): string[] {
  return [
    ...FILE_ROLES.map((r) => m.files[r]),
    ...(m.origins ? [m.origins.bits, m.origins.rows] : []),
    ...Object.values(m.indexes ?? {}).flatMap(indexFileNames),
  ];
}

/** Entrées du CSR par repère de rang (un compte cumulé des entrées origines tous les RANK_STEP). */
const RANK_STEP = 512;

/** Bit de l'entrée k. */
const bitAt = (bits: Uint8Array, k: number) => (bits[k >>> 3]! & (1 << (k & 7))) !== 0;

/** Nombre de bits à 1 d'un octet. */
const POP = Uint8Array.from({ length: 256 }, (_, i) => {
  let n = 0;
  for (let x = i; x > 0; x >>= 1) n += x & 1;
  return n;
});

/**
 * L'index inverse d'un segment d'arêtes (format 13) à partir de `docPos` (ligne → entrée origine) :
 * le bit de chaque entrée origine, et la ligne de chacune dans l'ordre du CSR.
 */
export function originIndex(docPos: Uint32Array, entries: number): { bits: Uint8Array; rows: Uint32Array } | null {
  const NONE = 0xffffffff;
  const inv = new Uint32Array(entries).fill(NONE);
  for (let row = 0; row < docPos.length; row++) {
    const k = docPos[row]!;
    if (k >= entries) throw new NeuroneDBError('CORRUPT', 'Position du CSR hors du segment');
    // Une entrée origine de deux arêtes (segment fusionné avant le correctif des triplets, décision 32)
    if (inv[k] !== NONE) return null;
    inv[k] = row;
  }
  return compactOrigins(inv);
}

/**
 * Un segment d'arêtes d'avant le format 13 avec son index inverse (migration 12 → 13) : `docPos` relu par
 * paquets à travers un petit cache, les deux fichiers écrits ; le segment lui-même n'est pas réécrit.
 * Le même segment s'il a déjà l'index, n'a pas d'arête, ou partage une entrée (relu par docPos).
 */
export async function withOrigins(dir: Dir, ring: KeyRing | null, blockBytes: number, meta: SegmentMeta): Promise<SegmentMeta> {
  if (meta.origins !== undefined || meta.edges === 0) return meta;
  const cache = new BlockCache(4 << 20, blockBytes);
  const name = meta.files.docPos;
  const f = await dir.open(name, false);
  let o: ReturnType<typeof originIndex>;
  try {
    const file = await cache.add(f, await fileCipher(ring, name), name);
    if (file.bytes !== 4 * meta.edges) throw new NeuroneDBError('CORRUPT', 'Segment incohérent avec le manifeste');
    const docPos = new Uint32Array(meta.edges);
    const STEP = 1 << 18;
    for (let from = 0; from < meta.edges; from += STEP) {
      const to = Math.min(meta.edges, from + STEP);
      await cache.read([{ file, from: from * 4, to: to * 4, out: bytesOf(docPos), outAt: from * 4 }]);
    }
    o = originIndex(docPos, 2 * meta.edges);
  } finally {
    f.close();
  }
  if (o === null) return meta;
  return { ...meta, origins: { bits: await writeSealed(dir, ring, blockBytes, o.bits), rows: await writeSealed(dir, ring, blockBytes, bytesOf(o.rows)) } };
}

/** Bits et lignes des entrées origines d'un inverse dense (entrée → ligne, 0xffffffff : pas une origine). */
export function compactOrigins(inv: Uint32Array): { bits: Uint8Array; rows: Uint32Array } {
  const bits = new Uint8Array(Math.ceil(inv.length / 8));
  let count = 0;
  for (let k = 0; k < inv.length; k++) if (inv[k] !== 0xffffffff) count++;
  const rows = new Uint32Array(count);
  let r = 0;
  for (let k = 0; k < inv.length; k++) {
    if (inv[k] === 0xffffffff) continue;
    bits[k >>> 3]! |= 1 << (k & 7);
    rows[r++] = inv[k]!;
  }
  return { bits, rows };
}

const encoder = new TextEncoder();
const decoder = new TextDecoder();

/** Décode une chaîne UTF-8 ; chemin rapide sans TextDecoder pour les chaînes courtes en ASCII. */
export function utf8(b: Uint8Array): string {
  if (b.length <= 64) {
    let ascii = true;
    for (let i = 0; i < b.length; i++) if (b[i]! >= 0x80) (ascii = false), (i = b.length);
    if (ascii) return String.fromCharCode.apply(null, b as unknown as number[]);
  }
  return decoder.decode(b);
}
const bytesOf = (v: ArrayBufferView) => new Uint8Array(v.buffer, v.byteOffset, v.byteLength);

/** Liste résidente d'une chaîne sur FENCE, pour `count` chaînes ; CORRUPT si elle ne l'est pas. */
/**
 * Repères d'un fichier de chaînes triées (`bytes`, `offsets`, `count` entrées) : le repère g est la
 * chaîne n° g × FENCE. Seul un repère sur FENCE_TOP reste en mémoire ; les autres se relisent dans le
 * fichier trié lui-même, par le cache (FENCE_TOP chaînes, une sur FENCE), quand une recherche en a
 * besoin. La mémoire résidente passe d'une chaîne sur FENCE à une sur FENCE × FENCE_TOP, sans changer
 * le format : le fichier des repères n'est lu qu'à l'ouverture, pour être vérifié. Les chaînes du
 * fichier sont distinctes (clés suivies de l'id, noms, ids) : le premier repère <= clé suffit.
 */
export class PagedFence {
  private constructor(
    private readonly cache: BlockCache,
    private readonly bytes: PagedFile,
    private readonly offsets: PagedFile,
    /** Résident : le repère t × FENCE_TOP, pour chaque t. */
    private readonly top: string[],
    /** Nombre de repères (groupes de FENCE chaînes). */
    readonly length: number,
  ) {}

  /** Blocs de repères relus récemment (au plus FENCE_KEPT, le plus ancien sort) : petit segment tout résident. */
  private readonly kept = new Map<number, string[]>();

  static from(cache: BlockCache, bytes: PagedFile, offsets: PagedFile, fence: readonly string[]): PagedFence {
    const top: string[] = [];
    for (let t = 0; t < fence.length; t += FENCE_TOP) top.push(fence[t]!);
    return new PagedFence(cache, bytes, offsets, top, fence.length);
  }

  /** Pour chaque clé, le dernier repère <= clé (-1 si la clé précède tout). */
  async groups(keys: readonly string[]): Promise<Int32Array> {
    const out = new Int32Array(keys.length).fill(-1);
    // Bloc de repères de chaque clé : dernier repère résident <= clé
    const topOf = keys.map((key) => {
      let lo = 0;
      let hi = this.top.length;
      while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        if (this.top[mid]! <= key) lo = mid + 1;
        else hi = mid;
      }
      return lo - 1;
    });
    const loaded = new Map<number, string[]>();
    for (const t of new Set(topOf)) {
      const k = this.kept.get(t);
      if (k !== undefined) {
        loaded.set(t, k);
        this.kept.delete(t);
        this.kept.set(t, k); // le plus récent en dernier
      }
    }
    const tops = [...new Set(topOf)].filter((t) => t >= 0 && !loaded.has(t)).sort((a, b) => a - b);
    if (tops.length > 0) {
      const spans = tops.map((t) => ({ t, g0: t * FENCE_TOP, g1: Math.min(this.length, (t + 1) * FENCE_TOP) }));
      const positions = spans.flatMap((sp) => Array.from({ length: sp.g1 - sp.g0 }, (_, j) => (sp.g0 + j) * FENCE));
      const strings = await this.at(positions);
      let k = 0;
      for (const sp of spans) {
        const block = strings.slice(k, (k += sp.g1 - sp.g0));
        loaded.set(sp.t, block);
        this.kept.set(sp.t, block);
        if (this.kept.size > FENCE_KEPT) this.kept.delete(this.kept.keys().next().value!);
      }
    }
    keys.forEach((key, i) => {
      const t = topOf[i]!;
      if (t < 0) return;
      const fence = loaded.get(t)!;
      let lo = 0;
      let hi = fence.length;
      while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        if (fence[mid]! <= key) lo = mid + 1;
        else hi = mid;
      }
      out[i] = t * FENCE_TOP + lo - 1;
    });
    return out;
  }

  /** Le dernier repère <= clé (-1 si la clé précède tout). */
  async group(key: string): Promise<number> {
    return (await this.groups([key]))[0]!;
  }

  /** Chaînes aux positions données du fichier trié (une lecture des offsets, une des octets). */
  private async at(positions: readonly number[]): Promise<string[]> {
    const offs = new Float64Array(2 * positions.length);
    await this.cache.read(positions.map((p, i) => ({ file: this.offsets, from: p * OFFSET_BYTES, to: (p + 2) * OFFSET_BYTES, out: bytesOf(offs), outAt: i * 2 * OFFSET_BYTES })));
    checkOffsets(offs, this.bytes.bytes, true);
    let total = 0;
    for (let i = 0; i < positions.length; i++) total += offs[2 * i + 1]! - offs[2 * i]!;
    const text = new Uint8Array(total);
    const reads = [];
    for (let i = 0, at = 0; i < positions.length; i++) {
      const len = offs[2 * i + 1]! - offs[2 * i]!;
      if (len > 0) reads.push({ file: this.bytes, from: offs[2 * i]!, to: offs[2 * i + 1]!, out: text, outAt: at });
      at += len;
    }
    await this.cache.read(reads);
    const out: string[] = [];
    for (let i = 0, at = 0; i < positions.length; i++) {
      const len = offs[2 * i + 1]! - offs[2 * i]!;
      out.push(utf8(text.subarray(at, at + len)));
      at += len;
    }
    text.fill(0);
    return out;
  }

  /** Octets résidents (estimation : 1 octet par caractère ASCII, plus l'en-tête d'une chaîne et sa case). */
  get residentBytes(): number {
    let n = this.top.reduce((b, s) => b + s.length + 24, 16);
    for (const block of this.kept.values()) n += block.reduce((b, s) => b + s.length + 24, 16);
    return n;
  }
}

function parseFence(bytes: Uint8Array, count: number): string[] {
  let v: unknown;
  try {
    v = JSON.parse(decoder.decode(bytes));
  } catch {
    throw new NeuroneDBError('CORRUPT', 'Bornes d’index illisibles');
  }
  if (!Array.isArray(v) || v.length !== Math.ceil(count / FENCE) || v.some((x) => typeof x !== 'string')) throw new NeuroneDBError('CORRUPT', 'Bornes d’index incohérentes');
  for (let i = 1; i < v.length; i++) if ((v[i - 1] as string) > (v[i] as string)) throw new NeuroneDBError('CORRUPT', 'Bornes d’index non triées');
  return v as string[];
}

/** Corps JSON d'un document lu sur le disque : un objet, sinon CORRUPT. */
export function parseBody(text: string): Record<string, unknown> {
  let v: unknown;
  try {
    v = JSON.parse(text);
  } catch {
    throw new NeuroneDBError('CORRUPT', 'Corps de document illisible');
  }
  if (typeof v !== 'object' || v === null || Array.isArray(v)) throw new NeuroneDBError('CORRUPT', 'Corps de document : objet JSON attendu');
  return v as Record<string, unknown>;
}

/** Masques portés par un segment ; CORRUPT s'ils sont illisibles. */
function parseMasks(bytes: Uint8Array): SegmentMask[] {
  let v: unknown;
  try {
    v = JSON.parse(decoder.decode(bytes));
  } catch {
    throw new NeuroneDBError('CORRUPT', 'Masques du segment illisibles');
  }
  const ok = (x: unknown): x is [string, string, number, number, number] =>
    Array.isArray(x) && x.length === 5 && typeof x[0] === 'string' && typeof x[1] === 'string' && x.slice(2, 4).every((y) => Number.isSafeInteger(y) && (y as number) >= -1) && Number.isSafeInteger(x[4]);
  if (!Array.isArray(v) || !v.every(ok)) throw new NeuroneDBError('CORRUPT', 'Masques du segment incohérents');
  return v.map(([seg, id, u, v2, at]) => ({ seg, id, u, v: v2, at }));
}

/** Nom de fichier opaque : 16 caractères hexadécimaux aléatoires. */
export function opaqueName(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(8)), (b) => b.toString(16).padStart(2, '0')).join('');
}

/** Chaînes bout à bout en UTF-8 et leurs offsets, en une passe dans un seul tampon (pas d'allocation par chaîne). */
function stringBlock(values: readonly string[]): { bytes: Uint8Array; offsets: Float64Array } {
  const offsets = new Float64Array(values.length + 1);
  let chars = 0;
  for (const v of values) chars += v.length;
  let bytes = new Uint8Array(chars);
  let at = 0;
  for (let i = 0; i < values.length; i++) {
    const v = values[i]!;
    let k = 0;
    // Chemin ASCII : un octet par caractère.
    if (at + v.length <= bytes.length) {
      for (; k < v.length; k++) {
        const c = v.charCodeAt(k);
        if (c >= 0x80) break;
        bytes[at + k] = c;
      }
    }
    if (k === v.length) at += v.length;
    else {
      // Caractère non ASCII : au plus 3 octets par unité UTF-16.
      const need = at + 3 * v.length;
      if (need > bytes.length) {
        const grown = new Uint8Array(Math.max(need, bytes.length * 2));
        grown.set(bytes.subarray(0, at));
        bytes = grown;
      }
      at += encoder.encodeInto(v, bytes.subarray(at)).written;
    }
    offsets[i + 1] = at;
  }
  return { bytes: bytes.subarray(0, at), offsets };
}

/** Écrit un fichier à nom opaque, scellé sous sa propre sous-clé (son nom est son id) ; rend son nom. */
async function writeSealed(dir: Dir, ring: KeyRing | null, blockBytes: number, plain: Uint8Array): Promise<string> {
  const name = opaqueName();
  // Au format scellé 3, comme les fichiers écrits en flux (blocs compressés, table, fin)
  const w = await StreamWriter.create(dir, ring, blockBytes, name);
  try {
    await w.write(plain);
    await w.close();
  } catch (err) {
    w.abort();
    throw err;
  }
  return name;
}

// ---------- index triés annexes ----------

/** Fichiers d'un index trié : chaînes, offsets, une chaîne sur FENCE (résidente), nombre d'entrées. */
export interface IndexFiles {
  bytes: string;
  offsets: string;
  fence: string;
  count: number;
  /** Index d'intervalles : plus grande durée (fin − début) parmi les documents du segment, hors intervalles longs. */
  maxSpan?: number;
  /** Index d'intervalles : les intervalles les plus longs, gardés à part ([id, début, fin]). */
  long?: [string, number, number][];
}

/** Fichiers d'un index annexe d'un segment : trié (champ, intervalle) ou de points. */
export type SegmentIndexFiles = IndexFiles | PointFiles | NgramFiles | VectorFiles;

/** Index annexe ouvert d'un segment. */
export type SegmentIndex = SortedIndex | PointIndex | NgramIndex | VectorIndex;

/** Noms des fichiers d'un index annexe (purge des orphelins, suppression d'un segment). */
export function indexFileNames(f: SegmentIndexFiles): string[] {
  if ('kind' in f && f.kind === 'point') return [f.pts, f.pos, f.bounds];
  if ('kind' in f && f.kind === 'ngram') return [f.grams.bytes, f.grams.offsets, f.grams.fence, f.starts, f.postings, ...(f.values === undefined ? [] : [f.values.offsets, f.values.data])];
  if ('kind' in f && f.kind === 'vector') return [f.rows];
  return [(f as IndexFiles).bytes, (f as IndexFiles).offsets, (f as IndexFiles).fence];
}

/** Écrit un index de chaînes déjà triées (ordre des unités UTF-16, comme `<`). */
export async function writeSortedIndex(dir: Dir, ring: KeyRing | null, blockBytes: number, sorted: readonly string[]): Promise<IndexFiles> {
  const block = stringBlock(sorted);
  return {
    bytes: await writeSealed(dir, ring, blockBytes, block.bytes),
    offsets: await writeSealed(dir, ring, blockBytes, bytesOf(block.offsets)),
    fence: await writeSealed(dir, ring, blockBytes, encoder.encode(JSON.stringify(sorted.filter((_, k) => k % FENCE === 0)))),
    count: sorted.length,
  };
}

/** Index trié ouvert : recherche de la première entrée >= une clé, lecture de plages d'entrées. */
export class SortedIndex {
  private constructor(
    private readonly cache: BlockCache,
    private readonly bytes: PagedFile,
    private readonly offsets: PagedFile,
    private readonly fence: PagedFence,
    readonly count: number,
    private readonly handles: SyncFile[],
  ) {}

  static async open(dir: Dir, ring: KeyRing | null, cache: BlockCache, files: IndexFiles): Promise<SortedIndex> {
    const handles: SyncFile[] = [];
    try {
      const paged: PagedFile[] = [];
      for (const name of [files.bytes, files.offsets, files.fence]) {
        const f = await dir.open(name, false);
        handles.push(f);
        paged.push(await cache.add(f, await fileCipher(ring, name), name));
      }
      const [bytes, offsets, fenceFile] = paged as [PagedFile, PagedFile, PagedFile];
      if (!Number.isInteger(files.count) || files.count < 0 || offsets.bytes !== (files.count + 1) * OFFSET_BYTES) throw new NeuroneDBError('CORRUPT', 'Index incohérent avec le manifeste');
      const fenceBytes = new Uint8Array(fenceFile.bytes);
      await cache.read([{ file: fenceFile, from: 0, to: fenceFile.bytes, out: fenceBytes, outAt: 0 }]);
      const fence = PagedFence.from(cache, bytes, offsets, parseFence(fenceBytes, files.count));
      fenceBytes.fill(0);
      return new SortedIndex(cache, bytes, offsets, fence, files.count, handles);
    } catch (err) {
      for (const h of handles) h.close();
      throw err;
    }
  }

  /** Entrées [from, to). */
  async read(from: number, to: number): Promise<string[]> {
    to = Math.min(to, this.count);
    if (to <= from) return [];
    const offs = new Float64Array(to - from + 1);
    await this.cache.read([{ file: this.offsets, from: from * OFFSET_BYTES, to: (to + 1) * OFFSET_BYTES, out: bytesOf(offs), outAt: 0 }]);
    checkOffsets(offs, this.bytes.bytes);
    const text = new Uint8Array(offs[to - from]! - offs[0]!);
    await this.cache.read([{ file: this.bytes, from: offs[0]!, to: offs[to - from]!, out: text, outAt: 0 }]);
    const out = Array.from({ length: to - from }, (_, i) => decoder.decode(text.subarray(offs[i]! - offs[0]!, offs[i + 1]! - offs[0]!)));
    text.fill(0);
    return out;
  }

  /** Position de la première entrée >= key (count si aucune). */
  async lowerBound(key: string): Promise<number> {
    const g = await this.fence.group(key);
    if (g < 0) return 0;
    const start = g * FENCE;
    const group = await this.read(start, start + FENCE);
    let a = 0;
    let b = group.length;
    while (a < b) {
      const mid = (a + b) >>> 1;
      if (group[mid]! < key) a = mid + 1;
      else b = mid;
    }
    return start + a;
  }

  get residentBytes(): number {
    return this.fence.residentBytes;
  }

  close(): void {
    for (const h of this.handles) h.close();
    this.handles.length = 0;
  }
}

/** Ouvre un index annexe d'un segment. */
export function openIndex(dir: Dir, ring: KeyRing | null, cache: BlockCache, files: SegmentIndexFiles, docs: number): Promise<SegmentIndex> {
  if ('kind' in files && files.kind === 'point') return PointIndex.open(dir, ring, cache, files, docs);
  if ('kind' in files && files.kind === 'ngram') return NgramIndex.open(dir, ring, cache, files, docs);
  if ('kind' in files && files.kind === 'vector') return VectorIndex.open(dir, ring, cache, files, docs);
  return SortedIndex.open(dir, ring, cache, files as IndexFiles);
}

/**
 * Construit et écrit un segment. Les fichiers sont écrits et forcés sur le disque ; le segment n'est
 * visible qu'une fois le manifeste publié par l'appelant.
 */
export interface SegmentInput {
  /** Identifiants des nœuds par id dense (vide sans arêtes). */
  names: string[];
  /** Arêtes, une par document dans l'ordre de `docIds` (vide pour une collection sans arêtes). */
  edges: EdgeBuffer;
  docIds: readonly string[];
  /** Corps JSON (texte, '' pour un corps vide), dans l'ordre de `docIds`. */
  bodies: readonly string[];
  masks?: readonly SegmentMask[];
  /** Reçoit, pour chaque document dans l'ordre de `docIds`, sa position dans le segment (ordre des ids). */
  onPositions?: (positionOfRow: Uint32Array) => void;
}

export async function writeSegment(dir: Dir, ring: KeyRing | null, blockBytes: number, input: SegmentInput): Promise<SegmentMeta> {
  const { names, edges, docIds, bodies } = input;
  const masks = input.masks ?? [];
  const n = names.length;
  const m = edges.length;
  const d = docIds.length;
  if ((m !== 0 && m !== d) || bodies.length !== d) throw new Error('Une arête (ou aucune) et un corps par document attendus');
  checkRows(d, n);
  const byString = (values: readonly string[]) => (a: number, b: number) => (values[a]! < values[b]! ? -1 : values[a]! > values[b]! ? 1 : 0);
  // Arêtes dans l'ordre de leurs ids (tri évité s'ils arrivent déjà croissants) ; deux arêtes de même id sont refusées.
  let docOrder = Uint32Array.from({ length: d }, (_, i) => i);
  let increasing = true;
  for (let k = 1; k < d && increasing; k++) if (!(docIds[k - 1]! < docIds[k]!)) increasing = false;
  if (!increasing) docOrder = docOrder.sort(byString(docIds));
  for (let k = 1; k < d; k++) {
    if (docIds[docOrder[k]!] === docIds[docOrder[k - 1]!]) throw new NeuroneDBError('INVALID', `Id en double dans le chargement : ${docIds[docOrder[k]!]}`);
  }
  const sortedDocIds = increasing ? docIds : Array.from(docOrder, (i) => docIds[i]!);
  if (input.onPositions !== undefined) {
    const positionOf = new Uint32Array(d);
    for (let k = 0; k < d; k++) positionOf[docOrder[k]!] = k;
    input.onPositions(positionOf);
  }
  const docs = stringBlock(sortedDocIds);
  const csrPos = new Uint32Array(m);
  const g = buildSymmetricCsr(n, edges, csrPos);
  const dict = stringBlock(names);
  const order = Uint32Array.from({ length: n }, (_, i) => i).sort(byString(names));
  const sortedNames = Array.from(order, (i) => names[i]!);
  const sorted = stringBlock(sortedNames);
  const fence = encoder.encode(JSON.stringify(sortedNames.filter((_, k) => k % FENCE === 0)));
  const docFence = encoder.encode(JSON.stringify(sortedDocIds.filter((_, k) => k % FENCE === 0)));
  const docPos = new Uint32Array(m);
  for (let k = 0; k < m; k++) docPos[k] = csrPos[docOrder[k]!]!;
  const hasBodies = bodies.some((b) => b !== '');
  const body = hasBodies ? stringBlock(increasing ? bodies : Array.from(docOrder, (i) => bodies[i]!)) : null;
  const contents: Record<FileRole, Uint8Array> = {
    dictBytes: dict.bytes,
    dictOffsets: bytesOf(dict.offsets),
    sortedBytes: sorted.bytes,
    sortedOffsets: bytesOf(sorted.offsets),
    sortedIds: bytesOf(order),
    fence,
    offsets: bytesOf(g.offsets),
    nbr: bytesOf(g.nbr),
    t: bytesOf(g.t),
    docBytes: docs.bytes,
    docOffsets: bytesOf(docs.offsets),
    docFence,
    docPos: bytesOf(docPos),
    masks: encoder.encode(JSON.stringify(masks.map((x) => [x.seg, x.id, x.u, x.v, x.at]))),
    bloom: BloomFilter.build(names).encode(),
    bodyBytes: body?.bytes ?? new Uint8Array(0),
    bodyOffsets: body === null ? new Uint8Array(0) : bytesOf(body.offsets),
  };
  const files = {} as Record<FileRole, string>;
  for (const role of FILE_ROLES) files[role] = await writeSealed(dir, ring, blockBytes, contents[role]);
  // Index inverse des arêtes (format 13) : l'arête d'une entrée origine sans relire docPos
  let origins: SegmentMeta['origins'];
  if (m > 0) {
    const o = originIndex(docPos, 2 * m);
    if (o === null) throw new NeuroneDBError('CORRUPT', 'Entrée du CSR origine de deux arêtes');
    origins = { bits: await writeSealed(dir, ring, blockBytes, o.bits), rows: await writeSealed(dir, ring, blockBytes, bytesOf(o.rows)) };
  }
  // Segment sans arête (il ne porte que des masques) : bornes vides, mais finies pour le JSON du manifeste.
  return { kind: 'edges', id: opaqueName(), n, edges: m, docs: d, hasBodies, minKey: m === 0 ? 0 : g.minKey, maxKey: m === 0 ? -1 : g.maxKey, files, ...(origins ? { origins } : {}) };
}

/** Une colonne scellée d'un segment, vue d'un auxiliaire : son nom, sa taille, et sa fin (table des blocs et pied) à la position `tailAt`. */
export interface RawColumn {
  name: string;
  size: number;
  tailAt: number;
  tail: Uint8Array;
}

/** Documents consécutifs d'un segment sous forme scellée : offsets (clair) dans les colonnes d'ids et de corps, et les blocs qui les portent. */
export interface RawDocs {
  from: number;
  n: number;
  idOffs: Float64Array;
  bodyOffs: Float64Array | null;
  ids: { at: number; bytes: Uint8Array };
  bodies: { at: number; bytes: Uint8Array } | null;
}

/** Segment ouvert : fichiers paginés, plus ce qui reste résident (offsets du CSR, bornes de l'index trié). */
export class Segment {
  private nameOf = new Map<number, string>();
  private idOf = new Map<string, number>();
  /** Ids du cache d'identifiants par ordre d'entrée (anneau) : l'éviction reste en O(1). */
  private order: Int32Array;
  private head = 0;
  private constructor(
    readonly meta: SegmentMeta,
    private readonly cache: BlockCache,
    private readonly paged: Record<FileRole, PagedFile>,
    private readonly handles: SyncFile[],
    /** Résident : offsets du CSR (n + 1). */
    readonly offsets: Uint32Array,
    /** Repères des noms triés (PagedFence). */
    private readonly fence: PagedFence,
    /** Repères des ids triés (PagedFence). */
    private readonly docFence: PagedFence,
    private readonly nameCap: number,
    /** Masques portés par ce segment, lus à l'ouverture (le moteur les reprend puis les oublie ici). */
    public masks: SegmentMask[],
    /** Résident : filtre des identifiants de nœuds. */
    private readonly bloom: BloomFilter,
    /** Index annexes ouverts, par clé interne. */
    readonly indexes = new Map<string, SegmentIndex>(),
  ) {
    this.order = new Int32Array(nameCap);
  }

  static async open(dir: Dir, ring: KeyRing | null, cache: BlockCache, meta: SegmentMeta, nameCap = NAME_CACHE_ENTRIES): Promise<Segment> {
    const handles: SyncFile[] = [];
    const paged = {} as Record<FileRole, PagedFile>;
    checkMeta(meta);
    try {
      for (const role of FILE_ROLES) {
        const name = meta.files[role];
        const f = await dir.open(name, false);
        handles.push(f);
        paged[role] = await cache.add(f, await fileCipher(ring, name), name);
      }
      const e = meta.edges;
      if (
        paged.offsets.bytes !== (meta.n + 1) * 4 ||
        paged.nbr.bytes !== 8 * e ||
        (e !== 0 && e !== meta.docs) ||
        paged.docOffsets.bytes !== (meta.docs + 1) * OFFSET_BYTES ||
        paged.docPos.bytes !== 4 * e ||
        paged.bodyOffsets.bytes !== (meta.hasBodies ? (meta.docs + 1) * OFFSET_BYTES : 0) ||
        paged.dictOffsets.bytes !== (meta.n + 1) * OFFSET_BYTES ||
        paged.sortedOffsets.bytes !== paged.dictOffsets.bytes ||
        paged.sortedIds.bytes !== 4 * meta.n ||
        paged.t.bytes !== 16 * e
      ) {
        throw new NeuroneDBError('CORRUPT', 'Segment incohérent avec le manifeste');
      }
      const offsets = new Uint32Array(meta.n + 1);
      const fenceBytes = new Uint8Array(paged.fence.bytes);
      const docFenceBytes = new Uint8Array(paged.docFence.bytes);
      const maskBytes = new Uint8Array(paged.masks.bytes);
      const bloomBytes = new Uint8Array(paged.bloom.bytes);
      await cache.read([
        { file: paged.bloom, from: 0, to: paged.bloom.bytes, out: bloomBytes, outAt: 0 },
        { file: paged.masks, from: 0, to: paged.masks.bytes, out: maskBytes, outAt: 0 },
        { file: paged.offsets, from: 0, to: paged.offsets.bytes, out: bytesOf(offsets), outAt: 0 },
        { file: paged.fence, from: 0, to: paged.fence.bytes, out: fenceBytes, outAt: 0 },
        { file: paged.docFence, from: 0, to: paged.docFence.bytes, out: docFenceBytes, outAt: 0 },
      ]);
      if (offsets[0] !== 0 || offsets[meta.n] !== 2 * e) throw new NeuroneDBError('CORRUPT', 'Offsets du CSR incohérents');
      for (let u = 0; u < meta.n; u++) if (offsets[u]! > offsets[u + 1]!) throw new NeuroneDBError('CORRUPT', 'Offsets du CSR non croissants');
      const fence = PagedFence.from(cache, paged.sortedBytes, paged.sortedOffsets, parseFence(fenceBytes, meta.n));
      const docFence = PagedFence.from(cache, paged.docBytes, paged.docOffsets, parseFence(docFenceBytes, meta.docs));
      const masks = parseMasks(maskBytes);
      fenceBytes.fill(0);
      docFenceBytes.fill(0);
      maskBytes.fill(0);
      let bloom: BloomFilter;
      try {
        bloom = BloomFilter.decode(bloomBytes);
      } catch {
        throw new NeuroneDBError('CORRUPT', 'Filtre de Bloom du segment invalide');
      }
      const indexes = new Map<string, SegmentIndex>();
      try {
        for (const [key, files] of Object.entries(meta.indexes ?? {})) indexes.set(key, await openIndex(dir, ring, cache, files, meta.docs));
      } catch (err) {
        for (const i of indexes.values()) i.close();
        throw err;
      }
      const seg = new Segment(meta, cache, paged, handles, offsets, fence, docFence, nameCap, masks, bloom, indexes);
      if (meta.origins) {
        // Index inverse (format 13) : les bits résidents (ils servent aussi d'outEntries), les lignes paginées
        const open = async (name: string) => {
          const f = await dir.open(name, false);
          handles.push(f);
          return cache.add(f, await fileCipher(ring, name), name);
        };
        const bitsFile = await open(meta.origins.bits);
        const rowsFile = await open(meta.origins.rows);
        if (bitsFile.bytes !== Math.ceil((2 * e) / 8) || rowsFile.bytes !== 4 * e) throw new NeuroneDBError('CORRUPT', 'Index inverse des arêtes incohérent avec le manifeste');
        const bits = new Uint8Array(bitsFile.bytes);
        await cache.read([{ file: bitsFile, from: 0, to: bits.length, out: bits, outAt: 0 }]);
        const rank = new Uint32Array(Math.ceil((2 * e) / RANK_STEP) + 1);
        let count = 0;
        for (let k = 0; k < 2 * e; k++) {
          if (k % RANK_STEP === 0) rank[k / RANK_STEP] = count;
          if (bitAt(bits, k)) count++;
        }
        if (count !== e) throw new NeuroneDBError('CORRUPT', 'Index inverse des arêtes : une entrée origine par arête attendue');
        seg.outBits = bits;
        seg.originRank = rank;
        seg.originRows = rowsFile;
      }
      return seg;
    } catch (err) {
      for (const h of handles) h.close();
      throw err;
    }
  }

  /**
   * Ouverture pour la récupération (`Engine.recover`) : seulement ce que relisent les documents (ids,
   * corps ; pour des arêtes, CSR, voisins, dates et dictionnaire). Un de ces fichiers refusé : CORRUPT,
   * le segment est sauté. Le reste est pris s'il se lit : masques (sinon `masksLost`), index de vecteurs
   * (les seuls à porter des données : sinon `vectorsLost`). Index de recherche, bornes, filtre de Bloom
   * et index inverse ne sont pas ouverts : ils se reconstruisent, et le segment ainsi ouvert ne sert
   * qu'à `idsAt`, `bodies`, `edgesAt` et `names`, qui ne s'en servent pas. `fenceIds` : les bornes des
   * ids (l'id de chaque position multiple de FENCE) si elles se lisent, sinon null ; elles rendent ces
   * ids-là quand un bloc d'ids est refusé.
   */
  static async openForRecovery(dir: Dir, ring: KeyRing | null, cache: BlockCache, meta: SegmentMeta): Promise<{ seg: Segment; masksLost: boolean; vectorsLost: boolean; fenceIds: string[] | null }> {
    checkMeta(meta);
    const e = meta.edges;
    const needed: FileRole[] = ['docBytes', 'docOffsets', ...(meta.hasBodies ? (['bodyBytes', 'bodyOffsets'] as const) : []), ...(e > 0 ? (['offsets', 'nbr', 't', 'docPos', 'dictBytes', 'dictOffsets'] as const) : [])];
    const handles: SyncFile[] = [];
    const paged = {} as Record<FileRole, PagedFile>;
    const take = async (name: string): Promise<PagedFile> => {
      const f = await dir.open(name, false);
      handles.push(f);
      return cache.add(f, await fileCipher(ring, name), name);
    };
    try {
      for (const role of needed) paged[role] = await take(meta.files[role]);
      const sizes: [FileRole, number][] = [
        ['docOffsets', (meta.docs + 1) * OFFSET_BYTES],
        ['bodyOffsets', (meta.docs + 1) * OFFSET_BYTES],
        ['offsets', (meta.n + 1) * 4],
        ['nbr', 8 * e],
        ['docPos', 4 * e],
        ['t', 16 * e],
        ['dictOffsets', (meta.n + 1) * OFFSET_BYTES],
      ];
      if ((e !== 0 && e !== meta.docs) || sizes.some(([role, bytes]) => role in paged && paged[role].bytes !== bytes)) {
        throw new NeuroneDBError('CORRUPT', 'Segment incohérent avec le manifeste');
      }
      const offsets = new Uint32Array(meta.n + 1);
      if (e > 0) {
        await cache.read([{ file: paged.offsets, from: 0, to: paged.offsets.bytes, out: bytesOf(offsets), outAt: 0 }]);
        if (offsets[0] !== 0 || offsets[meta.n] !== 2 * e) throw new NeuroneDBError('CORRUPT', 'Offsets du CSR incohérents');
        for (let u = 0; u < meta.n; u++) if (offsets[u]! > offsets[u + 1]!) throw new NeuroneDBError('CORRUPT', 'Offsets du CSR non croissants');
      }
      let masks: SegmentMask[] = [];
      let masksLost = false;
      try {
        const file = await take(meta.files.masks);
        const bytes = new Uint8Array(file.bytes);
        try {
          await cache.read([{ file, from: 0, to: file.bytes, out: bytes, outAt: 0 }]);
          masks = parseMasks(bytes);
        } finally {
          bytes.fill(0);
        }
      } catch (err) {
        if (!isCorrupt(err)) throw err;
        masksLost = true;
      }
      let fenceIds: string[] | null = null;
      try {
        const file = await take(meta.files.docFence);
        const bytes = new Uint8Array(file.bytes);
        try {
          await cache.read([{ file, from: 0, to: file.bytes, out: bytes, outAt: 0 }]);
          fenceIds = parseFence(bytes, meta.docs);
        } finally {
          bytes.fill(0);
        }
      } catch (err) {
        if (!isCorrupt(err)) throw err;
      }
      const indexes = new Map<string, SegmentIndex>();
      let vectorsLost = false;
      try {
        for (const [key, files] of Object.entries(meta.indexes ?? {})) {
          if (!('kind' in files && files.kind === 'vector')) continue;
          try {
            indexes.set(key, await openIndex(dir, ring, cache, files, meta.docs));
          } catch (err) {
            if (!isCorrupt(err)) throw err;
            vectorsLost = true;
          }
        }
      } catch (err) {
        for (const i of indexes.values()) i.close();
        throw err;
      }
      // Bornes vides, filtre vide, aucun nom gardé : ils ne servent qu'aux recherches par nom
      const fence = PagedFence.from(cache, paged.docBytes, paged.docOffsets, []);
      const seg = new Segment(meta, cache, paged, handles, offsets, fence, fence, 0, masks, BloomFilter.empty(1), indexes);
      return { seg, masksLost, vectorsLost, fenceIds };
    } catch (err) {
      for (const h of handles) h.close();
      throw err;
    }
  }

  /** Index inverse (format 13) : rang cumulé des entrées origines tous les RANK_STEP, et lignes paginées. */
  private originRank: Uint32Array | null = null;
  private originRows: PagedFile | null = null;

  /** Rang de l'entrée origine k parmi les entrées origines (ordre du CSR) : repère, puis les bits qui suivent. */
  private rankOf(k: number): number {
    const bits = this.outBits!;
    const base = Math.floor(k / RANK_STEP) * RANK_STEP;
    let r = this.originRank![base / RANK_STEP]!;
    let i = base;
    for (; i + 8 <= k; i += 8) r += POP[bits[i >>> 3]!]!;
    for (; i < k; i++) if (bitAt(bits, i)) r++;
    return r;
  }

  /** Octets résidents en permanence (hors cache). */
  get residentBytes(): number {
    let idx = 0;
    for (const i of this.indexes.values()) idx += i.residentBytes;
    // Cache d'identifiants : anneau, et deux entrées de Map par nom gardé (chaîne comprise)
    let names = this.order.byteLength;
    for (const v of this.nameOf.values()) names += 2 * (40 + v.length + 24);
    const origins = (this.originRank?.byteLength ?? 0) + (this.originRank !== null ? (this.outBits?.byteLength ?? 0) : 0);
    return this.offsets.byteLength + this.fence.residentBytes + this.docFence.residentBytes + this.bloom.bytes + idx + names + origins;
  }

  close(): void {
    this.nameOf.clear();
    this.idOf.clear();
    this.head = 0;
    for (const h of this.handles) h.close();
    this.handles.length = 0;
    for (const i of this.indexes.values()) i.close();
    this.indexes.clear();
  }

  // ---------- dictionnaire ----------

  /** Ids denses des identifiants demandés (-1 si absent), par recherche dans l'index trié. */
  async lookup(names: readonly string[]): Promise<Int32Array> {
    const out = new Int32Array(names.length).fill(-1);
    const missing: number[] = [];
    names.forEach((name, i) => {
      const id = this.idOf.get(name);
      if (id !== undefined) out[i] = id;
      else if (this.bloom.mayContain(name)) missing.push(i); // sinon : sûrement absent, rien à lire
    });
    if (missing.length === 0) return out;
    const found = await this.lookupRaw(missing.map((i) => names[i]!));
    missing.forEach((i, k) => {
      out[i] = found[k]!;
      if (found[k]! >= 0) this.remember(found[k]!, names[i]!);
    });
    return out;
  }

  /** Identifiants des ids denses demandés, dans le même ordre. */
  async names(ids: ArrayLike<number>): Promise<string[]> {
    const out: string[] = new Array(ids.length);
    const missing: number[] = [];
    for (let k = 0; k < ids.length; k++) {
      const name = this.nameOf.get(ids[k]!);
      if (name === undefined) missing.push(k);
      else out[k] = name;
    }
    if (missing.length === 0) return out;
    const missingIds = Uint32Array.from(missing, (k) => ids[k]!);
    const got = await this.namesRaw(missingIds);
    missing.forEach((k, j) => {
      out[k] = got[j]!;
      this.remember(missingIds[j]!, got[j]!);
    });
    return out;
  }

  /** Mémorise une correspondance ; au-delà du plafond, la plus ancienne est oubliée. */
  private remember(id: number, name: string): void {
    if (this.nameCap === 0 || this.nameOf.has(id)) return;
    if (this.nameOf.size >= this.nameCap) {
      // Pas de `entries().next()` : sur une Map dont on supprime, ce parcours saute les trous et devient quadratique.
      const oldId = this.order[this.head]!;
      const oldName = this.nameOf.get(oldId)!;
      this.nameOf.delete(oldId);
      this.idOf.delete(oldName);
    }
    this.order[this.head] = id;
    this.head = this.head + 1 === this.nameCap ? 0 : this.head + 1;
    this.nameOf.set(id, name);
    this.idOf.set(name, id);
  }

  /** Nombre d'identifiants en clair gardés par le cache d'identifiants. */
  get cachedNames(): number {
    return this.nameOf.size;
  }

  private async lookupRaw(names: readonly string[]): Promise<Int32Array> {
    const { pos, payload } = await this.searchSorted(this.paged.sortedBytes, this.paged.sortedOffsets, this.fence, this.meta.n, names, this.paged.sortedIds);
    const out = new Int32Array(names.length).fill(-1);
    for (let i = 0; i < names.length; i++) {
      if (pos[i]! < 0) continue;
      if (payload![i]! >= this.meta.n) throw new NeuroneDBError('CORRUPT', 'Id dense hors du dictionnaire');
      out[i] = payload![i]!;
    }
    return out;
  }

  /**
   * Recherche de chaînes dans un index trié paginé (`bytes`, `offsets`), guidée par sa `fence`
   * résidente : position triée de chaque clé (-1 si absente) et, si `payloadFile` est donné, la valeur
   * u32 rangée à cette position. Les groupes voisins sont lus d'un seul tenant ; seules les chaînes
   * sondées sont décodées.
   */
  private async searchSorted(
    bytesFile: PagedFile,
    offsetsFile: PagedFile,
    fence: PagedFence,
    count: number,
    keys: readonly string[],
    payloadFile?: PagedFile,
  ): Promise<{ pos: Int32Array; payload: Uint32Array | null }> {
    const pos = new Int32Array(keys.length).fill(-1);
    const payload = payloadFile === undefined ? null : new Uint32Array(keys.length);
    if (count === 0 || keys.length === 0) return { pos, payload };
    // Groupe de chaque clé : dernière borne <= clé.
    const groupOf = await fence.groups(keys); // -1 : plus petit que tout
    const gs = [...new Set(groupOf)].filter((g) => g >= 0).sort((a, b) => a - b);
    if (gs.length === 0) return { pos, payload };
    const spans = runs(gs, 4).map(([g0, g1]) => {
      const p0 = g0 * FENCE;
      const p1 = Math.min(count, (g1 + 1) * FENCE);
      return { p0, p1, offs: new Float64Array(p1 - p0 + 1), vals: new Uint32Array(payloadFile === undefined ? 0 : p1 - p0), text: new Uint8Array(0) };
    });
    await this.cache.read(
      spans.flatMap((sp) => [
        { file: offsetsFile, from: sp.p0 * OFFSET_BYTES, to: (sp.p1 + 1) * OFFSET_BYTES, out: bytesOf(sp.offs), outAt: 0 },
        ...(payloadFile === undefined ? [] : [{ file: payloadFile, from: sp.p0 * 4, to: sp.p1 * 4, out: bytesOf(sp.vals), outAt: 0 }]),
      ]),
    );
    for (const sp of spans) {
      checkOffsets(sp.offs, bytesFile.bytes);
      sp.text = new Uint8Array(sp.offs[sp.offs.length - 1]! - sp.offs[0]!);
    }
    await this.cache.read(spans.map((sp) => ({ file: bytesFile, from: sp.offs[0]!, to: sp.offs[sp.offs.length - 1]!, out: sp.text, outAt: 0 })));
    const spanOf = new Map<number, (typeof spans)[number]>();
    for (const sp of spans) for (let g = sp.p0 / FENCE; g * FENCE < sp.p1; g++) spanOf.set(g, sp);
    keys.forEach((key, i) => {
      const g = groupOf[i]!;
      if (g < 0) return;
      const sp = spanOf.get(g)!;
      const base = sp.offs[0]!;
      const at = (p: number) => utf8(sp.text.subarray(sp.offs[p - sp.p0]! - base, sp.offs[p - sp.p0 + 1]! - base));
      let lo = g * FENCE;
      let hi = Math.min(count, (g + 1) * FENCE);
      const end = hi;
      while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        if (at(mid) < key) lo = mid + 1;
        else hi = mid;
      }
      if (lo < end && at(lo) === key) {
        pos[i] = lo;
        if (payload !== null) payload[i] = sp.vals[lo - sp.p0]!;
      }
    });
    for (const sp of spans) sp.text.fill(0);
    return { pos, payload };
  }

  // ---------- arêtes par id ----------

  /** Dernier id du segment (le plus grand), lu à la première demande puis gardé ; null sans document. */
  private lastDoc: Promise<string | null> | null = null;

  private lastDocId(): Promise<string | null> {
    if (this.lastDoc === null) {
      const last = this.meta.docs > 0 ? this.idsAtPositions([this.meta.docs - 1]).then(([id]) => id ?? null) : Promise.resolve(null);
      // Une lecture qui échoue n'est pas gardée : la suivante la refait
      this.lastDoc = last.catch((err: unknown) => {
        this.lastDoc = null;
        throw err;
      });
    }
    return this.lastDoc;
  }

  /**
   * Position de chaque id dans l'ordre des ids du segment (-1 si absent). Un id hors de la plage des ids
   * du segment (avant le premier : les repères ; après le dernier, gardé) n'y est pas cherché : des ids
   * donnés dans l'ordre d'un import (UUID v7) se trouvent sans lire les autres segments.
   */
  async positions(ids: readonly string[]): Promise<Int32Array> {
    const last = await this.lastDocId();
    if (last === null) return new Int32Array(ids.length).fill(-1);
    const within: number[] = [];
    for (let i = 0; i < ids.length; i++) if (ids[i]! <= last) within.push(i);
    if (within.length === ids.length) return (await this.searchSorted(this.paged.docBytes, this.paged.docOffsets, this.docFence, this.meta.docs, ids)).pos;
    const pos = new Int32Array(ids.length).fill(-1);
    if (within.length === 0) return pos;
    const found = (await this.searchSorted(this.paged.docBytes, this.paged.docOffsets, this.docFence, this.meta.docs, within.map((i) => ids[i]!))).pos;
    within.forEach((i, k) => (pos[i] = found[k]!));
    return pos;
  }

  /** Extrémités (ids denses) et horodatage des documents à ces positions (collection d'arêtes). */
  async edgesAt(positions: ArrayLike<number>): Promise<{ src: number; dst: number; at: number }[]> {
    const k = positions.length;
    const csr = new Uint32Array(k);
    await this.cache.read(Array.from({ length: k }, (_, i) => ({ file: this.paged.docPos, from: positions[i]! * 4, to: positions[i]! * 4 + 4, out: bytesOf(csr), outAt: i * 4 })));
    checkBelow(csr, 2 * this.meta.edges, 'Position du CSR hors du segment');
    const dst = new Uint32Array(k);
    const t = new Float64Array(k);
    await this.cache.read(
      Array.from({ length: k }, (_, i) => {
        const p = csr[i]!;
        return [
          { file: this.paged.nbr, from: p * 4, to: p * 4 + 4, out: bytesOf(dst), outAt: i * 4 },
          { file: this.paged.t, from: p * 8, to: p * 8 + 8, out: bytesOf(t), outAt: i * 8 },
        ];
      }).flat(),
    );
    checkBelow(dst, this.meta.n, 'Voisin hors du dictionnaire');
    checkTimes(t);
    return Array.from({ length: k }, (_, i) => ({ src: this.ownerOf(csr[i]!), dst: dst[i]!, at: t[i]! }));
  }

  /**
   * Arêtes des documents [from, to) (positions dans l'ordre des ids), lues dans l'ordre du CSR. L'ordre
   * des ids disperse les arêtes dans tout le CSR : lues document par document, un parcours relit tout
   * le CSR à chaque page dès qu'il dépasse le cache. Triées ici, chaque bloc n'est lu qu'une fois pour
   * toute la plage, quelle que soit la taille du cache.
   */
  async edgesRange(from: number, to: number): Promise<{ src: Uint32Array; dst: Uint32Array; at: Float64Array }> {
    const k = Math.max(0, to - from);
    const csr = new Uint32Array(k);
    if (k > 0) await this.cache.read([{ file: this.paged.docPos, from: from * 4, to: to * 4, out: bytesOf(csr), outAt: 0 }]);
    checkBelow(csr, 2 * this.meta.edges, 'Position du CSR hors du segment');
    const order = Uint32Array.from({ length: k }, (_, i) => i).sort((a, b) => csr[a]! - csr[b]!);
    const dst = new Uint32Array(k);
    const at = new Float64Array(k);
    for (let s = 0; s < k; s += EDGE_READS) {
      const part = order.subarray(s, Math.min(k, s + EDGE_READS));
      await this.cache.read(
        Array.from(part, (i) => {
          const p = csr[i]!;
          return [
            { file: this.paged.nbr, from: p * 4, to: p * 4 + 4, out: bytesOf(dst), outAt: i * 4 },
            { file: this.paged.t, from: p * 8, to: p * 8 + 8, out: bytesOf(at), outAt: i * 8 },
          ];
        }).flat(),
      );
    }
    checkBelow(dst, this.meta.n, 'Voisin hors du dictionnaire');
    checkTimes(at);
    const src = Uint32Array.from(csr, (p) => this.ownerOf(p));
    return { src, dst, at };
  }

  /** Ids des documents à ces positions (ordre des ids du segment). */
  async idsAtPositions(positions: ArrayLike<number>): Promise<string[]> {
    const k = positions.length;
    const offs = new Float64Array(2 * k);
    await this.cache.read(Array.from({ length: k }, (_, i) => ({ file: this.paged.docOffsets, from: positions[i]! * OFFSET_BYTES, to: (positions[i]! + 2) * OFFSET_BYTES, out: bytesOf(offs), outAt: i * 2 * OFFSET_BYTES })));
    checkOffsets(offs, this.paged.docBytes.bytes, true);
    const texts = Array.from({ length: k }, (_, i) => new Uint8Array(offs[2 * i + 1]! - offs[2 * i]!));
    await this.cache.read(texts.map((t, i) => ({ file: this.paged.docBytes, from: offs[2 * i]!, to: offs[2 * i + 1]!, out: t, outAt: 0 })));
    return texts.map((t) => utf8(t));
  }

  /**
   * Colonnes d'ids et de corps sous forme scellée pour un auxiliaire (`indexBuild.ts`) : leur nom (donnée
   * associée des blocs et sous-clé), leur taille et leur fin (table des blocs). Corps absents : null.
   */
  rawColumns(): { ids: RawColumn; bodies: RawColumn | null } {
    const col = (role: 'docBytes' | 'bodyBytes'): RawColumn => {
      const f = this.paged[role];
      const tail = this.cache.rawTail(f);
      return { name: this.meta.files[role], size: tail.at + tail.bytes.length, tailAt: tail.at, tail: tail.bytes };
    };
    return { ids: col('docBytes'), bodies: this.meta.hasBodies ? col('bodyBytes') : null };
  }

  /**
   * Les documents à partir de `from` pour un auxiliaire : jusqu'à `maxDocs` (au moins un), au plus `maxBytes`
   * de clair d'ids et de corps (sauf pour un seul document plus gros). Rend leurs offsets dans les colonnes
   * et les blocs scellés qui les portent, sans les déchiffrer.
   */
  async rawDocs(from: number, maxDocs: number, maxBytes: number): Promise<RawDocs> {
    let n = Math.min(maxDocs, this.meta.docs - from);
    const idOffs = new Float64Array(n + 1);
    const reads = [{ file: this.paged.docOffsets, from: from * OFFSET_BYTES, to: (from + n + 1) * OFFSET_BYTES, out: bytesOf(idOffs), outAt: 0 }];
    let bodyOffs: Float64Array | null = null;
    if (this.meta.hasBodies) {
      bodyOffs = new Float64Array(n + 1);
      reads.push({ file: this.paged.bodyOffsets, from: from * OFFSET_BYTES, to: (from + n + 1) * OFFSET_BYTES, out: bytesOf(bodyOffs), outAt: 0 });
    }
    await this.cache.read(reads);
    checkOffsets(idOffs, this.paged.docBytes.bytes);
    if (bodyOffs !== null) checkOffsets(bodyOffs, this.paged.bodyBytes.bytes);
    const size = (k: number) => idOffs[k]! - idOffs[0]! + (bodyOffs === null ? 0 : bodyOffs[k]! - bodyOffs[0]!);
    if (size(n) > maxBytes) {
      let lo = 1;
      let hi = n;
      while (lo < hi) {
        const mid = (lo + hi + 1) >>> 1;
        if (size(mid) <= maxBytes) lo = mid;
        else hi = mid - 1;
      }
      n = lo;
    }
    const ids = this.cache.rawRange(this.paged.docBytes, idOffs[0]!, idOffs[n]!);
    const bodies = bodyOffs === null ? null : this.cache.rawRange(this.paged.bodyBytes, bodyOffs[0]!, bodyOffs[n]!);
    return { from, n, idOffs: idOffs.slice(0, n + 1), bodyOffs: bodyOffs === null ? null : bodyOffs.slice(0, n + 1), ids, bodies };
  }

  /** Corps JSON (texte, '' si vide) des documents à ces positions. */
  async bodies(positions: ArrayLike<number>): Promise<string[]> {
    const k = positions.length;
    if (!this.meta.hasBodies) return new Array<string>(k).fill('');
    const offs = new Float64Array(2 * k);
    await this.cache.read(Array.from({ length: k }, (_, i) => ({ file: this.paged.bodyOffsets, from: positions[i]! * OFFSET_BYTES, to: (positions[i]! + 2) * OFFSET_BYTES, out: bytesOf(offs), outAt: i * 2 * OFFSET_BYTES })));
    checkOffsets(offs, this.paged.bodyBytes.bytes, true);
    const texts = Array.from({ length: k }, (_, i) => new Uint8Array(offs[2 * i + 1]! - offs[2 * i]!));
    await this.cache.read(texts.map((t, i) => ({ file: this.paged.bodyBytes, from: offs[2 * i]!, to: offs[2 * i + 1]!, out: t, outAt: 0 })));
    return texts.map((t) => {
      const v = decoder.decode(t);
      t.fill(0);
      return v;
    });
  }

  // ---------- lectures séquentielles (compaction) ----------

  /** Chaînes [from, to) d'un fichier de chaînes et de son fichier d'offsets. */
  private async stringsAt(bytes: PagedFile, offsets: PagedFile, from: number, to: number): Promise<string[]> {
    if (to <= from) return [];
    const offs = new Float64Array(to - from + 1);
    await this.cache.read([{ file: offsets, from: from * OFFSET_BYTES, to: (to + 1) * OFFSET_BYTES, out: bytesOf(offs), outAt: 0 }]);
    checkOffsets(offs, bytes.bytes);
    const text = new Uint8Array(offs[to - from]! - offs[0]!);
    await this.cache.read([{ file: bytes, from: offs[0]!, to: offs[to - from]!, out: text, outAt: 0 }]);
    const out = Array.from({ length: to - from }, (_, i) => decoder.decode(text.subarray(offs[i]! - offs[0]!, offs[i + 1]! - offs[0]!)));
    text.fill(0);
    return out;
  }

  private async u32At(file: PagedFile, from: number, to: number): Promise<Uint32Array> {
    const out = new Uint32Array(Math.max(0, to - from));
    if (to > from) await this.cache.read([{ file, from: from * 4, to: to * 4, out: bytesOf(out), outAt: 0 }]);
    return out;
  }

  /** Noms de nœuds [from, to) dans l'ordre trié. */
  sortedNamesAt(from: number, to: number): Promise<string[]> {
    return this.stringsAt(this.paged.sortedBytes, this.paged.sortedOffsets, from, to);
  }

  /** Ids denses des noms [from, to) de l'ordre trié. */
  async sortedIdsAt(from: number, to: number): Promise<Uint32Array> {
    return checkBelow(await this.u32At(this.paged.sortedIds, from, to), this.meta.n, 'Id dense hors du dictionnaire');
  }

  /** Corps des documents [from, to) de l'ordre des ids ('' si vides). */
  bodiesAt(from: number, to: number): Promise<string[]> {
    if (!this.meta.hasBodies) return Promise.resolve(new Array<string>(Math.max(0, to - from)).fill(''));
    return this.stringsAt(this.paged.bodyBytes, this.paged.bodyOffsets, from, to);
  }

  /** Positions dans le CSR des documents [from, to) de l'ordre des ids (collection d'arêtes). */
  async docPosAt(from: number, to: number): Promise<Uint32Array> {
    return checkBelow(await this.u32At(this.paged.docPos, from, to), 2 * this.meta.edges, 'Position du CSR hors du segment');
  }

  private outBits: Uint8Array | null = null;

  /**
   * Sens des entrées du CSR : bit k à 1 si l'entrée k part de son nœud (le nœud est l'origine `from` de
   * l'arête), à 0 si elle y arrive. Le CSR range chaque arête des deux côtés sans son sens ; `docPos`
   * donne pour chaque document l'entrée de son origine : le sens s'en déduit, sans rien changer au
   * format. Lu une fois à la première demande (`docPos` par tranches), puis résident : 1 bit par entrée
   * (1,25 Mo pour 5 M d'arêtes). Une boucle (u, u) : sa première entrée part, la seconde arrive.
   */
  async outEntries(): Promise<Uint8Array> {
    if (this.outBits !== null) return this.outBits;
    const bits = new Uint8Array(Math.ceil((2 * this.meta.edges) / 8));
    const STEP = 1 << 20;
    for (let from = 0; from < this.meta.docs; from += STEP) {
      const pos = await this.docPosAt(from, Math.min(this.meta.docs, from + STEP));
      for (const p of pos) {
        // Déjà posé : l'entrée est l'origine de plusieurs documents (segment fusionné avant le correctif de
        // compact.ts, deux arêtes de même triplet) ; comptée pour rowsOfEntries
        if ((bits[p >>> 3]! & (1 << (p & 7))) !== 0) this.sharedExtra.set(p, (this.sharedExtra.get(p) ?? 0) + 1);
        bits[p >>> 3]! |= 1 << (p & 7);
      }
    }
    this.outBits = bits;
    return bits;
  }

  /** Entrées origines de plus d'un document : documents de plus (vide dans un segment écrit depuis le correctif). */
  private readonly sharedExtra = new Map<number, number>();

  /**
   * Lignes (ordre des ids) des documents dont l'entrée origine est l'une de ces positions, croissantes,
   * avec leur entrée : une lecture de `docPos` par tranches, arrêtée dès que toutes sont trouvées. Une
   * entrée partagée par plusieurs documents (outEntries) les rend tous.
   */
  async rowsOfEntries(positions: ReadonlySet<number>): Promise<{ rows: number[]; entries: number[] }> {
    if (this.originRank !== null && this.originRows !== null && this.outBits !== null) {
      // Index inverse (format 13) : la ligne de chaque entrée origine par son rang, une lecture chacune
      const bits = this.outBits;
      const wanted = [...positions].filter((k) => k >= 0 && k < 8 * bits.length && bitAt(bits, k));
      const found = new Uint32Array(wanted.length);
      await this.cache.read(wanted.map((k, i) => {
        const r = this.rankOf(k);
        return { file: this.originRows!, from: r * 4, to: r * 4 + 4, out: bytesOf(found), outAt: i * 4 };
      }));
      checkBelow(found, this.meta.docs, 'Ligne hors du segment');
      const order = wanted.map((_, i) => i).sort((x, y) => found[x]! - found[y]!);
      return { rows: order.map((i) => found[i]!), entries: order.map((i) => wanted[i]!) };
    }
    await this.outEntries();
    let want = positions.size;
    for (const p of positions) want += this.sharedExtra.get(p) ?? 0;
    const rows: number[] = [];
    const entries: number[] = [];
    const STEP = 1 << 18;
    for (let from = 0; from < this.meta.docs && rows.length < want; from += STEP) {
      const pos = await this.docPosAt(from, Math.min(this.meta.docs, from + STEP));
      for (let j = 0; j < pos.length; j++) {
        if (positions.has(pos[j]!)) {
          rows.push(from + j);
          entries.push(pos[j]!);
        }
      }
    }
    return { rows, entries };
  }

  /** Ids des documents dans [from, to) de l'ordre des ids (lecture séquentielle, pour un index ou un vidage). */
  async idsAt(from: number, to: number): Promise<string[]> {
    if (to <= from) return [];
    const offs = new Float64Array(to - from + 1);
    await this.cache.read([{ file: this.paged.docOffsets, from: from * OFFSET_BYTES, to: (to + 1) * OFFSET_BYTES, out: bytesOf(offs), outAt: 0 }]);
    checkOffsets(offs, this.paged.docBytes.bytes);
    const text = new Uint8Array(offs[to - from]! - offs[0]!);
    await this.cache.read([{ file: this.paged.docBytes, from: offs[0]!, to: offs[to - from]!, out: text, outAt: 0 }]);
    const out = Array.from({ length: to - from }, (_, i) => utf8(text.subarray(offs[i]! - offs[0]!, offs[i + 1]! - offs[0]!)));
    text.fill(0);
    return out;
  }

  /** Position du premier id strictement après `after` dans l'ordre des ids (0 si `after` est null). */
  async firstIdAfter(after: string | null): Promise<number> {
    if (after === null || this.meta.docs === 0) return 0;
    const g = await this.docFence.group(after);
    if (g < 0) return 0;
    const start = g * FENCE;
    const group = await this.idsAt(start, Math.min(this.meta.docs, start + FENCE));
    let a = 0;
    let b = group.length;
    while (a < b) {
      const mid = (a + b) >>> 1;
      if (group[mid]! <= after) a = mid + 1;
      else b = mid;
    }
    return start + a;
  }

  /** Nœud dont la plage du CSR contient l'entrée p : dernier u tel que offsets[u] <= p. */
  private ownerOf(p: number): number {
    let lo = 0;
    let hi = this.meta.n;
    while (lo < hi) {
      const mid = (lo + hi + 1) >>> 1;
      if (this.offsets[mid]! <= p) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  }

  /** Lecture des identifiants dans le dictionnaire (lectures regroupées par plages d'ids voisins). */
  private async namesRaw(ids: ArrayLike<number>): Promise<string[]> {
    if (ids.length === 0) return [];
    const sorted = Uint32Array.from(ids).sort();
    let m = 0;
    for (let k = 0; k < sorted.length; k++) if (k === 0 || sorted[k] !== sorted[m - 1]) sorted[m++] = sorted[k]!;
    const uniq = sorted.subarray(0, m);
    if (uniq[m - 1]! >= this.meta.n) throw new NeuroneDBError('CORRUPT', 'Id dense hors du dictionnaire');
    // Offsets : une lecture par plage d'ids voisins (écart d'au plus 256 ids, soit 1 Kio).
    const spans: { a: number; b: number; first: number; offs: Float64Array }[] = [];
    for (let k = 0; k < m; k++) {
      const id = uniq[k]!;
      const last = spans[spans.length - 1];
      if (last !== undefined && id - last.b <= 256) last.b = id;
      else spans.push({ a: id, b: id, first: k, offs: new Float64Array(0) });
    }
    for (const sp of spans) sp.offs = new Float64Array(sp.b - sp.a + 2);
    await this.cache.read(spans.map((sp) => ({ file: this.paged.dictOffsets, from: sp.a * OFFSET_BYTES, to: (sp.b + 2) * OFFSET_BYTES, out: bytesOf(sp.offs), outAt: 0 })));
    for (const sp of spans) checkOffsets(sp.offs, this.paged.dictBytes.bytes);
    const from = new Float64Array(m);
    const to = new Float64Array(m);
    spans.forEach((sp, s2) => {
      const end = s2 + 1 < spans.length ? spans[s2 + 1]!.first : m;
      for (let k = sp.first; k < end; k++) {
        from[k] = sp.offs[uniq[k]! - sp.a]!;
        to[k] = sp.offs[uniq[k]! - sp.a + 1]!;
      }
    });
    // Chaînes : une lecture par plage d'octets voisins (écart d'au plus 1 Kio).
    const runsB: { from: number; to: number; k0: number; k1: number; text: Uint8Array }[] = [];
    for (let k = 0; k < m; k++) {
      const last = runsB[runsB.length - 1];
      if (last !== undefined && from[k]! >= last.from && from[k]! - last.to <= 1024) {
        last.to = Math.max(last.to, to[k]!);
        last.k1 = k + 1;
      } else runsB.push({ from: from[k]!, to: to[k]!, k0: k, k1: k + 1, text: new Uint8Array(0) });
    }
    for (const r of runsB) r.text = new Uint8Array(r.to - r.from);
    await this.cache.read(runsB.map((r) => ({ file: this.paged.dictBytes, from: r.from, to: r.to, out: r.text, outAt: 0 })));
    const decoded: string[] = new Array(m);
    for (const r of runsB) {
      for (let k = r.k0; k < r.k1; k++) decoded[k] = utf8(r.text.subarray(from[k]! - r.from, to[k]! - r.from));
      r.text.fill(0);
    }
    const out: string[] = new Array(ids.length);
    for (let k = 0; k < ids.length; k++) {
      const id = ids[k]!;
      let lo = 0;
      let hi = m;
      while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        if (uniq[mid]! < id) lo = mid + 1;
        else hi = mid;
      }
      out[k] = decoded[lo]!;
    }
    return out;
  }

  // ---------- CSR ----------

  /**
   * Copie les plages de voisins `[offsets[u], offsets[u+1])` des nœuds demandés : voisins, secondes
   * et millisecondes, mises bout à bout dans l'ordre des nœuds ; `starts[k]` est le début du k-ième.
   */
  async ranges(nodes: ArrayLike<number>): Promise<{ starts: Uint32Array; nbr: Uint32Array; t: Float64Array }> {
    const starts = new Uint32Array(nodes.length + 1);
    for (let k = 0; k < nodes.length; k++) {
      const u = nodes[k]!;
      starts[k + 1] = starts[k]! + this.offsets[u + 1]! - this.offsets[u]!;
    }
    const total = starts[nodes.length]!;
    const nbr = new Uint32Array(total);
    const t = new Float64Array(total);
    const reads = [];
    for (let k = 0; k < nodes.length; k++) {
      const a = this.offsets[nodes[k]!]!;
      const b = this.offsets[nodes[k]! + 1]!;
      if (a === b) continue;
      reads.push(
        { file: this.paged.nbr, from: a * 4, to: b * 4, out: bytesOf(nbr), outAt: starts[k]! * 4 },
        { file: this.paged.t, from: a * 8, to: b * 8, out: bytesOf(t), outAt: starts[k]! * 8 },
      );
    }
    await this.cache.read(reads);
    checkBelow(nbr, this.meta.n, 'Voisin hors du dictionnaire');
    checkTimes(t, starts);
    return { starts, nbr, t };
  }

  /**
   * Plage du nœud `u` bornée à la fenêtre [w0, w1] : la position (dans le CSR) de sa première entrée
   * copiée, puis voisins et dates des seules entrées de la fenêtre. La plage est triée par date : ses
   * deux bornes se trouvent par dichotomie (quelques blocs lus), sans copier le reste. Une fenêtre infinie
   * des deux côtés copie toute la plage, comme `ranges`.
   */
  async rangeIn(u: number, w0: number, w1: number): Promise<{ first: number; nbr: Uint32Array; t: Float64Array }> {
    const start = this.offsets[u]!;
    const end = this.offsets[u + 1]!;
    const one = new Float64Array(1);
    // Première position de [start, end) dont la date vérifie `past` (faux puis vrai le long de la plage)
    const bound = async (past: (x: number) => boolean): Promise<number> => {
      let lo = start;
      let hi = end;
      while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        await this.cache.read([{ file: this.paged.t, from: mid * 8, to: mid * 8 + 8, out: bytesOf(one), outAt: 0 }]);
        checkTimes(one);
        if (past(one[0]!)) hi = mid;
        else lo = mid + 1;
      }
      return lo;
    };
    const lo = w0 === -Infinity ? start : await bound((x) => x >= w0);
    const hi = w1 === Infinity ? end : await bound((x) => x > w1);
    const n = Math.max(0, hi - lo);
    const nbr = new Uint32Array(n);
    const t = new Float64Array(n);
    if (n > 0) {
      await this.cache.read([
        { file: this.paged.nbr, from: lo * 4, to: hi * 4, out: bytesOf(nbr), outAt: 0 },
        { file: this.paged.t, from: lo * 8, to: hi * 8, out: bytesOf(t), outAt: 0 },
      ]);
      checkBelow(nbr, this.meta.n, 'Voisin hors du dictionnaire');
      checkTimes(t, Uint32Array.of(0, n));
    }
    return { first: lo, nbr, t };
  }

  /**
   * Entrées du CSR du nœud `u` à la date `t` : leur position et leur voisin, sans copier sa plage. Une
   * dichotomie sur les horodatages (la plage est triée par date, quelques blocs lus), puis les entrées
   * de cette date lues par paquets. Sert à retrouver l'entrée origine d'une arête vue depuis son autre
   * extrémité (edgesBetween, nœud très connecté).
   */
  async entriesAtTime(u: number, t: number): Promise<{ pos: number[]; nbr: number[] }> {
    let lo = this.offsets[u]!;
    const end = this.offsets[u + 1]!;
    let hi = end;
    const one = new Float64Array(1);
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      await this.cache.read([{ file: this.paged.t, from: mid * 8, to: mid * 8 + 8, out: bytesOf(one), outAt: 0 }]);
      checkTimes(one);
      if (one[0]! < t) lo = mid + 1;
      else hi = mid;
    }
    const pos: number[] = [];
    const nbr: number[] = [];
    const STEP = 256;
    for (let from = lo; from < end; from += STEP) {
      const to = Math.min(end, from + STEP);
      const ts = new Float64Array(to - from);
      const vs = new Uint32Array(to - from);
      await this.cache.read([
        { file: this.paged.t, from: from * 8, to: to * 8, out: bytesOf(ts), outAt: 0 },
        { file: this.paged.nbr, from: from * 4, to: to * 4, out: bytesOf(vs), outAt: 0 },
      ]);
      checkTimes(ts);
      checkBelow(vs, this.meta.n, 'Voisin hors du dictionnaire');
      for (let i = 0; i < ts.length; i++) {
        if (ts[i]! !== t) return { pos, nbr };
        pos.push(from + i);
        nbr.push(vs[i]!);
      }
    }
    return { pos, nbr };
  }
}

/** Plages [début, fin] de valeurs triées, en fusionnant les écarts d'au plus `gap`. */
function runs(sorted: readonly number[], gap: number): [number, number][] {
  const out: [number, number][] = [];
  for (const v of sorted) {
    const last = out[out.length - 1];
    if (last !== undefined && v - last[1] <= gap) last[1] = v;
    else out.push([v, v]);
  }
  return out;
}
