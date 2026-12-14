// Moteur NeuroneDB (DESIGN §5), indépendant du Worker : il ne voit qu'un répertoire de fichiers
// synchrones (`Dir`). Le Worker (src/worker/) l'instancie sur OPFS ; les tests, sur un répertoire en
// mémoire. Le delta est un journal chiffré en ajout seul (src/delta/journal.ts), dans le même répertoire.
//
// Une collection = des documents JSON `{ id, ... }`. Une collection déclarée « arêtes » indexe en plus
// ses documents dans le voisinage (champs `from`, `to` et, facultatif, `at`). Ses documents vivent dans
// des segments immuables (chargement en masse, puis un par vidage du delta) et dans le delta, gardé en
// miroir en mémoire. Les versions retouchées ou supprimées dans un segment sont cachées par des
// masques. Lecture = union des segments, moins les masques, plus le miroir du delta.

import { EdgeBuffer } from './indexes/adjacency/csr';
import { DEFAULT_BLOCK_BYTES } from './crypto/blocks';
import { Journal, type DeltaDoc, type DeltaMask } from './delta/journal';
import { isQuota, NeuroneDBError, quotaAfterCommit } from './errors';
import { wellFormed, wellFormedJson, wellFormedValue } from './wellFormed';
import { BlockCache, type CacheStats } from './storage/cache';
import { FileBusyError, FileNotFoundError, type Dir } from './storage/fs';
import { FORMAT_VERSION, Manifest } from './storage/manifest';
import { setBlockCompression } from './storage/writer';
import { MIGRATIONS, migrationPath, type Migration } from './storage/migrations';
import { FENCE, isCorrupt, NAME_CACHE_ENTRIES, segmentFileNames, withOrigins, opaqueName, openIndex, parseBody, Segment, SortedIndex, writeSegment, type IndexFiles, type SegmentIndexFiles, type SegmentMask, type SegmentMeta } from './storage/segment';
import { decodeValue, encodedOfKey, encodeValue, foldCondition, foldScalar, foldText, type Fold, idOfKey, keyHasValue, keysOf, matches, matchValues, numberAt, parsePath, rangesOf, valueAt, type Condition, type Scalar } from './indexes/fields';
import { canonical, checkName, fieldKeys, fieldValues, foldsAtCompare, IndexBuilder, intervalsOf, keyedValue, KEYED_SEP, pointOf, sameSpec, specKey, wordsOf, type IndexExpr, type IndexSpec, type IntervalExpr, type PointWhere } from './indexes/specs';
import { tokenize } from './indexes/fulltext/tokenize';
import { PointIndex, type Rect } from './storage/points';
import { canonical as canonicalVector, cosineRow, dotRow, MAX_DIMS, quantize, readVector, rowValue, setVector, VectorIndex, type VectorPath } from './storage/vectors';
import { NgramIndex, type NgramFiles } from './storage/ngrams';
import { fuzzyGroups, gramsNeeded, regexGrams, type GramGroup } from './indexes/ngrams';
import { findDuplicateId, mergeSegments } from './storage/compact';
import { allowedTypos, boundedDistance, compileQuery, haversineKm, MAX_ID_IN, matches as matchesQuery, matchValues as matchLeafValues, words, type Compiled, type CompiledLeaf, type QueryExpr } from './planner/query';
import { compileValue, type ValuePick } from './planner/values';
import { nearCover } from './indexes/spatial/geo';
import { Dictionary } from './storage/dictionary';
import { BulkPipeline } from './storage/bulkPipeline';
import type { BulkExecutor, BulkExecutorFactory } from './storage/bulkExecutor';
import { IndexWorkerPool, type IndexExecutor, type IndexExecutorFactory, type IndexSource } from './storage/indexPool';
import { WorkerExecutor } from './storage/bulkPool';
import { edgeOf, LotBuilder, rebuild, segmentBody, vectorPathsOf, writeIndexes, writeLot } from './storage/bulkJobs';
import { DEFAULT_EDGE_FIELDS, ENTRIES_LIMIT, ENTRIES_MAX, ENTRIES_REQUESTS_MAX, UNDATED, unpackAdjacent, type PackedAdjacent } from './shared';

export { DEFAULT_EDGE_FIELDS, UNDATED, unpackAdjacent, type PackedAdjacent };

/** Valeur JSON. */
export type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

/** Document : un objet JSON dont `id` (chaîne non vide) est unique dans sa collection. */
export interface Doc {
  id: string;
  [field: string]: Json | undefined;
}

/** Champs qui font d'un document une arête : extrémités (chaînes) et, facultatif, horodatage (ms). */
export interface EdgeFields {
  from: string;
  to: string;
  at?: string;
}

/** Arête au format des champs par défaut `{ from, to, at }`. */
export interface EdgeInput extends Doc {
  id: string;
  from: string;
  to: string;
  /** Millisecondes depuis l'époque Unix (entier ≥ 0, avant 2106). */
  at: number;
}


/** Fenêtre de temps inclusive, en millisecondes. */
export type TimeWindow = readonly [number, number];
/** Où s'arrête une page d'arêtes rangées par date puis id (`at` null : sans date). */
export interface EdgeCursor {
  at: number | null;
  id: string;
}

export interface EngineOptions {
  /** Clé brute de 32 octets ; absente : base en clair. */
  key?: Uint8Array | null;
  /** Budget du cache de blocs en clair, en octets (64 Mio par défaut). */
  cacheBytes?: number;
  /** Taille des blocs à la création d'une base (64 Kio par défaut) ; ensuite, celle de la base. */
  blockBytes?: number;
  /** Attente maximale de fichiers encore pris (Worker précédent pas encore libéré), en ms. */
  busyTimeoutMs?: number;
  /** Entrées au plus du cache d'identifiants, par segment (65 536 par défaut ; 0 : désactivé). */
  nameCacheEntries?: number;
  /** Lignes du delta (documents et masques) au-delà desquelles il est vidé en segment (50 000 par défaut). */
  deltaMaxRows?: number;
  /**
   * Texte JSON écrit dans le journal depuis le dernier vidage (corps des documents, en caractères) au-delà
   * duquel le delta est vidé (16 Mio par défaut) : borne le miroir du delta en mémoire quand les
   * documents sont gros, ce que `deltaMaxRows` seul ne fait pas.
   */
  deltaMaxBytes?: number;
  /**
   * Documents au plus par segment d'un chargement en masse (500 000 par défaut) : la mémoire du
   * chargement est bornée par un lot, plus environ 10 bits par document chargé.
   */
  bulkChunkDocs?: number;
  /**
   * Volume au plus d'un lot du chargement en masse (32 Mio de texte JSON par défaut, en unités
   * UTF-16) : un lot de gros documents est coupé avant `bulkChunkDocs`, pour que sa mémoire reste bornée
   * (`bench/bulk-memory.ts`, 1 M d'éléments à onze champs : 442 Mio retenus par lots de 500 000, 125 ainsi).
   */
  bulkChunkBytes?: number;
  /**
   * Compaction par niveaux après un vidage (8 par défaut) : dès que `maxSegments` segments ont le même
   * niveau de taille, eux seuls sont fusionnés. La compaction complète reste à `compact()`.
   */
  maxSegments?: number;
  /**
   * Taille au plus, en documents, d'une fusion automatique (1 000 000 par défaut) : la fusion finale d'un
   * chargement en masse réunit ses lots en segments d'au plus cette taille, et la compaction par niveaux
   * ne fusionne plus un segment de plus de la moitié (segment « clos »). L'espace en plus au pic, la
   * mémoire et la durée d'une fusion ne dépendent donc plus de la taille de la collection.
   * `compact()` sans `maxDocs` réunit toujours tout.
   */
  mergeMaxDocs?: number;
  /** @internal Fabrique d'exécuteur des chargements en masse (tests) ; sans elle, les lots sont écrits sur place. */
  bulkExecutor?: BulkExecutorFactory;
  /** @internal Fabrique d'exécuteur des index déclarés après coup (tests) ; sans elle, `bulkWorkers` décide ; avec elle, aucun seuil de taille. */
  indexExecutor?: IndexExecutorFactory;
  /**
   * Workers auxiliaires qui écrivent les lots d'un chargement en masse et construisent les index déclarés
   * après coup sur de grosses collections, segment par segment (nombre entier, 0 : tout se fait dans le
   * moteur). Défaut : min(4, max(1, cœurs - 3)). Sans effet hors du navigateur (pas de Worker).
   */
  bulkWorkers?: number;
  /**
   * Blocs compressés à l'écriture (vrai par défaut). Faux : gardés bruts, au même format (bancs de
   * comparaison). Réglage du processus (storage/writer.ts) : la dernière base ouverte le fixe.
   */
  compress?: boolean;
  /**
   * Accord pour migrer une base d'un format plus ancien (irréversible : une version plus ancienne de
   * NeuroneDB ne l'ouvrira plus). Sans lui, une telle base est refusée (FORMAT, `info.upgradable`).
   */
  upgrade?: boolean;
  /** Ensembles d'ids (`idSet`) gardés au plus à la fois (ID_SET_MAX par défaut ; le mode partagé en garde davantage, bornés par client). */
  idSetMax?: number;
  /** @internal Tests : appelé entre la publication d'un vidage et la suppression de l'ancien journal. */
  afterFlushPublish?: () => void;
  /** @internal Tests : version courante du format et étapes de migration, à la place de celles du moteur. */
  formats?: { current: number; migrations: readonly Migration[]; oldest?: number };
}

export const DEFAULT_CACHE_BYTES = 64 * 2 ** 20;
/** Documents lus ensemble par la récupération ; un lot refusé est coupé en deux jusqu'au document. */
const RECOVER_BATCH = 512;

/**
 * Récupération : bornes des ids de chaque segment (null : illisibles), début des ids neufs (null : aucun),
 * et l'avancement (`tick` : documents traités en plus).
 */
interface Unnamed {
  fences: Map<Segment, string[] | null>;
  prefix: string | null;
  tick: (n: number) => void;
}
export const DEFAULT_SEGMENT_BLOCK_BYTES = DEFAULT_BLOCK_BYTES;
export const DEFAULT_DELTA_MAX_ROWS = 50_000;
export const DEFAULT_DELTA_MAX_BYTES = 16 * 2 ** 20;
export const DEFAULT_BULK_CHUNK_DOCS = 500_000;
export const DEFAULT_BULK_CHUNK_BYTES = 32 * 2 ** 20;
export const DEFAULT_MAX_SEGMENTS = 8;
export const DEFAULT_MERGE_MAX_DOCS = 1_000_000;
/** Lignes mortes à partir desquelles le journal ou un segment est récupéré (avec plus de morts que de vivants). */
const RECLAIM_ROWS = 512;

/** Une collection et ses déclarations (`collections()`) : de quoi la recréer à l'identique. */
export interface CollectionInfo {
  name: string;
  edges: EdgeFields | null;
  /** Index déclarés : { kind: 'field', path, fold }, { kind: 'interval', name, start, end? }, { kind: 'point', name, x, y }, { kind: 'text', name, paths }. */
  indexes: IndexSpec[];
  /**
   * Rangs (dans `indexes`) des index à refaire pour servir au mieux : un index de morceaux de mots écrit
   * sans sa colonne des valeurs (avant la 3.0) sert encore, en revérifiant ses candidats ; le redéclarer
   * (ensureNgramIndex) le refait. Absent quand il n'y en a pas.
   */
  outdated?: number[];
}

/** Requête suivie par `subscribe` : une lecture du moteur, avec ses paramètres. */
export type LiveQuery =
  | { op: 'get'; collection: string; id: string }
  | { op: 'getMany'; collection: string; ids: string[] }
  | { op: 'find'; collection: string; where: Record<string, Condition>; limit?: number; after?: string | null }
  | { op: 'scan'; collection: string; limit?: number; after?: string | null }
  | { op: 'inBox'; collection: string; name: string; rect: Rect; limit?: number }
  | { op: 'inWindow'; collection: string; name: string; window: TimeWindow; limit?: number; after?: string | null }
  | { op: 'search'; collection: string; name: string; text: string; limit?: number; after?: string | null; prefix?: boolean; rank?: boolean }
  | { op: 'neighbors'; collection: string; id: string; depth?: number; window?: TimeWindow; limit?: number }
  | { op: 'path'; collection: string; from: string; to: string; maxDepth?: number; window?: TimeWindow };

/** Ce que parcourt `scan` : segments, versions masquées, documents du delta (la collection, ou une image figée). */
interface ScanView {
  segments: readonly Segment[];
  masked: (seg: string, id: string) => boolean;
  docs: ReadonlyMap<string, Doc>;
  /** Arêtes aux positions croissantes d'un segment, si la vue les lit autrement que document par document. */
  edges?: (seg: Segment, positions: readonly number[]) => Promise<{ src: number; dst: number; at: number }[]>;
}

/**
 * Documents par fenêtre d'arêtes d'une image figée (export) : 2^19 documents, 8 Mio, lus dans l'ordre du
 * CSR (Segment.edgesRange) ; le CSR est ainsi relu une fois par fenêtre, pas une fois par page.
 */
const EDGE_WINDOW = 1 << 19;

/** Lecteur d'arêtes par fenêtres glissantes, pour un parcours dans l'ordre des ids. */
function windowedEdges(): NonNullable<ScanView['edges']> {
  let win: { seg: Segment; from: number; to: number; e: { src: Uint32Array; dst: Uint32Array; at: Float64Array } } | null = null;
  return async (seg, positions) => {
    const out: { src: number; dst: number; at: number }[] = new Array(positions.length);
    for (let j = 0; j < positions.length; j++) {
      const p = positions[j]!;
      if (win === null || win.seg !== seg || p < win.from || p >= win.to) {
        const to = Math.min(seg.meta.docs, p + EDGE_WINDOW);
        win = { seg, from: p, to, e: await seg.edgesRange(p, to) };
      }
      const i = p - win.from;
      out[j] = { src: win.e.src[i]!, dst: win.e.dst[i]!, at: win.e.at[i]! };
    }
    return out;
  };
}

/** Changements d'une collection depuis la dernière réévaluation des abonnements. */
interface Change {
  /** État final de chaque id touché : sa dernière version, ou null (supprimé). */
  final: Map<string, Doc | null>;
  /**
   * Version de chaque id touché avant le premier lot depuis la dernière réévaluation (null : absent),
   * relevée seulement si un abonnement `neighbors` suit la collection ; sinon vide.
   */
  before: Map<string, Doc | null>;
  /** Tout peut avoir changé (chargement en masse). */
  all: boolean;
}

/** Un abonnement : requête, dernier résultat envoyé, son empreinte et ses ids, rappel. */
interface Sub {
  q: LiveQuery;
  result: unknown;
  last: string;
  ids: Set<string> | null;
  next: string | null;
  cb: (u: LiveUpdate) => void;
}

/** Ce que reçoit un abonné : le nouveau résultat, ou l'erreur de sa réévaluation. */
export type LiveUpdate = { result: unknown } | { error: unknown };

/** Une entrée de `writeMany` : écritures et suppressions d'une collection. */
export interface WriteOp {
  collection: string;
  put?: readonly Doc[];
  delete?: readonly string[];
  /**
   * Écriture conditionnelle : tout le lot n'est écrit que si chacun de ces documents est encore tel
   * quel (`doc` : tel que lu, l'ordre des clés ne compte pas ; null : absent) ; sinon CONFLICT, rien
   * d'écrit. Une lecture puis une écriture de l'hôte ne perdent ainsi rien d'une autre écriture faite
   * entre les deux.
   */
  expect?: readonly { id: string; doc: Doc | null }[];
}

/** Même valeur JSON, sans tenir compte de l'ordre des clés. */
function sameJson(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a)) return a.length === (b as unknown[]).length && a.every((x, i) => sameJson(x, (b as unknown[])[i]));
  const ka = Object.keys(a);
  const kb = Object.keys(b);
  return ka.length === kb.length && ka.every((k) => Object.hasOwn(b, k) && sameJson((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]));
}

/** Déclaration d'une collection, rangée dans le manifeste. */
interface CollectionMeta {
  /** Champs d'arête, ou null pour une collection de documents simples. */
  edges: EdgeFields | null;
  /** Index déclarés (champ, intervalles, points). */
  indexes: IndexSpec[];
  /** Segments, du plus ancien au plus récent. */
  segments: SegmentMeta[];
}

interface Body {
  blockBytes: number;
  collections: Record<string, CollectionMeta>;
  /** Fichier du journal courant (null : base pas encore initialisée). */
  journal: string | null;
  /** Dernier seq du delta déjà vidé en segment. */
  flushedSeq: number;
}

/** Compte rendu de `recover`, par collection de la base cassée. */
export interface RecoveryCollection {
  /** Documents recopiés dans la base neuve. */
  recovered: number;
  /**
   * Documents illisibles, au plus : ceux d'un segment sauté, ceux dont l'id, le corps (ou, pour une
   * arête, les bouts) ne se lisent pas. Une version remplacée depuis y compte aussi, faute de pouvoir
   * le savoir : le compte est un majorant.
   */
  lost: number;
  /** Segments sautés en entier (un fichier indispensable refusé). */
  skippedSegments: number;
  /**
   * Masques illisibles (ceux d'un segment sauté, ou son fichier de masques refusé) : des versions
   * remplacées ou supprimées peuvent être revenues. Entre deux versions d'un même id, la plus récente
   * est gardée.
   */
  masksLost: boolean;
  /** Vecteurs retirés des corps et dont l'index est illisible : ces documents comptent dans `lost`. */
  vectorsLost: boolean;
  /**
   * Avec `renameLostIds` : documents dont l'id ne se lit plus (bloc d'ids refusé) mais le reste oui,
   * recopiés sous un id neuf (`renamedPrefix` suivi du segment et de la position) ; ils comptent dans
   * `recovered`. Leur version n'a pu être comparée aux masques : remplacée ou supprimée depuis, elle
   * revient. Un id rendu par les bornes du segment garde son id et ne compte pas ici.
   */
  renamed: number;
}

export interface RecoveryReport {
  collections: Record<string, RecoveryCollection>;
  /**
   * Journal (écritures depuis le dernier vidage en segments) : `intact`, `cut` (coupé à une trame
   * invalide : les écritures d'après sont perdues), `lost` (illisible : toutes perdues), `none` (aucun).
   */
  journal: 'intact' | 'cut' | 'lost' | 'none';
  /** Début des ids neufs donnés aux documents sans id lisible (`renameLostIds`), sinon null. */
  renamedPrefix: string | null;
}

export interface CollectionStats {
  /** Vrai pour une collection d'arêtes. */
  edges: boolean;
  segments: number;
  /** Documents visibles. */
  docs: number;
  /** Documents et masques en attente dans le delta. */
  deltaDocs: number;
  masks: number;
}

export interface EngineStats {
  cacheBudgetBytes: number;
  /** Mémoire fixe du cache (arène et zone de travail). */
  cacheAllocatedBytes: number;
  /**
   * Structures résidentes hors cache, estimées : offsets du CSR, repères des index triés, filtres,
   * bornes des index de points, caches d'identifiants, masques et miroir du delta.
   */
  residentBytes: number;
  /** Identifiants en clair gardés par le cache d'identifiants (borné, par segment). */
  cachedNames: number;
  blockBytes: number;
  encrypted: boolean;
  generation: number;
  collections: Record<string, CollectionStats>;
  /** Lignes du delta pas encore vidées (miroir en mémoire, borné par `deltaMaxRows`). */
  deltaRows: number;
  /** Compteurs du cache depuis le dernier appel à `stats`. */
  cache: CacheStats;
  /** Tas JS du contexte du moteur, si le navigateur l'expose (`performance.memory`, Chromium) ; sinon null. */
  heapBytes: number | null;
}

const ALL_TIME: TimeWindow = [-Infinity, Infinity];
/** Entrées de CSR copiées au plus par lot d'un parcours (10 octets chacune). */
const MAX_COPY_ENTRIES = 1 << 20;

function checkWindow(w: TimeWindow): void {
  if (!Array.isArray(w) || w.length !== 2 || !(w[0] <= w[1])) throw new NeuroneDBError('INVALID', 'Fenêtre de temps invalide : [début, fin] attendu, début ≤ fin');
}

function checkCollection(name: string): void {
  if (typeof name !== 'string' || name === '') throw new NeuroneDBError('INVALID', 'Nom de collection invalide');
}

function checkEdgeFields(f: EdgeFields): void {
  const ok = (x: unknown) => typeof x === 'string' && x !== '' && x !== 'id';
  if (typeof f !== 'object' || f === null || !ok(f.from) || !ok(f.to) || (f.at !== undefined && !ok(f.at)) || f.from === f.to || f.at === f.from || f.at === f.to) {
    throw new NeuroneDBError('INVALID', 'Champs d\'arête invalides : from, to (et at) distincts, non vides, autres que « id »');
  }
}

const sameEdges = (a: EdgeFields | null, b: EdgeFields | null) => (a === null || b === null ? a === b : a.from === b.from && a.to === b.to && a.at === b.at);

/** Valide un document et rend son texte JSON complet. */
function checkDoc(doc: Doc, edges: EdgeFields | null): string {
  if (typeof doc !== 'object' || doc === null || Array.isArray(doc)) throw new NeuroneDBError('INVALID', 'Document invalide : objet JSON attendu');
  if (typeof doc.id !== 'string' || doc.id === '' || doc.id.includes('\u0000')) throw new NeuroneDBError('INVALID', 'Document invalide : id doit être une chaîne non vide, sans caractère NUL');
  if (edges !== null) edgeOf(doc, edges);
  let text: string;
  try {
    text = JSON.stringify(doc);
  } catch (err) {
    throw new NeuroneDBError('INVALID', `Document non sérialisable en JSON (id ${doc.id}) : ${err instanceof Error ? err.message : String(err)}`);
  }
  return text;
}

/** Chemins de documents que lit un index (pour refuser ceux qui touchent un vecteur indexé). */
function specPaths(x: IndexSpec): string[] {
  switch (x.kind) {
    case 'field':
    case 'ngram':
    case 'words':
    case 'geo':
      return [x.path, ...(x.expr?.fallback ?? []), ...(x.expr?.keyed !== undefined ? [x.expr.keyed] : [])];
    case 'interval':
      return [x.start, ...(x.end !== undefined ? [x.end] : []), ...(x.expr?.fallback ?? []), ...(x.expr?.each !== undefined ? [x.expr.each] : [])];
    case 'point':
      return [x.x, x.y, ...(x.where !== undefined ? [x.where.path] : [])];
    case 'text':
      return x.paths;
    case 'vector':
      return [x.path];
  }
}

/** Remplace sur place les vecteurs valides de ces chemins par leur forme canonique ; vrai si l'un a changé. */
function canonicalize(doc: Doc, paths: readonly VectorPath[]): boolean {
  let changed = false;
  for (const { parts, dims } of paths) {
    const c = canonicalVector(valueAt(doc, parts), dims);
    if (c === null) continue;
    setVector(doc as Record<string, unknown>, parts, c);
    changed = true;
  }
  return changed;
}

/**
 * Masques visant un segment : par id (une version n'est masquée qu'une fois) et, pour le parcours
 * d'une collection d'arêtes, les entrées (voisin, horodatage) à sauter dans la liste de chaque nœud.
 * Une arête (u, v, t) a une entrée dans la liste de u et une dans celle de v ; une boucle (u, u, t),
 * deux dans celle de u. Pour une collection sans arêtes, u = v = -1.
 */
class MaskSet {
  readonly byId = new Map<string, { u: number; v: number; at: number }>();
  /** Nœud → voisin → horodatages des entrées à sauter (un horodatage par entrée, répété s'il le faut). */
  readonly byNode = new Map<number, Map<number, number[]>>();
  /**
   * Les mêmes, séparées par sens vu du nœud : `out[0]` les entrées partantes (le nœud est l'origine `u`
   * du masque), `out[1]` les arrivantes. Pour écarter, entre deux entrées de même voisin et même date,
   * celle du bon sens (`contacts`, `histogram`).
   */
  readonly bySide: [Map<number, Map<number, number[]>>, Map<number, Map<number, number[]>>] = [new Map(), new Map()];

  /** Ajoute un masque ; faux s'il existait déjà. `u` : origine de l'arête masquée, `v` : sa cible. */
  add(id: string, u: number, v: number, at: number): boolean {
    if (this.byId.has(id)) return false;
    this.byId.set(id, { u, v, at });
    if (u >= 0) {
      this.bump(this.byNode, u, v, at);
      this.bump(this.byNode, v, u, at);
      this.bump(this.bySide[0], u, v, at);
      this.bump(this.bySide[1], v, u, at);
    }
    return true;
  }

  private bump(map: Map<number, Map<number, number[]>>, node: number, other: number, at: number): void {
    let m = map.get(node);
    if (m === undefined) map.set(node, (m = new Map()));
    const ats = m.get(other);
    if (ats === undefined) m.set(other, [at]);
    else ats.push(at);
  }

  has(id: string): boolean {
    return this.byId.has(id);
  }

  get size(): number {
    return this.byId.size;
  }

  /** Estimation : une entrée de Map par masque (id et triplet), et les trois index par nœud. */
  get approxBytes(): number {
    let n = 0;
    for (const id of this.byId.keys()) n += id.length + 24 + 40 + 48;
    for (const map of [this.byNode, ...this.bySide]) for (const inner of map.values()) n += 40 + inner.size * 72;
    return n;
  }
}

/** État en mémoire d'une collection. */
class Collection {
  /** Du plus ancien au plus récent. */
  segments: Segment[] = [];
  /** Masques par segment visé (portés par des segments plus récents, ou par le delta). */
  masks = new Map<string, MaskSet>();
  /** Miroir du delta : documents par id. */
  docs = new Map<string, Doc>();
  /** Miroir du delta (arêtes) : pour chaque nœud, les documents qui le touchent (id → voisin, horodatage). */
  /** Arêtes du delta par nœud : document → voisin, date, et `out` si le nœud en est l'origine. */
  adj = new Map<string, Map<string, { v: string; at: number; out: boolean }>>();
  /** Masques encore dans le delta (pas encore portés par un segment). */
  deltaMasks: SegmentMask[] = [];
  /** Clés triées du miroir du delta par index de champ, calculées à la demande, oubliées à chaque changement du delta. */
  private sortedDelta = new Map<string, string[]>();

  constructor(public meta: CollectionMeta) {}

  /**
   * Clés de l'index `key` pour les documents du delta, triées : une recherche dans l'index (une
   * plage par valeur d'un `in`) les lit par dichotomie au lieu de recalculer celles de tout le delta.
   */
  deltaKeysSorted(key: string, keysOf: (doc: Doc) => string[]): string[] {
    let sorted = this.sortedDelta.get(key);
    if (sorted === undefined) {
      sorted = [];
      for (const doc of this.docs.values()) for (const k of keysOf(doc)) sorted.push(k);
      sorted.sort();
      this.sortedDelta.set(key, sorted);
    }
    return sorted;
  }

  /** Les clés triées du delta d'un index oubliées (index retiré ou redéclaré). */
  forgetDeltaKeys(key: string): void {
    this.sortedDelta.delete(key);
  }

  /** Le delta vidé en segment. */
  clearDelta(): void {
    this.docs.clear();
    this.adj.clear();
    this.deltaMasks = [];
    this.sortedDelta.clear();
  }

  get edges(): EdgeFields | null {
    return this.meta.edges;
  }

  maskSet(seg: string): MaskSet {
    let m = this.masks.get(seg);
    if (m === undefined) this.masks.set(seg, (m = new MaskSet()));
    return m;
  }

  get maskCount(): number {
    let n = 0;
    for (const m of this.masks.values()) n += m.size;
    return n;
  }

  /** Lecture directe d'un seul segment, sans delta ni masque : le chemin rapide des parcours. */
  get single(): Segment | null {
    return this.segments.length === 1 && this.docs.size === 0 && this.masks.size === 0 ? this.segments[0]! : null;
  }

  putDoc(doc: Doc): void {
    this.dropDoc(doc.id);
    this.sortedDelta.clear();
    this.docs.set(doc.id, doc);
    if (this.edges !== null) {
      const e = edgeOf(doc, this.edges);
      this.link(e.from, doc.id, e.to, e.at, true);
      // Une boucle : une seule entrée, partante
      if (e.to !== e.from) this.link(e.to, doc.id, e.from, e.at, false);
    }
  }

  dropDoc(id: string): void {
    const old = this.docs.get(id);
    if (old === undefined) return;
    this.docs.delete(id);
    this.sortedDelta.clear();
    if (this.edges === null) return;
    const e = edgeOf(old, this.edges);
    for (const node of [e.from, e.to]) {
      const m = this.adj.get(node);
      m?.delete(id);
      if (m?.size === 0) this.adj.delete(node);
    }
  }

  private link(node: string, id: string, v: string, at: number, out: boolean): void {
    let m = this.adj.get(node);
    if (m === undefined) this.adj.set(node, (m = new Map()));
    m.set(id, { v, at, out });
  }
}

/**
 * Valeurs au plus d'une condition `in` que le planificateur cherche dans un index de champ (une recherche
 * par valeur) ; au-delà, la condition est vérifiée sur les documents. Mesure (10 000 documents, une liste
 * de quelques milliers d'ids d'extrémités) : 12 s par l'index, moins d'une demi-seconde en relisant.
 */
const PLAN_IN_MAX = 1000;
/**
 * Une branche d'un « et » dont l'index compte plus de PLAN_SKIP_RATIO fois les candidats déjà trouvés
 * n'est pas lue : ces candidats sont revérifiés sur leurs documents (au plus PLAN_VERIFY_MAX), moins cher
 * que de parcourir sa plage (`bench/query-and.ts`).
 */
const PLAN_SKIP_RATIO = 32;
/** Candidats notés au plus par une recherche classée (`search` avec `rank`). */
const RANK_MAX = 20_000;
/** Paramètres de BM25. */
const BM25_K1 = 1.2;
/** Ids au plus d'un préfiltre `where` de `similar`. */
const SIMILAR_WHERE_MAX = 100_000;
/** Candidats renotés en flottants par `similar` : ce multiple de `k`, par segment. */
const SIMILAR_RERANK = 4;
/** Un préfiltre qui retient plus d'une ligne sur SIMILAR_SCAN_SHARE d'un segment : colonne lue dans l'ordre. */
const SIMILAR_SCAN_SHARE = 16;
/** Voisins au plus d'un voisin commun compté par `similarNodes` (au-delà : standard, service). */
const SIMILAR_HUB = 1000;
const BM25_B = 0.75;
const PLAN_VERIFY_MAX = 20_000;

/** Mots du vocabulaire au plus qu'un mot d'un texte approché peut désigner pour restreindre les candidats. */
const FUZZY_TERMS = 2000;

