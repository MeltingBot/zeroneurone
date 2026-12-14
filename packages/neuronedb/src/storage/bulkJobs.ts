// Travaux d'un chargement en masse sous forme de fonctions libres (sans dépendance au moteur) : préparer
// un lot, l'écrire comme segment non publié, fusionner un paquet de lots. Le moteur les appelle sur
// place ; un exécuteur pourra les appeler dans un autre contexte avec les mêmes arguments.

import type { KeyRing } from '../crypto/keys';
import { NeuroneDBError } from '../errors';
import { parsePath } from '../indexes/fields';
import { IndexBuilder, specKey, type IndexSpec } from '../indexes/specs';
import { MAX_DATE, UNDATED } from '../shared';
import type { Doc, EdgeFields, Json, ProgressFn } from '../engine';
import { BlockCache } from './cache';
import { mergeSegments, type MergeOptions } from './compact';
import { Dictionary } from './dictionary';
import { EdgeBuffer } from '../indexes/adjacency/csr';
import { FileBusyError, TrackingDir, type Dir } from './fs';
import { writeNgramIndex } from './ngrams';
import { writePointIndex } from './points';
import { parseBody, Segment, segmentFileNames, writeSegment, writeSortedIndex, type SegmentIndexFiles, type SegmentMeta } from './segment';
import { quantize, stripVectors, writeVectorIndex, type VectorPath } from './vectors';

/** Extrémités et horodatage d'un document d'une collection d'arêtes ; INVALID s'ils manquent. */
export function edgeOf(doc: Doc, f: EdgeFields): { from: string; to: string; at: number } {
  const from = doc[f.from];
  const to = doc[f.to];
  if (typeof from !== 'string' || typeof to !== 'string' || from === '' || to === '') {
    throw new NeuroneDBError('INVALID', `Arête invalide : ${f.from} et ${f.to} doivent être des chaînes non vides (id ${doc.id})`);
  }
  const at = f.at === undefined ? undefined : doc[f.at];
  if (at === undefined) return { from, to, at: UNDATED };
  if (typeof at !== 'number' || !Number.isSafeInteger(at) || Math.abs(at) > MAX_DATE) throw new NeuroneDBError('INVALID', `Horodatage invalide : ${String(at)} (id ${doc.id}) ; ms entières, dates de JavaScript (avant 1970 comprises)`);
  return { from, to, at };
}

/** Document reconstruit depuis un segment. */
export function rebuild(id: string, body: string, edges: EdgeFields | null, edge: { from: string; to: string; at: number } | null): Doc {
  const doc: Doc = { id, ...(body === '' ? {} : (parseBody(body) as Record<string, Json>)) };
  if (edges !== null && edge !== null) {
    doc[edges.from] = edge.from;
    doc[edges.to] = edge.to;
    if (edges.at !== undefined && edge.at !== UNDATED) doc[edges.at] = edge.at;
  }
  return doc;
}

/** Chemins des index de vecteurs déclarés : leurs vecteurs sont retirés des corps des segments. */
export function vectorPathsOf(indexes: readonly IndexSpec[]): (VectorPath & { path: string; key: string })[] {
  return indexes.flatMap((x) => (x.kind === 'vector' ? [{ path: x.path, parts: parsePath(x.path), dims: x.dims, key: specKey(x) }] : []));
}

/**
 * Corps rangé dans un segment : le document sans son id, ni les champs d'arête, ni les vecteurs valides
 * des chemins `strip` (gardés par leur index de vecteurs) ; '' s'il ne reste rien.
 */
export function segmentBody(doc: Doc, edges: EdgeFields | null, strip: readonly VectorPath[] = []): string {
  const rest: Record<string, unknown> = {};
  let any = false;
  const src = strip.length === 0 ? doc : (stripVectors(doc as Record<string, unknown>, strip) as Doc);
  for (const [k, v] of Object.entries(src)) {
    if (k === 'id' || v === undefined) continue;
    if (edges !== null && (k === edges.from || k === edges.to || k === edges.at)) continue;
    rest[k] = v;
    any = true;
  }
  return any ? JSON.stringify(rest) : '';
}

