// Index de morceaux de mots d'un segment (`ensureNgramIndex`), ou de mots (`ensureWordIndex`, mêmes
// fichiers, les mots à la place des trigrammes) : pour chaque trigramme des valeurs
// texte des documents (repliées selon l'index, bornées par une marque de début et une de fin, en
// points de code), la liste des positions des documents qui le contiennent.
// Fichiers : `grams` (les trigrammes distincts, triés : les fichiers d'un index trié), `starts` (début
// de la liste de chaque trigramme dans `postings`, u32, une entrée de plus que de trigrammes),
// `postings` (positions des documents dans le segment, u32, croissantes pour chaque trigramme).

import { fileCipher, type KeyRing } from '../crypto/keys';
import { NeuroneDBError } from '../errors';
import type { BlockCache, PagedFile } from './cache';
import type { Dir, SyncFile } from './fs';
import { opaqueName, SortedIndex, writeSortedIndex, type IndexFiles } from './segment';
import { StreamWriter } from './writer';

export interface NgramFiles {
  kind: 'ngram';
  grams: IndexFiles;
  starts: string;
  postings: string;
  /** Positions rangées, tous trigrammes confondus. */
  count: number;
}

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
export async function writeNgramIndex(dir: Dir, ring: KeyRing | null, blockBytes: number, lists: ReadonlyMap<string, readonly number[]>): Promise<NgramFiles> {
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
  };
}

export class NgramIndex {
  private constructor(
    private readonly cache: BlockCache,
    private readonly grams: SortedIndex,
    private readonly starts: PagedFile,
    private readonly postings: PagedFile,
    private readonly handles: SyncFile[],
    private readonly docs: number,
  ) {}

  /** `docs` : documents du segment, borne des positions rangées. */
  static async open(dir: Dir, ring: KeyRing | null, cache: BlockCache, files: NgramFiles, docs: number): Promise<NgramIndex> {
    const grams = await SortedIndex.open(dir, ring, cache, files.grams);
    const handles: SyncFile[] = [];
    try {
      const paged: PagedFile[] = [];
      for (const name of [files.starts, files.postings]) {
        const f = await dir.open(name, false);
        handles.push(f);
        paged.push(await cache.add(f, await fileCipher(ring, name), name));
      }
      const [starts, postings] = paged as [PagedFile, PagedFile];
      if (!Number.isSafeInteger(files.count) || files.count < 0 || starts.bytes !== 4 * (grams.count + 1) || postings.bytes !== 4 * files.count) {
        throw new NeuroneDBError('CORRUPT', 'Index de morceaux de mots incohérent avec le manifeste');
      }
      return new NgramIndex(cache, grams, starts, postings, handles, docs);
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