/** Première position d'un tableau trié dont la valeur est >= v. */
function lowerBoundOf(sorted: readonly string[], v: string): number {
  let lo = 0;
  let hi = sorted.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (sorted[mid]! < v) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** Sens d'une arête vu d'un nœud : 'out' s'il en est l'origine (`from`), 'in' s'il en est la cible. */
export type Direction = 'out' | 'in' | 'both';

/** Arêtes d'un sens entre deux nœuds : nombre, première et dernière date (null si aucune n'est datée). */
export interface ContactSide {
  count: number;
  first: number | null;
  last: number | null;
}

/** Une requête d'`entriesOf` : un nœud, et une fenêtre de temps facultative. */
export interface EntriesRequest {
  id: string;
  window?: TimeWindow;
}

/**
 * Entrées du CSR rendues par `entriesOf`, en colonnes : la requête i a les entrées `starts[i]` ..
 * `starts[i + 1]`, par date croissante (sans date à la fin).
 */
export interface Entries {
  /** Voisin de chaque entrée. */
  nbr: string[];
  /** Date de chaque entrée, null : sans date. */
  at: (number | null)[];
  /** 1 si l'arête part du nœud demandé (il en est l'origine `from`). */
  out: Uint8Array;
  starts: Uint32Array;
  /** 1 si la requête i avait plus de `limit` entrées : seules ses `limit` premières par date sont rendues. */
  truncated: Uint8Array;
}

/** Un correspondant d'un nœud (`contacts`) : les deux sens réunis, puis chacun. */
export interface Contact extends ContactSide {
  id: string;
  /** Arêtes partant du nœud demandé (il en est l'origine `from`). */
  out: ContactSide;
  /** Arêtes arrivant au nœud demandé. */
  in: ContactSide;
}

/** Ensembles d'ids gardés à la fois (`idSet`). */
export const ID_SET_MAX = 16;
/** countBy : groupes rendus par défaut, et au plus */
export const COUNT_BY_LIMIT = 100;
export const COUNT_BY_LIMIT_MAX = 10_000;
/** countBy : valeurs distinctes comptées au plus ; au-delà, `tooMany` (un champ d'identifiants, sans groupe utile) */
export const COUNT_BY_DISTINCT_MAX = 200_000;
/** Ids cherchés à la fois dans un segment. */
const ID_SET_BATCH = 50_000;
/**
 * Ensemble d'ids « petit » : `inBox` et `gridCount` relisent une fois ses documents dans chaque segment
 * et gardent leurs points, au lieu de parcourir tous les points de l'index dans le rectangle.
 */
export const ID_SET_SPARSE = 50_000;
/**
 * Ensemble d'ids assez petit pour garder aussi ses documents relus (le résultat d'une requête dessiné un par
 * un) : `inBox` les reprend au lieu de les relire depuis leur bloc.
 */
export const ID_SET_DOCS = 4_096;
/** Candidats d'une requête relus et vérifiés par paquet depuis leurs positions (verifyAt). */
const VERIFY_BATCH = 2_000;

/**
 * Points d'un index pour les documents d'un petit ensemble d'ids dans un segment (positions, coordonnées) ;
 * leurs documents aussi (même ordre) quand l'ensemble a ID_SET_DOCS ids au plus.
 */
interface SparsePoints {
  pos: Uint32Array;
  x: Float64Array;
  y: Float64Array;
  docs: Doc[] | null;
}

/** Un ensemble d'ids (`idSet`) et, par segment lu, le bit de chaque position qui en porte un ; pour un petit ensemble, ses points par index. */
/** Par segment, des ids et leurs positions (même ordre). */
type SegmentHits = Map<Segment, { ids: string[]; at: number[] }>;

/** Réponse d'une requête vérifiée depuis ses positions : ses ids triés, ses versions par segment, les segments lus. */
interface VerifiedAnswer {
  sorted: string[];
  hits: SegmentHits;
  segments: Segment[];
}

interface IdSet {
  ids: Set<string>;
  /**
   * Ses ids rangés dans chaque segment lu et leurs positions (même ordre) : cherchés une fois pour un petit
   * ensemble, ou donnés par la requête qui l'a fait (idSetOfQuery ; versions courantes seulement, les
   * autres étant écartées par les lecteurs).
   */
  found: WeakMap<Segment, { ids: string[]; at: number[] }>;
  bits: WeakMap<Segment, Uint8Array>;
  points: WeakMap<Segment, Map<string, SparsePoints>>;
}

/** Auxiliaires d'écriture par défaut : des cœurs en réserve pour le moteur, le thread principal et la compression. */
function defaultBulkWorkers(): number {
  if (typeof Worker === 'undefined') return 0;
  const cores = typeof navigator !== 'undefined' && navigator.hardwareConcurrency > 0 ? navigator.hardwareConcurrency : 4;
  return Math.min(4, Math.max(1, cores - 3));
}

/** Fabrique d'exécuteur à auxiliaires ; null (écriture sur place) sans Worker, sans auxiliaire demandé, ou pour un répertoire qu'un Worker ne peut pas rouvrir. */
function workerFactory(workers: number): BulkExecutorFactory | null {
  if (workers <= 0 || typeof Worker === 'undefined') return null;
  return (env) => {
    const peer = env.dir.peer?.();
    return peer === undefined ? null : new WorkerExecutor(env, { workers, peer });
  };
}

/** Fabrique d'exécuteur d'index à auxiliaires ; null (construction sur place) sans Worker, sans auxiliaire demandé, ou pour un répertoire qu'un Worker ne peut pas rouvrir. */
function indexWorkerFactory(workers: number): IndexExecutorFactory | null {
  if (workers <= 0 || typeof Worker === 'undefined') return null;
  return (env) => {
    const peer = env.dir.peer?.();
    return peer === undefined ? null : new IndexWorkerPool(env, { workers, peer });
  };
}

/** Documents au moins, dans les segments confiables à des auxiliaires, pour que leur lancement vaille la peine. */
const INDEX_HELPER_MIN_DOCS = 100_000;

export class Engine {
  private colls = new Map<string, Collection>();
  private stamp = new Int32Array(0);
  private stampValue = 0;
  private loading = new Set<string>();
  private closed = false;
  /** Abonnements : requête, dernier résultat envoyé (et son empreinte, ses ids : null si inconnus), rappel. */
  private readonly subs = new Map<number, Sub>();
  private nextSub = 1;
  /**
   * Changements depuis la dernière réévaluation des abonnements, par collection : état final de chaque
   * id touché (sa dernière version, ou null s'il est supprimé) ; `all` : tout peut avoir changé
   * (chargement en masse).
   */
  private readonly dirty = new Map<string, Change>();
  /** Images figées ouvertes (exports cohérents) ; segments qu'elles gardent ; segments remplacés en attente. */
  private readonly snapshots = new Map<number, { c: Collection; view: ScanView }>();
  private nextSnapshot = 1;
  private readonly retained = new Map<Segment, number>();
  private readonly deferred = new Set<Segment>();
  /** Fichiers des segments d'un chargement en masse écrits mais pas encore publiés : épargnés par la purge. */
  private readonly unpublished = new Set<string>();
  /** Chargeurs en mode pipeline en cours : tant que > 0, `removeOrphans` ne supprime rien (voir `beginBulk`). */
  private auxBusy = 0;
  /** @internal Fabrique d'exécuteur des chargements en masse (tests) ; null : chemin sur place. */
  bulkExecutor: BulkExecutorFactory | null = null;
  indexExecutor: IndexExecutorFactory | null = null;
  indexMinDocs = INDEX_HELPER_MIN_DOCS;
  /** Une purge a été demandée pendant `auxBusy > 0` : `endBulk` la rejoue. */
  private sweepWanted = false;

  private constructor(
    private readonly dir: Dir,
    private readonly manifest: Manifest<Body>,
    private body: Body,
    private readonly cache: BlockCache,
    private readonly cacheBudget: number,
    private readonly nameCap: number,
    private readonly deltaMaxRows: number,
    private readonly afterFlushPublish: (() => void) | undefined,
    private readonly bulkChunk: { docs: number; bytes: number },
    private readonly maxSegments: number,
    private readonly mergeMaxDocs: number,
    private journal: Journal | null = null,
  ) {}

  /**
   * Index inverse des arêtes (format 13, décision 34) écrit à l'ouverture pour chaque segment d'arêtes qui
   * ne l'a pas : celui d'une base migrée du format 12 (l'étape ne change que le numéro), ou migrée avant que
   * l'index soit écrit ici. Calculé de son docPos, en deux fichiers neufs, le segment n'étant pas réécrit ;
   * une fois par segment (`origins: null` quand ses entrées sont partagées, décision 32 : plus cherché).
   * Stockage plein : la base s'ouvre sans, l'index s'écrira à une ouverture suivante.
   */
  private static async backfillOrigins(dir: Dir, manifest: Manifest<Body>, body: Body): Promise<Body> {
    const missing = Object.values(body.collections).some((c) => c.segments.some((m) => m.edges > 0 && m.origins === undefined));
    if (!missing) return body;
    const next = structuredClone(body);
    try {
      for (const c of Object.values(next.collections)) {
        for (let i = 0; i < c.segments.length; i++) {
          const m = c.segments[i]!;
          if (m.edges === 0 || m.origins !== undefined) continue;
          const w = await withOrigins(dir, manifest.ring, next.blockBytes, m);
          c.segments[i] = w.origins ? w : { ...m, origins: null };
        }
      }
      await manifest.publish(next);
      return next;
    } catch (err) {
      if (isQuota(err)) return body; // fichiers écrits sans publication : orphelins supprimés à l'ouverture
      throw err;
    }
  }

  /** Migre le corps du manifeste jusqu'à `current`, étape par étape, chacune publiée aussitôt. */
  private static async migrate(dir: Dir, manifest: Manifest<Body>, body: unknown, found: number, current: number, opts: EngineOptions): Promise<Body> {
    const path = migrationPath(found, current, opts.formats?.migrations ?? MIGRATIONS, opts.formats?.oldest);
    if (path === null) throw new NeuroneDBError('FORMAT', `Format ${found} antérieur à ${current}, sans migration : base à recréer`, { found, current, upgradable: false });
    if (opts.upgrade !== true) {
      throw new NeuroneDBError('FORMAT', `Format ${found} antérieur à ${current} : migration requise, à autoriser par open({ upgrade: true })`, { found, current, upgradable: true });
    }
    for (const step of path) {
      body = await step.run(body, { dir, ring: manifest.ring });
      await manifest.publish(body as Body, step.from + 1);
    }
    return body as Body;
  }

  /** Ouvre (ou crée) la base du répertoire. */
  static async open(dir: Dir, opts: EngineOptions = {}): Promise<Engine> {
    const key = opts.key ?? null;
    if (key !== null && (!(key instanceof Uint8Array) || key.length !== 32)) throw new NeuroneDBError('INVALID', 'Clé de 32 octets attendue');
    const cacheBytes = opts.cacheBytes ?? DEFAULT_CACHE_BYTES;
    if (!Number.isFinite(cacheBytes) || cacheBytes <= 0) throw new NeuroneDBError('INVALID', 'Budget de cache invalide');
    const deltaMaxRows = opts.deltaMaxRows ?? DEFAULT_DELTA_MAX_ROWS;
    if (!Number.isInteger(deltaMaxRows) || deltaMaxRows < 1) throw new NeuroneDBError('INVALID', 'Seuil de vidage du delta invalide');
    const deltaMaxBytes = opts.deltaMaxBytes ?? DEFAULT_DELTA_MAX_BYTES;
    if (!Number.isInteger(deltaMaxBytes) || deltaMaxBytes < 1) throw new NeuroneDBError('INVALID', 'Seuil de vidage du delta (octets) invalide');
    const idSetMax = opts.idSetMax ?? ID_SET_MAX;
    if (!Number.isInteger(idSetMax) || idSetMax < 1) throw new NeuroneDBError('INVALID', "Nombre maximal d'ensembles d'ids invalide");
    const deadline = Date.now() + (opts.busyTimeoutMs ?? 5000);
    for (;;) {
      try {
        return await Engine.tryOpen(dir, key, cacheBytes, opts, deltaMaxRows);
      } catch (err) {
        if (!(err instanceof FileBusyError)) throw err;
        if (Date.now() > deadline) throw new NeuroneDBError('BUSY', 'Fichiers de la base encore pris (autre onglet, ou Worker précédent pas encore libéré)');
        await new Promise((r) => setTimeout(r, 50));
      }
    }
  }

  private static async tryOpen(dir: Dir, key: Uint8Array | null, cacheBytes: number, opts: EngineOptions, deltaMaxRows: number): Promise<Engine> {
    const current = opts.formats?.current ?? FORMAT_VERSION;
    const found = await Manifest.open<Body>(dir, key, current);
    let manifest: Manifest<Body>;
    let body: Body;
    if (found === null) {
      manifest = await Manifest.create<Body>(dir, key, current);
      body = { blockBytes: opts.blockBytes ?? DEFAULT_SEGMENT_BLOCK_BYTES, collections: {}, journal: null, flushedSeq: 0 };
    } else {
      ({ manifest, body } = found);
      if (found.formatVersion < current) body = await Engine.migrate(dir, manifest, body, found.formatVersion, current, opts);
      const ok = Number.isInteger(body.flushedSeq) && 'journal' in body && typeof body.collections === 'object' && Object.values(body.collections).every((c) => c !== null && 'edges' in c && Array.isArray(c.segments) && Array.isArray(c.indexes) && c.indexes.every((x) => typeof x === 'object' && x !== null && 'kind' in x));
      if (!ok) throw new NeuroneDBError('FORMAT', "Manifeste d'une version antérieure du format, sans migration : base à recréer");
      body = await Engine.backfillOrigins(dir, manifest, body);
    }
    const cache = new BlockCache(cacheBytes, body.blockBytes);
    const chunk = opts.bulkChunkDocs ?? DEFAULT_BULK_CHUNK_DOCS;
    const chunkBytes = opts.bulkChunkBytes ?? DEFAULT_BULK_CHUNK_BYTES;
    if (!Number.isInteger(chunk) || chunk < 1 || !Number.isInteger(chunkBytes) || chunkBytes < 1) throw new NeuroneDBError('INVALID', 'Taille de lot du chargement en masse invalide');
    const bulkWorkers = opts.bulkWorkers ?? defaultBulkWorkers();
    if (!Number.isInteger(bulkWorkers) || bulkWorkers < 0) throw new NeuroneDBError('INVALID', 'Nombre de Workers de chargement invalide');
    const maxSegments = opts.maxSegments ?? DEFAULT_MAX_SEGMENTS;
    setBlockCompression(opts.compress !== false);
    if (!(maxSegments >= 1)) throw new NeuroneDBError('INVALID', 'Nombre maximal de segments invalide');
    const mergeMaxDocs = opts.mergeMaxDocs ?? DEFAULT_MERGE_MAX_DOCS;
    if (!Number.isInteger(mergeMaxDocs) || mergeMaxDocs < 2) throw new NeuroneDBError('INVALID', 'Taille maximale de fusion invalide');
    const engine = new Engine(dir, manifest, body, cache, cacheBytes, opts.nameCacheEntries ?? NAME_CACHE_ENTRIES, deltaMaxRows, opts.afterFlushPublish, { docs: chunk, bytes: chunkBytes }, maxSegments, mergeMaxDocs);
    engine.deltaMaxBytes = opts.deltaMaxBytes ?? DEFAULT_DELTA_MAX_BYTES;
    engine.bulkExecutor = opts.bulkExecutor ?? workerFactory(bulkWorkers);
    engine.indexExecutor = opts.indexExecutor ?? indexWorkerFactory(bulkWorkers);
    if (opts.indexExecutor !== undefined) engine.indexMinDocs = 0;
    engine.idSetMax = opts.idSetMax ?? ID_SET_MAX;
    try {
      for (const [name, meta] of Object.entries(body.collections)) {
        const c = new Collection(meta);
        engine.colls.set(name, c);
        for (const sm of meta.segments) c.segments.push(await Segment.open(dir, manifest.ring, cache, sm, engine.nameCap));
        // Masques portés par chaque segment ; ceux qui visent un segment disparu (fusionné depuis) sont ignorés.
        const alive = new Set(c.segments.map((x) => x.meta.id));
        for (const seg of c.segments) {
          seg.masks = seg.masks.filter((m) => alive.has(m.seg));
          for (const m of seg.masks) c.maskSet(m.seg).add(m.id, m.u, m.v, m.at);
        }
      }
      await engine.removeOrphans();
      await engine.openJournal();
      await engine.reclaimAtOpen();
    } catch (err) {
      engine.closeAll();
      throw err;
    }
    return engine;
  }

  /**
   * Récupération (recovery) : recopie ce qui reste lisible d'une base cassée `src` dans une base neuve
   * `dst`, sous la même clé, sans jamais écrire dans `src`. Manifeste : le meilleur des deux
   * emplacements (aucun lisible : CORRUPT, rien d'écrit). Par collection, segment par segment, les
   * documents dont l'id et le corps (et, pour une arête, les bouts) se lisent ; un lot refusé est coupé
   * en deux jusqu'au document, qui seul est perdu. Un segment dont un fichier indispensable est refusé
   * est sauté. Le journal est rejoué jusqu'à sa première trame invalide. Les index déclarés sont
   * redéclarés sur `dst` et reconstruits à partir des documents. `dst` ne doit pas être une base
   * (INVALID) ; un échec autre qu'une donnée illisible (stockage plein…) efface ce qui y a été écrit.
   */
  static async recover(src: Dir, dst: Dir, opts: { key?: Uint8Array | null; cacheBytes?: number; renameLostIds?: boolean; onProgress?: ProgressFn } = {}): Promise<RecoveryReport> {
    const key = opts.key ?? null;
    if (key !== null && (!(key instanceof Uint8Array) || key.length !== 32)) throw new NeuroneDBError('INVALID', 'Clé de 32 octets attendue');
    const found = await Manifest.open<Body>(src, key, FORMAT_VERSION);
    if (found === null) throw new NeuroneDBError('INVALID', 'Récupération : base source absente (aucun manifeste)');
    const { manifest, body } = found;
    try {
      if (found.formatVersion < FORMAT_VERSION) {
        throw new NeuroneDBError('FORMAT', `Récupération : base au format ${found.formatVersion}, antérieur à ${FORMAT_VERSION}`, { found: found.formatVersion, current: FORMAT_VERSION, upgradable: false });
      }
      const ok = Number.isInteger(body.flushedSeq) && 'journal' in body && typeof body.collections === 'object' && body.collections !== null && Object.values(body.collections).every((c) => c !== null && 'edges' in c && Array.isArray(c.segments) && Array.isArray(c.indexes));
      if (!ok) throw new NeuroneDBError('CORRUPT', 'Récupération : manifeste incohérent');
      const left = await dst.list();
      if (left.some((n) => n === 'manifest-0' || n === 'manifest-1')) throw new NeuroneDBError('INVALID', 'Récupération : la base cible existe déjà');
      for (const n of left) await dst.remove(n); // restes d'une récupération interrompue : ce n'est pas une base
      return await Engine.recoverInto(src, dst, manifest, body, key, opts.cacheBytes ?? DEFAULT_CACHE_BYTES, opts.renameLostIds === true, opts.onProgress);
    } finally {
      manifest.ring?.close();
    }
  }

  private static async recoverInto(src: Dir, dst: Dir, manifest: Manifest<Body>, body: Body, key: Uint8Array | null, cacheBytes: number, renameLostIds: boolean, onProgress?: ProgressFn): Promise<RecoveryReport> {
    const cache = new BlockCache(cacheBytes, body.blockBytes);
    const colls = new Map<string, { c: Collection; r: RecoveryCollection }>();
    // Ids neufs : un tirage par récupération, pour ne croiser aucun id de la base
    const prefix = renameLostIds ? `recovered-${Array.from(crypto.getRandomValues(new Uint8Array(6)), (x) => x.toString(16).padStart(2, '0')).join('')}-` : null;
    const fences = new Map<Segment, string[] | null>();
    const report: RecoveryReport = { collections: {}, journal: body.journal === null ? 'none' : 'intact', renamedPrefix: prefix };
    let target: Engine | null = null;
    try {
      for (const [name, meta] of Object.entries(body.collections)) {
        const c = new Collection(meta);
        const r: RecoveryCollection = { recovered: 0, lost: 0, skippedSegments: 0, masksLost: false, vectorsLost: false, renamed: 0 };
        colls.set(name, { c, r });
        report.collections[name] = r;
        for (const sm of meta.segments) {
          try {
            const { seg, masksLost, vectorsLost, fenceIds } = await Segment.openForRecovery(src, manifest.ring, cache, sm);
            c.segments.push(seg);
            fences.set(seg, fenceIds);
            r.masksLost ||= masksLost;
            r.vectorsLost ||= vectorsLost;
          } catch (err) {
            if (!isCorrupt(err)) throw err;
            // Ses documents perdus, et ses masques : des versions qu'il remplaçait peuvent revenir
            r.skippedSegments++;
            r.lost += sm.docs;
            r.masksLost = true;
          }
        }
        const alive = new Set(c.segments.map((x) => x.meta.id));
        for (const seg of c.segments) for (const m of seg.masks) if (alive.has(m.seg)) c.maskSet(m.seg).add(m.id, m.u, m.v, m.at);
      }
      if (body.journal !== null) {
        try {
          const { batches, cut } = await Journal.read(src, manifest.ring, body.journal, body.flushedSeq);
          if (cut) report.journal = 'cut';
          for (const b of batches) {
            for (const m of b.masks) colls.get(m.coll)?.c.maskSet(m.seg).add(m.id, m.u, m.v, m.at);
            for (const d of b.deletes) colls.get(d.coll)?.c.dropDoc(d.id);
            for (const d of b.puts) {
              const e = colls.get(d.coll);
              if (e === undefined) continue; // collection absente du manifeste : rien où la ranger
              let doc: Doc;
              try {
                doc = parseBody(d.body) as Doc;
              } catch (err) {
                if (!isCorrupt(err)) throw err;
                e.r.lost++;
                continue;
              }
              const vecs = vectorPathsOf(e.c.meta.indexes);
              if (vecs.length > 0) canonicalize(doc, vecs);
              e.c.putDoc(doc);
            }
          }
        } catch (err) {
          if (!isCorrupt(err)) throw err;
          report.journal = 'lost';
        }
      }
      target = await Engine.open(dst, { key, blockBytes: body.blockBytes });
      // À lire : les documents des segments ouverts et du delta (ceux d'un segment sauté sont déjà perdus)
      let total = 0;
      for (const { c } of colls.values()) total += c.segments.reduce((n, s) => n + s.meta.docs, 0) + c.docs.size;
      let done = 0;
      const tick = (n: number) => {
        done += n;
        onProgress?.({ step: 'recover', done, total });
      };
      onProgress?.({ step: 'recover', done: 0, total });
      for (const [name, { c, r }] of colls) await target.recoverCollection(name, c, r, { fences, prefix, tick });
      target.close();
      return report;
    } catch (err) {
      target?.close();
      for (const n of await dst.list().catch(() => [] as string[])) await dst.remove(n).catch(() => {});
      throw err;
    } finally {
      for (const { c } of colls.values()) for (const s of c.segments) s.close();
      cache.clear();
    }
  }

  /**
   * Récupération : déclare la collection et ses index, puis y écrit les documents lisibles de `c`
   * (collection de la base cassée). Masques intacts : chaque id n'a qu'une version visible, chargée en
   * masse. Masques perdus : des versions d'un même id peuvent revenir, écrites alors dans l'ordre des
   * segments (la plus récente en dernier, par `putMany`).
   */
  private async recoverCollection(name: string, c: Collection, r: RecoveryCollection, unnamed: Unnamed): Promise<void> {
    await this.ensureCollection(name, { edges: c.meta.edges });
    for (const spec of c.meta.indexes) await this.declareIndex(name, spec);
    const loader = r.masksLost ? null : await this.bulkLoad(name, { edges: c.meta.edges });
    const write = async (docs: Doc[]) => {
      if (docs.length === 0) return;
      if (loader !== null) await loader.add(docs);
      else await this.putMany(name, docs);
    };
    try {
      for (const seg of c.segments) {
        for (let a = 0; a < seg.meta.docs; a += RECOVER_BATCH) await this.recoverRange(c, seg, a, Math.min(seg.meta.docs, a + RECOVER_BATCH), write, r, unnamed);
      }
      // Le delta : les versions les plus récentes
      const delta = [...c.docs.values()];
      for (let a = 0; a < delta.length; a += RECOVER_BATCH) {
        const part = delta.slice(a, a + RECOVER_BATCH);
        await write(part.map((d) => structuredClone(d)));
        unnamed.tick(part.length);
      }
      await loader?.commit();
    } catch (err) {
      await loader?.abort().catch(() => {});
      throw err;
    }
    r.recovered = this.stats().collections[name]?.docs ?? 0;
  }

  /**
   * Documents [a, b) d'un segment de la base cassée : lus ensemble, sinon coupés en deux jusqu'au
   * document. Un document seul dont l'id ne se lit pas : repris sous l'id des bornes s'il y est, sinon
   * sous un id neuf si `unnamed.prefix` le permet ; perdu sinon.
   */
  private async recoverRange(c: Collection, seg: Segment, a: number, b: number, write: (docs: Doc[]) => Promise<void>, r: RecoveryCollection, unnamed: Unnamed): Promise<void> {
    let ids: string[] | null = null;
    try {
      ids = await seg.idsAt(a, b);
    } catch (err) {
      if (!isCorrupt(err)) throw err;
    }
    let docs: Doc[] | null = null;
    if (ids !== null) {
      try {
        const masked = c.masks.get(seg.meta.id);
        const pos: number[] = [];
        const kept: string[] = [];
        ids.forEach((id, i) => {
          if (masked?.has(id) === true) return;
          pos.push(a + i);
          kept.push(id);
        });
        docs = await this.materialize(c, seg, kept, pos);
      } catch (err) {
        if (!isCorrupt(err)) throw err;
      }
    }
    if (docs !== null) {
      await write(docs);
      unnamed.tick(b - a);
      return;
    }
    if (b - a === 1) {
      unnamed.tick(1);
      if (ids === null) {
        const fence = unnamed.fences.get(seg) ?? null;
        const known = a % FENCE === 0 ? (fence?.[a / FENCE] ?? null) : null;
        // Une version remplacée depuis : rien à garder
        if (known !== null && c.masks.get(seg.meta.id)?.has(known) === true) return;
        const id = known ?? (unnamed.prefix !== null ? `${unnamed.prefix}${seg.meta.id}-${a}` : null);
        if (id !== null) {
          try {
            const one = await this.materialize(c, seg, [id], [a]);
            if (known === null) r.renamed++;
            return write(one);
          } catch (err) {
            if (!isCorrupt(err)) throw err;
          }
        }
      }
      r.lost++;
      return;
    }
    const mid = (a + b) >>> 1;
    await this.recoverRange(c, seg, a, mid, write, r, unnamed);
    await this.recoverRange(c, seg, mid, b, write, r, unnamed);
  }

  /**
   * Ouvre le journal (le crée pour une base neuve), puis reconstruit le miroir en mémoire en rejouant
   * ses enregistrements, qui suivent `flushedSeq`.
   */
  private async openJournal(): Promise<void> {
    const ring = this.manifest.ring;
    if (this.body.journal === null) {
      const j = await Journal.create(this.dir, ring, opaqueName(), this.body.flushedSeq);
      this.journal = j;
      await this.publish({ ...this.body, journal: j.name });
      return;
    }
    let opened: Awaited<ReturnType<typeof Journal.open>>;
    try {
      opened = await Journal.open(this.dir, ring, this.body.journal, this.body.flushedSeq);
    } catch (err) {
      if (err instanceof FileNotFoundError) throw new NeuroneDBError('CORRUPT', 'Journal manquant : la base en attend un');
      throw err;
    }
    this.journal = opened.journal;
    for (const b of opened.batches) {
      this.journalRows += b.puts.length + b.deletes.length + b.masks.length;
      for (const d of b.puts) this.journalText += d.body.length;
      for (const m of b.masks) {
        const c = this.colls.get(m.coll);
        if (c === undefined) throw new NeuroneDBError('CORRUPT', `Journal : collection non déclarée ${m.coll}`);
        if (c.maskSet(m.seg).add(m.id, m.u, m.v, m.at)) c.deltaMasks.push({ seg: m.seg, id: m.id, u: m.u, v: m.v, at: m.at });
      }
      for (const d of b.deletes) this.colls.get(d.coll)?.dropDoc(d.id);
      for (const d of b.puts) {
        const c = this.colls.get(d.coll);
        if (c === undefined) throw new NeuroneDBError('CORRUPT', `Journal : collection non déclarée ${d.coll}`);
        const doc = parseBody(d.body) as Doc;
        // Écrit avant la déclaration de son index de vecteurs : forme canonique, comme une écriture d'après
        const vecs = vectorPathsOf(c.meta.indexes);
        if (vecs.length > 0) canonicalize(doc, vecs);
        c.putDoc(doc);
      }
    }
  }

  private async publish(body: Body): Promise<void> {
    await this.manifest.publish(body);
    this.body = body;
  }

  /** Supprime les fichiers qu'aucun manifeste ne référence (chargement ou vidage interrompu avant publication). */
  /**
   * Après l'échec d'une opération d'écriture (stockage plein, le plus souvent) : supprime tout de suite
   * les fichiers qu'elle a laissés, au lieu d'attendre la prochaine ouverture.
   */
  private async sweep(): Promise<void> {
    await this.removeOrphans().catch(() => {});
  }

  /** Fichiers d'un segment et de ses index annexes. */
  private static segmentFiles(m: SegmentMeta): string[] {
    return segmentFileNames(m);
  }

  private async removeOrphans(): Promise<void> {
    // Un chargement en cours écrit des fichiers que ni le manifeste ni `unpublished` ne connaissent encore
    if (this.auxBusy > 0) {
      this.sweepWanted = true;
      return;
    }
    const live = new Set<string>(['manifest-0', 'manifest-1', ...this.unpublished]);
    if (this.body.journal !== null) live.add(this.body.journal);
    for (const { segments } of Object.values(this.body.collections)) {
      for (const meta of segments) for (const name of segmentFileNames(meta)) live.add(name);
    }
    for (const seg of this.retained.keys()) for (const f of Engine.segmentFiles(seg.meta)) live.add(f); // images figées
    for (const name of await this.dir.list()) if (!live.has(name)) await this.dir.remove(name);
  }

  /** @internal Un chargeur en mode pipeline démarre : les purges sont reportées jusqu'à `endBulk`. */
  beginBulk(): void {
    this.auxBusy++;
  }

  /** @internal Demande une purge à la fin des chargeurs en mode pipeline (fichiers que la fusion n'a pas pu supprimer). */
  wantSweep(): void {
    this.sweepWanted = true;
  }

  /** @internal Fin d'un chargeur en mode pipeline ; rejoue la purge demandée entre-temps. */
  async endBulk(): Promise<void> {
    if (this.auxBusy > 0) this.auxBusy--;
    if (this.auxBusy === 0 && this.sweepWanted) {
      this.sweepWanted = false;
      if (!this.closed) await this.sweep();
    }
  }

  private check(): void {
    if (this.closed) throw new NeuroneDBError('CLOSED', 'Base fermée');
  }

  /** Collection déclarée ; sinon INVALID. */
  private existing(name: string): Collection {
    this.check();
    const c = this.colls.get(name);
    if (c === undefined) throw new NeuroneDBError('INVALID', `Collection inconnue : ${name}`);
    return c;
  }

  private edgeCollection(name: string): Collection & { meta: { edges: EdgeFields } } {
    const c = this.existing(name);
    if (c.edges === null) throw new NeuroneDBError('INVALID', `${name} n'est pas une collection d'arêtes`);
    return c as Collection & { meta: { edges: EdgeFields } };
  }

  /**
   * Déclare une collection (sans effet si elle existe déjà avec la même déclaration). `edges` : champs
   * d'arête, ou null (défaut) pour des documents simples. Une déclaration se fixe avant la première
   * écriture : la changer ensuite est refusé (INVALID).
   */
  async ensureCollection(collection: string, opts: { edges?: EdgeFields | null } = {}): Promise<void> {
    this.check();
    checkCollection(collection);
    const edges = opts.edges ?? null;
    if (edges !== null) checkEdgeFields(edges);
    const c = this.colls.get(collection);
    if (c !== undefined) {
      if (!sameEdges(c.edges, edges)) throw new NeuroneDBError('INVALID', `Collection ${collection} déjà déclarée autrement`);
      return;
    }
    const meta: CollectionMeta = { edges: edges === null ? null : { ...edges }, indexes: [], segments: [] };
    await this.publish({ ...this.body, collections: { ...this.body.collections, [collection]: meta } });
    this.colls.set(collection, new Collection(meta));
  }

  /**
   * Supprime une collection, ses documents et ses index : le delta est vidé d'abord (ses lignes vont
   * dans les segments), puis un manifeste sans elle est publié et ses segments retirés (leurs fichiers
   * supprimés, ou à la libération des images figées qui les gardent). Rend faux si elle n'existait pas.
   * Irréversible. Les abonnements qui la lisent reçoivent une erreur (INVALID).
   */
  async dropCollection(collection: string): Promise<boolean> {
    this.check();
    const c = this.colls.get(collection);
    if (c === undefined) return false;
    if (this.loading.has(collection)) throw new NeuroneDBError('INVALID', `Chargement en masse en cours : ${collection}`);
    if (this.deltaRows > 0) await this.flush();
    const { [collection]: _dropped, ...rest } = this.body.collections;
    await this.publish({ ...this.body, collections: rest });
    this.colls.delete(collection);
    for (const seg of c.segments) await this.retire(seg);
    this.touch(collection);
    return true;
  }

  // ---------- chargement en masse ----------

  /**
   * Chargeur d'une collection neuve ou vide : `add` par lots, puis `commit` écrit le segment et le
   * publie. `edges` : champs d'arête, ou null (défaut) pour des documents simples.
   */
  async bulkLoad(collection: string, opts: { edges?: EdgeFields | null } = {}): Promise<BulkLoader> {
    await this.ensureCollection(collection, opts);
    const c = this.colls.get(collection)!;
    if (c.segments.length > 0 || c.docs.size > 0 || this.loading.has(collection)) {
      throw new NeuroneDBError('INVALID', `Collection déjà chargée : ${collection} (les écritures suivantes passent par putMany)`);
    }
    const exec = this.bulkExecutor?.({ dir: this.dir, ring: this.manifest.ring, blockBytes: this.body.blockBytes, cacheBytes: this.cacheBudget, nameCap: this.nameCap, fields: c.edges, indexes: c.meta.indexes, wantSweep: () => this.wantSweep() }) ?? null;
    this.loading.add(collection);
    return new BulkLoader(this, collection, c.edges, c.meta.indexes, this.bulkChunk, exec);
  }

  /** @internal Écrit (sans le publier) un segment d'un chargement en masse, et l'ouvre. */
  async writeBulkSegment(names: string[], edges: EdgeBuffer, ids: readonly string[], bodies: readonly string[], builders: readonly IndexBuilder[], onProgress?: ProgressFn): Promise<Segment> {
    this.check();
    try {
      const meta = await writeLot(this.dir, this.manifest.ring, this.body.blockBytes, { names, edges, ids: ids as string[], bodies: bodies as string[], builders: builders as IndexBuilder[] }, onProgress);
      const seg = await Segment.open(this.dir, this.manifest.ring, this.cache, meta, this.nameCap);
      for (const f of Engine.segmentFiles(meta)) this.unpublished.add(f);
      return seg;
    } catch (err) {
      await this.sweep();
      throw err;
    }
  }

  /** @internal Publie d'un coup les segments d'un chargement en masse. */
  async publishBulk(collection: string, segs: Segment[]): Promise<void> {
    this.check();
    try {
      const c = this.existing(collection);
      const cm: CollectionMeta = { ...c.meta, segments: [...c.meta.segments, ...segs.map((s) => s.meta)] };
      await this.publish({ ...this.body, collections: { ...this.body.collections, [collection]: cm } });
      c.meta = cm;
      c.segments.push(...segs);
      this.touch(collection);
      for (const s of segs) for (const f of Engine.segmentFiles(s.meta)) this.unpublished.delete(f);
    } finally {
      this.loading.delete(collection);
    }
  }

  /** @internal Supprime les fichiers d'un segment jamais publié (chargement abandonné). */
  async discardSegment(seg: Segment): Promise<void> {
    seg.close();
    for (const name of Engine.segmentFiles(seg.meta)) {
      this.unpublished.delete(name);
      await this.dir.remove(name).catch(() => {});
    }
  }

  /** @internal Lève CLOSED si la base est fermée. */
  ensureOpen(): void {
    this.check();
  }

  /** @internal Ouvre un segment écrit (non publié) par un exécuteur. */
  openBulkSegment(meta: SegmentMeta): Promise<Segment> {
    this.check();
    return Segment.open(this.dir, this.manifest.ring, this.cache, meta, this.nameCap);
  }

  /** @internal Fichiers écrits par un exécuteur : épargnés par la purge jusqu'à la publication ou `dropFiles`. */
  claimFiles(names: Iterable<string>): void {
    for (const n of names) this.unpublished.add(n);
  }

  /** @internal Fichiers qui ne sont plus à épargner (fusionnés dans un autre segment). */
  releaseFiles(names: Iterable<string>): void {
    for (const n of names) this.unpublished.delete(n);
  }

  /** @internal Supprime des fichiers non publiés (chargement abandonné) ; un échec est repris par la purge. */
  async dropFiles(names: Iterable<string>): Promise<void> {
    for (const n of [...names]) {
      this.unpublished.delete(n);
      await this.dir.remove(n).catch(() => {});
    }
  }

  /** @internal */
  abandon(collection: string): void {
    this.loading.delete(collection);
  }

  // ---------- écritures courantes (delta) ----------

  private needJournal(): Journal {
    this.check();
    return this.journal!;
  }

  /**
   * Versions visibles, dans les segments, des ids demandés (le plus récent d'abord ; une version déjà
   * masquée compte comme absente) : ce sont les masques à poser avant de les retoucher ou supprimer.
   */
  private async liveSegmentVersions(name: string, c: Collection, ids: string[]): Promise<DeltaMask[]> {
    const out: DeltaMask[] = [];
    let rest = ids;
    for (let s = c.segments.length - 1; s >= 0 && rest.length > 0; s--) {
      const seg = c.segments[s]!;
      const pos = await seg.positions(rest);
      const masks = c.masks.get(seg.meta.id);
      const live: number[] = [];
      const next: string[] = [];
      rest.forEach((id, i) => {
        if (pos[i]! < 0) next.push(id);
        else if (masks === undefined || !masks.has(id)) live.push(i);
      });
      const ends = c.edges === null ? null : await seg.edgesAt(live.map((i) => pos[i]!));
      live.forEach((i, k) => {
        const e = ends?.[k];
        out.push({ coll: name, seg: seg.meta.id, id: rest[i]!, u: e?.src ?? -1, v: e?.dst ?? -1, at: e?.at ?? 0 });
      });
      rest = next;
    }
    return out;
  }

  /**
   * Écrit des documents (nouveaux ou retouchés), en une transaction du delta. Dans un lot, le dernier
   * document d'un id l'emporte. Une collection non déclarée est créée (documents simples).
   */
  putMany(collection: string, docs: readonly Doc[]): Promise<void> {
    if (!Array.isArray(docs)) return Promise.reject(new NeuroneDBError('INVALID', 'Tableau de documents attendu'));
    return this.writeMany([{ collection, put: docs }]);
  }

  /** Supprime des documents par id, en une transaction du delta. Un id inconnu est ignoré. */
  deleteMany(collection: string, ids: readonly string[]): Promise<void> {
    return this.writeMany([{ collection, delete: ids }]);
  }

  /**
   * Écritures et suppressions sur une ou plusieurs collections, en **une seule** transaction du delta
   * (tout ou rien, même après un crash). Les entrées s'appliquent dans l'ordre ; dans une entrée, les
   * suppressions avant les écritures ; pour un même id, la dernière action l'emporte. Tout le lot est
   * validé avant d'écrire : un document invalide le fait refuser en entier (INVALID). Une collection
   * non déclarée qui reçoit des documents est créée (documents simples) ; une suppression dans une
   * collection inconnue est ignorée.
   */
  async writeMany(ops: readonly WriteOp[]): Promise<void> {
    const journal = this.needJournal();
    if (!Array.isArray(ops)) throw new NeuroneDBError('INVALID', "Tableau d'opérations attendu");
    // 1. Validation de tout le lot, et état final par (collection, id).
    const finals = new Map<string, Map<string, { doc: Doc; text: string } | null>>();
    for (const op of ops) {
      if (typeof op !== 'object' || op === null) throw new NeuroneDBError('INVALID', 'Opération invalide : objet { collection, put?, delete? } attendu');
      checkCollection(op.collection);
      if (this.loading.has(op.collection)) throw new NeuroneDBError('INVALID', `Chargement en masse en cours : ${op.collection}`);
      if (op.put !== undefined && !Array.isArray(op.put)) throw new NeuroneDBError('INVALID', 'Tableau de documents attendu');
      if (op.delete !== undefined && (!Array.isArray(op.delete) || op.delete.some((id: unknown) => typeof id !== 'string'))) throw new NeuroneDBError('INVALID', "Tableau d'ids attendu");
      if (op.expect !== undefined && (!Array.isArray(op.expect) || op.expect.some((e: unknown) => typeof e !== 'object' || e === null || typeof (e as { id?: unknown }).id !== 'string' || !('doc' in e)))) {
        throw new NeuroneDBError('INVALID', 'expect : tableau de { id, doc } attendu (doc : document ou null)');
      }
      const edges = this.colls.get(op.collection)?.edges ?? null;
      const vecs = vectorPathsOf(this.colls.get(op.collection)?.meta.indexes ?? []);
      let f = finals.get(op.collection);
      if (f === undefined) finals.set(op.collection, (f = new Map()));
      for (const id of op.delete ?? []) f.set(wellFormed(id), null);
      for (const d of op.put ?? []) {
        let text = wellFormedJson(checkDoc(d, edges));
        const doc = JSON.parse(text) as Doc;
        // Vecteurs sous leur forme canonique dès l'écriture : get rend la même chose avant et après le vidage
        if (vecs.length > 0 && canonicalize(doc, vecs)) text = JSON.stringify(doc);
        f.delete(doc.id); // l'ordre d'insertion suit la dernière action
        f.set(doc.id, { doc, text });
      }
    }
    // 1 bis. Écriture conditionnelle : les documents attendus, relus maintenant (le Worker ne sert rien
    // d'autre d'ici à l'écriture de la trame)
    const changed: string[] = [];
    for (const op of ops) {
      const expected: readonly { id: string; doc: Doc | null }[] = wellFormedValue(op.expect ?? []);
      if (expected.length === 0) continue;
      const now = this.colls.has(op.collection) ? await this.getMany(op.collection, expected.map((e) => e.id)) : expected.map(() => null);
      expected.forEach((e, i) => {
        if (!sameJson(now[i] ?? null, e.doc ?? null)) changed.push(e.id);
      });
    }
    if (changed.length > 0) throw new NeuroneDBError('CONFLICT', `Écriture conditionnelle refusée : ${changed.length} document(s) changé(s) depuis leur lecture`, { ids: changed });
    // 2. Collections à créer (documents simples) : seulement celles qui reçoivent des documents.
    for (const [name, f] of finals) {
      if (!this.colls.has(name) && [...f.values()].some((x) => x !== null)) await this.ensureCollection(name);
    }
    // 3. Une trame : documents, suppressions dans le delta, masques des versions des segments.
    const puts: DeltaDoc[] = [];
    const deletes: { coll: string; id: string }[] = [];
    const masks: DeltaMask[] = [];
    const plan: { name: string; c: Collection; masks: DeltaMask[]; drops: string[]; docs: Doc[] }[] = [];
    for (const [name, f] of finals) {
      const c = this.colls.get(name);
      if (c === undefined) continue; // suppressions seules dans une collection inconnue
      const m = await this.liveSegmentVersions(
        name,
        c,
        [...f.keys()].filter((id) => !c.docs.has(id)),
      );
      const drops: string[] = [];
      const docs: Doc[] = [];
      for (const [id, x] of f) {
        if (x !== null) {
          puts.push({ coll: name, id, body: x.text });
          docs.push(x.doc);
        } else if (c.docs.has(id)) {
          deletes.push({ coll: name, id });
          drops.push(id);
        }
      }
      masks.push(...m);
      plan.push({ name, c, masks: m, drops, docs });
    }
    if (puts.length === 0 && deletes.length === 0 && masks.length === 0) return;
    // Versions d'avant, pour les abonnements neighbors (une arête retirée ou déplacée compte par ses
    // anciennes extrémités) : relues seulement s'il y en a.
    const before = new Map<string, Map<string, Doc | null>>();
    for (const [name, f] of finals) {
      if (!this.followsNeighbors(name)) continue;
      const ids = [...f.keys()];
      const old = await this.getMany(name, ids);
      before.set(name, new Map(ids.map((id, i) => [id, old[i] ?? null])));
    }
    await journal.append({ puts, deletes, masks }); // QUOTA ici : rien n'est écrit (trame coupée)
    this.journalRows += puts.length + deletes.length + masks.length;
    for (const x of puts) this.journalText += x.body.length;
    // Le miroir ne change qu'une fois la transaction validée.
    for (const p of plan) {
      this.mirrorMasks(p.c, p.masks);
      for (const id of p.drops) p.c.dropDoc(id);
      for (const d of p.docs) p.c.putDoc(d);
      if (p.drops.length > 0 || p.docs.length > 0 || p.masks.length > 0) {
        // État final : supprimé, sauf s'il est réécrit dans le lot (sa nouvelle version).
        this.touch(p.name, [...[...p.drops, ...p.masks.map((m) => m.id)].map((id) => [id, null] as const), ...p.docs.map((d) => [d.id, d] as const)], before.get(p.name));
      }
    }
    try {
      if (this.deltaRows >= this.deltaMaxRows || this.journalText >= this.deltaMaxBytes || this.journalMostlyDead() || plan.some((p) => p.masks.length > 0 && this.hasReclaimable(p.c))) await this.flush();
    } catch (err) {
      throw isQuota(err) ? quotaAfterCommit(err) : err; // l'écriture est validée ; le vidage se refera
    }
  }

  /**
   * À l'ouverture, la place qu'une version d'avant laissait prise (journal surtout mort, segments
   * surtout supprimés) est rendue. Stockage plein : la base s'ouvre quand même, la place se rendra plus
   * tard.
   */
  private async reclaimAtOpen(): Promise<void> {
    try {
      if (this.journalMostlyDead() || this.journalText >= this.deltaMaxBytes) await this.flush();
      for (const [name, c] of this.colls) if (this.hasReclaimable(c)) await this.autoCompact(name);
    } catch (err) {
      await this.sweep();
      if (!isQuota(err)) throw err;
    }
  }

  /** Lignes écrites dans le journal courant (documents, suppressions, masques), mortes ou non. */
  private journalRows = 0;
  /** Texte des corps écrits dans le journal courant (caractères), morts ou non : borne haute du miroir. */
  private journalText = 0;
  /** Seuil de `journalText` au-delà duquel le delta est vidé (option `deltaMaxBytes`). */
  private deltaMaxBytes = DEFAULT_DELTA_MAX_BYTES;

  /**
   * Le journal garde chaque trame, même celle d'un document réécrit ou supprimé depuis : vidé (donc
   * remplacé par un journal vide) dès que ses lignes mortes dépassent les vivantes et `RECLAIM_ROWS`.
   */
  private journalMostlyDead(): boolean {
    const live = this.deltaRows;
    return this.journalRows - live >= Math.max(RECLAIM_ROWS, live);
  }

  /**
   * Un segment dont au moins la moitié des lignes (et `RECLAIM_ROWS`) sont masquées, ou toutes : à
   * réécrire. Un segment de masques seuls (sans document) n'en fait pas partie.
   */
  private reclaimable(c: Collection, seg: Segment): boolean {
    const dead = c.masks.get(seg.meta.id)?.size ?? 0;
    return seg.meta.docs > 0 && dead * 2 >= seg.meta.docs && (dead >= RECLAIM_ROWS || dead >= seg.meta.docs);
  }

  private hasReclaimable(c: Collection): boolean {
    return c.segments.some((seg) => this.reclaimable(c, seg));
  }

  private mirrorMasks(c: Collection, masks: DeltaMask[]): void {
    for (const m of masks) if (c.maskSet(m.seg).add(m.id, m.u, m.v, m.at)) c.deltaMasks.push({ seg: m.seg, id: m.id, u: m.u, v: m.v, at: m.at });
  }

  private get deltaRows(): number {
    let n = 0;
    for (const c of this.colls.values()) n += c.docs.size + c.deltaMasks.length;
    return n;
  }

  /**
   * Vide le delta : un nouveau segment par collection touchée (documents du delta, et masques sur les
   * segments plus anciens) et un nouveau journal vide, publiés ensemble avec `flushedSeq` ; l'ancien
   * journal est ensuite supprimé. Un crash avant la publication laisse des fichiers orphelins (purgés à
   * l'ouverture), l'ancien journal restant le journal courant.
   */
  async flush(): Promise<void> {
    const old = this.needJournal();
    if (this.deltaRows === 0 && this.journalRows === 0) return; // rien à vider, journal vide
    try {
      await this.flushDelta(old);
    } catch (err) {
      await this.sweep();
      throw err;
    }
    try {
      for (const name of this.lastFlushed) await this.autoCompact(name);
    } catch (err) {
      await this.sweep();
      throw isQuota(err) ? quotaAfterCommit(err) : err; // le vidage est publié ; seule la fusion a échoué
    }
  }

  /** Collections touchées par le dernier vidage. */
  private lastFlushed: string[] = [];

  /** Le vidage lui-même, publié, sans la compaction par niveaux qui le suit. */
  private async flushDelta(old: Journal): Promise<void> {
    const flushedSeq = old.lastSeq;
    const written = new Map<string, SegmentMeta>();
    for (const [name, c] of this.colls) {
      if (c.docs.size === 0 && c.deltaMasks.length === 0) continue;
      const dict = new Dictionary();
      const edges = new EdgeBuffer();
      const ids: string[] = [];
      const bodies: string[] = [];
      const builders = this.builders(c);
      const strip = vectorPathsOf(c.meta.indexes);
      const sorted = [...c.docs.values()].sort((a, b) => (a.id < b.id ? -1 : 1));
      for (const doc of sorted) {
        for (const b of builders) b.add(doc, ids.length); // documents rangés par id : la ligne est la position
        if (c.edges !== null) {
          const e = edgeOf(doc, c.edges);
          edges.push(dict.intern(e.from), dict.intern(e.to), e.at);
        }
        ids.push(doc.id);
        bodies.push(segmentBody(doc, c.edges, strip));
      }
      const meta = await writeSegment(this.dir, this.manifest.ring, this.body.blockBytes, { names: dict.values, edges, docIds: ids, bodies, masks: c.deltaMasks });
      meta.indexes = await this.writeIndexes(builders, (r) => r);
      if (strip.length > 0) meta.stripped = strip.map((x) => x.path);
      written.set(name, meta);
    }
    const collections = { ...this.body.collections };
    for (const [name, meta] of written) collections[name] = { ...collections[name]!, segments: [...collections[name]!.segments, meta] };
    const next = await Journal.create(this.dir, this.manifest.ring, opaqueName(), flushedSeq);
    try {
      await this.publish({ ...this.body, collections, flushedSeq, journal: next.name });
    } catch (err) {
      next.close();
      throw err;
    }
    this.journal = next;
    this.journalRows = 0;
    this.journalText = 0;
    old.close();
    this.afterFlushPublish?.();
    // L'état en mémoire suit le manifeste publié avant toute suppression : un échec plus loin ne laisse
    // pas un segment publié inconnu ici (le vidage suivant réécrirait le delta : deux versions visibles).
    for (const [name, meta] of written) {
      const c = this.colls.get(name)!;
      c.meta = collections[name]!;
      const seg = await Segment.open(this.dir, this.manifest.ring, this.cache, meta, this.nameCap);
      // seg.masks : les masques qu'il porte (déjà dans les MaskSet de la collection), gardés pour une fusion partielle.
      c.segments.push(seg);
      c.clearDelta();
    }
    this.lastFlushed = [...written.keys()];
    // Plus référencé : s'il ne part pas maintenant, il part à la prochaine ouverture (removeOrphans)
    await this.dir.remove(old.name).catch(() => {});
  }

  /**
   * Compaction par niveaux, après un vidage : niveau 0 jusqu'à `deltaMaxRows` documents, au-delà 1 plus
   * le logarithme, en base `maxSegments`, de la taille rapportée à `deltaMaxRows`. Dès qu'un niveau compte `maxSegments`
   * segments, eux seuls sont fusionnés (le résultat monte d'un niveau). Le gros segment d'un
   * chargement en masse n'est donc réécrit qu'après beaucoup d'écritures ; la compaction complète
   * reste à `compact()`. Ensuite, les segments dont la moitié des lignes sont supprimées sont réécrits.
   */
  private async autoCompact(name: string): Promise<void> {
    const c = this.colls.get(name)!;
    const fanout = Math.max(2, Math.floor(this.maxSegments));
    // Jamais sous deux vidages : un segment de vidage (au plus deltaMaxRows) reste fusionnable par niveaux
    const cap = Math.max(this.mergeMaxDocs, 2 * this.deltaMaxRows);
    // Niveau 0 : au plus deltaMaxRows documents ; niveau l ≥ 1 : (deltaMaxRows·fanout^(l-1), deltaMaxRows·fanout^l].
    // La fusion de `fanout` segments d'un niveau l ≥ 1 en passe la borne haute : son résultat monte, il
    // n'est pas refusionné au même niveau. Seul le niveau 0 se refusionne (vidages plus petits que
    // deltaMaxRows, par deltaMaxBytes), et une telle fusion réécrit au plus fanout·deltaMaxRows documents.
    const level = (seg: Segment) => (seg.meta.docs <= this.deltaMaxRows ? 0 : 1 + Math.floor(Math.log(seg.meta.docs / this.deltaMaxRows) / Math.log(fanout) - 1e-9));
    for (;;) {
      const byLevel = new Map<number, Segment[]>();
      for (const seg of c.segments) {
        // Segment clos (plus de la moitié du plafond) : plus fusionné par les niveaux. Sans cette borne,
        // les segments d'un gros chargement (fusionnés par paquets de `mergeMaxDocs`) se retrouveraient
        // au même niveau et seraient réunis en un seul au vidage suivant (décision 43).
        if (2 * seg.meta.docs > cap) continue;
        const l = level(seg);
        let list = byLevel.get(l);
        if (list === undefined) byLevel.set(l, (list = []));
        list.push(seg);
      }
      const full = [...byLevel.entries()].filter(([, list]) => list.length >= fanout).sort((a, b) => a[0] - b[0])[0];
      if (full === undefined) break;
      // Points de pause comme compact() : l'écriture qui a vidé le delta est validée et publiée, les
      // lectures servies la voient (décision 23)
      // Les plus anciens du niveau tant que leur somme tient dans le plafond : au moins deux (chacun en
      // fait au plus la moitié) ; coupé avant `fanout`, le résultat dépasse la moitié et devient clos.
      await this.mergeMembers(name, c, runsOf(full[1], cap)[0]!, undefined, this.pausePoint);
    }
    // Place des suppressions : les segments surtout masqués sont réécrits sans leurs lignes mortes,
    // avec les segments de masques seuls (sans document), dont les masques visent surtout ceux-là ; par
    // paquets d'au plus `mergeMaxDocs` lignes vivantes, un paquet par tour (un segment réécrit n'a plus
    // de masque : il n'est plus récupérable, la boucle finit).
    for (;;) {
      const doomed = c.segments.filter((seg) => this.reclaimable(c, seg));
      if (doomed.length === 0) return;
      const first = runsOf(doomed, cap, (seg) => seg.meta.docs - (c.masks.get(seg.meta.id)?.size ?? 0))[0]!;
      const maskOnly = c.segments.filter((seg) => seg.meta.docs === 0 && !doomed.includes(seg));
      await this.mergeMembers(name, c, [...first, ...maskOnly], undefined, this.pausePoint);
    }
  }

  /**
   * Fusionne ces segments en un seul, placé au rang du plus récent d'entre eux. Les versions masquées
   * sont écartées ; les masques qu'ils portent sur d'autres segments encore présents passent au
   * segment fusionné.
   */
  private async mergeMembers(name: string, c: Collection, members: Segment[], onProgress?: ProgressFn, pause?: () => Promise<void>, alter?: { indexes: IndexSpec[]; restore: ReturnType<typeof vectorPathsOf> }): Promise<void> {
    const ids = new Set(members.map((x) => x.meta.id));
    const alive = new Set(c.segments.map((x) => x.meta.id));
    const seen = new Set<string>();
    const carry = members
      .flatMap((x) => x.masks)
      .filter((m) => !ids.has(m.seg) && alive.has(m.seg) && !seen.has(m.seg + '\u0000' + m.id) && seen.add(m.seg + '\u0000' + m.id));
    const sources = members.map((seg) => ({ seg, masks: c.masks.get(seg.meta.id) }));
    const indexes = alter?.indexes ?? c.meta.indexes;
    const meta = await mergeSegments(this.dir, this.manifest.ring, this.body.blockBytes, sources, { edges: c.edges !== null, indexes, carryMasks: carry, ...(alter ? { restore: alter.restore } : {}), ...(onProgress ? { onProgress } : {}), ...(pause ? { pause } : {}) });
    // Rien de vivant ni aucun masque à porter : pas de segment, ses fichiers à peine écrits supprimés
    const empty = meta.docs === 0 && carry.length === 0;
    if (empty) for (const f of Engine.segmentFiles(meta)) this.unpublished.add(f);
    const newest = members.reduce((a, x) => Math.max(a, c.segments.indexOf(x)), -1);
    const order: (Segment | null)[] = [];
    c.segments.forEach((x, i) => {
      if (i === newest) {
        if (!empty) order.push(null); // place du segment fusionné
      } else if (!ids.has(x.meta.id)) order.push(x);
    });
    const metas = order.map((x) => (x === null ? meta : x.meta));
    const cm: CollectionMeta = { ...c.meta, indexes, segments: metas };
    try {
      await this.publish({ ...this.body, collections: { ...this.body.collections, [name]: cm } });
    } finally {
      if (empty) {
        for (const f of Engine.segmentFiles(meta)) {
          this.unpublished.delete(f);
          await this.dir.remove(f).catch(() => {});
        }
      }
    }
    const merged = empty ? null : await Segment.open(this.dir, this.manifest.ring, this.cache, meta, this.nameCap);
    if (merged !== null) merged.masks = carry.slice();
    c.meta = cm;
    c.segments = order.map((x) => x ?? merged!);
    for (const id of ids) c.masks.delete(id);
    for (const seg of members) await this.retire(seg);
  }

  /**
   * Compaction : réunit tous les segments de la collection en un seul, sans les versions masquées
   * (le delta est vidé d'abord). Mémoire bornée par des tableaux typés (8 octets par arête, 4 par
   * nœud et par segment) ; durée proportionnelle à la taille de la collection. Un crash avant la
   * publication laisse des fichiers orphelins, purgés à l'ouverture.
   *
   * Avec `maxDocs` : par paquets de segments voisins d'au plus `maxDocs` documents, chacun publié (et ses
   * sources supprimées) avant le suivant ; l'espace en plus au pic est celui d'un paquet. Un segment seul
   * sans ligne masquée est laissé tel quel : rappelée sur son résultat, la compaction n'écrit rien (une
   * compaction interrompue, par un stockage plein, se reprend ainsi). Décision 43.
   */
  async compact(collection: string, opts: { onProgress?: ProgressFn; maxDocs?: number } = {}): Promise<void> {
    const c = this.existing(collection);
    if (this.loading.has(collection)) throw new NeuroneDBError('INVALID', `Chargement en masse en cours : ${collection}`);
    if (opts.maxDocs !== undefined && !(Number.isInteger(opts.maxDocs) && opts.maxDocs >= 1)) throw new NeuroneDBError('INVALID', 'Taille maximale de fusion invalide');
    if (this.deltaRows > 0) await this.flush();
    if (c.segments.length <= 1 && c.maskCount === 0) return;
    try {
      if (opts.maxDocs === undefined) {
        await this.mergeMembers(collection, c, [...c.segments], opts.onProgress, this.pausePoint);
        c.masks = new Map();
        return;
      }
      // Paquets calculés une fois ; un membre retiré entre-temps (compaction par niveaux d'une écriture
      // servie à un point de pause) est sauté. Les masques des segments laissés tels quels restent.
      const masked = (seg: Segment) => (c.masks.get(seg.meta.id)?.size ?? 0) > 0;
      // Segment de masques seuls, laissé seul : réécrit seulement s'il porte des masques sur un segment
      // disparu (sinon, réécrit à l'identique à chaque appel)
      const stale = (seg: Segment) => seg.meta.docs === 0 && seg.masks.some((m) => !c.segments.some((x) => x.meta.id === m.seg));
      const runs = runsOf(c.segments, opts.maxDocs);
      const todo = (run: Segment[]) => {
        const g = run.filter((seg) => c.segments.includes(seg));
        return g.length >= 2 || (g.length === 1 && (masked(g[0]!) || stale(g[0]!))) ? g : null;
      };
      // Avancement de `merge` sur l'ensemble des paquets (une barre qui ne repart pas de zéro)
      const total = runs.reduce((n, run) => (todo(run) === null ? n : n + run.reduce((m, seg) => m + seg.meta.docs, 0)), 0);
      let before = 0;
      const onProgress = opts.onProgress;
      for (const run of runs) {
        const g = todo(run);
        if (g === null) continue;
        const progress: ProgressFn | undefined = onProgress && ((p) => onProgress(p.step === 'merge' ? { ...p, done: before + p.done, total } : p));
        await this.mergeMembers(collection, c, g, progress, this.pausePoint);
        before += g.reduce((m, seg) => m + seg.meta.docs, 0);
      }
    } catch (err) {
      await this.sweep();
      throw err;
    }
  }

  // ---------- parcours ----------

  private nextStamp(n: number): number {
    if (this.stamp.length < n) this.stamp = new Int32Array(n);
    if (++this.stampValue === 0x7fffffff) (this.stamp.fill(0), (this.stampValue = 1));
    return this.stampValue;
  }

  /**
   * Voisins de chaque nœud demandé dans la fenêtre : ids denses du segment, par nœud, dans l'ordre du
   * CSR (horodatage), chaque voisin une fois par nœud, sans les entrées masquées. Mêmes résultats que
   * `expand` des bancs.
   */
  private async neighborIds(seg: Segment, nodes: Int32Array, w: TimeWindow, masks?: MaskSet): Promise<number[][]> {
    const all = w[0] <= seg.meta.minKey && w[1] >= seg.meta.maxKey;
    const out: number[][] = new Array(nodes.length);
    // Nœuds traités par id croissant (localité des blocs), par lots de copies bornées.
    const order = Array.from(nodes.keys())
      .filter((k) => nodes[k]! >= 0)
      .sort((a, b) => nodes[a]! - nodes[b]! || a - b);
    let i = 0;
    while (i < order.length) {
      const batch: number[] = [];
      let entries = 0;
      while (i < order.length) {
        const u = nodes[order[i]!]!;
        const len = seg.offsets[u + 1]! - seg.offsets[u]!;
        if (batch.length > 0 && entries + len > MAX_COPY_ENTRIES) break;
        batch.push(order[i]!);
        entries += len;
        i++;
      }
      const r = await seg.ranges(batch.map((k) => nodes[k]!));
      batch.forEach((k, j) => {
        const a = r.starts[j]!;
        const b = r.starts[j + 1]!;
        let lo = a;
        if (!all) {
          let hi = b;
          while (lo < hi) {
            const mid = (lo + hi) >>> 1;
            if (r.t[mid]! < w[0]) lo = mid + 1;
            else hi = mid;
          }
        }
        // Entrées masquées de ce nœud : recherche numérique par voisin ; les horodatages d'un voisin ne
        // sont copiés qu'au premier saut (une entrée masquée n'est sautée qu'une fois).
        const skipOf = masks?.byNode.get(nodes[k]!);
        let used: Map<number, number[]> | null = null;
        const mark = this.nextStamp(seg.meta.n);
        const list: number[] = [];
        for (let x = lo; x < b; x++) {
          const t = r.t[x]!;
          if (!all && t > w[1]) break;
          const v = r.nbr[x]!;
          if (skipOf !== undefined) {
            const ats = used?.get(v) ?? skipOf.get(v);
            if (ats !== undefined) {
              const p = ats.indexOf(t);
              if (p >= 0) {
                const rest = ats.slice();
                rest.splice(p, 1);
                (used ??= new Map()).set(v, rest);
                continue;
              }
            }
          }
          if (this.stamp[v] === mark) continue;
          this.stamp[v] = mark;
          list.push(v);
        }
        out[k] = list;
      });
      r.nbr.fill(0);
      r.t.fill(0);
    }
    return out;
  }

  /**
   * Paires (nœud demandé, voisin) des arêtes de la fenêtre, dans les deux sens : dans l'ordre des
   * nœuds demandés, chaque voisin une fois par nœud. Les nœuds inconnus sont ignorés. Avec un seul
   * segment et un delta vide, les voisins d'un nœud viennent par horodatage ; sinon, segment par
   * segment, puis le delta.
   */
  async adjacent(collection: string, ids: readonly string[], window: TimeWindow = ALL_TIME): Promise<[string, string][]> {
    ids = wellFormedValue(ids);
    return unpackAdjacent(ids, await this.adjacentPacked(collection, ids, window));
  }

  /**
   * Nœuds au voisinage proche de `id` (Adamic-Adar) : pour chaque voisin commun, 1 / ln(son nombre de
   * voisins) ; un voisin de plus de SIMILAR_HUB voisins (un standard, un service) ne compte pas. Les `k`
   * meilleurs (20 par défaut, 1 000 au plus), `id` exclu, avec leur nombre de voisins communs ; sur la
   * fenêtre `window`. Retrouve par exemple un nouveau numéro qui reprend les correspondants d'un ancien.
   */
  async similarNodes(collection: string, id: string, opts: { k?: number; window?: TimeWindow } = {}): Promise<{ id: string; score: number; common: number }[]> {
    id = wellFormed(id);
    if (typeof id !== 'string') throw new NeuroneDBError('INVALID', 'similarNodes : id attendu');
    const k = Engine.limitOf(opts.k, 20, 1000, 'similarNodes');
    const window = opts.window ?? ALL_TIME;
    const first = (await this.adjacent(collection, [id], window)).map(([, v]) => v).filter((v) => v !== id);
    if (first.length === 0) return [];
    const of = new Map<string, string[]>();
    for (const [z, x] of await this.adjacent(collection, first, window)) (of.get(z) ?? of.set(z, []).get(z)!).push(x);
    const score = new Map<string, { score: number; common: number }>();
    for (const [z, xs] of of) {
      if (xs.length > SIMILAR_HUB || xs.length < 2) continue;
      const w = 1 / Math.log(xs.length);
      for (const x of xs) {
        if (x === id) continue;
        const s = score.get(x);
        if (s === undefined) score.set(x, { score: w, common: 1 });
        else (s.score += w), s.common++;
      }
    }
    return [...score.entries()]
      .map(([x, s]) => ({ id: x, score: s.score, common: s.common }))
      .sort((a, b) => b.score - a.score || (a.id < b.id ? -1 : 1))
      .slice(0, k);
  }

  /** Forme compacte d'`adjacent` (transport Worker → client) : nombre de voisins par nœud demandé, puis les voisins. */
  async adjacentPacked(collection: string, ids: readonly string[], window: TimeWindow = ALL_TIME): Promise<PackedAdjacent> {
    ids = wellFormedValue(ids);
    const c = this.edgeCollection(collection);
    checkWindow(window);
    const seg = c.single;
    if (seg !== null) {
      const lists = await this.neighborIds(seg, await seg.lookup(ids), window);
      let total = 0;
      for (const l of lists) if (l !== undefined) total += l.length;
      const flat = new Uint32Array(total);
      let at = 0;
      for (const l of lists) if (l !== undefined) for (const v of l) flat[at++] = v;
      const counts = new Uint32Array(ids.length);
      lists.forEach((l, k) => (counts[k] = l?.length ?? 0));
      return { counts, neighbors: await seg.names(flat) };
    }
    const per = await this.mergedNeighbors(c, ids, window);
    const counts = new Uint32Array(ids.length);
    const neighbors: string[] = [];
    per.forEach((set, k) => {
      counts[k] = set.size;
      for (const v of set) neighbors.push(v);
    });
    return { counts, neighbors };
  }

  /** Voisins de chaque nœud, union des segments (masques déduits) et du miroir du delta. */
  private async mergedNeighbors(c: Collection, ids: readonly string[], w: TimeWindow): Promise<Set<string>[]> {
    const per = ids.map(() => new Set<string>());
    for (const seg of c.segments) {
      if (seg.meta.edges === 0) continue;
      const lists = await this.neighborIds(seg, await seg.lookup(ids), w, c.masks.get(seg.meta.id));
      let total = 0;
      for (const l of lists) if (l !== undefined) total += l.length;
      if (total === 0) continue;
      const flat = new Uint32Array(total);
      let at = 0;
      for (const l of lists) if (l !== undefined) for (const v of l) flat[at++] = v;
      const names = await seg.names(flat);
      at = 0;
      lists.forEach((l, k) => {
        if (l !== undefined) for (let j = 0; j < l.length; j++) per[k]!.add(names[at++]!);
      });
    }
    ids.forEach((id, k) => {
      const m = c.adj.get(id);
      if (m !== undefined) for (const { v, at } of m.values()) if (at >= w[0] && at <= w[1]) per[k]!.add(v);
    });
    return per;
  }

  /**
   * Arêtes de `id` dans la fenêtre, segment par segment puis le delta, versions masquées écartées :
   * `visit(voisin, date)` une fois par arête (une boucle (id, id) une seule fois). Coût : les arêtes du
   * nœud dans la fenêtre, lues dans le CSR (bornes par dichotomie) sans relire les documents.
   */
  private async eachEdgeOf(c: Collection, id: string, w: TimeWindow, visit: (v: string, at: number, out: boolean) => void): Promise<void> {
    for (const seg of c.segments) {
      if (seg.meta.edges === 0) continue;
      const [u] = await seg.lookup([id]);
      if (u === undefined || u < 0) continue;
      // Les seules entrées de la fenêtre (la plage est triée par date : bornes par dichotomie)
      const r = await seg.rangeIn(u, w[0], w[1]);
      const bits = await seg.outEntries();
      const masks = c.masks.get(seg.meta.id);
      // Entrées masquées de u, par sens : une version retouchée ou supprimée est sautée de son côté
      const skipBy = [masks?.bySide[0].get(u), masks?.bySide[1].get(u)];
      const used = [new Map<number, number[]>(), new Map<number, number[]>()];
      const vs: number[] = [];
      const ts: number[] = [];
      const outs: boolean[] = [];
      for (let x = 0; x < r.t.length; x++) {
        const t = r.t[x]!;
        const v = r.nbr[x]!;
        const k = r.first + x;
        const out = (bits[k >>> 3]! & (1 << (k & 7))) !== 0;
        const side = out ? 0 : 1;
        const skipOf = skipBy[side];
        if (skipOf !== undefined) {
          const ats = used[side]!.get(v) ?? skipOf.get(v);
          if (ats !== undefined) {
            const p = ats.indexOf(t);
            if (p >= 0) {
              const rest = ats.slice();
              rest.splice(p, 1);
              used[side]!.set(v, rest);
              continue;
            }
          }
        }
        // Le CSR range une boucle (u, u) deux fois dans la liste de u : seule l'entrée partante compte
        if (v === u && !out) continue;
        vs.push(v);
        ts.push(t);
        outs.push(out);
      }
      r.nbr.fill(0);
      r.t.fill(0);
      const names = await seg.names(Uint32Array.from(vs));
      for (let k = 0; k < vs.length; k++) visit(names[k]!, ts[k]!, outs[k]!);
    }
    const mine = c.adj.get(id);
    if (mine !== undefined) for (const { v, at, out } of mine.values()) if (at >= w[0] && at <= w[1]) visit(v, at, out);
  }

  /**
   * Correspondants de `id` dans la fenêtre, avec pour chacun le nombre d'arêtes qui les relient, dont
   * `out` partant de `id` (il en est l'origine `from`) et `in` y arrivant, et la première et la dernière
   * date (null si elles sont toutes sans date) : le résumé des appels d'un numéro, émis et reçus, sans
   * relire les documents. Une boucle (id, id) compte une fois, partante. Triés par nombre décroissant, puis par id ;
   * au plus `limit` (1 000 par défaut, 100 000 au plus), `total` : nombre de correspondants. Exact
   * (segments, versions masquées écartées, delta).
   */
  async contacts(collection: string, id: string, opts: { window?: TimeWindow; limit?: number } = {}): Promise<{ contacts: Contact[]; total: number }> {
    id = wellFormed(id);
    const c = this.edgeCollection(collection);
    if (typeof id !== 'string') throw new NeuroneDBError('INVALID', 'contacts : id attendu');
    const w = opts.window ?? ALL_TIME;
    checkWindow(w);
    const limit = Engine.limitOf(opts.limit, 1000, 100_000, 'contacts');
    type Acc = { count: number; first: number; last: number };
    const acc = (): Acc => ({ count: 0, first: Infinity, last: -Infinity });
    const bump = (a: Acc, at: number) => {
      a.count++;
      if (at !== UNDATED) {
        if (at < a.first) a.first = at;
        if (at > a.last) a.last = at;
      }
    };
    const side = (a: Acc): ContactSide => ({ count: a.count, first: Number.isFinite(a.first) ? a.first : null, last: Number.isFinite(a.last) ? a.last : null });
    const all = new Map<string, { both: Acc; out: Acc; in: Acc }>();
    await this.eachEdgeOf(c, id, w, (v, at, out) => {
      let s = all.get(v);
      if (s === undefined) all.set(v, (s = { both: acc(), out: acc(), in: acc() }));
      bump(s.both, at);
      bump(out ? s.out : s.in, at);
    });
    const list: Contact[] = [...all].map(([v, s]) => ({ id: v, ...side(s.both), out: side(s.out), in: side(s.in) }));
    list.sort((a, b) => b.count - a.count || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    return { contacts: list.slice(0, limit), total: list.length };
  }

  /**
   * Entrées du CSR de plusieurs nœuds, chacun dans sa fenêtre : pour chaque arête, son voisin, sa date et
   * son sens, sans son id ni son document. Les arêtes d'un numéro et leurs dates en un appel, là où
   * `edgesBetween` coûte une recherche par correspondant pour retrouver les ids (décision 34).
   * `direction` : 'out' les arêtes qui partent du nœud, 'in' celles qui y arrivent, 'both' (défaut)
   * toutes. Par requête, les entrées par date croissante (sans date à la fin), puis par voisin, au plus
   * `limit` (10 000 par défaut, 1 000 000 au plus), `truncated` si elle en avait plus. Au plus 100 000
   * requêtes, et 1 000 000 d'entrées rendues par appel : au-delà, INVALID. Exact (segments, versions
   * masquées écartées, delta ; une boucle (id, id) une fois, partante). Coût : par requête, les entrées
   * de la fenêtre dans le CSR (bornes par dichotomie), sans relire les documents.
   */
  async entriesOf(collection: string, requests: readonly EntriesRequest[], opts: { direction?: Direction; limit?: number } = {}): Promise<Entries> {
    requests = wellFormedValue(requests);
    const c = this.edgeCollection(collection);
    if (!Array.isArray(requests) || requests.length > ENTRIES_REQUESTS_MAX) {
      throw new NeuroneDBError('INVALID', `entriesOf : au plus ${ENTRIES_REQUESTS_MAX} requêtes { id, window? } attendues`);
    }
    for (const r of requests) {
      if (r === null || typeof r !== 'object' || typeof r.id !== 'string') throw new NeuroneDBError('INVALID', 'entriesOf : requête { id, window? } attendue');
      if (r.window !== undefined) checkWindow(r.window);
    }
    const direction = opts.direction ?? 'both';
    if (direction !== 'out' && direction !== 'in' && direction !== 'both') throw new NeuroneDBError('INVALID', "entriesOf : direction 'out', 'in' ou 'both'");
    const limit = Engine.limitOf(opts.limit, ENTRIES_LIMIT, ENTRIES_MAX, 'entriesOf');
    // Servies dans l'ordre des ids : des nœuds voisins dans le dictionnaire et le CSR partagent leurs
    // blocs, qu'un cache trop petit pour la base ne relit plus d'une requête à l'autre (sept fois moins
    // de blocs lus pour 5 000 fenêtres sur des nœuds pris au hasard, cache de 8 Mio, base de 2 M d'arêtes).
    const order = Array.from(requests, (_, i) => i);
    order.sort((a, b) => (requests[a]!.id < requests[b]!.id ? -1 : requests[a]!.id > requests[b]!.id ? 1 : 0) || a - b);
    // Les seules entrées gardées de chaque requête (mémoire bornée par le plafond)
    const per: { vs: string[]; ts: number[]; os: boolean[] }[] = new Array(requests.length);
    const truncated = new Uint8Array(requests.length);
    let rendered = 0;
    for (const i of order) {
      const r = requests[i]!;
      const vs: string[] = [];
      const ts: number[] = [];
      const os: boolean[] = [];
      await this.eachEdgeOf(c, r.id, r.window ?? ALL_TIME, (v, t, out) => {
        if (direction !== 'both' && out !== (direction === 'out')) return;
        vs.push(v);
        ts.push(t);
        os.push(out);
      });
      // Par date (sans date, UNDATED, à la fin), puis voisin, puis les partantes d'abord
      const keep = Array.from(vs, (_, k) => k);
      keep.sort((a, b) => ts[a]! - ts[b]! || (vs[a]! < vs[b]! ? -1 : vs[a]! > vs[b]! ? 1 : 0) || Number(os[b]!) - Number(os[a]!));
      if (keep.length > limit) {
        truncated[i] = 1;
        keep.length = limit;
      }
      rendered += keep.length;
      if (rendered > ENTRIES_MAX) throw new NeuroneDBError('INVALID', `entriesOf : plus de ${ENTRIES_MAX} entrées à rendre ; réduire les fenêtres ou limit`);
      per[i] = { vs: keep.map((x) => vs[x]!), ts: keep.map((x) => ts[x]!), os: keep.map((x) => os[x]!) };
    }
    // Dans l'ordre des requêtes
    const nbr: string[] = new Array(rendered);
    const at: (number | null)[] = new Array(rendered);
    const out = new Uint8Array(rendered);
    const starts = new Uint32Array(requests.length + 1);
    let n = 0;
    for (let i = 0; i < requests.length; i++) {
      const { vs, ts, os } = per[i]!;
      for (let k = 0; k < vs.length; k++) {
        nbr[n] = vs[k]!;
        at[n] = ts[k] === UNDATED ? null : ts[k]!;
        out[n] = os[k]! ? 1 : 0;
        n++;
      }
      starts[i + 1] = n;
    }
    return { nbr, at, out, starts, truncated };
  }

  /**
   * Arêtes datées de `id` comptées par tranche de temps (toutes, ou `direction` : 'out' celles qui en
   * partent, 'in' celles qui y arrivent) : `buckets` tranches égales de [from, to]
   * (la dernière fermée), où [from, to] est la fenêtre donnée, ou à défaut la première et la dernière
   * date du nœud ; `undated` : ses arêtes sans date (hors fenêtre donnée). Exact, sans relire les
   * documents. `buckets` : de 1 à 10 000.
   */
  async histogram(collection: string, id: string, opts: { window?: TimeWindow; buckets: number; direction?: Direction }): Promise<{ from: number; to: number; counts: Uint32Array; undated: number }> {
    id = wellFormed(id);
    const c = this.edgeCollection(collection);
    if (typeof id !== 'string') throw new NeuroneDBError('INVALID', 'histogram : id attendu');
    const buckets = opts?.buckets;
    if (!Number.isInteger(buckets) || buckets < 1 || buckets > 10_000) throw new NeuroneDBError('INVALID', 'histogram : buckets entier de 1 à 10 000');
    if (opts.window !== undefined) checkWindow(opts.window);
    const direction = opts.direction ?? 'both';
    if (direction !== 'out' && direction !== 'in' && direction !== 'both') throw new NeuroneDBError('INVALID', "histogram : direction 'out', 'in' ou 'both'");
    const times: number[] = [];
    let undated = 0;
    await this.eachEdgeOf(c, id, opts.window ?? ALL_TIME, (_, at, out) => {
      if (direction !== 'both' && out !== (direction === 'out')) return;
      if (at === UNDATED) undated++;
      else times.push(at);
    });
    let from = opts.window?.[0] ?? Infinity;
    let to = opts.window?.[1] ?? -Infinity;
    if (opts.window === undefined) for (const t of times) (from = Math.min(from, t), (to = Math.max(to, t)));
    const counts = new Uint32Array(buckets);
    if (times.length === 0) return { from: Number.isFinite(from) ? from : 0, to: Number.isFinite(to) ? to : 0, counts, undated };
    const span = to - from;
    for (const t of times) counts[span > 0 ? Math.min(buckets - 1, Math.floor(((t - from) / span) * buckets)) : 0]!++;
    return { from, to, counts, undated: opts.window === undefined ? undated : 0 };
  }

  /** Nœuds atteints depuis `id` en au plus `depth` sauts dans la fenêtre (sans `id`), par ordre de découverte. */
  async neighbors(collection: string, id: string, opts: { depth?: number; window?: TimeWindow; limit?: number } = {}): Promise<string[]> {
    id = wellFormed(id);
    const c = this.edgeCollection(collection);
    const depth = opts.depth ?? 1;
    const window = opts.window ?? ALL_TIME;
    const limit = opts.limit ?? Infinity;
    if (!Number.isInteger(depth) || depth < 0) throw new NeuroneDBError('INVALID', 'Profondeur invalide');
    checkWindow(window);
    const seg = c.single;
    if (seg === null) return this.mergedBfs(c, id, depth, window, limit);
    const [start] = await seg.lookup([id]);
    if (start === undefined || start < 0 || depth === 0) return [];
    const seen = new Uint8Array(seg.meta.n);
    seen[start] = 1;
    const found: number[] = [];
    let frontier = [start];
    for (let d = 0; d < depth && frontier.length > 0 && found.length < limit; d++) {
      const lists = await this.neighborIds(seg, Int32Array.from(frontier), window);
      const next: number[] = [];
      for (const l of lists) {
        for (const v of l) {
          if (seen[v]) continue;
          seen[v] = 1;
          next.push(v);
          found.push(v);
          if (found.length >= limit) break;
        }
        if (found.length >= limit) break;
      }
      frontier = next;
    }
    return seg.names(found);
  }

  /**
   * Plus court chemin de `a` à `b` en au plus `maxDepth` sauts (4 par défaut) dans la fenêtre : la
   * suite des nœuds, extrémités comprises, ou null. Parcours bidirectionnel, niveau par niveau, du
   * côté dont la frontière a le moins d'arêtes ; seul le chemin trouvé est converti en identifiants.
   */
  async path(collection: string, a: string, b: string, opts: { maxDepth?: number; window?: TimeWindow } = {}): Promise<string[] | null> {
    a = wellFormed(a);
    b = wellFormed(b);
    const c = this.edgeCollection(collection);
    const maxDepth = opts.maxDepth ?? 4;
    const window = opts.window ?? ALL_TIME;
    if (!Number.isInteger(maxDepth) || maxDepth < 1 || maxDepth > 64) throw new NeuroneDBError('INVALID', 'path : maxDepth entre 1 et 64');
    checkWindow(window);
    if (typeof a !== 'string' || typeof b !== 'string') throw new NeuroneDBError('INVALID', 'path : identifiants attendus');
    const seg = c.single;
    if (seg !== null) {
      const [ua, ub] = await seg.lookup([a, b]);
      if (ua === undefined || ub === undefined || ua < 0 || ub < 0) return null;
      if (ua === ub) return [a];
      const found = await bidirectional<number>(
        ua,
        ub,
        maxDepth,
        (frontier) => frontier.reduce((n, u) => n + seg.offsets[u + 1]! - seg.offsets[u]!, 0),
        async (frontier) => this.neighborIds(seg, Int32Array.from(frontier), window),
      );
      return found === null ? null : seg.names(found);
    }
    if (a === b) return (await this.mergedNeighbors(c, [a], ALL_TIME))[0]!.size > 0 ? [a] : null;
    return bidirectional<string>(
      a,
      b,
      maxDepth,
      (frontier) => frontier.length,
      async (frontier) => (await this.mergedNeighbors(c, frontier, window)).map((set) => [...set]),
    );
  }

  /** Parcours en largeur par identifiants, sur l'union des segments et du delta. */
  private async mergedBfs(c: Collection, id: string, depth: number, w: TimeWindow, limit: number): Promise<string[]> {
    if (depth === 0) return [];
    const seen = new Set([id]);
    const found: string[] = [];
    let frontier = [id];
    for (let d = 0; d < depth && frontier.length > 0 && found.length < limit; d++) {
      const per = await this.mergedNeighbors(c, frontier, w);
      const next: string[] = [];
      for (const set of per) {
        for (const v of set) {
          if (seen.has(v)) continue;
          seen.add(v);
          next.push(v);
          found.push(v);
          if (found.length >= limit) break;
        }
        if (found.length >= limit) break;
      }
      frontier = next;
    }
    return found;
  }

  // ---------- documents ----------

  /** Documents de ces ids, dans le même ordre (null pour un id absent). */
  async getMany(collection: string, ids: readonly string[]): Promise<(Doc | null)[]> {
    const c = this.existing(collection);
    if (!Array.isArray(ids) || ids.some((id) => typeof id !== 'string')) throw new NeuroneDBError('INVALID', "Tableau d'ids attendu");
    ids = wellFormedValue(ids);
    const out: (Doc | null)[] = new Array(ids.length).fill(null);
    let rest: number[] = [];
    ids.forEach((id, i) => {
      const d = c.docs.get(id);
      if (d !== undefined) out[i] = structuredClone(d);
      else rest.push(i);
    });
    // Le segment le plus récent qui contient l'id décide : masquée, la version est retouchée ou supprimée.
    for (let s = c.segments.length - 1; s >= 0 && rest.length > 0; s--) {
      const seg = c.segments[s]!;
      const pos = await seg.positions(rest.map((i) => ids[i]!));
      const masks = c.masks.get(seg.meta.id);
      const hits: number[] = [];
      const next: number[] = [];
      rest.forEach((i, k) => {
        if (pos[k]! < 0) next.push(i);
        else if (masks === undefined || !masks.has(ids[i]!)) hits.push(k);
      });
      const docs = await this.materialize(c, seg, hits.map((k) => ids[rest[k]!]!), hits.map((k) => pos[k]!));
      hits.forEach((k, j) => (out[rest[k]!] = docs[j]!));
      rest = next;
    }
    return out;
  }

  /** Documents d'un segment à ces positions (leurs ids donnés), corps et champs d'arête reconstruits. */
  private async materialize(c: Collection, seg: Segment, ids: readonly string[], at: number[], view?: ScanView): Promise<Doc[]> {
    if (at.length === 0) return [];
    const bodies = await seg.bodies(at);
    let edges: ({ from: string; to: string; at: number } | null)[] = at.map(() => null);
    if (c.edges !== null) {
      const ends = view?.edges ? await view.edges(seg, at) : await seg.edgesAt(at);
      const names = await seg.names(ends.flatMap((e) => [e.src, e.dst]));
      edges = ends.map((e, j) => ({ from: names[2 * j]!, to: names[2 * j + 1]!, at: e.at }));
    }
    const docs = ids.map((id, j) => rebuild(id, bodies[j]!, c.edges, edges[j]!));
    await this.recompose(c, seg, docs, at);
    return docs;
  }

  /** Vecteurs retirés des corps de ce segment, remis depuis leur colonne (forme canonique k / 127). */
  private async recompose(c: Collection, seg: Segment, docs: Doc[], at: readonly number[]): Promise<void> {
    const stripped = seg.meta.stripped;
    if (stripped === undefined || docs.length === 0) return;
    for (const v of vectorPathsOf(c.meta.indexes)) {
      if (!stripped.includes(v.path)) continue;
      const idx = seg.indexes.get(v.key);
      if (!(idx instanceof VectorIndex)) throw new NeuroneDBError('CORRUPT', `Vecteurs ${v.path} retirés des corps sans leur index`);
      const rows = await idx.at(at);
      const row = v.dims + 1;
      docs.forEach((d, j) => {
        if (rows[j * row] === 1) setVector(d as Record<string, unknown>, v.parts, rowValue(rows, j * row, v.dims));
      });
    }
    for (const p of stripped) if (!c.meta.indexes.some((x) => x.kind === 'vector' && x.path === p)) throw new NeuroneDBError('CORRUPT', `Vecteurs ${p} retirés des corps sans leur index`);
  }

  /**
   * Parcours complet d'une collection, sans index, par pages dans l'ordre des ids (unités UTF-16) :
   * segments et delta fusionnés, versions masquées écartées. `after` : id du dernier document de la
   * page précédente (`next`, null à la fin ; rarement, une dernière page vide). Une écriture entre deux
   * pages peut y apparaître ou non : pour un export cohérent, l'hôte n'écrit pas pendant le parcours.
   */
  async scan(collection: string, q: { limit?: number; after?: string | null } = {}): Promise<{ docs: Doc[]; next: string | null }> {
    const c = this.existing(collection);
    if (typeof q?.after === 'string') q = { ...q, after: wellFormed(q.after) };
    return this.scanView(c, { segments: c.segments, masked: (seg, id) => c.masks.get(seg)?.has(id) === true, docs: c.docs }, q);
  }

  /**
   * Image figée d'une collection, pour un export cohérent : ses segments (gardés tant que l'image vit,
   * même si une compaction les remplace), ses masques et son delta, copiés maintenant. Les écritures
   * suivantes n'y apparaissent pas. À libérer par `releaseSnapshot` (sinon, à la fermeture).
   */
  openSnapshot(collection: string): number {
    const c = this.existing(collection);
    const masked = new Map<string, Set<string>>();
    for (const [seg, ms] of c.masks) masked.set(seg, new Set(ms.byId.keys()));
    const view: ScanView = { segments: [...c.segments], masked: (seg, id) => masked.get(seg)?.has(id) === true, docs: new Map(c.docs), edges: windowedEdges() };
    for (const seg of view.segments) this.retained.set(seg, (this.retained.get(seg) ?? 0) + 1);
    const id = this.nextSnapshot++;
    this.snapshots.set(id, { c, view });
    return id;
  }

  /** Une page de l'image figée `id`, comme `scan`. */
  scanSnapshot(id: number, q: { limit?: number; after?: string | null } = {}): Promise<{ docs: Doc[]; next: string | null }> {
    this.check();
    const snap = this.snapshots.get(id);
    if (snap === undefined) return Promise.reject(new NeuroneDBError('CLOSED', 'Image figée inconnue ou libérée'));
    return this.scanView(snap.c, snap.view, q);
  }

  /** Libère une image figée ; les segments remplacés entre-temps sont alors supprimés. */
  async releaseSnapshot(id: number): Promise<void> {
    const snap = this.snapshots.get(id);
    if (snap === undefined) return;
    this.snapshots.delete(id);
    for (const seg of snap.view.segments) {
      const n = (this.retained.get(seg) ?? 1) - 1;
      if (n > 0) this.retained.set(seg, n);
      else {
        this.retained.delete(seg);
        if (this.deferred.delete(seg)) await this.discardSegment(seg);
      }
    }
  }

  /** Images figées ouvertes. */
  get openSnapshots(): number {
    return this.snapshots.size;
  }

  /** Retire un segment remplacé : tout de suite, ou à la libération des images qui le gardent. */
  private async retire(seg: Segment): Promise<void> {
    if (this.retained.has(seg)) this.deferred.add(seg);
    else await this.discardSegment(seg);
  }

  /** Parcours d'une vue (la collection telle quelle, ou une image figée). */
  private async scanView(c: Collection, view: ScanView, q: { limit?: number; after?: string | null }): Promise<{ docs: Doc[]; next: string | null }> {
    if (typeof q !== 'object' || q === null) throw new NeuroneDBError('INVALID', 'scan : options invalides');
    const limit = Engine.limitOf(q.limit, 1000, 10_000, 'scan');
    const after = q.after ?? null;
    if (after !== null && typeof after !== 'string') throw new NeuroneDBError('INVALID', 'scan : after doit être un id');
    // Candidats : au plus `limit` ids visibles par segment après `after`, et ceux du delta.
    const cands: { id: string; s: number; pos: number }[] = [];
    let cut = false; // un segment a encore des ids après ses `limit` candidats
    for (let s = 0; s < view.segments.length; s++) {
      const seg = view.segments[s]!;
      let p = await seg.firstIdAfter(after);
      let taken = 0;
      while (p < seg.meta.docs && taken < limit) {
        const end = Math.min(seg.meta.docs, p + limit);
        const ids = await seg.idsAt(p, end);
        let i = 0;
        for (; i < ids.length && taken < limit; i++) {
          if (view.masked(seg.meta.id, ids[i]!)) continue;
          cands.push({ id: ids[i]!, s, pos: p + i });
          taken++;
        }
        if (taken === limit && (i < ids.length || end < seg.meta.docs)) cut = true;
        p = end;
      }
    }
    for (const id of view.docs.keys()) if (after === null || id > after) cands.push({ id, s: -1, pos: -1 });
    cands.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    const page = cands.slice(0, limit);
    for (let k = 1; k < page.length; k++) if (page[k]!.id === page[k - 1]!.id) throw new NeuroneDBError('CORRUPT', `scan : deux versions visibles de ${page[k]!.id}`);
    const out: Doc[] = new Array(page.length);
    const bySeg = new Map<number, number[]>();
    page.forEach((x, k) => {
      if (x.s < 0) out[k] = structuredClone(view.docs.get(x.id)!);
      else {
        let l = bySeg.get(x.s);
        if (l === undefined) bySeg.set(x.s, (l = []));
        l.push(k);
      }
    });
    for (const [s, ks] of bySeg) {
      const docs = await this.materialize(c, view.segments[s]!, ks.map((k) => page[k]!.id), ks.map((k) => page[k]!.pos), view);
      ks.forEach((k, j) => (out[k] = docs[j]!));
    }
    const more = cands.length > limit || cut;
    return { docs: out, next: more && page.length > 0 ? page[page.length - 1]!.id : null };
  }

  /** Collections et leurs déclarations (arêtes, index), pour un export complet. */
  collections(): CollectionInfo[] {
    this.check();
    return [...this.colls.entries()].map(([name, c]) => {
      const outdated = c.meta.indexes.flatMap((spec, i) => (spec.kind === 'ngram' && c.segments.some((seg) => (seg.meta.indexes?.[specKey(spec)] as NgramFiles | undefined)?.values === undefined) ? [i] : []));
      return { name, edges: c.edges, indexes: structuredClone(c.meta.indexes), ...(outdated.length > 0 ? { outdated } : {}) };
    });
  }

  /** Document d'id donné, ou null s'il n'existe pas. */
  async get(collection: string, id: string): Promise<Doc | null> {
    if (typeof id !== 'string') throw new NeuroneDBError('INVALID', 'Id de document invalide');
    return (await this.getMany(collection, [id]))[0]!;
  }

  // ---------- index : champ, intervalles, points ----------

  private builders(c: Collection): IndexBuilder[] {
    return c.meta.indexes.map((spec) => new IndexBuilder(spec));
  }

  /** Écrit les index annexes d'un segment ; `positionOf` : ligne d'ajout → position du document dans le segment. */
  private writeIndexes(builders: readonly IndexBuilder[], positionOf: (row: number) => number, onProgress?: ProgressFn): Promise<Record<string, SegmentIndexFiles>> {
    return writeIndexes(this.dir, this.manifest.ring, this.body.blockBytes, builders, positionOf, onProgress);
  }

  /** Parcourt tous les documents d'un segment dans l'ordre des ids (versions masquées comprises). */
  private async eachDoc(c: Collection, seg: Segment, fn: (doc: Doc, pos: number) => void, pause?: () => Promise<void>, onChunk?: (docs: number) => void): Promise<void> {
    const STEP = 4096;
    for (let a = 0; a < seg.meta.docs; a += STEP) {
      const b = Math.min(seg.meta.docs, a + STEP);
      const pos = Array.from({ length: b - a }, (_, i) => a + i);
      const ids = await seg.idsAt(a, b);
      const bodies = await seg.bodies(pos);
      let edges: ({ from: string; to: string; at: number } | null)[] = pos.map(() => null);
      if (c.edges !== null) {
        const ends = await seg.edgesAt(pos);
        const names = await seg.names(ends.flatMap((e) => [e.src, e.dst]));
        edges = ends.map((e, j) => ({ from: names[2 * j]!, to: names[2 * j + 1]!, at: e.at }));
      }
      const docs = ids.map((id, i) => rebuild(id, bodies[i]!, c.edges, edges[i]!));
      await this.recompose(c, seg, docs, pos);
      docs.forEach((d, i) => fn(d, a + i));
      onChunk?.(b - a);
      await pause?.();
    }
  }

  /**
   * Déclare un index (sans effet s'il existe déjà, déclaré de même ; INVALID s'il l'est autrement) :
   * écrit un index annexe pour chaque segment existant, puis pour chaque nouveau segment. Sur un gros
   * segment, l'index est construit en mémoire (comme un chargement en masse).
   */
  private async declareIndex(collection: string, spec: IndexSpec, onProgress?: ProgressFn): Promise<void> {
    spec = wellFormedValue(spec); // chemins, noms et valeurs filtrées comparés aux documents nettoyés
    const c = this.existing(collection);
    if (this.loading.has(collection)) throw new NeuroneDBError('INVALID', `Chargement en masse en cours : ${collection}`);
    const key = specKey(spec);
    const prev = c.meta.indexes.find((x) => specKey(x) === key);
    // Index de morceaux de mots écrit sans sa colonne des valeurs (avant la 3.0) : ses segments qui ne
    // l'ont pas sont refaits, l'index restant servi par les autres fichiers jusqu'à la publication
    const outdated = (i: number) => spec.kind === 'ngram' && (c.segments[i]!.meta.indexes?.[key] as NgramFiles | undefined)?.values === undefined;
    if (prev !== undefined) {
      if (!sameSpec(prev, spec)) throw new NeuroneDBError('INVALID', `Index ${key} déjà déclaré autrement`);
      if (!c.segments.some((_, i) => outdated(i))) return;
    }
    const redone = c.segments.map((_, i) => prev === undefined || outdated(i)); // avant la publication, qui les change
    const redo = (i: number) => redone[i]!;
    // Un vecteur indexé n'est plus dans le corps relu par la compaction et par les autres index : aucun
    // autre index ne porte sur son chemin, ni sur un chemin qui le contient ou qu'il contient
    const overlaps = (a: string, b: string) => a === b || a.startsWith(b + '.') || b.startsWith(a + '.');
    const all = [...c.meta.indexes, spec];
    const vectors = all.filter((x): x is Extract<IndexSpec, { kind: 'vector' }> => x.kind === 'vector');
    for (const x of all) {
      for (const v of vectors) {
        if (x === v) continue;
        const hit = specPaths(x).find((p) => overlaps(p, v.path));
        if (hit !== undefined && (x === spec || v === spec)) throw new NeuroneDBError('INVALID', `Index ${specKey(x)} : le chemin ${hit} touche celui de l'index de vecteurs ${v.name}`);
      }
    }
    if (spec.kind === 'vector' && c.edges !== null && [c.edges.from, c.edges.to, ...(c.edges.at !== undefined ? [c.edges.at] : [])].some((f) => overlaps(f, spec.path))) {
      throw new NeuroneDBError('INVALID', "ensureVectorIndex : pas sur un champ d'arête");
    }
    const files: SegmentIndexFiles[] = [];
    const segments = c.segments.map((seg) => ({ ...seg.meta }));
    const meta: CollectionMeta = { ...c.meta, indexes: prev === undefined ? [...c.meta.indexes, spec] : c.meta.indexes, segments };
    let exec: IndexExecutor | null = null;
    let aux = false;
    try {
      // Avancement en documents relus, par paquet de l'itération (le client espace les messages)
      const total = c.segments.reduce((n, seg, i) => n + (redo(i) ? seg.meta.docs : 0), 0);
      let done = 0;
      if (total > 0) onProgress?.({ step: 'build', done, total });
      const report = onProgress && ((n: number) => onProgress({ step: 'build', done: (done += n), total }));
      const built: (SegmentIndexFiles | null)[] = c.segments.map((seg, i) => (redo(i) ? null : seg.meta.indexes![key]!));
      const credit: number[] = c.segments.map(() => 0);
      // Segments confiables à des auxiliaires : sans arêtes ni vecteurs retirés des corps (`recompose`), les
      // seuls documents que leurs colonnes d'ids et de corps suffisent à reconstruire
      const eligible = c.edges !== null ? [] : c.segments.flatMap((seg, i) => (redo(i) && seg.meta.docs > 0 && (seg.meta.stripped?.length ?? 0) === 0 ? [i] : []));
      if (eligible.length > 0 && eligible.reduce((n, i) => n + c.segments[i]!.meta.docs, 0) >= this.indexMinDocs) {
        exec = this.indexExecutor?.({ dir: this.dir, ring: this.manifest.ring, blockBytes: this.body.blockBytes, cacheBytes: this.cacheBudget, wantSweep: () => this.wantSweep() }) ?? null;
      }
      if (exec !== null) {
        this.beginBulk(); // les fichiers d'index que les auxiliaires écrivent ne sont pas encore publiés : aucune purge avant la fin
        aux = true;
        const sources: IndexSource[] = eligible.map((i) => {
          const seg = c.segments[i]!;
          return { docs: seg.meta.docs, columns: () => seg.rawColumns(), docsFrom: (from, maxDocs, maxBytes) => seg.rawDocs(from, maxDocs, maxBytes) };
        });
        const res = await exec.build(spec, sources, { progress: (n) => report?.(n), pause: this.pausePoint });
        eligible.forEach((i, k) => {
          built[i] = res.files[k]!;
          credit[i] = res.credit[k]!;
        });
        exec.dispose(); // le pool de compression du moteur est rendu avant les segments restants
        exec = null;
      }
      for (const [i, seg] of c.segments.entries()) {
        if (built[i] !== null) continue;
        // Sur place ; un segment rendu par un auxiliaire en panne ne recompte pas les documents déjà comptés
        let skip = credit[i]!;
        const b = new IndexBuilder(spec);
        await this.eachDoc(
          c,
          seg,
          (d, pos) => b.add(d, pos),
          this.pausePoint,
          report &&
            ((n) => {
              const m = Math.min(skip, n);
              skip -= m;
              report(n - m);
            }),
        );
        built[i] = (await this.writeIndexes([b], (r) => r))[key]!;
      }
      for (const f of built) files.push(f!);
      segments.forEach((m, i) => (m.indexes = { ...(m.indexes ?? {}), [key]: files[i]! }));
      await this.publish({ ...this.body, collections: { ...this.body.collections, [collection]: meta } });
    } catch (err) {
      await exec?.cancel().catch(() => {}); // les auxiliaires ont supprimé leurs fichiers (ou sont terminés) avant la purge
      exec?.dispose();
      if (aux) {
        aux = false;
        await this.endBulk();
      }
      await this.sweep(); // fichiers d'index écrits, jamais publiés
      throw err;
    }
    c.meta = meta;
    c.forgetDeltaKeys(key);
    // Documents du delta : vecteurs sous leur forme canonique, comme ceux écrits désormais
    if (spec.kind === 'vector') for (const d of c.docs.values()) canonicalize(d, vectorPathsOf([spec]));
    for (let i = 0; i < c.segments.length; i++) {
      const seg = c.segments[i]!;
      seg.meta.indexes = segments[i]!.indexes;
      if (redo(i)) seg.indexes.set(key, await openIndex(this.dir, this.manifest.ring, this.cache, files[i]!, seg.meta.docs));
    }
    if (aux) await this.endBulk(); // purge différée : fichiers partiels d'un auxiliaire tombé en cours d'écriture
    if (prev !== undefined) await this.sweep(); // fichiers de l'index refait, plus référencés
  }

  /**
   * Index de morceaux de mots (trigrammes) des valeurs texte d'un chemin ou d'une expression (repli,
   * choix, conversions ; pas `keyed`), pliées selon `fold` : sert `query` pour `contains` (au moins
   * trois caractères), `starts` et `ends` (au moins deux), candidats revérifiés sur les documents. Un
   * seul pliage par expression. Construit en mémoire, segment par segment, comme les autres index.
   */
  async ensureNgramIndex(collection: string, path: string, opts: { fold?: Fold; onProgress?: ProgressFn } & Omit<IndexExpr, 'keyed'> = {}): Promise<void> {
    parsePath(path);
    const c = this.existing(collection);
    const { fold, fallback, pick, cast } = opts as { fold?: Fold } & IndexExpr;
    if ((opts as IndexExpr).keyed !== undefined) throw new NeuroneDBError('INVALID', 'ensureNgramIndex : pas de keyed');
    if (fold !== undefined && fold !== true && fold !== false && fold !== 'case') throw new NeuroneDBError('INVALID', "ensureNgramIndex : fold true, false ou 'case'");
    // Les champs d'une arête ne sont pas dans le corps relu par la compaction
    const edgeFields = c.edges === null ? [] : [c.edges.from, c.edges.to, ...(c.edges.at !== undefined ? [c.edges.at] : [])];
    if ([path, ...(fallback ?? [])].some((p) => edgeFields.includes(p))) throw new NeuroneDBError('INVALID', "ensureNgramIndex : pas sur un champ d'arête");
    const expr: IndexExpr | undefined =
      fallback === undefined && pick === undefined && cast === undefined
        ? undefined
        : { ...(fallback ? { fallback } : {}), ...(pick ? { pick } : {}), ...(cast ? { cast: Array.isArray(cast) ? cast : [cast] } : {}) };
    if (expr !== undefined) compileValue({ path, ...expr });
    await this.declareIndex(collection, { kind: 'ngram', path, fold: fold ?? false, ...(expr ? { expr } : {}) }, opts.onProgress);
  }

  /**
   * Index de mots des valeurs texte d'un chemin ou d'une expression (repli, choix, conversions ; pas
   * `keyed`) : mots sans accents ni majuscules, découpés comme le texte approché. Avec un index de
   * morceaux de mots sans accents ni majuscules (`fold: true`) de la même expression, sert `query` pour
   * `fuzzy` : le vocabulaire de chaque segment (gardé en mémoire à la première demande) comparé aux mots
   * de la requête. Candidats revérifiés.
   */
  async ensureWordIndex(collection: string, path: string, opts: Omit<IndexExpr, 'keyed'> & { onProgress?: ProgressFn } = {}): Promise<void> {
    parsePath(path);
    const c = this.existing(collection);
    const { fallback, pick, cast } = opts;
    if ((opts as IndexExpr).keyed !== undefined) throw new NeuroneDBError('INVALID', 'ensureWordIndex : pas de keyed');
    const edgeFields = c.edges === null ? [] : [c.edges.from, c.edges.to, ...(c.edges.at !== undefined ? [c.edges.at] : [])];
    if ([path, ...(fallback ?? [])].some((p) => edgeFields.includes(p))) throw new NeuroneDBError('INVALID', "ensureWordIndex : pas sur un champ d'arête");
    const expr: IndexExpr | undefined =
      fallback === undefined && pick === undefined && cast === undefined
        ? undefined
        : { ...(fallback ? { fallback } : {}), ...(pick ? { pick } : {}), ...(cast ? { cast: Array.isArray(cast) ? cast : [cast] } : {}) };
    if (expr !== undefined) compileValue({ path, ...expr });
    await this.declareIndex(collection, { kind: 'words', path, ...(expr ? { expr } : {}) }, opts.onProgress);
  }

  /**
   * Index géographique des points { lat, lng } d'un chemin ou d'une expression (repli, choix ; pas de
   * conversion) : tous les points de chaque document (un point, une liste, les objets choisis), ceux que
   * lit `near`. Sert `query` pour `near` sur la même expression, exactement (la distance est jugée sur
   * les coordonnées de l'index, sans relire les documents).
   */
  async ensureGeoIndex(collection: string, path: string, opts: { fallback?: string[]; pick?: ValuePick; onProgress?: ProgressFn } = {}): Promise<void> {
    parsePath(path);
    const c = this.existing(collection);
    const o = opts as IndexExpr & { fold?: unknown };
    if (o.keyed !== undefined || o.cast !== undefined || o.fold !== undefined) throw new NeuroneDBError('INVALID', 'ensureGeoIndex : ni keyed, ni cast, ni fold');
    const fallback = opts.fallback !== undefined && opts.fallback.length > 0 ? opts.fallback : undefined;
    const edgeFields = c.edges === null ? [] : [c.edges.from, c.edges.to, ...(c.edges.at !== undefined ? [c.edges.at] : [])];
    if ([path, ...(fallback ?? [])].some((p) => edgeFields.includes(p))) throw new NeuroneDBError('INVALID', "ensureGeoIndex : pas sur un champ d'arête");
    const expr: IndexExpr | undefined = fallback === undefined && opts.pick === undefined ? undefined : { ...(fallback ? { fallback } : {}), ...(opts.pick ? { pick: opts.pick } : {}) };
    if (expr !== undefined) compileValue({ path, ...expr });
    await this.declareIndex(collection, { kind: 'geo', path, ...(expr ? { expr } : {}) }, opts.onProgress);
  }

  /**
   * Retire l'index de champ (ou de morceaux de mots, `kind: 'ngram'`) de ce chemin et de cette
   * expression, quel que soit son pliage : sa déclaration, puis ses fichiers. Sans effet s'il n'existe
   * pas. Pour changer le pliage d'un index : le retirer, puis le déclarer à nouveau. `kind: 'text'` :
   * l'index plein texte de ce nom (`path` est alors son nom), pour le redéclarer sur d'autres champs.
   */
  async dropIndex(collection: string, path: string, opts: IndexExpr & { kind?: 'field' | 'ngram' | 'words' | 'geo' | 'text' | 'point' | 'vector'; discard?: boolean } = {}): Promise<boolean> {
    path = wellFormed(path);
    opts = wellFormedValue(opts);
    const c = this.existing(collection);
    if (this.loading.has(collection)) throw new NeuroneDBError('INVALID', `Chargement en masse en cours : ${collection}`);
    const { fallback, pick, cast, keyed } = opts;
    if (opts.discard !== undefined && (typeof opts.discard !== 'boolean' || opts.kind !== 'vector')) throw new NeuroneDBError('INVALID', "dropIndex : discard seulement pour kind 'vector'");
    if (opts.kind !== undefined && !['field', 'ngram', 'words', 'geo', 'text', 'point', 'vector'].includes(opts.kind)) throw new NeuroneDBError('INVALID', "dropIndex : kind 'field', 'ngram', 'words', 'geo', 'text', 'point' ou 'vector'");
    // Index texte, de points et de vecteurs : désignés par leur nom
    const probe = opts.kind === 'text' ? ({ kind: 'text', name: path, paths: [] } as IndexSpec) : opts.kind === 'point' ? ({ kind: 'point', name: path, x: '', y: '' } as IndexSpec) : opts.kind === 'vector' ? ({ kind: 'vector', name: path, path: '', dims: 1 } as IndexSpec) : {
      kind: opts.kind ?? 'field',
      path,
      fold: false,
      ...(fallback === undefined && pick === undefined && cast === undefined && keyed === undefined
        ? {}
        : { expr: { ...(fallback ? { fallback } : {}), ...(pick ? { pick } : {}), ...(cast ? { cast: Array.isArray(cast) ? cast : [cast] } : {}), ...(keyed !== undefined ? { keyed } : {}) } }),
    } as IndexSpec; // la clé ne dépend que de la sorte, du chemin et de l'expression
    const key = specKey(probe);
    const found = c.meta.indexes.find((x) => specKey(x) === key);
    if (found === undefined) return false;
    // Index de vecteurs : sa colonne est la seule copie des vecteurs des segments qui les ont retirés de
    // leurs corps. Ils y sont remis par une compaction complète, publiée avec le retrait de l'index ;
    // avec `discard`, ils sont abandonnés (seuls ceux du delta et des corps complets restent).
    if (found.kind === 'vector' && opts.discard !== true && c.segments.some((seg) => seg.meta.stripped?.includes(found.path))) {
      if (this.deltaRows > 0) await this.flush();
      const indexes = c.meta.indexes.filter((x) => specKey(x) !== key);
      try {
        await this.mergeMembers(collection, c, [...c.segments], undefined, this.pausePoint, { indexes, restore: vectorPathsOf([found]) });
      } catch (err) {
        await this.sweep();
        throw err;
      }
      c.masks = new Map();
      c.forgetDeltaKeys(key);
      return true;
    }
    const segments = c.segments.map((seg) => {
      const { [key]: _gone, ...rest } = seg.meta.indexes ?? {};
      void _gone;
      const { stripped, ...m } = seg.meta;
      const left = found.kind === 'vector' ? (stripped ?? []).filter((p) => p !== found.path) : (stripped ?? []);
      return { ...m, indexes: rest, ...(left.length > 0 ? { stripped: left } : {}) };
    });
    const meta: CollectionMeta = { ...c.meta, indexes: c.meta.indexes.filter((x) => specKey(x) !== key), segments };
    await this.publish({ ...this.body, collections: { ...this.body.collections, [collection]: meta } });
    c.meta = meta;
    c.forgetDeltaKeys(key);
    for (let i = 0; i < c.segments.length; i++) {
      const seg = c.segments[i]!;
      seg.meta.indexes = segments[i]!.indexes;
      if (segments[i]!.stripped === undefined) delete seg.meta.stripped;
      else seg.meta.stripped = segments[i]!.stripped;
      seg.indexes.delete(key);
    }
    await this.sweep();
    return true;
  }

  /**
   * Index de champ (chemin pointé `a.b` ; un tableau est indexé élément par élément), requis par
   * `find`. `fold` : textes rangés et cherchés sans accents ni majuscules (« Émilie » avec « emilie »,
   * avant « Zoé ») ; il se fixe à la déclaration.
   */
  async ensureIndex(collection: string, path: string, opts: { fold?: Fold; onProgress?: ProgressFn } & IndexExpr = {}): Promise<void> {
    await this.declareIndex(collection, this.fieldSpec(path, opts, 'ensureIndex'), opts.onProgress);
  }

  /** Index de champ décrit par un chemin et ses options (repli, expression), validé : celui d'ensureIndex. */
  private fieldSpec(path: string, opts: { fold?: Fold } & IndexExpr, what: string): Extract<IndexSpec, { kind: 'field' }> {
    if (path !== 'id') parsePath(path);
    const { fold, fallback, pick, cast, keyed } = opts;
    const expr: IndexExpr | undefined =
      fallback === undefined && pick === undefined && cast === undefined && keyed === undefined
        ? undefined
        : { ...(fallback ? { fallback } : {}), ...(pick ? { pick } : {}), ...(cast ? { cast: Array.isArray(cast) ? cast : [cast] } : {}), ...(keyed !== undefined ? { keyed } : {}) };
    if (expr === undefined) parsePath(path);
    else {
      // Validée comme une condition (même compilation que les requêtes)
      compileValue({ path, ...expr });
      if (expr.keyed !== undefined) {
        parsePath(expr.keyed);
        if (expr.pick === undefined || expr.pick.field !== undefined) throw new NeuroneDBError('INVALID', `${what} : keyed avec un pick sans field`);
      }
    }
    if (fold !== undefined && fold !== true && fold !== false && fold !== 'case') throw new NeuroneDBError('INVALID', `${what} : fold true, false ou 'case'`);
    return { kind: 'field', path, fold: fold ?? false, ...(expr ? { expr } : {}) };
  }

  /**
   * Index d'intervalles `name` (début et fin facultative, en nombres, par exemple des ms), requis par
   * `inWindow`. Un document sans début numérique n'y est pas ; sans fin (ou fin antérieure), c'est un
   * instant. Sur une collection d'arêtes, `start` peut être le champ `at` déclaré.
   */
  async ensureIntervalIndex(collection: string, name: string, fields: { start: string; end?: string; onProgress?: ProgressFn } & IntervalExpr): Promise<void> {
    checkName(name);
    parsePath(fields?.start);
    if (fields.end !== undefined) parsePath(fields.end);
    const { fallback, cast, each } = fields;
    if (each !== undefined) parsePath(each);
    const expr: IntervalExpr | undefined =
      (fallback === undefined || fallback.length === 0) && cast === undefined && each === undefined
        ? undefined
        : { ...(fallback && fallback.length > 0 ? { fallback } : {}), ...(cast ? { cast: Array.isArray(cast) ? cast : [cast] } : {}), ...(each !== undefined ? { each } : {}) };
    // Validée comme une expression de valeur (mêmes conversions que les requêtes)
    if (expr !== undefined) compileValue({ path: fields.start, ...(expr.fallback ? { fallback: expr.fallback } : {}), ...(expr.cast ? { cast: expr.cast } : {}) });
    await this.declareIndex(collection, { kind: 'interval', name, start: fields.start, ...(fields.end === undefined ? {} : { end: fields.end }), ...(expr ? { expr } : {}) }, fields.onProgress);
  }

  /**
   * Index de points `name` (deux chemins de coordonnées : `position.x`/`position.y` d'un canevas, ou
   * `geo.lng`/`geo.lat`), requis par `inBox`. Un document sans deux nombres finis n'y est pas. Les
   * coordonnées ne peuvent pas être des champs d'arête.
   */
  async ensurePointIndex(collection: string, name: string, fields: { x: string; y: string; where?: PointWhere; onProgress?: ProgressFn }): Promise<void> {
    checkName(name);
    parsePath(fields?.x);
    parsePath(fields.y);
    const where = fields.where;
    if (where !== undefined) {
      if (typeof where !== 'object' || where === null || typeof where.equals !== 'string') throw new NeuroneDBError('INVALID', "Filtre d'un index de points : { path, equals } (texte) attendu");
      parsePath(where.path);
    }
    const c = this.existing(collection);
    const e = c.edges;
    if (e !== null && [e.from, e.to, e.at].some((f) => f === fields.x || f === fields.y)) throw new NeuroneDBError('INVALID', "Coordonnées d'un index de points : pas un champ d'arête");
    await this.declareIndex(collection, { kind: 'point', name, x: fields.x, y: fields.y, ...(where !== undefined ? { where: { path: where.path, equals: where.equals } } : {}) }, fields.onProgress);
  }

  /**
   * Index de vecteurs `name` : au chemin `path`, un tableau de `dims` nombres par document (un plongement
   * calculé par l'hôte : NeuroneDB n'embarque aucun modèle). Sert `similar`. Un document sans vecteur
   * valide (autre longueur, valeur non finie, vecteur nul) n'y est pas. Rangé normalisé, en int8.
   */
  async ensureVectorIndex(collection: string, name: string, opts: { path: string; dims: number; onProgress?: ProgressFn }): Promise<void> {
    checkName(name);
    parsePath(opts?.path);
    if (!Number.isInteger(opts.dims) || opts.dims < 1 || opts.dims > MAX_DIMS) throw new NeuroneDBError('INVALID', `ensureVectorIndex : dims entier de 1 à ${MAX_DIMS}`);
    await this.declareIndex(collection, { kind: 'vector', name, path: opts.path, dims: opts.dims }, opts.onProgress);
  }

  /**
   * Index plein texte `name` sur des champs texte (chemins ; un tableau de textes compte), requis par
   * `search`. Mots découpés comme FTS5 unicode61 : minuscules, sans diacritiques.
   */
  async ensureTextIndex(collection: string, name: string, paths: string[], opts: { onProgress?: ProgressFn } = {}): Promise<void> {
    checkName(name);
    if (!Array.isArray(paths) || paths.length === 0) throw new NeuroneDBError('INVALID', "Index texte : au moins un chemin de champ");
    for (const p of paths) parsePath(p);
    await this.declareIndex(collection, { kind: 'text', name, paths: [...paths] }, opts.onProgress);
  }

  /**
   * Documents qui contiennent tous les mots du texte (index `name`, `ensureTextIndex`), le dernier
   * pouvant n'être qu'un début de mot (`prefix`, par défaut ; deux lettres au moins). Sans pertinence
   * (BM25 : P3). Le mot le plus rare (compté sans lecture) mène la recherche : sa plage de l'index est
   * lue en flux et chaque document est revérifié sur tous les mots ; la mémoire est bornée par une page,
   * un mot fréquent coûte du temps de lecture, pas de mémoire. Ordre : par id si le mot qui mène est
   * entier ; par (mot trouvé, id) si c'est le début de mot, et un document dont deux mots commencent par
   * ce début peut alors ressortir d'une page à l'autre. Pagination : `after` ← `next` (`limit` 100).
   */
  async search(collection: string, name: string, text: string, q: { limit?: number; after?: string | null; prefix?: boolean; rank?: boolean } = {}): Promise<{ docs: Doc[]; next: string | null; scores?: number[]; partial?: true }> {
    name = wellFormed(name);
    text = wellFormed(text);
    const c = this.existing(collection);
    const spec = this.spec(c, 'text', (s) => s.name === name, `search ${name}`);
    const limit = Engine.limitOf(q.limit, 100, 10_000, 'search');
    if (typeof text !== 'string') throw new NeuroneDBError('INVALID', 'search : texte attendu');
    const terms = tokenize(text);
    if (terms.length === 0) return { docs: [], next: null };
    const last = terms[terms.length - 1]!;
    const prefix = q.prefix !== false && last.length >= 2;
    const exact = prefix ? terms.slice(0, -1) : terms;
    const paths = spec.paths.map(parsePath);
    const accept = (d: Doc) => {
      const words = wordsOf(d, paths);
      const set = new Set(words);
      return exact.every((t) => set.has(t)) && (!prefix || words.some((w) => w.startsWith(last)));
    };
    const key = specKey(spec);
    // Plages candidates, comptées sur tous les segments (deux recherches dichotomiques chacune).
    const ranges: { lo: string; hi: string; word: (w: string) => boolean; n: number }[] = exact.map((t) => ({ lo: t + '\u0000', hi: t + '\u0001', word: (w: string) => w === t, n: 0 }));
    if (prefix) ranges.push({ lo: last, hi: last + '\uffff', word: (w: string) => w.startsWith(last), n: 0 });
    for (const seg of c.segments) {
      const idx = seg.indexes.get(key);
      if (!(idx instanceof SortedIndex)) throw new NeuroneDBError('CORRUPT', `Index ${key} manquant dans un segment`);
      for (const r of ranges) r.n += (await idx.lowerBound(r.hi)) - (await idx.lowerBound(r.lo));
    }
    const lead = ranges.reduce((a, b) => (b.n < a.n ? b : a));
    const deltaKeys = (d: Doc) =>
      wordsOf(d, paths)
        .filter(lead.word)
        .map((w) => w + '\u0000' + d.id);
    if (q.rank === true) {
      const df = new Map(exact.map((t, i) => [t, ranges[i]!.n]));
      return this.rankedSearch(collection, c, key, { lead, deltaKeys, accept, paths, exact, last: prefix ? last : null, df }, limit, q.after ?? null, JSON.stringify([name, text, prefix]));
    }
    return this.scanRange(collection, c, key, deltaKeys, () => lead.lo, lead.hi, q.after, limit, accept);
  }

  /** Liste classée de la dernière recherche `rank` paginée, pour sa page suivante. */
  private keptRank: { collection: string; key: string; stamp: number; ids: string[]; scores: number[]; partial: boolean } | null = null;

  /**
   * Recherche classée par BM25 (k1 = 1,2, b = 0,75), sur des mots distincts : un mot compte une fois par
   * document, la longueur d'un document est son nombre de mots distincts (index texte), la longueur
   * moyenne celle des segments (clés de l'index ÷ documents), la fréquence d'un mot comptée dans l'index
   * sans le lire. Candidats : ceux du mot le plus rare, par leurs ids (sans relire), au plus RANK_MAX ;
   * au-delà, le classement porte sur les RANK_MAX premiers dans l'ordre de l'index (`partial`). Chaque
   * candidat est relu, revérifié et noté ; le mot complété d'un début de mot compte par sa propre rareté
   * (le plus rare des mots du document qui le complètent). Pages : `next` est un rang (`#n`), la liste
   * classée est gardée tant que la collection ne change pas, recalculée à l'identique sinon.
   */
  private async rankedSearch(
    collection: string,
    c: Collection,
    key: string,
    s: { lead: { lo: string; hi: string }; deltaKeys: (d: Doc) => string[]; accept: (d: Doc) => boolean; paths: string[][]; exact: string[]; last: string | null; df: Map<string, number> },
    limit: number,
    after: string | null,
    what: string,
  ): Promise<{ docs: Doc[]; next: string | null; scores: number[]; partial?: true }> {
    let offset = 0;
    if (after !== null) {
      if (typeof after !== 'string' || !/^#\d+$/.test(after)) throw new NeuroneDBError('INVALID', 'Curseur invalide');
      offset = Number(after.slice(1));
    }
    const stamp = this.stamps.get(collection) ?? 0;
    const kept = this.keptRank;
    this.keptRank = null;
    let ranked = kept !== null && kept.collection === collection && kept.key === what && kept.stamp === stamp ? kept : null;
    if (ranked === null) {
      // Candidats : les ids du mot meneur, sans relire les documents
      const ids = new Set<string>();
      let partial = false;
      for (let cursor: string | null = null; ; ) {
        const r = await this.scanRange(collection, c, key, s.deltaKeys, () => s.lead.lo, s.lead.hi, cursor, 10_000, () => true, undefined, { ids: true });
        for (const d of r.docs) ids.add(d as unknown as string);
        if (ids.size > RANK_MAX) {
          partial = true;
          break;
        }
        if ((cursor = r.next) === null) break;
      }
      const cands = [...ids].slice(0, RANK_MAX);
      // Taille de la collection et longueur moyenne d'un document (mots distincts), par les segments
      let n = c.docs.size - c.maskCount;
      let keys = 0;
      let segDocs = 0;
      for (const seg of c.segments) {
        n += seg.meta.docs;
        segDocs += seg.meta.docs;
        const idx = seg.indexes.get(key);
        if (idx instanceof SortedIndex) keys += idx.count;
      }
      const total = Math.max(1, n);
      const avgdl = segDocs > 0 && keys > 0 ? keys / segDocs : 1;
      const idf = (df: number) => Math.log(1 + (total - df + 0.5) / (df + 0.5));
      const dfOf = async (w: string): Promise<number> => {
        let df = s.df.get(w);
        if (df === undefined) {
          df = 0;
          for (const seg of c.segments) {
            const idx = seg.indexes.get(key);
            if (idx instanceof SortedIndex) df += (await idx.lowerBound(w + '\u0001')) - (await idx.lowerBound(w + '\u0000'));
          }
          s.df.set(w, df);
        }
        return df;
      };
      const scored: { id: string; score: number }[] = [];
      for (let i = 0; i < cands.length; i += 1000) {
        const chunk = cands.slice(i, i + 1000);
        const docs = await this.getMany(collection, chunk);
        for (const d of docs) {
          if (d === null || !s.accept(d)) continue;
          const words = wordsOf(d, s.paths);
          const norm = (BM25_K1 + 1) / (1 + BM25_K1 * (1 - BM25_B + (BM25_B * words.length) / avgdl));
          let weight = 0;
          for (const t of s.exact) weight += idf(await dfOf(t));
          if (s.last !== null) {
            let best = 0;
            for (const w of words) if (w.startsWith(s.last)) best = Math.max(best, idf(await dfOf(w)));
            weight += best;
          }
          scored.push({ id: d.id, score: weight * norm });
        }
      }
      scored.sort((a, b) => b.score - a.score || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
      ranked = { collection, key: what, stamp, ids: scored.map((x) => x.id), scores: scored.map((x) => x.score), partial };
    }
    const ids = ranked.ids.slice(offset, offset + limit);
    const next = offset + limit < ranked.ids.length ? `#${offset + limit}` : null;
    if (next !== null) this.keptRank = ranked;
    const docs = (await this.getMany(collection, ids)).filter((d): d is Doc => d !== null);
    return { docs, next, scores: ranked.scores.slice(offset, offset + limit), ...(ranked.partial ? { partial: true as const } : {}) };
  }

  /**
   * Documents les plus proches d'un vecteur (cosinus), par l'index de vecteurs `name` : `k` (10 par
   * défaut, 1 000 au plus), du plus proche au plus lointain, `scores` alignés (de -1 à 1). Préfiltre :
   * `among` (ces ids) et `where` (une requête, ses SIMILAR_WHERE_MAX premiers ids ; au-delà, `partial`),
   * intersectés s'ils sont donnés tous deux ; sans eux, toute la collection. Les lignes des segments
   * sont notées en int8 (une lecture par segment, ou celles des candidats seulement), les documents du
   * delta en flottants ; les SIMILAR_RERANK × k meilleurs (plus les versions masquées d'un segment)
   * sont relus et renotés en flottants, versions masquées écartées.
   */
  async similar(collection: string, name: string, vector: ArrayLike<number>, opts: { k?: number; among?: string[]; where?: QueryExpr } = {}): Promise<{ ids: string[]; scores: number[]; partial?: true }> {
    name = wellFormed(name);
    opts = wellFormedValue(opts);
    const c = this.existing(collection);
    const spec = this.spec(c, 'vector', (x) => x.name === name, `similar ${name}`);
    const k = Engine.limitOf(opts.k, 10, 1000, 'similar');
    const dims = spec.dims;
    const q = readVector(vector, dims);
    if (q === null) throw new NeuroneDBError('INVALID', `similar : vecteur de ${dims} nombres finis non tous nuls attendu`);
    const qi = new Int8Array(dims);
    for (let i = 0; i < dims; i++) qi[i] = Math.round(q[i]! * 127);
    const parts = parsePath(spec.path);
    // Préfiltre
    let filter: Set<string> | null = null;
    let partial = false;
    if (opts.among !== undefined) {
      if (!Array.isArray(opts.among) || !opts.among.every((x) => typeof x === 'string') || opts.among.length > MAX_ID_IN) throw new NeuroneDBError('INVALID', `similar : among, ${MAX_ID_IN} ids au plus`);
      filter = new Set(opts.among);
    }
    if (opts.where !== undefined) {
      const found = new Set<string>();
      for (let after: string | null = null; ; ) {
        const page: { ids: string[]; next: string | null } = await this.query(collection, opts.where, { limit: 100_000, after });
        for (const id of page.ids) if (filter === null || filter.has(id)) found.add(id);
        if (found.size >= SIMILAR_WHERE_MAX && page.next !== null) {
          partial = true;
          break;
        }
        if ((after = page.next) === null) break;
      }
      filter = found;
    }
    if (filter !== null && filter.size === 0) return { ids: [], scores: [] };
    // Notes approchées (int8) : les meilleures de chaque segment, versions masquées comprises
    const key = specKey(spec);
    const keep = SIMILAR_RERANK * k;
    const pool = new Map<string, number>();
    for (const seg of c.segments) {
      const idx = seg.indexes.get(key);
      if (!(idx instanceof VectorIndex)) throw new NeuroneDBError('CORRUPT', `Index ${key} manquant dans un segment`);
      const masks = c.masks.get(seg.meta.id);
      const best = new TopK(keep + (masks?.size ?? 0));
      const row = dims + 1;
      // Positions retenues par le préfiltre (null : toutes)
      let marked: Uint8Array | null = null;
      let found: number[] = [];
      if (filter !== null) {
        const ids = [...filter];
        for (let i = 0; i < ids.length; i += 4096) for (const p of await seg.positions(ids.slice(i, i + 4096))) if (p >= 0) found.push(p);
        found.sort((x, y) => x - y);
        // Beaucoup de lignes : la colonne lue dans l'ordre, les lignes retenues seules notées (des lectures
        // ligne à ligne, au hasard, débordent le cache dès que la colonne est plus grande que lui)
        if (found.length > idx.count / SIMILAR_SCAN_SHARE) {
          marked = new Uint8Array(idx.count);
          for (const p of found) marked[p] = 1;
          found = [];
        }
      }
      if (filter !== null && marked === null) {
        for (let i = 0; i < found.length; i += 4096) {
          const part = found.slice(i, i + 4096);
          const rows = await idx.at(part);
          part.forEach((p, j) => {
            if (rows[j * row] === 1) best.add(dotRow(rows, j * row, qi, dims), p);
          });
        }
      } else {
        for (let a = 0; a < idx.count; a += 4096) {
          const b = Math.min(idx.count, a + 4096);
          const rows = await idx.range(a, b);
          for (let j = 0; j < b - a; j++) if (rows[j * row] === 1 && (marked === null || marked[a + j] === 1)) best.add(dotRow(rows, j * row, qi, dims), a + j);
        }
      }
      // Renotation : cosinus exact de la ligne de chaque candidat (la colonne est la seule copie du
      // vecteur), versions masquées écartées : il reste la version courante de chaque document
      const picked = best.items().map((x) => x.pos).sort((x, y) => x - y);
      if (picked.length === 0) continue;
      const ids = await seg.idsAtPositions(picked);
      const rows = await idx.at(picked);
      ids.forEach((id, j) => {
        if (!masks?.has(id) && rows[j * row] === 1) pool.set(id, cosineRow(rows, j * row, q, dims));
      });
    }
    // Le delta : noté comme une ligne de segment (vecteur quantifié), même note avant et après le vidage
    const one = new Int8Array(dims + 1);
    for (const d of c.docs.values()) {
      if (filter !== null && !filter.has(d.id)) continue;
      if (quantize(valueAt(d, parts), dims, one, 0)) pool.set(d.id, cosineRow(one, 0, q, dims));
    }
    const scored = [...pool].map(([id, score]) => ({ id, score }));
    scored.sort((a, b) => b.score - a.score || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    const top = scored.slice(0, k);
    return { ids: top.map((x) => x.id), scores: top.map((x) => x.score), ...(partial ? { partial: true as const } : {}) };
  }

  private spec<K extends IndexSpec['kind']>(c: Collection, kind: K, match: (s: Extract<IndexSpec, { kind: K }>) => boolean, what: string): Extract<IndexSpec, { kind: K }> {
    const s = c.meta.indexes.find((x): x is Extract<IndexSpec, { kind: K }> => x.kind === kind && match(x as Extract<IndexSpec, { kind: K }>));
    if (s === undefined) throw new NeuroneDBError('INVALID', `${what} : index non déclaré`);
    return s;
  }

  /**
   * Lit, dans l'ordre des clés, un index trié sur [lo, hi) (borne basse propre à chaque source :
   * `loOf(segment)`, `loOf(null)` pour le miroir du delta), versions masquées écartées, et remplit une
   * page de `limit` documents acceptés par `accept`. Avance par tranches, toujours après la dernière
   * clé lue. `next` : dernière clé rendue (à repasser en `after`), null à la fin.
   */
  private async scanRange(
    collection: string,
    c: Collection,
    key: string,
    deltaKeys: (doc: Doc) => string[],
    loOf: (seg: Segment | null) => string,
    hi: string,
    after: string | null | undefined,
    limit: number,
    accept: (doc: Doc) => boolean,
    /** Clés à ajouter hors de la plage, par segment (intervalles longs gardés à part). */
    extraKeys?: (seg: Segment) => string[],
    /**
     * Clés gardées (valeur exacte) ; `ids` : rend les ids sans relire les documents ; `sortedDelta` :
     * les clés du delta ne dépendent que de l'index (index de champ), gardées triées entre deux écritures.
     */
    only?: { keep?: (key: string) => boolean; ids?: boolean; sortedDelta?: boolean },
  ): Promise<{ docs: Doc[]; next: string | null }> {
    if (after !== undefined && after !== null && typeof after !== 'string') throw new NeuroneDBError('INVALID', 'Curseur invalide');
    let cursor = after ?? null;
    const out: Doc[] = [];
    const keep = only?.keep ?? (() => true);
    const seen = new Set<string>();
    const chunk = Math.max(64, limit);
    const lower = (seg: Segment | null) => {
      const lo = loOf(seg);
      return cursor !== null && cursor + '\u0000' > lo ? cursor + '\u0000' : lo;
    };
    for (;;) {
      const keys: string[] = [];
      let complete = true; // aucune source tronquée à `chunk` clés
      for (const seg of c.segments) {
        const idx = seg.indexes.get(key);
        if (!(idx instanceof SortedIndex)) throw new NeuroneDBError('CORRUPT', `Index ${key} manquant dans un segment`);
        const masks = c.masks.get(seg.meta.id);
        if (extraKeys !== undefined) for (const k of extraKeys(seg)) if ((cursor === null || k > cursor) && k < hi && !masks?.has(idOfKey(k))) keys.push(k);
        const lo = lower(seg);
        if (lo >= hi) continue;
        let p = await idx.lowerBound(lo);
        // Fin de la plage par dichotomie : une plage étroite (une valeur d'un `in`) ne décode que ses clés
        const end = await idx.lowerBound(hi);
        let taken = 0;
        scan: while (p < end) {
          const part = await idx.read(p, Math.min(end, p + chunk));
          p += part.length;
          for (const k of part) {
            if (k >= hi) break scan;
            if (masks?.has(idOfKey(k))) continue;
            keys.push(k);
            if (++taken >= chunk) {
              complete = false;
              break scan;
            }
          }
        }
      }
      const dlo = lower(null);
      if (only?.sortedDelta === true) {
        const sorted = c.deltaKeysSorted(key, deltaKeys);
        for (let i = lowerBoundOf(sorted, dlo); i < sorted.length && sorted[i]! < hi; i++) keys.push(sorted[i]!);
      } else for (const doc of c.docs.values()) for (const k of deltaKeys(doc)) if (k >= dlo && k < hi) keys.push(k);
      keys.sort();
      if (keys.length === 0) return { docs: out, next: null };
      // Une source tronquée : seules les `chunk` premières clés fusionnées sont sûres.
      const slice = complete ? keys : keys.slice(0, chunk);
      const page = slice.filter(keep);
      if (only?.ids === true) {
        // Clés des segments déjà filtrées par les masques, celles du delta tirées de ses documents :
        // chacune désigne la version courante, sans relecture.
        for (const k of page) {
          const id = idOfKey(k);
          if (seen.has(id)) continue;
          seen.add(id);
          out.push(id as unknown as Doc);
          if (out.length >= limit) return { docs: out, next: k };
        }
        if (complete) return { docs: out, next: null };
        cursor = slice.at(-1)!;
        continue;
      }
      const ids = [...new Set(page.map(idOfKey))];
      const got = new Map<string, Doc | null>();
      (await this.getMany(collection, ids)).forEach((d, i) => got.set(ids[i]!, d));
      for (const k of page) {
        const id = idOfKey(k);
        if (seen.has(id)) continue;
        const d = got.get(id);
        if (d === null || d === undefined || !accept(d)) continue;
        seen.add(id);
        out.push(d);
        if (out.length >= limit) return { docs: out, next: k };
      }
      if (complete) return { docs: out, next: null };
      cursor = slice.at(-1)!;
    }
  }

  private static limitOf(limit: number | undefined, def: number, max: number, what: string): number {
    const l = limit ?? def;
    if (!Number.isInteger(l) || l < 1 || l > max) throw new NeuroneDBError('INVALID', `${what} : limit entre 1 et ${max}`);
    return l;
  }

  /**
   * Documents dont le champ indexé satisfait la condition, triés par (valeur, id) : égalité
   * (`{ where: { pays: 'FR' } }`), une valeur parmi plusieurs (`{ where: { pays: { in: ['FR', 'BE'] } } }`,
   * 10 000 valeurs au plus) ou intervalle (`{ where: { date: { gte, lt } } }`), un seul champ,
   * déclaré par `ensureIndex` (sinon INVALID). `limit` : 100 par défaut, 10 000 au plus. `next` :
   * curseur à passer en `after` pour la page suivante, null à la fin. Un document dont un tableau a
   * plusieurs éléments dans l'intervalle (ou plusieurs des valeurs de `in`) peut ressortir d'une page à l'autre.
   */
  async find(collection: string, q: { where: Record<string, Condition>; limit?: number; after?: string | null }): Promise<{ docs: Doc[]; next: string | null }> {
    const limit = Engine.limitOf(q?.limit, 100, 10_000, 'find');
    q = wellFormedValue(q);
    const { docs, next } = await this.findKeys(collection, q, limit, false, 'find');
    return { docs, next };
  }

  /**
   * Ids des documents dont le champ indexé est égal à une valeur, ou à l'une des valeurs de `in`, sans
   * relire les documents ; triés par (valeur, id). `limit` : 1 000 par défaut, 100 000 au plus ;
   * `next` comme `find`. Un intervalle est refusé (INVALID) : sa vérification demande les documents.
   */
  async findIds(collection: string, q: { where: Record<string, Condition>; limit?: number; after?: string | null }): Promise<{ ids: string[]; next: string | null }> {
    const limit = Engine.limitOf(q?.limit, 1000, 100_000, 'findIds');
    q = wellFormedValue(q);
    const { docs, next } = await this.findKeys(collection, q, limit, true, 'findIds');
    return { ids: docs as unknown as string[], next };
  }

  /**
   * Ids des documents qui satisfont une requête composée (`QueryExpr` : et, ou, non, conditions sur des
   * champs ; src/planner/query.ts), dans l'ordre des ids, une page de `limit` (1 000 par défaut,
   * 100 000 au plus) après `after` ; `next` pour la suivante (null à la fin). Planificateur : les
   * égalités, `in` et intervalles sur un champ indexé (`ensureIndex`) donnent des candidats par l'index
   * (intersection pour `et`, union pour `ou` si toutes ses branches en donnent) ; les candidats sont
   * revérifiés sur le document quand l'index ne suffit pas à conclure (pliage différent, autres
   * conditions). Sans candidats (`non`, conditions non indexées seules), la collection est parcourue.
   */
  async query(
    collection: string,
    expr: QueryExpr,
    opts: { limit?: number; after?: string | null; indexOnly?: boolean } = {},
  ): Promise<{ ids: string[]; next: string | null; unplanned?: true }> {
    const c = this.existing(collection);
    expr = wellFormedValue(expr);
    const compiled = compileQuery(expr);
    const limit = Engine.limitOf(opts.limit, 1000, 100_000, 'query');
    const after = opts.after ?? null;
    if (after !== null && typeof after !== 'string') throw new NeuroneDBError('INVALID', 'query : after doit être un id');
    // La page suivante d'une même requête reprend les candidats de la précédente, tant que la collection
    // n'a pas changé : le plan n'est pas refait à chaque page
    const key = JSON.stringify(expr);
    const stamp = this.stamps.get(collection) ?? 0;
    const kept = this.keptPlan;
    this.keptPlan = null;
    let plan: { sorted: string[]; exact: boolean } | null;
    const known = this.lastAnswer;
    if (after !== null && kept !== null && kept.collection === collection && kept.key === key && kept.stamp === stamp) plan = kept;
    else if (known !== null && known.collection === collection && known.key === key && known.stamp === stamp) plan = { sorted: known.sorted, exact: true };
    else {
      const p = await this.planQuery(collection, c, compiled);
      if (p !== null && p.bySeg !== undefined) {
        // Réponse rangée par segment (index de texte) : exacte (vérifiée sur les valeurs de l'index), ou
        // candidats vérifiés depuis leur position, dans l'ordre des blocs, sans chercher leurs positions
        // par leurs ids ; gardée pour les pages suivantes et un ensemble d'ids
        const answer = p.exact ? { sorted: [...p.ids].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)), hits: p.bySeg, segments: [...c.segments] } : await this.verifyAt(c, compiled, p.ids, p.bySeg);
        this.lastAnswer = { collection, key, stamp, ...answer };
        plan = { sorted: answer.sorted, exact: true };
      } else plan = p === null ? null : { sorted: [...p.ids].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)), exact: p.exact };
    }
    // Sans candidats des index, la collection serait relue : refusé si l'appelant le demande
    if (plan === null && opts.indexOnly === true) return { ids: [], next: null, unplanned: true };
    const out: string[] = [];
    if (plan !== null) {
      const all = plan.sorted;
      let from = 0;
      if (after !== null) {
        let hi = all.length;
        while (from < hi) {
          const mid = (from + hi) >> 1;
          if (all[mid]! <= after) from = mid + 1;
          else hi = mid;
        }
      }
      const keep = (next: string | null) => {
        if (next !== null) this.keptPlan = { collection, key, stamp, sorted: all, exact: plan.exact };
      };
      if (plan.exact) {
        const page = all.slice(from, from + limit);
        const next = all.length - from > limit ? page[page.length - 1]! : null;
        keep(next);
        return { ids: page, next };
      }
      const cands = all.slice(from);
      for (let i = 0; i < cands.length && out.length <= limit; i += 1000) {
        const chunk = cands.slice(i, i + 1000);
        const docs = await this.getMany(collection, chunk);
        docs.forEach((d) => {
          if (d !== null && matchesQuery(d, compiled)) out.push(d.id);
        });
      }
    } else {
      for (let from: string | null = after; out.length <= limit; ) {
        const page = await this.scan(collection, { limit: 10_000, after: from });
        for (const d of page.docs) if (matchesQuery(d, compiled)) out.push(d.id);
        if ((from = page.next) === null) break;
      }
    }
    const page = out.slice(0, limit);
    const next = out.length > limit ? page[page.length - 1]! : null;
    if (plan !== null && next !== null) this.keptPlan = { collection, key, stamp, sorted: plan.sorted, exact: plan.exact };
    return { ids: page, next };
  }

  /**
   * Vérifie sur leurs documents des candidats rangés par segment (`bySeg`, versions courantes hors delta),
   * relus depuis leur position par paquets, dans l'ordre des positions ; le delta prime (ses documents sont
   * revérifiés tels quels). Rend les ids qui satisfont la requête, triés, et leurs versions par segment.
   */
  private async verifyAt(c: Collection, q: Compiled, cands: Set<string>, bySeg: SegmentHits): Promise<VerifiedAnswer> {
    const out: string[] = [];
    const hits: SegmentHits = new Map();
    for (const [seg, cand] of bySeg) {
      const kept: { ids: string[]; at: number[] } = { ids: [], at: [] };
      for (let i = 0; i < cand.at.length; i += VERIFY_BATCH) {
        const ids: string[] = [];
        const at: number[] = [];
        for (let k = i; k < Math.min(cand.at.length, i + VERIFY_BATCH); k++) {
          if (c.docs.has(cand.ids[k]!)) continue;
          ids.push(cand.ids[k]!);
          at.push(cand.at[k]!);
        }
        (await this.materialize(c, seg, ids, at)).forEach((d, k) => {
          if (!matchesQuery(d, q)) return;
          kept.ids.push(ids[k]!);
          kept.at.push(at[k]!);
          out.push(ids[k]!);
        });
      }
      if (kept.ids.length > 0) hits.set(seg, kept);
    }
    for (const id of cands) {
      const d = c.docs.get(id);
      if (d !== undefined && matchesQuery(d, q)) out.push(id);
    }
    out.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    return { sorted: out, hits, segments: [...c.segments] };
  }

  /**
   * Candidats d'une requête par les index de champ : null si l'index n'en donne pas (le parcours
   * décide) ; `exact` si ces candidats sont exactement les réponses, sans revérification.
   */
  private async planQuery(collection: string, c: Collection, q: Compiled, needExact = false): Promise<{ ids: Set<string>; exact: boolean; bySeg?: SegmentHits } | null> {
    if (q.kind === 'and') {
      // La branche la plus étroite d'abord, par le compte de son index (sans le lire) ; une branche bien
      // plus large que les candidats trouvés n'est pas lue, ils sont revérifiés (sauf réponse exacte exigée).
      // Une branche après l'autre : le cache ne sert qu'une lecture à la fois.
      const sized: { x: Compiled; size: number | null }[] = [];
      for (const x of q.children) sized.push({ x, size: await this.leafSize(c, x) });
      sized.sort((a, b) => (a.size ?? Infinity) - (b.size ?? Infinity));
      let ids: Set<string> | null = null;
      let exact = true;
      for (const { x, size } of sized) {
        if (!needExact && ids !== null && size !== null && ids.size <= PLAN_VERIFY_MAX && size > PLAN_SKIP_RATIO * ids.size) {
          exact = false;
          continue;
        }
        const p = await this.planQuery(collection, c, x, needExact);
        if (p === null) {
          exact = false;
          continue;
        }
        exact &&= p.exact;
        if (ids === null) ids = p.ids;
        else {
          const [small, large]: [Set<string>, Set<string>] = ids.size <= p.ids.size ? [ids, p.ids] : [p.ids, ids];
          const both = new Set<string>();
          for (const id of small) if (large.has(id)) both.add(id);
          ids = both;
        }
      }
      return ids === null ? null : { ids, exact };
    }
    if (q.kind === 'or') {
      const plans: { ids: Set<string>; exact: boolean }[] = [];
      for (const x of q.children) {
        const p = await this.planQuery(collection, c, x, needExact);
        if (p === null) return null;
        plans.push(p);
      }
      const ids = new Set<string>();
      for (const p of plans) for (const id of p.ids) ids.add(id);
      return { ids, exact: plans.every((p) => p.exact) };
    }
    if (q.kind === 'not') {
      // Le complément d'une réponse exacte : tous les ids vivants, sauf elle (sans relire les documents)
      const p = await this.planQuery(collection, c, q.child, true);
      if (p === null || !p.exact) return null;
      const ids = await this.liveIds(c);
      for (const id of p.ids) ids.delete(id);
      return { ids, exact: true };
    }
    const { leaf } = q;
    // L'id lui-même : les ids donnés qui existent (vérifiés par les ids des segments, sans relire les documents)
    if (leaf.path === 'id' && (leaf.op === 'eq' || leaf.op === 'in') && leaf.fold === undefined && q.expr.plain) {
      const values = leaf.op === 'eq' ? [leaf.value] : (leaf.value as Scalar[]);
      return { ids: await this.existingIds(c, [...new Set(values.filter((v): v is string => typeof v === 'string'))]), exact: true };
    }
    if (leaf.op === 'contains' || leaf.op === 'starts' || leaf.op === 'ends' || leaf.op === 'regex' || leaf.op === 'fuzzy') return this.planNgram(c, q);
    if (leaf.op === 'near') return this.planNear(c, q);
    // Tous les documents par leur id : les ids vivants, sans relire les documents
    if (leaf.path === 'id' && leaf.op === 'exists' && q.expr.plain && leaf.exists === undefined) return { ids: await this.liveIds(c), exact: true };
    if (!['eq', 'in', 'gt', 'gte', 'lt', 'lte', 'between'].includes(leaf.op)) return null;
    // Une longue liste `in` coûte une recherche dans l'index par valeur : au-delà de PLAN_IN_MAX valeurs,
    // relire les documents (ou passer par une autre condition) revient moins cher
    if (leaf.op === 'in' && (leaf.value as Scalar[]).length > PLAN_IN_MAX) return null;
    const found = this.indexFor(c, q);
    if (found === null) return null;
    const ranged = !(leaf.op === 'eq' || leaf.op === 'in');
    const ids = new Set<string>();
    for (let after: string | null = null; ; ) {
      // Égalité, in, intervalle de nombres : les ids par les clés de l'index, sans relire les documents ;
      // intervalle de textes : les documents, revérifiés
      const byKeys = !ranged || found.numbers;
      const r = await this.findKeysBySpec(collection, c, found.spec, found.cond, after, byKeys ? 100_000 : 10_000, byKeys, 'query', ranged && found.numbers);
      for (const d of r.docs) ids.add(byKeys ? (d as unknown as string) : d.id);
      if ((after = r.next) === null) break;
    }
    return { ids, exact: found.exact };
  }

  /**
   * Candidats d'un texte approché par un index de mots et un index de morceaux de mots sans accents ni
   * majuscules de la même expression : les valeurs qui contiennent la requête entière (ses trigrammes),
   * plus celles dont chaque mot de la requête est le début d'un mot ou en est à moins de fautes que
   * admises (les mots du vocabulaire de chaque segment comparés un à un, puis leurs documents). Un mot
   * qui en désigne plus de FUZZY_TERMS ne restreint rien. Toujours à revérifier. undefined : pas ces
   * deux index (la méthode des trigrammes seuls) ; null : rien ne restreint.
   */
  private async planFuzzyByWords(
    c: Collection,
    q: CompiledLeaf,
    shape: string,
    grams: Extract<IndexSpec, { kind: 'ngram' }> | undefined,
  ): Promise<{ ids: Set<string>; exact: boolean; bySeg?: SegmentHits } | null | undefined> {
    const { leaf } = q;
    const wordsSpec = c.meta.indexes.find(
      (x): x is Extract<IndexSpec, { kind: 'words' }> =>
        x.kind === 'words' && x.path === leaf.path && canonical({ fallback: x.expr?.fallback, pick: x.expr?.pick, cast: x.expr?.cast }) === shape,
    );
    if (wordsSpec === undefined || grams === undefined || grams.fold !== true) return undefined;
    const query = foldText(leaf.value as string).trim();
    // Requête vide : le texte approché ne reconnaît rien
    if (query === '') return { ids: new Set(), exact: true };
    const whole = gramsNeeded('contains', query);
    if (whole === null) return null; // la requête entière, trop courte pour ses trigrammes
    const asked = words(query);
    const ids = new Set<string>();
    const bySeg: SegmentHits = new Map();
    let exact = true;
    for (const seg of c.segments) {
      const gramIdx = seg.indexes.get(specKey(grams));
      const wordIdx = seg.indexes.get(specKey(wordsSpec));
      if (!(gramIdx instanceof NgramIndex) || !(wordIdx instanceof NgramIndex)) throw new NeuroneDBError('CORRUPT', 'Index de mots ou de morceaux de mots manquant dans un segment');
      // Les valeurs qui contiennent la requête entière
      let contained: Set<number> | null = null;
      for (const g of whole) {
        const l = await gramIdx.positions(g);
        const next = new Set<number>();
        for (const r of l) if (contained === null || contained.has(r)) next.add(r);
        contained = next;
        if (contained.size === 0) break;
      }
      // Les valeurs dont chaque mot de la requête trouve un mot proche
      const vocab = await wordIdx.terms();
      let each: Set<number> | null = null;
      let restricted = false;
      for (const w of asked) {
        const max = allowedTypos(w.length);
        const matched: string[] = [];
        let p = lowerBoundOf(vocab, w);
        for (; p < vocab.length && vocab[p]!.startsWith(w); p++) matched.push(vocab[p]!);
        for (const x of vocab) if (Math.abs(x.length - w.length) <= max && !x.startsWith(w) && boundedDistance(x, w, max) <= max) matched.push(x);
        if (matched.length > FUZZY_TERMS) continue; // trop de mots : ne restreint rien
        restricted = true;
        const rows = new Set<number>();
        for (const x of matched) for (const r of await wordIdx.positions(x)) if (each === null || each.has(r)) rows.add(r);
        each = rows;
        if (each.size === 0) break;
      }
      if (!restricted) return null;
      const rows = new Set<number>([...(contained ?? []), ...(each ?? [])]);
      if (rows.size === 0) continue;
      // Vérifiés sur les valeurs de l'index de morceaux de mots (même lecture que la condition)
      if (!(await this.textHits(c, seg, gramIdx, rows, q, (grams.expr === undefined) === q.expr.plain, ids, bySeg))) exact = false;
    }
    for (const doc of c.docs.values()) if (matchesQuery(doc, q)) ids.add(doc.id);
    return { ids, exact, bySeg };
  }

  /**
   * Ceux de ces ids qui désignent un document vivant, sans relire les corps : le delta, puis le segment
   * le plus récent qui contient l'id (masquée, sa version est retouchée ou supprimée), comme `getMany`.
   */
  private async existingIds(c: Collection, ids: readonly string[]): Promise<Set<string>> {
    const out = new Set<string>();
    let rest: string[] = [];
    for (const id of ids) {
      if (c.docs.has(id)) out.add(id);
      else rest.push(id);
    }
    for (let s = c.segments.length - 1; s >= 0 && rest.length > 0; s--) {
      const seg = c.segments[s]!;
      const pos = await seg.positions(rest);
      const masks = c.masks.get(seg.meta.id);
      const next: string[] = [];
      rest.forEach((id, k) => {
        if (pos[k]! < 0) next.push(id);
        else if (masks === undefined || !masks.has(id)) out.add(id);
      });
      rest = next;
    }
    return out;
  }

  /**
   * Réponse exacte d'une condition `near` par un index géographique de la même expression (repli, choix ;
   * une conversion n'y change rien) : dans chaque segment, les blocs que le cercle peut toucher, puis
   * chaque point jugé par la distance de `near` sur ses coordonnées (les mêmes doubles), versions masquées
   * écartées ; plus les documents du delta qui satisfont la condition. null : pas d'index, ou centre hors
   * des bornes.
   */
  private async planNear(c: Collection, q: CompiledLeaf): Promise<{ ids: Set<string>; exact: boolean } | null> {
    const { leaf } = q;
    const fallback = leaf.fallback !== undefined && leaf.fallback.length > 0 ? leaf.fallback : undefined;
    const shape = canonical({ fallback, pick: leaf.pick });
    const spec = c.meta.indexes.find(
      (x): x is Extract<IndexSpec, { kind: 'geo' }> => x.kind === 'geo' && x.path === leaf.path && canonical({ fallback: x.expr?.fallback, pick: x.expr?.pick }) === shape,
    );
    if (spec === undefined) return null;
    const [lat0, lng0, km] = q.value as number[];
    const touch = nearCover(lat0!, lng0!, km!);
    if (touch === null) return null;
    const key = specKey(spec);
    const ids = new Set<string>();
    for (const seg of c.segments) {
      const idx = seg.indexes.get(key);
      if (!(idx instanceof PointIndex)) throw new NeuroneDBError('CORRUPT', `Index ${key} manquant dans un segment`);
      // Les arguments dans l'ordre de `near` (centre, puis point) : la même distance, au bit près
      const rows = await idx.visit(touch, (x, y) => haversineKm(lat0!, lng0!, y, x) <= km!);
      if (rows.size === 0) continue;
      const masks = c.masks.get(seg.meta.id);
      for (const id of await seg.idsAtPositions([...rows].sort((a, b) => a - b))) if (masks === undefined || !masks.has(id)) ids.add(id);
    }
    for (const doc of c.docs.values()) if (matchesQuery(doc, q)) ids.add(doc.id);
    return { ids, exact: true };
  }

  /** Ids des documents vivants : ceux des segments (versions masquées écartées) et du delta, sans relire les corps. */
  private async liveIds(c: Collection): Promise<Set<string>> {
    const out = new Set<string>();
    const STEP = 16_384;
    for (const seg of c.segments) {
      const masks = c.masks.get(seg.meta.id);
      for (let a = 0; a < seg.meta.docs; a += STEP) {
        for (const id of await seg.idsAt(a, Math.min(seg.meta.docs, a + STEP))) if (masks === undefined || !masks.has(id)) out.add(id);
      }
    }
    for (const id of c.docs.keys()) out.add(id);
    return out;
  }

  /**
   * Candidats d'une condition `contains`, `starts`, `ends`, `regex` ou `fuzzy` par un index de morceaux
   * de mots de la même expression et d'un pliage qui la sert : dans chaque segment, les documents qui
   * remplissent l'exigence de la condition sur les trigrammes (versions masquées écartées), plus ceux
   * du delta qui satisfont la condition. Toujours à revérifier. null : pas d'index, ou aucune exigence
   * (texte trop court, motif sans littéral sûr, mots trop courts).
   */
  private async planNgram(c: Collection, q: CompiledLeaf): Promise<{ ids: Set<string>; exact: boolean; bySeg?: SegmentHits } | null> {
    const { leaf } = q;
    if (typeof leaf.value !== 'string') return null;
    const casts = leaf.cast === undefined ? undefined : Array.isArray(leaf.cast) ? leaf.cast : [leaf.cast];
    const shape = canonical({ fallback: leaf.fallback, pick: leaf.pick, cast: casts });
    const spec = c.meta.indexes.find(
      (x): x is Extract<IndexSpec, { kind: 'ngram' }> =>
        x.kind === 'ngram' && x.path === leaf.path && canonical({ fallback: x.expr?.fallback, pick: x.expr?.pick, cast: x.expr?.cast }) === shape,
    );
    if (leaf.op === 'fuzzy') {
      const viaWords = await this.planFuzzyByWords(c, q, shape, spec);
      if (viaWords !== undefined) return viaWords;
    }
    if (spec === undefined) return null;
    let groups: GramGroup[] | null;
    if (leaf.op === 'fuzzy') {
      // Le texte approché ignore accents et majuscules : seul un index sans les deux le sert
      if (spec.fold !== true) return null;
      groups = fuzzyGroups(foldText(leaf.value), allowedTypos);
    } else if (leaf.op === 'regex') {
      // Les littéraux du motif, pliés comme l'index : une valeur qui les contient les contient pliés
      const g = regexGrams(leaf.value, leaf.flags ?? '');
      groups = g === null ? null : [{ grams: [...new Set(g.map((x) => foldScalar(x, spec.fold) as string))], min: 0 }];
      if (groups !== null) groups[0]!.min = groups[0]!.grams.length;
    } else {
      // Pliage : un index sans accents ni majuscules sert toute condition ; sans les majuscules, une
      // condition sans pliage ou 'case' ; sans pliage, une condition sans pliage
      const own = spec.fold === true ? 'all' : spec.fold === 'case' ? 'case' : undefined;
      if (!(spec.fold === true || leaf.fold === undefined || leaf.fold === own)) return null;
      const g = gramsNeeded(leaf.op as 'contains' | 'starts' | 'ends', foldScalar(leaf.value, spec.fold) as string);
      groups = g === null ? null : [{ grams: g, min: g.length }];
    }
    if (groups === null) return null;
    const key = specKey(spec);
    const ids = new Set<string>();
    const bySeg: SegmentHits = new Map();
    // Les valeurs gardées par l'index sont celles que lit la condition (même lecture : chemin seul, ou même
    // expression) : ses candidats y sont vérifiés, la réponse est exacte si tous les segments les ont
    const sameRead = (spec.expr === undefined) === q.expr.plain;
    let exact = true;
    for (const seg of c.segments) {
      const idx = seg.indexes.get(key);
      if (!(idx instanceof NgramIndex)) throw new NeuroneDBError('CORRUPT', `Index ${key} manquant dans un segment`);
      let rows: Set<number> | null = null;
      for (const group of groups) {
        // Une liste après l'autre (le cache ne sert qu'une lecture à la fois) ; positions comptées
        const count = new Map<number, number>();
        let left = group.grams.length;
        for (const g of group.grams) {
          const l = await idx.positions(g);
          left--;
          for (const r of l) if (rows === null || rows.has(r)) count.set(r, (count.get(r) ?? 0) + 1);
          // Plus aucune position ne peut atteindre le minimum
          if (count.size === 0 && left < group.min) break;
        }
        const kept = new Set<number>();
        for (const [r, n] of count) if (n >= group.min) kept.add(r);
        rows = kept;
        if (rows.size === 0) break;
      }
      if (rows === null || rows.size === 0) continue;
      if (!(await this.textHits(c, seg, idx, rows, q, sameRead, ids, bySeg))) exact = false;
    }
    for (const doc of c.docs.values()) if (matchesQuery(doc, q)) ids.add(doc.id);
    return { ids, exact, bySeg };
  }

  /**
   * Candidats d'une condition de texte dans un segment (positions `rows` données par un index de morceaux
   * de mots `idx`) : vérifiés sur la colonne des valeurs de l'index quand il l'a et qu'elle est ce que lit la
   * condition (`sameRead`), puis leurs ids (versions courantes hors delta) ajoutés à `ids` et rangés dans
   * `bySeg`. Rend vrai si les candidats ont été vérifiés.
   */
  private async textHits(c: Collection, seg: Segment, idx: NgramIndex, rows: Iterable<number>, q: CompiledLeaf, sameRead: boolean, ids: Set<string>, bySeg: SegmentHits): Promise<boolean> {
    const masks = c.masks.get(seg.meta.id);
    let at = [...rows].sort((a, b) => a - b);
    const checked = sameRead && idx.hasValues;
    if (checked) {
      const values = await idx.valuesAt(at);
      at = at.filter((_, k) => matchLeafValues(q, values[k]!));
    }
    const hits: { ids: string[]; at: number[] } = { ids: [], at: [] };
    (await seg.idsAtPositions(at)).forEach((id, k) => {
      // Une version masquée, ou remplacée dans le delta (vérifié à part), n'est pas la courante
      if ((masks !== undefined && masks.has(id)) || (checked && c.docs.has(id))) return;
      ids.add(id);
      hits.ids.push(id);
      hits.at.push(at[k]!);
    });
    if (hits.ids.length > 0) bySeg.set(seg, hits);
    return checked;
  }

  /**
   * L'index de champ qui sert une condition, et la condition dans ses termes : un index sur le même
   * chemin (condition sur un chemin simple), sur la même expression, ou par clé (condition qui choisit
   * l'objet de clé K : ses entrées `K ‖ valeur`). Pliage : un index replié sert toute comparaison
   * (`exact` seulement pour le pliage 'all', le sien) ; un index exact, une comparaison sans pliage.
   * null : aucun index ne sert.
   */
  /**
   * Entrées qu'un index de champ donnerait pour une condition, comptées sans les lire (position des
   * bornes dans chaque segment, dichotomie dans le delta) : un majorant (versions masquées comprises) ;
   * null si la condition ne passe pas par un index de champ.
   */
  private async leafSize(c: Collection, q: Compiled): Promise<number | null> {
    if (q.kind !== 'leaf') return null;
    const { leaf } = q;
    if (leaf.path === 'id' && (leaf.op === 'eq' || leaf.op === 'in') && leaf.fold === undefined && q.expr.plain) return leaf.op === 'eq' ? 1 : (leaf.value as Scalar[]).length;
    if (!['eq', 'in', 'gt', 'gte', 'lt', 'lte', 'between'].includes(leaf.op)) return null;
    if (leaf.op === 'in' && (leaf.value as Scalar[]).length > PLAN_IN_MAX) return null;
    const found = this.indexFor(c, q);
    if (found === null) return null;
    const fold = foldsAtCompare(found.spec);
    const ranges = rangesOf(fold !== false ? foldCondition(found.cond, fold) : found.cond);
    const key = specKey(found.spec);
    const delta = c.docs.size > 0 ? c.deltaKeysSorted(key, (d) => fieldKeys(d, found.spec)) : [];
    const below = (k: string) => {
      let lo = 0;
      let hi = delta.length;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (delta[mid]! < k) lo = mid + 1;
        else hi = mid;
      }
      return lo;
    };
    let n = 0;
    for (const { lo, hi } of ranges) {
      if (lo >= hi) continue;
      for (const seg of c.segments) {
        const idx = seg.indexes.get(key);
        if (idx instanceof SortedIndex) n += (await idx.lowerBound(hi)) - (await idx.lowerBound(lo));
      }
      n += below(hi) - below(lo);
    }
    return n;
  }

  private indexFor(c: Collection, q: CompiledLeaf): { spec: Extract<IndexSpec, { kind: 'field' }>; cond: Condition; exact: boolean; numbers: boolean } | null {
    const { leaf } = q;
    const raw = leaf.value!;
    const ranged = !(leaf.op === 'eq' || leaf.op === 'in');
    const casts = leaf.cast === undefined ? undefined : Array.isArray(leaf.cast) ? leaf.cast : [leaf.cast];
    const fields = c.meta.indexes.filter((x): x is Extract<IndexSpec, { kind: 'field' }> => x.kind === 'field' && x.path === leaf.path);
    // Pliage de l'index dans les termes d'une condition : il sert une comparaison sans pliage (candidats
    // revérifiés) ou à son propre pliage (exacte) ; un index sans accents ni majuscules sert aussi 'case'
    const ownFold = (spec: { fold: Fold }) => (spec.fold === true ? 'all' : spec.fold === 'case' ? 'case' : undefined);
    const foldOk = (spec: { fold: Fold }) => spec.fold === true || leaf.fold === undefined || leaf.fold === ownFold(spec);
    const exactOf = (spec: { fold: Fold }) => leaf.fold === ownFold(spec);
    // Valeur de l'intervalle (between : sa borne basse) pour juger de son type
    const bound = leaf.op === 'between' ? (raw as Scalar[])[0]! : (raw as Scalar);
    const plainCond = (): Condition =>
      leaf.op === 'eq'
        ? (raw as Scalar)
        : leaf.op === 'in'
          ? { in: raw as Scalar[] }
          : leaf.op === 'between'
            ? { gte: (raw as Scalar[])[0]!, lt: (raw as Scalar[])[1]! }
            : { [leaf.op]: raw as Scalar };
    // Un texte replié n'a pas la même place qu'un texte exact dans l'ordre : pas d'intervalle de textes replié
    const textRangeOnFold = (spec: { fold: Fold }) => spec.fold !== false && ranged && typeof bound === 'string';
    if (q.expr.plain) {
      const spec = fields.find((x) => x.expr === undefined);
      if (spec === undefined || !foldOk(spec) || textRangeOnFold(spec)) return null;
      return { spec, cond: plainCond(), exact: exactOf(spec), numbers: typeof bound === 'number' };
    }
    // Même expression
    const shape = canonical({ fallback: leaf.fallback, pick: leaf.pick, cast: casts });
    const same = fields.find((x) => x.expr !== undefined && x.expr.keyed === undefined && canonical({ fallback: x.expr.fallback, pick: x.expr.pick, cast: x.expr.cast }) === shape);
    if (same !== undefined) {
      if (!foldOk(same) || textRangeOnFold(same)) return null;
      return { spec: same, cond: plainCond(), exact: exactOf(same), numbers: typeof bound === 'number' };
    }
    // Par clé : le choix de l'objet de clé K, le reste de l'expression identique à celle de l'index
    const pick = leaf.pick;
    if (pick === undefined || pick.field === undefined || pick.equals === undefined || pick.first === true) return null;
    const { field: keyField, equals: _k, ...rest } = pick;
    void _k;
    const restShape = canonical({ fallback: leaf.fallback, pick: rest, cast: casts });
    const keyed = fields.find((x) => x.expr?.keyed === keyField && canonical({ fallback: x.expr.fallback, pick: x.expr.pick, cast: x.expr.cast }) === restShape);
    if (keyed === undefined || !foldOk(keyed)) return null;
    const k = q.expr.pick!.equals!;
    const entry = (v: Scalar) => keyedValue(k, v, keyed.fold);
    if (leaf.op === 'eq') return { spec: keyed, cond: entry(raw as Scalar), exact: exactOf(keyed), numbers: false };
    if (leaf.op === 'in') return { spec: keyed, cond: { in: (raw as Scalar[]).map(entry) }, exact: exactOf(keyed), numbers: false };
    // Intervalle de nombres, dans la plage des nombres de la clé K
    if (typeof bound !== 'number') return null;
    if (leaf.op === 'between') {
      const [a, b] = raw as number[];
      return { spec: keyed, cond: { gte: entry(a!), lt: entry(b!) } as Condition, exact: exactOf(keyed), numbers: true };
    }
    const lo = k + KEYED_SEP + '2';
    const hi = k + KEYED_SEP + '3';
    const cond: Record<string, string> = {};
    if (leaf.op === 'gt') cond.gt = entry(bound);
    else if (leaf.op === 'gte') cond.gte = entry(bound);
    else cond.gte = lo;
    if (leaf.op === 'lt') cond.lt = entry(bound);
    else if (leaf.op === 'lte') cond.lte = entry(bound);
    else cond.lt = hi;
    return { spec: keyed, cond: cond as Condition, exact: exactOf(keyed), numbers: true };
  }

  /**
   * Nœuds atteints depuis `ids` (collection d'arêtes) en au plus `depth` sauts dans la fenêtre, sans
   * tenir compte du sens, départs compris ; dans l'ordre des ids. Un parcours depuis plusieurs nœuds à
   * la fois (« à N liens de … »).
   */
  async reach(collection: string, ids: readonly string[], opts: { depth?: number; window?: TimeWindow } = {}): Promise<string[]> {
    ids = wellFormedValue(ids);
    const c = this.edgeCollection(collection);
    const depth = opts.depth ?? 1;
    const w = opts.window ?? ALL_TIME;
    if (!Number.isInteger(depth) || depth < 0) throw new NeuroneDBError('INVALID', 'reach : profondeur invalide');
    if (!Array.isArray(ids) || !ids.every((x) => typeof x === 'string')) throw new NeuroneDBError('INVALID', 'reach : ids attendus');
    checkWindow(w);
    const seen = new Set(ids);
    let frontier = [...seen];
    for (let d = 0; d < depth && frontier.length > 0; d++) {
      const next: string[] = [];
      for (const set of await this.mergedNeighbors(c, frontier, w)) {
        for (const v of set) {
          if (seen.has(v)) continue;
          seen.add(v);
          next.push(v);
        }
      }
      frontier = next;
    }
    return [...seen].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  }

  /**
   * Arêtes entre deux nœuds, dans les deux sens (les boucles de `a` si `a` = `b`), par date puis id, les
   * arêtes sans date (`at: null`) après les datées et hors de toute fenêtre finie : une page de `limit`
   * arêtes au plus (1 000 par défaut, 100 000 au plus), après le curseur `after` (exclu), et le curseur
   * de la page suivante (`next`, null après la dernière). Le curseur tient aux écritures : une arête
   * écrite entre deux pages paraît à sa place si elle vient après lui. Exact (segments, versions
   * masquées écartées, delta). Coût : les plages des deux nœuds dans le CSR, puis les ids des seules
   * arêtes de la page (et de celles de la date de coupure) : une lecture de `docPos` (4 octets par
   * document) de chaque segment où l'une d'elles est, arrêtée dès qu'elles sont toutes trouvées ;
   * aucun document relu.
   */
  async edgesBetween(
    collection: string,
    a: string,
    b: string,
    opts: { window?: TimeWindow; limit?: number; after?: EdgeCursor } = {},
  ): Promise<{ edges: { id: string; at: number | null }[]; next: EdgeCursor | null }> {
    a = wellFormed(a);
    b = wellFormed(b);
    const c = this.edgeCollection(collection);
    if (typeof a !== 'string' || typeof b !== 'string') throw new NeuroneDBError('INVALID', 'edgesBetween : deux ids de nœuds attendus');
    const limit = Engine.limitOf(opts.limit, 1000, 100_000, 'edgesBetween');
    const w = opts.window ?? ALL_TIME;
    checkWindow(w);
    const after = opts.after;
    if (after !== undefined && (after === null || typeof after !== 'object' || typeof after.id !== 'string' || !(after.at === null || Number.isFinite(after.at)))) {
      throw new NeuroneDBError('INVALID', 'edgesBetween : after attendu { at: nombre ou null, id }');
    }
    const afterAt = after === undefined ? -Infinity : (after.at ?? UNDATED);
    const lo = Math.max(w[0], afterAt);
    const past = (t: number, id: string) => after === undefined || t > afterAt || (t === afterAt && id > after.id);
    // Candidats : une entrée du CSR (segment, position de l'entrée origine ; ses arêtes une fois lues) ou
    // une arête du delta (son id). Seule la plage du plus petit des deux nœuds est lue : chaque arête
    // entre eux y est une fois, avec sa date ; celle qui part du grand nœud y arrive, et son entrée
    // origine (`k`, dans la plage du grand) n'est cherchée que pour les candidats lus (edgeOriginsOf).
    type Cand = { t: number; seg: number; k: number; ids: string[] | null; from?: { large: number; small: number } };
    const cands: Cand[] = [];
    const segs = c.segments;
    for (let s = 0; s < segs.length; s++) {
      const seg = segs[s]!;
      if (seg.meta.edges === 0) continue;
      const [ua, ub] = await seg.lookup(a === b ? [a] : [a, b]);
      const va = ua!;
      const vb = a === b ? va : ub!;
      if (va < 0 || vb < 0) continue;
      const degree = (u: number) => seg.offsets[u + 1]! - seg.offsets[u]!;
      const small = degree(va) <= degree(vb) ? va : vb;
      const large = small === va ? vb : va;
      const r = await seg.ranges([small]);
      const bits = await seg.outEntries();
      const first = seg.offsets[small]!;
      for (let x = 0; x < r.starts[1]!; x++) {
        const t = r.t[x]!;
        if (r.nbr[x] !== large || t < lo || t > w[1]) continue;
        const k = first + x;
        if ((bits[k >>> 3]! & (1 << (k & 7))) !== 0) cands.push({ t, seg: s, k, ids: null });
        // Une boucle (a = b) : sa première entrée part (gardée ci-dessus), la seconde arrive
        else if (small !== large) cands.push({ t, seg: s, k: -1, ids: null, from: { large, small } });
      }
      r.nbr.fill(0);
      r.t.fill(0);
    }
    const fromDelta = new Set<string>();
    for (const u of a === b ? [a] : [a, b]) {
      const m = c.adj.get(u);
      if (m === undefined) continue;
      const other = u === a ? b : a;
      for (const [id, e] of m) if (e.out && e.v === other && e.at >= lo && e.at <= w[1] && !fromDelta.has(id)) {
        fromDelta.add(id);
        cands.push({ t: e.at, seg: -1, k: -1, ids: [id] });
      }
    }
    cands.sort((x, y) => x.t - y.t);
    // Les ids des candidats, par dates croissantes, jusqu'à en avoir limit + 1 après le curseur : ceux de
    // la date du curseur se départagent par id, ceux de la date de coupure aussi (tous lus)
    const kept: { id: string; t: number }[] = [];
    let resolved = 0;
    let want = limit + 1 + cands.filter((x) => x.t === afterAt).length;
    while (resolved < cands.length) {
      let end = Math.min(cands.length, resolved + want);
      while (end < cands.length && cands[end]!.t === cands[end - 1]!.t) end++;
      const slice = cands.slice(resolved, end);
      await this.edgeOriginsOf(c, slice);
      await this.edgeIdsOf(c, slice);
      for (let i = resolved; i < end; i++) {
        const x = cands[i]!;
        for (const id of x.ids ?? []) if (past(x.t, id)) kept.push({ id, t: x.t });
      }
      resolved = end;
      // Toute une date lue : la page est sûre dès qu'elle a limit + 1 arêtes après le curseur
      if (kept.length > limit) break;
      want = Math.max(want, limit + 1 - kept.length) * 2;
    }
    kept.sort((x, y) => x.t - y.t || (x.id < y.id ? -1 : x.id > y.id ? 1 : 0));
    const page = kept.slice(0, limit);
    const at = (t: number) => (t === UNDATED ? null : t);
    const last = page[page.length - 1];
    return {
      edges: page.map((x) => ({ id: x.id, at: at(x.t) })),
      next: kept.length > limit && last !== undefined ? { at: at(last.t), id: last.id } : null,
    };
  }

  /**
   * Entrées origines des candidats d'edgesBetween vus depuis le petit nœud, l'arête partant du grand :
   * par date, les entrées du grand nœud à cette date (dichotomie, entriesAtTime) vers le petit qui
   * partent ; autant que de candidats à cette date. Une entrée partagée par un segment fusionné avant
   * le correctif (une origine pour deux arêtes) en laisse un sans entrée : rowsOfEntries rend ses deux
   * arêtes par l'autre.
   */
  private async edgeOriginsOf(c: Collection, cands: { t: number; seg: number; k: number; from?: { large: number; small: number } }[]): Promise<void> {
    const groups = new Map<string, typeof cands>();
    for (const x of cands) {
      if (x.k >= 0 || x.from === undefined) continue;
      const key = `${x.seg}:${x.from.large}:${x.from.small}:${x.t}`;
      let g = groups.get(key);
      if (g === undefined) groups.set(key, (g = []));
      g.push(x);
    }
    for (const g of groups.values()) {
      const { seg: s, from, t } = g[0]!;
      const seg = c.segments[s]!;
      const bits = await seg.outEntries();
      const at = await seg.entriesAtTime(from!.large, t);
      const origins = at.pos.filter((p, i) => at.nbr[i] === from!.small && (bits[p >>> 3]! & (1 << (p & 7))) !== 0);
      g.forEach((x, i) => (x.k = origins[i] ?? -1));
    }
  }

  /**
   * Arêtes des candidats d'edgesBetween pris dans les segments, par la position de leur entrée origine
   * (plusieurs pour une entrée partagée : rowsOfEntries) ; une version masquée, ou réécrite dans le
   * delta, est écartée.
   */
  private async edgeIdsOf(c: Collection, cands: { seg: number; k: number; ids: string[] | null }[]): Promise<void> {
    const bySeg = new Map<number, Map<number, { ids: string[] | null }>>();
    for (const x of cands) {
      if (x.seg < 0) continue;
      x.ids = [];
      if (x.k < 0) continue; // sans entrée origine trouvée : son arête vient avec une entrée partagée (rowsOfEntries)
      let m = bySeg.get(x.seg);
      if (m === undefined) bySeg.set(x.seg, (m = new Map()));
      m.set(x.k, x);
    }
    for (const [s, wanted] of bySeg) {
      const seg = c.segments[s]!;
      const { rows, entries } = await seg.rowsOfEntries(new Set(wanted.keys()));
      const masks = c.masks.get(seg.meta.id);
      const ids = await seg.idsAtPositions(rows);
      ids.forEach((id, i) => {
        if ((masks === undefined || !masks.has(id)) && !c.docs.has(id)) wanted.get(entries[i]!)!.ids!.push(id);
      });
    }
  }

  /**
   * Ids des arêtes dont les deux extrémités sont parmi ces nœuds (une boucle sur l'un d'eux comprise),
   * dans la fenêtre, triés : le sous-graphe induit par un ensemble de nœuds. Exact (segments, versions
   * masquées écartées, delta). Coût : les arêtes des nœuds, lues dans le CSR, puis une lecture des
   * positions des arêtes (`docPos`, 4 octets par arête) de chaque segment où l'une d'elles est ; aucun
   * document relu.
   */
  async edgesAmong(collection: string, ids: readonly string[], opts: { window?: TimeWindow } = {}): Promise<string[]> {
    ids = wellFormedValue(ids);
    const c = this.edgeCollection(collection);
    if (!Array.isArray(ids) || !ids.every((x) => typeof x === 'string')) throw new NeuroneDBError('INVALID', 'edgesAmong : ids attendus');
    const w = opts.window ?? ALL_TIME;
    checkWindow(w);
    const wanted = [...new Set(ids)];
    const among = new Set(wanted);
    const out = new Set<string>();
    for (const seg of c.segments) {
      if (seg.meta.edges === 0) continue;
      const nodes = [...(await seg.lookup(wanted))].filter((u) => u >= 0);
      if (nodes.length === 0) continue;
      const inSet = new Set(nodes);
      const r = await seg.ranges(nodes);
      const bits = await seg.outEntries();
      // Entrées partantes (une par arête) vers un nœud de l'ensemble
      const positions = new Set<number>();
      nodes.forEach((u, i) => {
        const first = seg.offsets[u]!;
        for (let x = r.starts[i]!; x < r.starts[i + 1]!; x++) {
          const t = r.t[x]!;
          if (t < w[0] || t > w[1] || !inSet.has(r.nbr[x]!)) continue;
          const k = first + (x - r.starts[i]!);
          if ((bits[k >>> 3]! & (1 << (k & 7))) !== 0) positions.add(k);
        }
      });
      r.nbr.fill(0);
      r.t.fill(0);
      if (positions.size === 0) continue;
      // Les arêtes de ces entrées, par la position de leur entrée origine (toutes celles d'une entrée partagée)
      const { rows } = await seg.rowsOfEntries(positions);
      const masks = c.masks.get(seg.meta.id);
      for (const id of await seg.idsAtPositions(rows)) if (masks === undefined || !masks.has(id)) out.add(id);
    }
    for (const u of wanted) {
      const m = c.adj.get(u);
      if (m !== undefined) for (const [id, e] of m) if (e.out && among.has(e.v) && e.at >= w[0] && e.at <= w[1]) out.add(id);
    }
    return [...out].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  }

  /**
   * Nombre de documents dont le champ indexé est égal à une valeur, ou à l'une des valeurs de `in`
   * (chacun compté une fois), sans relire les documents. Parcourt les clés de l'index : son coût
   * croît avec le nombre de documents comptés.
   */
  async count(collection: string, q: { where: Record<string, Condition> }): Promise<number> {
    q = wellFormedValue(q);
    const single = await this.countSingle(collection, q);
    if (single !== null) return single;
    const PAGE = 100_000;
    const many = new Set<string>();
    let n = 0;
    let multi = false;
    for (let after: string | null = null; ; ) {
      const r: { docs: Doc[]; next: string | null; ranges: number } = await this.findKeys(collection, { where: q?.where, after }, PAGE, true, 'count');
      multi = r.ranges > 1;
      if (multi) for (const id of r.docs as unknown as string[]) many.add(id);
      else n += r.docs.length;
      if ((after = r.next) === null) return multi ? many.size : n;
    }
  }

  /**
   * Nombre de documents par valeur d'un champ indexé (un GROUP BY … COUNT), les plus fréquentes
   * d'abord, les moins fréquentes avec `order: 'asc'` (à égalité, dans l'ordre des valeurs), sans relire les documents : parcourt toutes les clés
   * de l'index, coût proportionnel à leur nombre. Un document compte une fois par valeur distincte du
   * champ (un tableau, une fois par élément) ; un document sans valeur n'est dans aucun groupe. L'index
   * compté est celui que décrivent les options, comme pour `ensureIndex` (repli `fold`, conversion
   * `cast`…) : un groupe réunit les valeurs que cet index tient pour égales, comme une requête qui s'en
   * sert (« Lyon » et « LYON » repliés, 30007 et « 30007 » convertis en texte) ; sa valeur rendue est
   * celle d'un de ses documents, relue (un document par groupe rendu), convertie mais non repliée, la
   * valeur de l'index si elle ne se relit pas. `idSet` : limité à ces documents.
   * `total` : clés comptées, tous groupes ; `distinct` : nombre de valeurs ; au-delà de
   * COUNT_BY_DISTINCT_MAX valeurs, le comptage s'arrête (`tooMany`, sans groupe).
   */
  async countBy(collection: string, path: string, q: { limit?: number; idSet?: string; order?: 'desc' | 'asc' } & { fold?: Fold } & IndexExpr = {}): Promise<{ groups: { value: Scalar; count: number }[]; distinct: number; total: number; tooMany: boolean; folded: boolean }> {
    path = wellFormed(path);
    q = wellFormedValue(q);
    const c = this.existing(collection);
    if (typeof path !== 'string') throw new NeuroneDBError('INVALID', 'countBy : chemin attendu');
    const { limit: _limit, idSet: _idSet, order: _order, ...index } = q;
    const order = q.order ?? 'desc';
    if (order !== 'desc' && order !== 'asc') throw new NeuroneDBError('INVALID', "countBy : order 'desc' ou 'asc'");
    const wanted = this.fieldSpec(path, index, 'countBy');
    if (wanted.expr?.keyed !== undefined) throw new NeuroneDBError('INVALID', 'countBy : index par clé non pris en charge');
    const limit = q.limit ?? COUNT_BY_LIMIT;
    if (!Number.isInteger(limit) || limit < 1 || limit > COUNT_BY_LIMIT_MAX) throw new NeuroneDBError('INVALID', `countBy : limit entre 1 et ${COUNT_BY_LIMIT_MAX}`);
    const among = q.idSet === undefined ? null : this.idSetOf(q.idSet, 'countBy').ids;
    const key = specKey(wanted);
    // Même clé et même repli (la clé d'un index ne dit pas son repli)
    const spec = this.spec(c, 'field', (s) => specKey(s) === key && s.fold === wanted.fold, `countBy sur ${path} (ensureIndex avec les mêmes options d'abord)`);
    const folded = foldsAtCompare(spec) !== false;
    // Par valeur encodée : son nombre, et (index replié) un document qui la porte, pour la relire
    const counts = new Map<string, { n: number; id: string }>();
    let total = 0;
    const add = (k: string): boolean => {
      const e = encodedOfKey(k);
      const g = counts.get(e);
      if (g !== undefined) g.n++;
      else {
        if (counts.size >= COUNT_BY_DISTINCT_MAX) return false;
        counts.set(e, { n: 1, id: idOfKey(k) });
      }
      total++;
      return true;
    };
    const tooMany = { groups: [], distinct: counts.size, total: 0, tooMany: true, folded };
    for (const seg of c.segments) {
      const idx = seg.indexes.get(key);
      if (!(idx instanceof SortedIndex)) throw new NeuroneDBError('CORRUPT', `Index ${key} manquant dans un segment`);
      const masks = c.masks.get(seg.meta.id);
      for (let p = 0; p < idx.count; ) {
        const part = await idx.read(p, Math.min(idx.count, p + 4096));
        p += part.length;
        for (const k of part) {
          const id = idOfKey(k);
          if (masks?.has(id) || (among !== null && !among.has(id))) continue;
          if (!add(k)) return { ...tooMany, distinct: counts.size };
        }
      }
    }
    for (const doc of c.docs.values()) {
      if (among !== null && !among.has(doc.id)) continue;
      for (const k of fieldKeys(doc, spec)) if (!add(k)) return { ...tooMany, distinct: counts.size };
    }
    const top = [...counts]
      .sort((a, b) => (order === 'asc' ? a[1].n - b[1].n : b[1].n - a[1].n) || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
      .slice(0, limit);
    // Index replié : la valeur telle qu'écrite dans un document du groupe (convertie comme l'index)
    const shown = new Map<string, Scalar>();
    if (folded) {
      const fold = foldsAtCompare(spec);
      const docs = await this.getMany(collection, top.map(([, g]) => g.id));
      top.forEach(([e], i) => {
        const doc = docs[i];
        const v = doc ? fieldValues(doc, spec).find((x) => encodeValue(foldScalar(x, fold)) === e) : undefined;
        if (v !== undefined) shown.set(e, v);
      });
    }
    const groups = top.map(([e, g]) => ({ value: shown.has(e) ? shown.get(e)! : decodeValue(e), count: g.n }));
    return { groups, distinct: counts.size, total, tooMany: false, folded };
  }

  /**
   * count d'une égalité (une seule plage) : chaque document vivant a une clé et une seule dans la
   * plage, dans le delta ou dans un segment où sa version n'est pas masquée. Les clés sont donc
   * comptées source par source, sans tri ni fusion. null : condition à plusieurs plages (in).
   */
  private async countSingle(collection: string, q: { where: Record<string, Condition> }): Promise<number | null> {
    const c = this.existing(collection);
    if (typeof q !== 'object' || q === null || typeof q.where !== 'object' || q.where === null) throw new NeuroneDBError('INVALID', 'count : { where } attendu');
    const fields = Object.keys(q.where);
    if (fields.length !== 1) throw new NeuroneDBError('INVALID', 'count : une condition sur un seul champ');
    const path = fields[0]!;
    const parts = parsePath(path);
    const spec = this.spec(c, 'field', (s) => s.path === path && s.expr === undefined, `count sur ${path} (ensureIndex d'abord)`);
    const cond = q.where[path]!;
    const ranges = rangesOf(spec.fold !== false ? foldCondition(cond, spec.fold) : cond);
    if (ranges.some((r) => r.exact === null)) throw new NeuroneDBError('INVALID', 'count : égalité ou { in } seulement');
    if (ranges.length !== 1) return null;
    const { lo, hi, exact } = ranges[0]!;
    const key = specKey(spec);
    let n = 0;
    for (const seg of c.segments) {
      const idx = seg.indexes.get(key);
      if (!(idx instanceof SortedIndex)) throw new NeuroneDBError('CORRUPT', `Index ${key} manquant dans un segment`);
      const masks = c.masks.get(seg.meta.id);
      let p = await idx.lowerBound(lo);
      scan: while (p < idx.count) {
        const part = await idx.read(p, p + 4096);
        p += part.length;
        for (const k of part) {
          if (k >= hi) break scan;
          if (keyHasValue(k, exact!) && !masks?.has(idOfKey(k))) n++;
        }
      }
    }
    for (const doc of c.docs.values()) for (const k of fieldKeys(doc, spec)) if (k >= lo && k < hi && keyHasValue(k, exact!)) n++;
    return n;
  }

  /** find, findIds et count : plages de la condition parcourues dans l'ordre des clés. */
  private async findKeys(
    collection: string,
    q: { where: Record<string, Condition>; after?: string | null },
    limit: number,
    ids: boolean,
    what: string,
    /** Ids d'un intervalle de nombres (planificateur de query) : les clés d'index sont exactes, sans relecture. */
    numberRange = false,
  ): Promise<{ docs: Doc[]; next: string | null; ranges: number }> {
    const c = this.existing(collection);
    if (typeof q !== 'object' || q === null || typeof q.where !== 'object' || q.where === null) throw new NeuroneDBError('INVALID', `${what} : { where } attendu`);
    const fields = Object.keys(q.where);
    if (fields.length !== 1) throw new NeuroneDBError('INVALID', `${what} : une condition sur un seul champ`);
    const path = fields[0]!;
    parsePath(path);
    const spec = this.spec(c, 'field', (s) => s.path === path && s.expr === undefined, `${what} sur ${path} (ensureIndex d'abord)`);
    return this.findKeysBySpec(collection, c, spec, q.where[path]!, q.after ?? null, limit, ids, what, numberRange);
  }

  /** Plages d'une condition dans un index de champ (simple, sur expression, ou par clé), dans l'ordre des clés. */
  private async findKeysBySpec(
    collection: string,
    c: Collection,
    spec: Extract<IndexSpec, { kind: 'field' }>,
    cond: Condition,
    afterKey: string | null,
    limit: number,
    ids: boolean,
    what: string,
    numberRange = false,
  ): Promise<{ docs: Doc[]; next: string | null; ranges: number }> {
    const fold = foldsAtCompare(spec);
    const ranges = rangesOf(fold !== false ? foldCondition(cond, fold) : cond);
    if (ids && !numberRange && ranges.some((r) => r.exact === null)) throw new NeuroneDBError('INVALID', `${what} : égalité ou { in } seulement`);
    const q = { after: afterKey };
    const after = q.after ?? null;
    if (after !== null && typeof after !== 'string') throw new NeuroneDBError('INVALID', 'Curseur invalide');
    // Plusieurs plages (in) : le curseur désigne la sienne ; les précédentes sont finies, les suivantes
    // repartent de leur début.
    let first = 0;
    if (after !== null && ranges.length > 1) {
      const value = after.slice(0, after.lastIndexOf('\u0000'));
      first = ranges.findIndex((r) => r.exact! >= value);
      if (first < 0) return { docs: [], next: null, ranges: ranges.length };
    }
    const out: Doc[] = [];
    const seen = new Set<string>(); // un document de plusieurs plages (tableau) une fois par page
    const key = specKey(spec);
    const accept = (d: Doc) => matchValues(fieldValues(d, spec), cond, fold);
    for (let i = first; i < ranges.length; i++) {
      const { lo, hi, exact } = ranges[i]!;
      if (lo >= hi) continue;
      const resume = i === first ? after : null;
      const keep = exact === null ? undefined : (k: string) => keyHasValue(k, exact);
      const r = await this.scanRange(collection, c, key, (d) => fieldKeys(d, spec), () => lo, hi, resume, limit - out.length, accept, undefined, { keep, ids, sortedDelta: true });
      for (const d of r.docs) {
        const id = ids ? (d as unknown as string) : d.id;
        if (ranges.length > 1 && seen.has(id)) continue;
        if (ranges.length > 1) seen.add(id);
        out.push(d);
      }
      if (r.next !== null) return { docs: out, next: r.next, ranges: ranges.length };
    }
    return { docs: out, next: null, ranges: ranges.length };
  }

  /**
   * Documents dont l'intervalle (index `name`, `ensureIntervalIndex`) chevauche la fenêtre [t0, t1],
   * bornes comprises, triés par (début, id) ; un instant est un intervalle de durée nulle ; un document
   * sans début n'y est jamais. Pagination comme `find` (`limit` 100 par défaut, `after`, `next`). Un
   * très long intervalle dans un segment y fait balayer plus loin en arrière (borne : sa durée).
   */
  async inWindow(collection: string, name: string, window: TimeWindow, q: { limit?: number; after?: string | null } = {}): Promise<{ docs: Doc[]; next: string | null }> {
    name = wellFormed(name);
    const c = this.existing(collection);
    checkWindow(window);
    const spec = this.spec(c, 'interval', (s) => s.name === name, `inWindow ${name}`);
    const limit = Engine.limitOf(q.limit, 100, 10_000, 'inWindow');
    const [t0, t1] = window;
    const key = specKey(spec);
    const NUMBERS = '2'; // étiquette des nombres dans les clés (fields.ts)
    const hi = Number.isFinite(t1) ? encodeValue(t1) + '\u0001' : '3';
    const loOf = (seg: Segment | null) => {
      if (!Number.isFinite(t0)) return NUMBERS;
      if (seg === null) return NUMBERS; // miroir du delta : borné, revérifié document par document
      const span = (seg.meta.indexes?.[key] as IndexFiles | undefined)?.maxSpan ?? 0;
      return encodeValue(t0 - span);
    };
    const deltaKeys = (d: Doc) => [...new Set(intervalsOf(d, spec).map((iv) => iv.start))].map((s) => encodeValue(s) + '\u0000' + d.id);
    // Intervalles longs gardés à part : revérifiés directement, quelle que soit leur date de début.
    const longKeys = (seg: Segment) =>
      ((seg.meta.indexes?.[key] as IndexFiles | undefined)?.long ?? []).filter(([, s, e]) => s <= t1 && e >= t0).map(([id, s]) => encodeValue(s) + '\u0000' + id);
    return this.scanRange(
      collection,
      c,
      key,
      deltaKeys,
      loOf,
      hi,
      q.after,
      limit,
      (d) => intervalsOf(d, spec).some((iv) => iv.start <= t1 && iv.end >= t0),
      longKeys,
    );
  }

  /**
   * Documents dont le point (index `name`, `ensurePointIndex`) est dans le rectangle, bornes comprises,
   * sans ordre particulier ; au plus `limit` (1 000 par défaut, 100 000 au plus), `truncated` vrai s'il
   * y en avait davantage. Pas de curseur : la courbe de chaque segment n'a pas d'ordre global.
   */
  async inBox(collection: string, name: string, rect: Rect, q: { limit?: number; idSet?: string } = {}): Promise<{ docs: Doc[]; truncated: boolean }> {
    name = wellFormed(name);
    const c = this.existing(collection);
    const spec = this.spec(c, 'point', (s) => s.name === name, `inBox ${name}`);
    const limit = Engine.limitOf(q.limit, 1000, 100_000, 'inBox');
    const among = q.idSet === undefined ? null : this.idSetOf(q.idSet, 'inBox');
    if (typeof rect !== 'object' || rect === null || ![rect.minX, rect.minY, rect.maxX, rect.maxY].every((v) => typeof v === 'number' && !Number.isNaN(v)) || rect.minX > rect.maxX || rect.minY > rect.maxY) {
      throw new NeuroneDBError('INVALID', 'inBox : rectangle { minX, minY, maxX, maxY } attendu, min ≤ max');
    }
    const key = specKey(spec);
    const inside = (d: Doc) => {
      if (among !== null && !among.ids.has(d.id)) return false;
      const p = pointOf(d, spec);
      return p !== null && p.x >= rect.minX && p.x <= rect.maxX && p.y >= rect.minY && p.y <= rect.maxY;
    };
    // Candidats (id, segment, position), dans l'ordre : le delta d'abord (il prime sur les segments, dont
    // les versions retouchées sont masquées), puis chaque segment. La position sert à relire le document
    // sans chercher son id dans les segments.
    const cands: { id: string; seg: Segment | null; at: number }[] = [];
    // Documents d'un petit ensemble déjà relus (idSetPoints), par segment et position
    const kept = new Map<Segment, Map<number, Doc>>();
    for (const d of c.docs.values()) if (inside(d)) cands.push({ id: d.id, seg: null, at: -1 });
    for (const seg of c.segments) {
      if (cands.length > limit) break;
      const idx = seg.indexes.get(key);
      if (!(idx instanceof PointIndex)) throw new NeuroneDBError('CORRUPT', `Index ${key} manquant dans un segment`);
      const masks = c.masks.get(seg.meta.id);
      // Assez de candidats pour remplir la page même si des versions masquées s'y trouvent.
      const cap = limit + 1 - cands.length + (masks?.size ?? 0);
      let pos: number[];
      if (among !== null && among.ids.size <= this.idSetSparse) {
        // Petit ensemble : ses points gardés, sans parcourir l'index à chaque appel
        const sp = await this.idSetPoints(c, among, seg, spec, idx);
        pos = [];
        const docs = sp.docs === null ? null : new Map<number, Doc>();
        for (let k = 0; k < sp.pos.length && pos.length < cap; k++) {
          const x = sp.x[k]!;
          const y = sp.y[k]!;
          if (x >= rect.minX && x <= rect.maxX && y >= rect.minY && y <= rect.maxY) {
            pos.push(sp.pos[k]!);
            docs?.set(sp.pos[k]!, sp.docs![k]!);
          }
        }
        if (docs !== null) kept.set(seg, docs);
      } else pos = await idx.search(rect, cap, among === null ? null : await this.idSetBits(among, seg));
      if (pos.length === 0) continue;
      // Les documents gardés donnent leurs ids : pas de lecture des blocs d'ids
      const known = kept.get(seg);
      const found = known !== undefined ? pos.map((p) => known.get(p)!.id) : await seg.idsAtPositions(pos);
      found.forEach((id, k) => {
        if (!masks?.has(id)) cands.push({ id, seg, at: pos[k]! });
      });
    }
    const seen = new Set<string>();
    const uniq = cands.filter((x) => !seen.has(x.id) && seen.add(x.id));
    const truncated = uniq.length > limit;
    const want = uniq.slice(0, limit);
    // Une version non masquée est la version courante de son id (au plus une par id, hors delta) : on la
    // matérialise depuis sa position. Le delta, s'il a l'id, prime comme dans getMany.
    const out: (Doc | null)[] = new Array(want.length).fill(null);
    const bySeg = new Map<Segment, number[]>();
    want.forEach((x, i) => {
      const d = c.docs.get(x.id);
      if (d !== undefined) out[i] = structuredClone(d);
      else if (x.seg !== null) {
        const list = bySeg.get(x.seg);
        if (list === undefined) bySeg.set(x.seg, [i]);
        else list.push(i);
      }
    });
    for (const [seg, rows] of bySeg) {
      const known = kept.get(seg);
      const read: number[] = [];
      for (const i of rows) {
        const d = known?.get(want[i]!.at);
        if (d !== undefined) out[i] = structuredClone(d);
        else read.push(i);
      }
      if (read.length === 0) continue;
      const docs = await this.materialize(
        c,
        seg,
        read.map((i) => want[i]!.id),
        read.map((i) => want[i]!.at),
      );
      read.forEach((i, j) => (out[i] = docs[j]!));
    }
    const docs = out.filter((d): d is Doc => d !== null && inside(d));
    return { docs, truncated };
  }

  /**
   * Rectangle englobant des points de l'index `name` (`ensurePointIndex`), ou null s'il n'y a aucun
   * point. Sans E/S : bornes résidentes des blocs de chaque segment, et points du delta. Les versions
   * masquées (retouchées ou supprimées plus tard) comptent : le rectangle est un majorant, exact tant
   * qu'aucun document déplacé ou supprimé n'a laissé de version masquée aux bords.
   */
  async extent(collection: string, name: string): Promise<Rect | null> {
    name = wellFormed(name);
    const c = this.existing(collection);
    const spec = this.spec(c, 'point', (s) => s.name === name, `extent ${name}`);
    const key = specKey(spec);
    let out = null as Rect | null;
    const add = (r: Rect) => {
      out = out === null ? { ...r } : { minX: Math.min(out.minX, r.minX), minY: Math.min(out.minY, r.minY), maxX: Math.max(out.maxX, r.maxX), maxY: Math.max(out.maxY, r.maxY) };
    };
    for (const d of c.docs.values()) {
      const p = pointOf(d, spec);
      if (p !== null) add({ minX: p.x, minY: p.y, maxX: p.x, maxY: p.y });
    }
    for (const seg of c.segments) {
      const idx = seg.indexes.get(key);
      if (!(idx instanceof PointIndex)) throw new NeuroneDBError('CORRUPT', `Index ${key} manquant dans un segment`);
      const r = idx.extent();
      if (r !== null) add(r);
    }
    return out;
  }

  /**
   * Documents dont le point (index `name`) est dans le rectangle, comptés par case d'une grille
   * `cols` × `rows` posée sur lui, sans relire les documents : une carte de densité, pour une zone où il
   * y en a trop à montrer un par un. Case (i, j) en `counts[j * cols + i]`, x croissant avec i, y avec j ;
   * les bords droit et bas comptent dans la dernière case. Exact (delta compris, versions masquées
   * écartées). `cols` et `rows` : de 1 à 4 096, 2^20 cases au plus.
   */
  async gridCount(collection: string, name: string, rect: Rect, grid: { cols: number; rows: number }, q: { idSet?: string } = {}): Promise<{ counts: Uint32Array; total: number }> {
    name = wellFormed(name);
    const c = this.existing(collection);
    const spec = this.spec(c, 'point', (s) => s.name === name, `gridCount ${name}`);
    const among = q.idSet === undefined ? null : this.idSetOf(q.idSet, 'gridCount');
    if (typeof rect !== 'object' || rect === null || ![rect.minX, rect.minY, rect.maxX, rect.maxY].every((v) => typeof v === 'number' && Number.isFinite(v)) || rect.minX > rect.maxX || rect.minY > rect.maxY) {
      throw new NeuroneDBError('INVALID', 'gridCount : rectangle { minX, minY, maxX, maxY } attendu, min ≤ max');
    }
    const { cols, rows } = grid ?? ({} as { cols: number; rows: number });
    if (!Number.isInteger(cols) || !Number.isInteger(rows) || cols < 1 || rows < 1 || cols > 4096 || rows > 4096 || cols * rows > 1 << 20) {
      throw new NeuroneDBError('INVALID', 'gridCount : cols et rows entiers de 1 à 4 096, 2^20 cases au plus');
    }
    const counts = new Uint32Array(cols * rows);
    let total = 0;
    const sx = rect.maxX > rect.minX ? cols / (rect.maxX - rect.minX) : 0;
    const sy = rect.maxY > rect.minY ? rows / (rect.maxY - rect.minY) : 0;
    // Miroir du delta (il prime sur les segments, dont les versions retouchées sont masquées)
    for (const d of c.docs.values()) {
      if (among !== null && !among.ids.has(d.id)) continue;
      const p = pointOf(d, spec);
      if (p === null || p.x < rect.minX || p.x > rect.maxX || p.y < rect.minY || p.y > rect.maxY) continue;
      counts[Math.min(rows - 1, Math.floor((p.y - rect.minY) * sy)) * cols + Math.min(cols - 1, Math.floor((p.x - rect.minX) * sx))]!++;
      total++;
    }
    const key = specKey(spec);
    for (const seg of c.segments) {
      const idx = seg.indexes.get(key);
      if (!(idx instanceof PointIndex)) throw new NeuroneDBError('CORRUPT', `Index ${key} manquant dans un segment`);
      const masks = c.masks.get(seg.meta.id);
      let skip: Set<number> | null = null;
      if (masks !== undefined && masks.byId.size > 0) {
        skip = new Set();
        for (const p of await seg.positions([...masks.byId.keys()])) if (p >= 0) skip.add(p);
      }
      if (among !== null && among.ids.size <= this.idSetSparse) {
        // Petit ensemble : ses points gardés, comptés comme dans l'index (même case pour un même point)
        const sp = await this.idSetPoints(c, among, seg, spec, idx);
        for (let k = 0; k < sp.pos.length; k++) {
          const x = sp.x[k]!;
          const y = sp.y[k]!;
          if (x < rect.minX || x > rect.maxX || y < rect.minY || y > rect.maxY || skip?.has(sp.pos[k]!)) continue;
          counts[Math.min(rows - 1, Math.floor((y - rect.minY) * sy)) * cols + Math.min(cols - 1, Math.floor((x - rect.minX) * sx))]!++;
          total++;
        }
      } else total += await idx.countGrid(rect, cols, rows, counts, skip, among === null ? null : await this.idSetBits(among, seg));
    }
    return { counts, total };
  }

  // ---------- ensembles d'ids ----------

  private idSets = new Map<string, IdSet>();
  private nextIdSet = 1;
  private idSetMax = ID_SET_MAX;
  /** @internal Taille au plus d'un petit ensemble d'ids (ID_SET_SPARSE) ; 0 : toujours le parcours de l'index (tests). */
  idSetSparse = ID_SET_SPARSE;
  /** @internal Taille au plus d'un ensemble dont les documents relus sont gardés (ID_SET_DOCS) ; 0 : jamais (tests). */
  idSetDocs = ID_SET_DOCS;
  /** @internal Faux : les points d'un petit ensemble viennent toujours de ses documents relus, quel que soit le coût d'un parcours de l'index (tests). */
  idSetByCost = true;

  /**
   * Garde un ensemble d'ids dans le moteur, pour limiter `inBox` et `gridCount` à ces documents
   * (option `idSet`) sans renvoyer les ids à chaque appel : le résultat d'une requête montré sur une carte qui
   * se déplace. Les ids ne sont liés à aucune collection ; leurs positions sont cherchées dans un
   * segment la première fois qu'il est lu, puis gardées tant qu'il vit (un bit par document). Au plus
   * ID_SET_MAX ensembles ; `dropIdSet` libère, la fermeture aussi.
   */
  idSet(ids: string[]): string {
    this.check();
    if (!Array.isArray(ids) || ids.some((id) => typeof id !== 'string')) throw new NeuroneDBError('INVALID', 'idSet : tableau d\'ids (textes) attendu');
    if (this.idSets.size >= this.idSetMax) throw new NeuroneDBError('INVALID', `idSet : ${this.idSetMax} ensembles au plus, libérer avec dropIdSet`);
    const handle = `ids${this.nextIdSet++}`;
    this.idSets.set(handle, { ids: new Set(wellFormedValue(ids)), found: new WeakMap(), bits: new WeakMap(), points: new WeakMap() });
    return handle;
  }

  /**
   * Garde comme ensemble d'ids (idSet) toute la réponse d'une requête (`query`, par ses index), sans la faire
   * passer par l'appelant ; son nom et son nombre d'ids. Une réponse vérifiée depuis ses positions (texte)
   * donne aussi ses positions par segment : rien à chercher pour les segments qu'elle a lus.
   */
  async idSetOfQuery(collection: string, expr: QueryExpr): Promise<{ set: string; total: number }> {
    this.check();
    const c = this.existing(collection);
    if (this.idSets.size >= this.idSetMax) throw new NeuroneDBError('INVALID', `idSetOfQuery : ${this.idSetMax} ensembles au plus, libérer avec dropIdSet`);
    const ids = new Set<string>();
    for (let after: string | null = null; ; ) {
      const page: { ids: string[]; next: string | null; unplanned?: true } = await this.query(collection, expr, { limit: 100_000, after, indexOnly: true });
      if (page.unplanned) throw new NeuroneDBError('INVALID', 'idSetOfQuery : requête que les index ne servent pas');
      for (const id of page.ids) ids.add(id);
      if ((after = page.next) === null) break;
    }
    const set: IdSet = { ids, found: new WeakMap(), bits: new WeakMap(), points: new WeakMap() };
    const a = this.lastAnswer;
    if (a !== null && a.collection === collection && a.key === JSON.stringify(wellFormedValue(expr)) && a.stamp === (this.stamps.get(collection) ?? 0)) {
      for (const seg of a.segments) if (c.segments.includes(seg)) set.found.set(seg, a.hits.get(seg) ?? { ids: [], at: [] });
    }
    if (this.idSets.size >= this.idSetMax) throw new NeuroneDBError('INVALID', `idSetOfQuery : ${this.idSetMax} ensembles au plus, libérer avec dropIdSet`);
    const handle = `ids${this.nextIdSet++}`;
    this.idSets.set(handle, set);
    return { set: handle, total: ids.size };
  }

  /** Libère un ensemble d'ids ; faux s'il n'existait pas. */
  dropIdSet(handle: string): boolean {
    this.check();
    return this.idSets.delete(handle);
  }

  private idSetOf(handle: unknown, op: string): IdSet {
    const set = typeof handle === 'string' ? this.idSets.get(handle) : undefined;
    if (set === undefined) throw new NeuroneDBError('INVALID', `${op} : ensemble d'ids inconnu (idSet)`);
    return set;
  }

  /** Bits des positions du segment qui portent un id de l'ensemble, cherchés une fois par segment. */
  private async idSetBits(set: IdSet, seg: Segment): Promise<Uint8Array> {
    let bits = set.bits.get(seg);
    if (bits !== undefined) return bits;
    bits = new Uint8Array(Math.ceil(seg.meta.docs / 8));
    const known = set.found.get(seg);
    if (known !== undefined || set.ids.size <= this.idSetSparse) {
      // Positions déjà connues (réponse d'une requête) ou d'un petit ensemble (idSetFound), partagées avec ses points
      for (const p of (known ?? (await this.idSetFound(set, seg))).at) bits[p >>> 3]! |= 1 << (p & 7);
      set.bits.set(seg, bits);
      return bits;
    }
    const ids = [...set.ids].sort();
    for (let i = 0; i < ids.length; i += ID_SET_BATCH) {
      for (const p of await seg.positions(ids.slice(i, i + ID_SET_BATCH))) if (p >= 0) bits[p >>> 3]! |= 1 << (p & 7);
    }
    set.bits.set(seg, bits);
    return bits;
  }

  /** Ids d'un petit ensemble rangés dans le segment, et leurs positions (même ordre), cherchés une fois par segment. */
  private async idSetFound(set: IdSet, seg: Segment): Promise<{ ids: string[]; at: number[] }> {
    const known = set.found.get(seg);
    if (known !== undefined) return known;
    const ids: string[] = [];
    const at: number[] = [];
    const sorted = [...set.ids].sort();
    for (let i = 0; i < sorted.length; i += ID_SET_BATCH) {
      const batch = sorted.slice(i, i + ID_SET_BATCH);
      (await seg.positions(batch)).forEach((p, k) => {
        if (p >= 0) {
          ids.push(batch[k]!);
          at.push(p);
        }
      });
    }
    const out = { ids, at };
    set.found.set(seg, out);
    return out;
  }

  /**
   * Points (index `spec`) des documents d'un petit ensemble d'ids rangés dans le segment, versions masquées
   * comprises (écartées par l'appelant, comme dans l'index), gardés tant que l'ensemble et le segment vivent
   * (un segment ne change pas : ses points non plus). Pris par le moins coûteux, en blocs du cache : relire
   * leurs documents depuis leur position (environ un bloc par document, mesuré ; le point calculé comme à la
   * construction de l'index, pointOf ; les documents gardés pour inBox), ou parcourir tout l'index du
   * segment avec les bits de l'ensemble (sans lecture pour le compter : bornes résidentes).
   */
  private async idSetPoints(c: Collection, set: IdSet, seg: Segment, spec: Extract<IndexSpec, { kind: 'point' }>, idx: PointIndex): Promise<SparsePoints> {
    const key = specKey(spec);
    let bySpec = set.points.get(seg);
    const known = bySpec?.get(key);
    if (known !== undefined) return known;
    const { ids, at } = await this.idSetFound(set, seg);
    const keepPoints = (out: SparsePoints) => {
      if (bySpec === undefined) set.points.set(seg, (bySpec = new Map()));
      bySpec.set(key, out);
      return out;
    };
    const everywhere = { minX: -Infinity, minY: -Infinity, maxX: Infinity, maxY: Infinity };
    if (this.idSetByCost && at.length > idx.cacheBlocksIn(everywhere)) return keepPoints({ ...(await idx.pointsWith(await this.idSetBits(set, seg))), docs: null });
    const docs = await this.materialize(c, seg, ids, at);
    const pos: number[] = [];
    const xs: number[] = [];
    const ys: number[] = [];
    const keep: Doc[] | null = set.ids.size <= this.idSetDocs ? [] : null;
    docs.forEach((d, k) => {
      const p = pointOf(d, spec);
      if (p === null) return;
      pos.push(at[k]!);
      xs.push(p.x);
      ys.push(p.y);
      keep?.push(d);
    });
    return keepPoints({ pos: Uint32Array.from(pos), x: Float64Array.from(xs), y: Float64Array.from(ys), docs: keep });
  }

  // ---------- état ----------

  /** @internal Nœuds des segments de la collection (somme par segment ; exact quand il n'y en a qu'un). */
  nodeCount(collection: string): number {
    return this.existing(collection).segments.reduce((n, s) => n + s.meta.n, 0);
  }

  stats(): EngineStats {
    this.check();
    const collections: EngineStats['collections'] = {};
    let resident = 0;
    let cachedNames = 0;
    for (const [name, c] of this.colls) {
      let docs = c.docs.size - c.maskCount;
      for (const seg of c.segments) {
        docs += seg.meta.docs;
        resident += seg.residentBytes;
        cachedNames += seg.cachedNames;
      }
      for (const m of c.masks.values()) resident += m.approxBytes;
      // Miroir du delta : objets JavaScript, environ deux fois leur texte JSON (ventilation du banc
      // bench/resident-memory.ts), plus une entrée de Map par document ; calculé ici seulement (au plus
      // deltaMaxRows documents), pour ne rien coûter aux écritures
      for (const d of c.docs.values()) resident += 2 * JSON.stringify(d).length + 64;
      collections[name] = { edges: c.edges !== null, segments: c.segments.length, docs, deltaDocs: c.docs.size, masks: c.maskCount };
    }
    return {
      cacheBudgetBytes: this.cacheBudget,
      cacheAllocatedBytes: this.cache.allocatedBytes,
      residentBytes: resident,
      cachedNames,
      blockBytes: this.body.blockBytes,
      encrypted: this.manifest.ring !== null,
      generation: this.manifest.currentGeneration,
      collections,
      deltaRows: this.deltaRows,
      cache: this.cache.takeStats(),
      heapBytes: (performance as Performance & { memory?: { usedJSHeapSize: number } }).memory?.usedJSHeapSize ?? null,
    };
  }

  private closeAll(): void {
    for (const c of this.colls.values()) for (const s of c.segments) s.close();
    for (const s of this.deferred) s.close(); // remplacés, gardés par une image : purgés à la réouverture
    this.deferred.clear();
    this.retained.clear();
    this.snapshots.clear();
    this.colls.clear();
    this.cache.clear();
    this.journal?.close();
    this.journal = null;
  }

  // ---------- abonnements ----------

  /** Exécute une requête suivie. */
  private run(q: LiveQuery): Promise<unknown> {
    if (typeof q !== 'object' || q === null) return Promise.reject(new NeuroneDBError('INVALID', 'Requête invalide'));
    switch (q.op) {
      case 'get':
        return this.get(q.collection, q.id);
      case 'getMany':
        return this.getMany(q.collection, q.ids);
      case 'find':
        return this.find(q.collection, { where: q.where, limit: q.limit, after: q.after });
      case 'scan':
        return this.scan(q.collection, { limit: q.limit, after: q.after });
      case 'inBox':
        return this.inBox(q.collection, q.name, q.rect, { limit: q.limit });
      case 'inWindow':
        return this.inWindow(q.collection, q.name, q.window, { limit: q.limit, after: q.after });
      case 'search':
        return this.search(q.collection, q.name, q.text, { limit: q.limit, after: q.after, prefix: q.prefix, rank: q.rank });
      case 'neighbors':
        return this.neighbors(q.collection, q.id, { depth: q.depth, window: q.window, limit: q.limit });
      case 'path':
        return this.path(q.collection, q.from, q.to, { maxDepth: q.maxDepth, window: q.window });
      default:
        return Promise.reject(new NeuroneDBError('INVALID', `Requête inconnue : ${String((q as { op?: unknown }).op)}`));
    }
  }

  /**
   * Suit une requête : rend son résultat initial (une requête invalide est refusée tout de suite), puis
   * `cb` reçoit le nouveau résultat chaque fois qu'il change, après des écritures dans sa collection
   * (réévaluée par `refresh`, une fois par lot d'écritures). Rend aussi l'id de l'abonnement.
   */
  async subscribe(q: LiveQuery, cb: (u: LiveUpdate) => void): Promise<{ id: number; result: unknown }> {
    this.check();
    q = wellFormedValue(q);
    const result = await this.run(q);
    const id = this.nextSub++;
    this.subs.set(id, { q, result, last: JSON.stringify(result), ...Engine.resultIds(result), cb });
    return { id, result };
  }

  unsubscribe(id: number): void {
    this.subs.delete(id);
  }

  /** Nombre d'abonnements en cours. */
  get subscriptions(): number {
    return this.subs.size;
  }

  /** Note des changements (état final par id ; absent : tout peut avoir changé) pour la prochaine réévaluation. */
  /** Crochet des points de pause des opérations longues (`setPause`). */
  private pauseHook: (() => Promise<void>) | null = null;
  private inPause = false;

  /**
   * Crochet appelé aux points de pause des opérations longues (compaction, donc validation d'un
   * chargement en masse de plusieurs lots, et construction d'un index sur une collection existante),
   * quand aucune lecture du cache n'est en cours : l'hôte peut y faire des lectures, une à la fois,
   * puis rend la main. Il ne doit rien écrire. Une opération appelée pendant une pause n'en fait pas.
   */
  setPause(fn: (() => Promise<void>) | null): void {
    this.pauseHook = fn;
  }

  /** @internal Taille au plus d'une fusion automatique (`mergeMaxDocs`), pour la fusion finale d'un chargement en masse. */
  get mergeMax(): number {
    return this.mergeMaxDocs;
  }

  /** @internal Le point de pause, pour la vérification des ids d'un chargement en masse (`BulkLoader`). */
  get pauseAt(): () => Promise<void> {
    return this.pausePoint;
  }

  private readonly pausePoint = async (): Promise<void> => {
    if (this.pauseHook === null || this.inPause) return;
    this.inPause = true;
    try {
      await this.pauseHook();
    } finally {
      this.inPause = false;
    }
  };

  /** Changements de données par collection (`touch`) : un plan gardé n'est repris que sur le même compte. */
  private stamps = new Map<string, number>();
  /** Candidats triés de la dernière requête paginée, pour sa page suivante. */
  private keptPlan: { collection: string; key: string; stamp: number; sorted: string[]; exact: boolean } | null = null;
  /**
   * Dernière réponse vérifiée depuis les positions de ses candidats (verifyAt), tant que la collection ne
   * change pas : les pages suivantes et `idSetOfQuery` la reprennent sans relire de documents.
   */
  private lastAnswer: ({ collection: string; key: string; stamp: number } & VerifiedAnswer) | null = null;

  private touch(collection: string, changes?: readonly (readonly [string, Doc | null])[], before?: Map<string, Doc | null>): void {
    this.stamps.set(collection, (this.stamps.get(collection) ?? 0) + 1);
    if (this.subs.size === 0) return;
    let ch = this.dirty.get(collection);
    if (ch === undefined) this.dirty.set(collection, (ch = { final: new Map(), before: new Map(), all: false }));
    if (changes === undefined) ch.all = true;
    else for (const [id, d] of changes) ch.final.set(id, d); // le dernier lot l'emporte
    // Le premier lot l'emporte : la version sur laquelle le dernier résultat a été calculé.
    if (before !== undefined) for (const [id, d] of before) if (!ch.before.has(id)) ch.before.set(id, d);
  }

  /** Vrai si un abonnement neighbors suit cette collection. */
  private followsNeighbors(collection: string): boolean {
    for (const s of this.subs.values()) if (s.q.op === 'neighbors' && s.q.collection === collection) return true;
    return false;
  }

  /** Ids d'un résultat de liste (`docs`), et sa page suivante ; null : résultat sans liste. */
  private static resultIds(result: unknown): { ids: Set<string> | null; next: string | null } {
    const r = result as { docs?: { id: string }[]; next?: string | null } | null;
    if (r === null || typeof r !== 'object' || !Array.isArray(r.docs)) return { ids: null, next: null };
    return { ids: new Set(r.docs.map((d) => d.id)), next: r.next ?? null };
  }

  /**
   * Vrai si le changement peut modifier le résultat de l'abonnement : un id du dernier résultat est
   * touché (il peut en sortir), ou une nouvelle version satisfait la requête (elle peut y entrer).
   * Conservateur : un vrai de trop ne coûte qu'une réévaluation, les résultats étant comparés.
   */
  private mayAffect(s: { q: LiveQuery; result: unknown; ids: Set<string> | null; next: string | null }, ch: Change): boolean {
    const q = s.q;
    if (ch.all) return true;
    switch (q.op) {
      case 'get':
        return ch.final.has(q.id);
      case 'getMany':
        return q.ids.some((id) => ch.final.has(id));
      case 'neighbors':
        return this.neighborsMayChange(q, s.result, ch);
      case 'path':
        // Un chemin plus court peut passer par des nœuds que rien ne retient : réévalué.
        return true;
    }
    if (s.ids === null) return true;
    for (const id of ch.final.keys()) if (s.ids.has(id)) return true;
    const c = this.colls.get(q.collection);
    if (c === undefined) return true;
    let enters: ((d: Doc) => boolean) | null = null;
    switch (q.op) {
      case 'find': {
        const [path] = Object.keys(q.where);
        const spec = c.meta.indexes.find((x) => x.kind === 'field' && x.path === path && x.expr === undefined);
        if (path === undefined || spec === undefined || spec.kind !== 'field') return true;
        const parts = parsePath(path);
        enters = (d) => matches(d, parts, q.where[path]!, spec.fold);
        break;
      }
      case 'scan': {
        const after = q.after ?? null;
        enters = (d) => (after === null || d.id > after) && (s.next === null || d.id <= s.next);
        break;
      }
      case 'inBox': {
        const inside = this.insideBox(q);
        if (inside === null) return true;
        enters = inside;
        break;
      }
      case 'inWindow': {
        const spec = c.meta.indexes.find((x) => x.kind === 'interval' && x.name === q.name);
        if (spec === undefined || spec.kind !== 'interval') return true;
        enters = (d) => intervalsOf(d, spec).some((iv) => iv.start <= q.window[1] && iv.end >= q.window[0]);
        break;
      }
      case 'search': {
        const spec = c.meta.indexes.find((x) => x.kind === 'text' && x.name === q.name);
        if (spec === undefined || spec.kind !== 'text') return true;
        const terms = tokenize(q.text);
        if (terms.length === 0) return false;
        const last = terms[terms.length - 1]!;
        const paths = spec.paths.map(parsePath);
        // Le dernier mot est pris comme un début de mot : ensemble plus large que la recherche, sans risque.
        enters = (d) => {
          const words = wordsOf(d, paths);
          return terms.slice(0, -1).every((t) => words.includes(t)) && words.some((w) => w.startsWith(last));
        };
        break;
      }
    }
    if (enters === null) return true;
    for (const d of ch.final.values()) if (d !== null && enters(d)) return true;
    return false;
  }

  /**
   * Voisinage atteint (résultat et départ) : une arête ne peut le changer que si l'une de ses
   * extrémités y est, avant ou après l'écriture. Une arête nouvelle entre deux nœuds non atteints
   * n'en atteint aucun ; une arête retirée ne compte qu'à l'intérieur. Conservateur si le résultat
   * a été coupé par `limit`, ou si une version d'avant manque.
   */
  private neighborsMayChange(q: Extract<LiveQuery, { op: 'neighbors' }>, result: unknown, ch: Change): boolean {
    const edges = this.colls.get(q.collection)?.edges ?? null;
    if (edges === null || !Array.isArray(result)) return true;
    if (q.limit !== undefined && result.length >= q.limit) return true;
    const ball = new Set<unknown>(result);
    ball.add(q.id);
    const touches = (d: Doc | null) => d !== null && (ball.has(d[edges.from]) || ball.has(d[edges.to]));
    for (const [id, d] of ch.final) {
      if (!ch.before.has(id)) return true;
      if (touches(ch.before.get(id)!) || touches(d)) return true;
    }
    return false;
  }

  /** Prédicat « le point du document est dans le rectangle » d'une requête inBox (null : index inconnu). */
  private insideBox(q: Extract<LiveQuery, { op: 'inBox' }>): ((d: Doc) => boolean) | null {
    const spec = this.colls.get(q.collection)?.meta.indexes.find((x) => x.kind === 'point' && x.name === q.name);
    if (spec === undefined || spec.kind !== 'point') return null;
    const r = q.rect;
    return (d) => {
      const p = pointOf(d, spec);
      return p !== null && p.x >= r.minX && p.x <= r.maxX && p.y >= r.minY && p.y <= r.maxY;
    };
  }

  /**
   * Nouveau résultat d'une vue inBox non tronquée, sans la rejouer : l'ancien, moins les ids touchés,
   * plus leurs nouvelles versions dans le rectangle (inBox ne garantit aucun ordre). Null quand il faut
   * la rejouer : résultat tronqué, limite dépassée, index inconnu, tout a pu changer.
   */
  private patchBox(s: Sub, ch: Change): { docs: Doc[]; truncated: boolean } | null {
    if (s.q.op !== 'inBox' || ch.all) return null;
    const last = s.result as { docs?: Doc[]; truncated?: boolean } | null;
    if (last === null || typeof last !== 'object' || !Array.isArray(last.docs) || last.truncated !== false) return null;
    const inside = this.insideBox(s.q);
    if (inside === null) return null;
    const docs = last.docs.filter((d) => !ch.final.has(d.id));
    for (const d of ch.final.values()) if (d !== null && inside(d)) docs.push(structuredClone(d));
    const limit = s.q.limit ?? 1000;
    return docs.length > limit ? null : { docs, truncated: false };
  }

  /** Nombre de réévaluations d'abonnements faites (rejeux complets ; mesure du coût des abonnements). */
  reevaluations = 0;
  /** Nombre de vues inBox mises à jour sans être rejouées. */
  patches = 0;

  /** Vrai si des écritures attendent la réévaluation des abonnements. */
  get stale(): boolean {
    return this.dirty.size > 0;
  }

  /** Ce qui reste à réévaluer (tests). */
  private takeDirty(): Map<string, Change> {
    const d = new Map(this.dirty);
    this.dirty.clear();
    return d;
  }

  /**
   * Réévalue les abonnements des collections modifiées depuis le dernier appel, et prévient ceux dont
   * le résultat a changé (comparaison du résultat sérialisé). Le Worker l'appelle quand il n'a plus de
   * requête en attente : plusieurs écritures rapprochées donnent une seule notification.
   */
  async refresh(): Promise<void> {
    if (this.closed || this.dirty.size === 0) return;
    const dirty = this.takeDirty();
    for (const [id, s] of [...this.subs]) {
      const ch = dirty.get(s.q.collection);
      if (ch === undefined || !this.subs.has(id)) continue;
      let update: LiveUpdate | null;
      try {
        if (!this.mayAffect(s, ch)) continue;
        let result: unknown = this.patchBox(s, ch);
        if (result !== null) this.patches++;
        else {
          this.reevaluations++;
          result = await this.run(s.q);
        }
        const fp = JSON.stringify(result);
        update = fp === s.last ? null : { result };
        s.last = fp;
        s.result = result;
        Object.assign(s, Engine.resultIds(result));
      } catch (error) {
        update = { error };
        s.last = '';
        s.result = null; // pas de mise à jour à partir d'un résultat périmé : la prochaine fois, rejouée
      }
      if (update !== null) s.cb(update);
    }
  }

  /** Ferme tous les fichiers (les handles synchrones sont relâchés tout de suite) et efface le cache. */
  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.subs.clear();
    this.idSets.clear();
    this.dirty.clear();
    this.auxBusy = 0; // plus de purge : les orphelins le seront à la réouverture
    this.sweepWanted = false;
    this.closeAll();
    this.manifest.ring?.close();
  }
}