/** Lot prêt à écrire : tout ce que `writeSegment` et `writeIndexes` consomment. */
export interface Prepared {
  names: string[];
  edges: EdgeBuffer;
  ids: string[];
  bodies: string[];
  builders: IndexBuilder[];
}

/** Accumule les documents d'un lot (dictionnaire, arêtes, corps, index) ; `take` rend le lot et repart à vide. */
export class LotBuilder {
  private names = new Dictionary();
  private edges = new EdgeBuffer();
  private ids: string[] = [];
  private bodies: string[] = [];
  private builders: IndexBuilder[];
  private text = 0;
  private readonly strip: VectorPath[];

  constructor(
    private readonly fields: EdgeFields | null,
    private readonly indexes: readonly IndexSpec[],
  ) {
    this.builders = indexes.map((spec) => new IndexBuilder(spec));
    this.strip = vectorPathsOf(indexes);
  }

  /** Ajoute un document déjà validé et nettoyé. */
  push(d: Doc): void {
    if (this.fields !== null) {
      const e = edgeOf(d, this.fields);
      this.edges.push(this.names.intern(e.from), this.names.intern(e.to), e.at);
    }
    const body = segmentBody(d, this.fields, this.strip);
    this.ids.push(d.id);
    this.bodies.push(body);
    for (const b of this.builders) b.add(d, this.ids.length - 1); // ligne du document dans le lot
    this.text += d.id.length + body.length;
  }

  /** Documents du lot en cours. */
  get size(): number {
    return this.ids.length;
  }

  /** Texte du lot en cours (ids et corps, en unités UTF-16). */
  get chars(): number {
    return this.text;
  }

  /** Le lot en cours, sans le remettre à zéro. */
  peek(): Prepared {
    return { names: this.names.values, edges: this.edges, ids: this.ids, bodies: this.bodies, builders: this.builders };
  }

  /** Rend le lot en cours et repart à vide. */
  take(): Prepared {
    const out = this.peek();
    this.reset();
    return out;
  }

  private reset(): void {
    this.text = 0;
    this.names = new Dictionary();
    this.edges = new EdgeBuffer();
    this.ids = [];
    this.bodies = [];
    this.builders = this.indexes.map((spec) => new IndexBuilder(spec));
  }
}

/** Lot préparé depuis des textes JSON déjà validés et nettoyés (un par document). */
export function prepareLot(fields: EdgeFields | null, indexes: readonly IndexSpec[], texts: readonly string[]): Prepared {
  const lot = new LotBuilder(fields, indexes);
  for (const t of texts) lot.push(JSON.parse(t) as Doc);
  return lot.take();
}

/** Écrit les index annexes d'un segment ; `positionOf` : ligne d'ajout → position du document dans le segment. */
export async function writeIndexes(dir: Dir, ring: KeyRing | null, blockBytes: number, builders: readonly IndexBuilder[], positionOf: (row: number) => number, onProgress?: ProgressFn): Promise<Record<string, SegmentIndexFiles>> {
  const out: Record<string, SegmentIndexFiles> = {};
  for (const [i, b] of builders.entries()) {
    onProgress?.({ step: 'index', done: i, total: builders.length });
    const key = specKey(b.spec);
    if (b.spec.kind === 'point' || b.spec.kind === 'geo') {
      out[key] = await writePointIndex(dir, ring, blockBytes, b.xs, b.ys, b.rows.map(positionOf), b.spec.kind === 'geo');
    } else if (b.spec.kind === 'vector') {
      // Une ligne par document, à sa position dans le segment
      const dims = b.spec.dims;
      const row = dims + 1;
      const rows = new Int8Array(row * b.vectors.length);
      b.vectors.forEach((v, i) => quantize(v, dims, rows, positionOf(b.rows[i]!) * row));
      out[key] = await writeVectorIndex(dir, ring, blockBytes, rows, dims);
    } else if (b.spec.kind === 'ngram' || b.spec.kind === 'words') {
      const lists = new Map<string, number[]>();
      for (const [g, rows] of b.grams) lists.set(g, rows.map(positionOf));
      out[key] = await writeNgramIndex(dir, ring, blockBytes, lists, b.spec.kind === 'ngram' ? { at: b.valueRows.map(positionOf), texts: b.valueTexts } : undefined);
    } else {
      const f = await writeSortedIndex(dir, ring, blockBytes, b.keys.sort());
      if (b.spec.kind === 'interval') {
        f.long = b.spans.finish();
        f.maxSpan = b.spans.restMax;
      }
      out[key] = f;
    }
  }
  return out;
}

