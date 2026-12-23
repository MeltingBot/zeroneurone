// Index de morceaux de mots d'un segment (`ensureNgramIndex`), ou de mots (`ensureWordIndex`, mêmes
// fichiers, les mots à la place des trigrammes) : pour chaque trigramme des valeurs
// texte des documents (repliées selon l'index, bornées par une marque de début et une de fin, en
// points de code), la liste des positions des documents qui le contiennent.
// Fichiers : `grams` (les trigrammes distincts, triés : les fichiers d'un index trié), `starts` (début
// de la liste de chaque trigramme dans `postings`, u32, une entrée de plus que de trigrammes),
// `postings` (positions des documents dans le segment, u32, croissantes pour chaque trigramme).
// Colonne des valeurs (index de morceaux de mots écrits depuis la 3.0) : `valueOffs` (début du texte de
// chaque position dans `values`, u32, une entrée de plus que de positions couvertes) et `values` (pour
// chaque position, ses valeurs texte telles que l'index les lit, non repliées, en JSON UTF-8 ; rien
// pour un document sans valeur texte) : un candidat se vérifie sans relire son document.

import { fileCipher, type KeyRing } from '../crypto/keys';
import { NeuroneDBError } from '../errors';
import type { BlockCache, PagedFile } from './cache';
import type { Dir, SyncFile } from './fs';
import { opaqueName, SortedIndex, utf8, writeSortedIndex, type IndexFiles } from './segment';
import { StreamWriter } from './writer';

export interface NgramFiles {
  kind: 'ngram';
  grams: IndexFiles;
  starts: string;
  postings: string;
  /** Positions rangées, tous trigrammes confondus. */
  count: number;
  /** Colonne des valeurs : `docs` positions couvertes (les suivantes n'ont pas de valeur texte). */
  values?: { offsets: string; data: string; docs: number };
}

/** Valeurs texte des documents, par position (dans un ordre quelconque) : la colonne de l'index. */
export interface NgramValues {
  at: readonly number[];
  /** Valeurs de chaque position, en JSON (tableau de textes) */
  texts: readonly string[];
}

const encoder = new TextEncoder();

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

/** Écrit l'index : pour chaque trigramme, les positions (dans le segment) des documents qui le contiennent. */
export async function writeNgramIndex(dir: Dir, ring: KeyRing | null, blockBytes: number, lists: ReadonlyMap<string, readonly number[]>, values?: NgramValues): Promise<NgramFiles> {
  const grams = [...lists.keys()].sort();
  let total = 0;
  for (const g of grams) total += lists.get(g)!.length;
  if (total > 0xffffffff) throw new NeuroneDBError('INVALID', 'Index de morceaux de mots : plus de 2^32 positions dans un segment');
  const starts = new Uint32Array(grams.length + 1);
  const postings = new Uint32Array(total);
  let at = 0;
  grams.forEach((g, i) => {
    starts[i] = at;
    const sorted = Uint32Array.from(lists.get(g)!).sort();
    postings.set(sorted, at);
    at += sorted.length;
  });
  starts[grams.length] = at;
  return {
    kind: 'ngram',
    grams: await writeSortedIndex(dir, ring, blockBytes, grams),
    starts: await whole(dir, ring, blockBytes, bytesOf(starts)),
    postings: await whole(dir, ring, blockBytes, bytesOf(postings)),
    count: total,
    ...(values === undefined ? {} : { values: await writeValues(dir, ring, blockBytes, values) }),
  };
}