/**
 * Parcours bidirectionnel en largeur de `a` vers `b` : à chaque niveau, le côté le moins coûteux
 * (`cost`) s'étend d'un niveau entier ; parmi les rencontres du niveau, la plus courte l'emporte.
 */
async function bidirectional<T>(a: T, b: T, maxDepth: number, cost: (frontier: T[]) => number, expand: (frontier: T[]) => Promise<T[][]>): Promise<T[] | null> {
  const side = (start: T) => ({ parent: new Map<T, T>([[start, start]]), level: new Map<T, number>([[start, 0]]), frontier: [start], depth: 0 });
  const A = side(a);
  const B = side(b);
  while (A.depth + B.depth < maxDepth && A.frontier.length > 0 && B.frontier.length > 0) {
    const [s, o] = cost(A.frontier) <= cost(B.frontier) ? [A, B] : [B, A];
    const lists = await expand(s.frontier);
    const next: T[] = [];
    let best: { v: T; total: number } | null = null;
    s.frontier.forEach((u, k) => {
      for (const v of lists[k] ?? []) {
        if (s.parent.has(v)) continue;
        s.parent.set(v, u);
        s.level.set(v, s.depth + 1);
        next.push(v);
        const lo = o.level.get(v);
        if (lo !== undefined && (best === null || s.depth + 1 + lo < best.total)) best = { v, total: s.depth + 1 + lo };
      }
    });
    s.depth++;
    s.frontier = next;
    if (best !== null) {
      const meet = (best as { v: T }).v;
      const left: T[] = [];
      for (let x = meet; ; x = A.parent.get(x)!) {
        left.unshift(x);
        if (x === a) break;
      }
      for (let x = meet; x !== b; ) {
        x = B.parent.get(x)!;
        left.push(x);
      }
      return left;
    }
  }
  return null;
}