/** Écrit un lot comme segment non publié (corps, index, vecteurs retirés) : rend sa description. */
export async function writeLot(dir: Dir, ring: KeyRing | null, blockBytes: number, p: Prepared, onProgress?: ProgressFn): Promise<SegmentMeta> {
  let positionOf: ArrayLike<number> = [];
  onProgress?.({ step: 'write', done: 0, total: 1 });
  const meta = await writeSegment(dir, ring, blockBytes, { names: p.names, edges: p.edges, docIds: p.ids, bodies: p.bodies, onPositions: (pos) => (positionOf = pos) });
  onProgress?.({ step: 'write', done: 1, total: 1 });
  meta.indexes = await writeIndexes(dir, ring, blockBytes, p.builders, (r) => positionOf[r]!, onProgress);
  const strip = vectorPathsOf(p.builders.map((b) => b.spec));
  if (strip.length > 0) meta.stripped = strip.map((x) => x.path);
  return meta;
}

/** Essais d'ouverture d'un segment dont un fichier est encore pris (handle d'un Worker terminé, pas encore libéré). */
export const BUSY_TRIES = 10;
export const BUSY_RETRY_MS = 100;

/** Rejoue `open` tant qu'elle lève `FileBusyError`, `tries` essais au plus espacés de `delayMs` ; `signal` interrompt l'attente. */
export async function retryBusy<T>(open: () => Promise<T>, tries: number, delayMs: number, signal?: AbortSignal): Promise<T> {
  for (let i = 1; ; i++) {
    try {
      return await open();
    } catch (err) {
      if (!(err instanceof FileBusyError) || i >= tries) throw err;
      await new Promise((r) => setTimeout(r, delayMs));
      signal?.throwIfAborted();
    }
  }
}

export interface PacketOptions extends Omit<MergeOptions, 'duplicateIsInvalid'> {
  /** Budget du cache de blocs local à la fusion. */
  cacheBytes: number;
  nameCap?: number;
  /** Appelé quand le segment fusionné est complet, avant la suppression des lots : dès lors une fusion perdue se récupère. */
  onBuilt?: (meta: SegmentMeta) => void;
}

/**
 * Fusionne un paquet de lots écrits par `writeLot` (du plus ancien au plus récent) en un segment non
 * publié. Les lots ne sont supprimés qu'après le succès : en cas d'échec ou d'annulation ils restent
 * intacts et les fichiers écrits par la fusion sont supprimés. Un id en double entre lots est INVALID.
 */
export async function mergePacket(dir: Dir, ring: KeyRing | null, blockBytes: number, metas: readonly SegmentMeta[], opts: PacketOptions): Promise<{ meta: SegmentMeta; removed: string[] }> {
  const tracking = new TrackingDir(dir);
  const cache = new BlockCache(opts.cacheBytes, blockBytes);
  const segs: Segment[] = [];
  let meta: SegmentMeta;
  try {
    for (const m of metas) segs.push(await retryBusy(() => Segment.open(tracking, ring, cache, m, opts.nameCap), BUSY_TRIES, BUSY_RETRY_MS, opts.signal));
    meta = await mergeSegments(tracking, ring, blockBytes, segs.map((seg) => ({ seg })), { ...opts, duplicateIsInvalid: true });
  } catch (err) {
    for (const s of segs) s.close();
    cache.clear();
    await tracking.discardAll();
    throw err;
  }
  for (const s of segs) s.close();
  cache.clear();
  opts.onBuilt?.(meta);
  // Fichiers des lots supprimés seulement après leur fermeture (OPFS refuse de supprimer un fichier ouvert)
  const removed: string[] = [];
  for (const m of metas) {
    for (const f of segmentFileNames(m)) {
      await dir.remove(f).then(() => removed.push(f), () => {});
    }
  }
  return { meta, removed };
}