/** Écrit la colonne des valeurs : les positions sans valeur ont un texte vide. */
async function writeValues(dir: Dir, ring: KeyRing | null, blockBytes: number, v: NgramValues): Promise<{ offsets: string; data: string; docs: number }> {
  const order = Array.from(v.at.keys()).sort((a, b) => v.at[a]! - v.at[b]!);
  const docs = v.at.length === 0 ? 0 : v.at[order[order.length - 1]!]! + 1;
  const offsets = new Uint32Array(docs + 1);
  const parts: Uint8Array[] = [];
  let bytes = 0;
  let next = 0;
  for (const i of order) {
    const p = v.at[i]!;
    if (p < next) throw new NeuroneDBError('INTERNAL', 'Colonne des valeurs : position en double');
    offsets.fill(bytes, next, p + 1);
    const b = encoder.encode(v.texts[i]!);
    parts.push(b);
    bytes += b.length;
    if (bytes > 0xffffffff) throw new NeuroneDBError('INVALID', 'Index de morceaux de mots : plus de 4 Gio de valeurs dans un segment');
    next = p + 1;
  }
  offsets.fill(bytes, next);
  const data = new Uint8Array(bytes);
  let at = 0;
  for (const b of parts) {
    data.set(b, at);
    at += b.length;
  }
  return { offsets: await whole(dir, ring, blockBytes, bytesOf(offsets)), data: await whole(dir, ring, blockBytes, data), docs };
}

/**
 * Lit des plages d'octets d'un fichier (croissantes), regroupées quand elles sont voisines (moins de
 * RUN_GAP octets d'écart) ; `each(i, octets)` pour la plage i, dans l'ordre.
 */
async function readRuns(cache: BlockCache, file: PagedFile, spans: readonly (readonly [number, number])[], each: (i: number, bytes: Uint8Array) => void): Promise<void> {
  const RUN_GAP = 8192;
  const RUN_MAX = 1 << 22;
  for (let i = 0; i < spans.length; ) {
    let j = i + 1;
    while (j < spans.length && spans[j]![0] - spans[j - 1]![1] < RUN_GAP && spans[j]![1] - spans[i]![0] <= RUN_MAX) j++;
    const from = spans[i]![0];
    const buf = new Uint8Array(spans[j - 1]![1] - from);
    await cache.read([{ file, from, to: from + buf.length, out: buf, outAt: 0 }]);
    for (let k = i; k < j; k++) each(k, buf.subarray(spans[k]![0] - from, spans[k]![1] - from));
    buf.fill(0);
    i = j;
  }
}

export class NgramIndex {
  private constructor(
    private readonly cache: BlockCache,
    private readonly grams: SortedIndex,
    private readonly starts: PagedFile,
    private readonly postings: PagedFile,
    private readonly handles: SyncFile[],
    private readonly docs: number,
    private readonly values: { offsets: PagedFile; data: PagedFile; docs: number } | null,
  ) {}

  /** L'index a-t-il sa colonne des valeurs (écrit depuis la 3.0) ? */
  get hasValues(): boolean {
    return this.values !== null;
  }

  /**
   * Valeurs texte (telles que l'index les lit, non repliées) des documents aux positions données,
   * croissantes : lues par plages voisines regroupées. Une position sans valeur : tableau vide.
   */
  async valuesAt(at: readonly number[]): Promise<string[][]> {
    const v = this.values;
    if (v === null) throw new NeuroneDBError('INTERNAL', 'Index sans colonne des valeurs');
    const out: string[][] = at.map(() => []);
    // Début et fin de chaque position couverte, lus par plages d'offsets voisines
    const inside: number[] = [];
    for (let k = 0; k < at.length; k++) {
      if (at[k]! >= this.docs || (k > 0 && at[k]! <= at[k - 1]!)) throw new NeuroneDBError('INTERNAL', 'Positions non croissantes');
      if (at[k]! < v.docs) inside.push(k);
    }
    const ends = new Uint32Array(2 * inside.length);
    await readRuns(this.cache, v.offsets, inside.map((k) => [4 * at[k]!, 4 * at[k]! + 8]), (r, bytes) => {
      const u = new Uint32Array(bytes.buffer, bytes.byteOffset, 2);
      ends[2 * r] = u[0]!;
      ends[2 * r + 1] = u[1]!;
    });
    const spans: [number, number][] = [];
    const which: number[] = [];
    inside.forEach((k, r) => {
      const [a, b] = [ends[2 * r]!, ends[2 * r + 1]!];
      if (b < a || b > v.data.bytes) throw new NeuroneDBError('CORRUPT', 'Valeur de morceaux de mots hors du fichier');
      if (b > a) {
        spans.push([a, b]);
        which.push(k);
      }
    });
    await readRuns(this.cache, v.data, spans, (r, bytes) => {
      const parsed: unknown = JSON.parse(utf8(bytes));
      if (!Array.isArray(parsed) || parsed.some((x) => typeof x !== 'string')) throw new NeuroneDBError('CORRUPT', 'Valeur de morceaux de mots illisible');
      out[which[r]!] = parsed as string[];
    });
    return out;
  }