/**
 * Avancement d'une validation de chargement en masse (`commit({ onProgress })`) : `write`, le
 * dernier lot écrit en segment ; `index`, ses index (n sur total) ; `check`, les ids de tous les lots
 * comparés (ids lus sur total), pour refuser un doublon avant de publier ; `merge`, la fusion des lots en un
 * segment (documents relus sur total, versions masquées comprises) ; `mergeIndex`, les index du
 * segment fusionné (n sur total) ; `build`, la construction d'un index sur les segments existants
 * (`ensure…Index({ onProgress })` : documents relus sur total, 0 sur total au départ).
 */
export interface CommitProgress {
  /** `recover` : documents traités par `Engine.recover` (recopiés, écartés ou perdus) sur ceux à lire. */
  step: 'write' | 'index' | 'check' | 'merge' | 'mergeIndex' | 'recover' | 'build';
  done: number;
  total: number;
}

export type ProgressFn = (p: CommitProgress) => void;

/**
 * Découpe une suite de segments en paquets de voisins (dans l'ordre donné) dont la somme des poids
 * (documents par défaut) tient dans `cap` ; un segment plus lourd que `cap` fait un paquet seul.
 * Déterministe : rappelée sur la même suite, elle rend les mêmes paquets.
 */
export function runsOf(segs: readonly Segment[], cap: number, weight: (seg: Segment) => number = (seg) => seg.meta.docs): Segment[][] {
  const out: Segment[][] = [];
  let run: Segment[] = [];
  let sum = 0;
  for (const seg of segs) {
    const w = weight(seg);
    if (run.length > 0 && sum + w > cap) {
      out.push(run);
      run = [];
      sum = 0;
    }
    run.push(seg);
    sum += w;
  }
  if (run.length > 0) out.push(run);
  return out;
}

export class BulkLoader {
  private readonly lot: LotBuilder;
  /** Segments déjà écrits (pas encore publiés). Leurs ids sont vérifiés ensemble à la validation. */
  private written: { seg: Segment }[] = [];
  private total = 0;
  private done = false;
  private published = false;
  /** Mode pipeline (exécuteur fourni) ; null : écriture sur place. */
  private readonly pipe: BulkPipeline | null;
  /** Chemins de vecteurs retirés des corps : mesure d'un document en mode pipeline. */
  private readonly strip: VectorPath[];
  /** Des index ou des arêtes lisent les valeurs : ils voient le document relu du texte stocké. */
  private readonly reads: boolean;

  constructor(
    private readonly engine: Engine,
    readonly collection: string,
    private readonly fields: EdgeFields | null,
    indexes: readonly IndexSpec[],
    private readonly chunk: { docs: number; bytes: number },
    exec: BulkExecutor | null = null,
  ) {
    this.lot = new LotBuilder(fields, indexes);
    this.strip = vectorPathsOf(indexes);
    this.reads = indexes.length > 0 || fields !== null;
    this.pipe = exec === null ? null : new BulkPipeline(engine, collection, exec, chunk);
  }

  /**
   * Ajoute un lot de documents ; un lot invalide est refusé en entier. Un segment est écrit tous les
   * `bulkChunkDocs` documents (ou `bulkChunkBytes` de texte) : `onProgress` en donne l'avancement
   * (`write`, `index`), comme pour le dernier à la validation.
   */
  async add(batch: readonly Doc[], opts: { onProgress?: ProgressFn } = {}): Promise<void> {
    if (this.pipe !== null) {
      // Même contrôle que sur place ; le lot part en texte. `sizes` : la mesure de `LotBuilder.chars`,
      // pour que les lots soient coupés aux mêmes documents que sur place
      const texts: string[] = [];
      const sizes: number[] = [];
      for (const d of batch) {
        const text = checkDoc(d, this.fields);
        const clean = wellFormedJson(text);
        // Mesuré comme sur place : relu du texte quand des index ou des arêtes lisent les valeurs
        const doc = clean === text && !this.reads ? d : (JSON.parse(clean) as Doc);
        texts.push(clean);
        sizes.push(doc.id.length + segmentBody(doc, this.fields, this.strip).length);
      }
      return this.pipe.add(texts, sizes, opts.onProgress);
    }
    if (this.done) throw new NeuroneDBError('CLOSED', 'Chargement déjà terminé');
    // Demi-paires isolées remplacées par U+FFFD : relu depuis le texte nettoyé, s'il a changé ou si des
    // index lisent les valeurs (NaN, Date, toJSON : les index voient le texte stocké, comme en pipeline)
    const docs = batch.map((d) => {
      const text = checkDoc(d, this.fields);
      const clean = wellFormedJson(text);
      return clean === text && !this.reads ? d : (JSON.parse(clean) as Doc);
    });
    for (const d of docs) {
      this.lot.push(d);
      this.total++;
      if (this.lot.size >= this.chunk.docs || this.lot.chars >= this.chunk.bytes) await this.spill(opts.onProgress);
    }
  }