  /** `docs` : documents du segment, borne des positions rangées. */
  static async open(dir: Dir, ring: KeyRing | null, cache: BlockCache, files: NgramFiles, docs: number): Promise<NgramIndex> {
    const grams = await SortedIndex.open(dir, ring, cache, files.grams);
    const handles: SyncFile[] = [];
    try {
      const paged: PagedFile[] = [];
      const names = [files.starts, files.postings, ...(files.values === undefined ? [] : [files.values.offsets, files.values.data])];
      for (const name of names) {
        const f = await dir.open(name, false);
        handles.push(f);
        paged.push(await cache.add(f, await fileCipher(ring, name), name));
      }
      const [starts, postings, offsets, data] = paged as [PagedFile, PagedFile, PagedFile?, PagedFile?];
      if (!Number.isSafeInteger(files.count) || files.count < 0 || starts.bytes !== 4 * (grams.count + 1) || postings.bytes !== 4 * files.count) {
        throw new NeuroneDBError('CORRUPT', 'Index de morceaux de mots incohérent avec le manifeste');
      }
      const vd = files.values?.docs;
      if (files.values !== undefined && (!Number.isSafeInteger(vd) || vd! < 0 || vd! > docs || offsets!.bytes !== 4 * (vd! + 1))) {
        throw new NeuroneDBError('CORRUPT', 'Colonne des valeurs incohérente avec le manifeste');
      }
      return new NgramIndex(cache, grams, starts, postings, handles, docs, files.values === undefined ? null : { offsets: offsets!, data: data!, docs: vd! });
    } catch (err) {
      grams.close();
      for (const h of handles) h.close();
      throw err;
    }
  }

  /** Positions (croissantes) des documents qui contiennent ce trigramme ; vide s'il n'y est pas. */
  async positions(gram: string): Promise<Uint32Array> {
    const p = await this.grams.lowerBound(gram);
    if (p >= this.grams.count) return new Uint32Array(0);
    const [found] = await this.grams.read(p, p + 1);
    if (found !== gram) return new Uint32Array(0);
    const bounds = new Uint32Array(2);
    await this.cache.read([{ file: this.starts, from: 4 * p, to: 4 * p + 8, out: bytesOf(bounds), outAt: 0 }]);
    const [a, b] = [bounds[0]!, bounds[1]!];
    if (b < a || 4 * b > this.postings.bytes) throw new NeuroneDBError('CORRUPT', 'Liste de morceaux de mots hors du fichier');
    const out = new Uint32Array(b - a);
    if (b > a) await this.cache.read([{ file: this.postings, from: 4 * a, to: 4 * b, out: bytesOf(out), outAt: 0 }]);
    for (let k = 0; k < out.length; k++) if (out[k]! >= this.docs || (k > 0 && out[k]! <= out[k - 1]!)) throw new NeuroneDBError('CORRUPT', 'Position de morceau de mot hors du segment');
    return out;
  }

  private vocabulary: string[] | null = null;

  /** Toutes les entrées (trigrammes, ou mots d'un index de mots), triées ; lues une fois, puis résidentes. */
  async terms(): Promise<readonly string[]> {
    if (this.vocabulary !== null) return this.vocabulary;
    const out: string[] = [];
    const STEP = 4096;
    for (let a = 0; a < this.grams.count; a += STEP) for (const t of await this.grams.read(a, a + STEP)) out.push(t);
    this.vocabulary = out;
    return out;
  }

  get residentBytes(): number {
    return this.grams.residentBytes + (this.vocabulary === null ? 0 : this.vocabulary.reduce((n, t) => n + 2 * t.length, 0));
  }

  close(): void {
    this.grams.close();
    for (const h of this.handles) h.close();
    this.handles.length = 0;
  }
}