  get count(): number {
    if (this.pipe !== null) return this.pipe.count;
    return this.total;
  }

  /**
   * Écrit le lot en cours comme un segment (non publié). Ses ids ne sont pas comparés à ceux des lots
   * précédents ici (un coût qui grandissait avec le nombre de lots quand les ids ne viennent pas dans
   * l'ordre) : tous le sont en une passe à la validation (`findDuplicateId`).
   */
  private async spill(onProgress?: ProgressFn): Promise<void> {
    // Le lot n'est remis à zéro qu'après l'écriture : un échec le laisse tel quel
    const p = this.lot.peek();
    const seg = await this.engine.writeBulkSegment(p.names, p.edges, p.ids, p.bodies, p.builders, onProgress);
    this.written.push({ seg });
    this.lot.take();
  }

  /**
   * Écrit le dernier lot et publie tous les segments d'un coup. Rend le nombre de documents, de
   * segments, et de nœuds (somme par segment : un nœud présent dans deux lots compte deux fois). Un id
   * en double est refusé (INVALID).
   */
  async commit(opts: { onProgress?: ProgressFn } = {}): Promise<{ nodes: number; docs: number; segments: number }> {
    if (this.pipe !== null) return this.pipe.commit(opts.onProgress);
    if (this.done) throw new NeuroneDBError('CLOSED', 'Chargement déjà terminé');
    this.done = true;
    const onProgress = opts.onProgress;
    try {
      if (this.lot.size > 0 || this.written.length === 0) await this.spill(onProgress);
      // Ids en double d'un lot à l'autre : une passe sur tous leurs ids triés, avant de rien publier
      if (this.written.length > 1) {
        const dup = await findDuplicateId(
          this.written.map((w) => w.seg),
          { onProgress: onProgress ? (done, total) => onProgress({ step: 'check', done, total }) : undefined, pause: this.engine.pauseAt },
        );
        if (dup !== null) throw new NeuroneDBError('INVALID', `Id en double dans le chargement : ${dup}`);
      }
      await this.engine.publishBulk(
        this.collection,
        this.written.map((w) => w.seg),
      );
      this.published = true;
    } catch (err) {
      if (!this.published) for (const w of this.written) await this.engine.discardSegment(w.seg);
      this.engine.abandon(this.collection);
      throw err;
    } finally {
      this.lot.take();
    }
    const chunks = this.written.length;
    this.written = [];
    // Plusieurs lots : réunis en segments d'au plus `mergeMaxDocs` documents (un seul, chemin rapide des
    // parcours, quand tout y tient), chacun publié avant le suivant : l'espace en plus au pic est celui
    // d'un paquet, pas de tout le chargement (décision 43). Le chargement est publié : un stockage plein
    // ici le laisse en partie en lots (QUOTA, opération validée ; `compact` avec `maxDocs` le reprend).
    if (chunks > 1) {
      try {
        await this.engine.compact(this.collection, { onProgress, maxDocs: this.engine.mergeMax });
      } catch (err) {
        throw isQuota(err) ? quotaAfterCommit(err) : err;
      }
    }
    const st = this.engine.stats().collections[this.collection]!;
    return { nodes: this.engine.nodeCount(this.collection), docs: this.total, segments: st.segments };
  }

  /** Abandonne le chargement sans rien publier ; les segments déjà écrits sont supprimés. */
  async abort(): Promise<void> {
    if (this.pipe !== null) return this.pipe.abort();
    if (this.done) return;
    this.done = true;
    for (const w of this.written) await this.engine.discardSegment(w.seg);
    this.written = [];
    this.engine.abandon(this.collection);
  }
}

/** Les `size` meilleures notes vues (tas minimal), avec leur position. */
class TopK {
  private readonly score: Float64Array;
  private readonly pos: Int32Array;
  private n = 0;

  constructor(private readonly size: number) {
    this.score = new Float64Array(Math.max(1, size));
    this.pos = new Int32Array(Math.max(1, size));
  }

  add(score: number, pos: number): void {
    if (this.n < this.size) {
      let i = this.n++;
      this.score[i] = score;
      this.pos[i] = pos;
      while (i > 0) {
        const p = (i - 1) >> 1;
        if (this.score[p]! <= this.score[i]!) break;
        this.swap(i, p);
        i = p;
      }
      return;
    }
    if (this.size === 0 || score <= this.score[0]!) return;
    this.score[0] = score;
    this.pos[0] = pos;
    for (let i = 0; ; ) {
      const l = 2 * i + 1;
      const r = l + 1;
      let m = i;
      if (l < this.n && this.score[l]! < this.score[m]!) m = l;
      if (r < this.n && this.score[r]! < this.score[m]!) m = r;
      if (m === i) break;
      this.swap(i, m);
      i = m;
    }
  }

  private swap(a: number, b: number): void {
    const s = this.score[a]!;
    this.score[a] = this.score[b]!;
    this.score[b] = s;
    const p = this.pos[a]!;
    this.pos[a] = this.pos[b]!;
    this.pos[b] = p;
  }

  items(): { score: number; pos: number }[] {
    return Array.from({ length: this.n }, (_, i) => ({ score: this.score[i]!, pos: this.pos[i]! }));
  }
}
