// Cache borné de blocs déchiffrés (BIGDATA.md §6, §9.5 et §9.6).
//
// Chaque fichier paginé a un tampon en clair à sa taille pleine, mais seuls les blocs demandés y
// sont présents : les autres sont à zéro. Un bloc évincé est remis à zéro. Ce qui est borné, c'est
// donc le **clair résident** (somme des blocs présents), pas la mémoire allouée : les pages déjà
// écrites restent engagées par le système, mais ne contiennent plus que des zéros.
//
// Usage : `ensure(demandes)` rend présents les blocs voulus (déchiffrés en lot), les épingle jusqu'à
// `release()`, puis évince les plus anciens au-delà du budget. Le code de requête lit ensuite les
// tableaux typés directement, sans accesseur. `chunked` et `chunkedRows` découpent une étape en lots
// qui tiennent dans le budget.
//
// Clés numériques (id de fichier × 2^20 + bloc) et marquage par époque : pas de chaîne ni d'ensemble
// alloués par ligne demandée.

import { blockAad, blockRange, PROTOTYPE_BLOCK_BYTES, sealedLayout, type SealedLayout } from '../../src/crypto/blocks';
import type { BlockCipher } from '../../src/crypto/cipher';

const KEY_SPAN = 1 << 20;

export interface PagedFile {
  readonly id: number;
  readonly name: string;
  /** Tampon en clair, à taille pleine ; seuls les blocs présents y sont non nuls. */
  readonly buffer: ArrayBuffer;
  readonly bytes: Uint8Array;
  readonly blockBytes: number;
  readonly blocks: number;
}

interface FileState extends PagedFile {
  handle: FileSystemSyncAccessHandle;
  layout: SealedLayout | null;
  /** Époque d'épinglage de chaque bloc présent ; -1 si absent. */
  pin: Int32Array;
  /** Époque de lot (`chunked`) où le bloc a déjà été compté. */
  seen: Int32Array;
}

/** Une plage d'octets (dans le clair) d'un fichier, à rendre présente. */
export type Want = readonly [file: PagedFile, from: number, to: number];

/** Colonne paginée : fichier, et taille d'une valeur en octets. */
export interface PagedColumnRef {
  readonly file: PagedFile;
  readonly size: number;
}

export interface PagedStats {
  /** Blocs lus sur disque (et déchiffrés avec un chiffre). */
  blocksRead: number;
  bytesRead: number;
  /** Temps passé dans le déchiffrement (lot entier, attente comprise), en ms. */
  decryptMs: number;
  /** Temps des lectures OPFS, en ms. */
  readMs: number;
  /** Blocs demandés déjà présents. */
  hits: number;
  evictions: number;
  /** Clair résident maximal, en octets (épinglé compris). */
  peakResidentBytes: number;
  /** Plus grand nombre de blocs épinglés en même temps (une demande qui dépasse le budget le montre). */
  peakPinnedBlocks: number;
}

const zeroStats = (resident: number): PagedStats => ({
  blocksRead: 0,
  bytesRead: 0,
  decryptMs: 0,
  readMs: 0,
  hits: 0,
  evictions: 0,
  peakResidentBytes: resident,
  peakPinnedBlocks: 0,
});

export class PagedStore {
  private files: FileState[] = [];
  private byName = new Map<string, FileState>();
  /** Blocs présents, du plus ancien au plus récent (ordre d'insertion d'une Map), par clé numérique. */
  private lru = new Map<number, FileState>();
  private epoch = 1;
  private pinned = 0;
  private chunkEpoch = 0;
  private missing: { f: FileState; b: number }[] = [];
  residentBytes = 0;
  stats: PagedStats = zeroStats(0);

  constructor(
    private readonly dir: FileSystemDirectoryHandle,
    private readonly cipher: BlockCipher | null,
    readonly budgetBytes: number,
    readonly blockBytes = PROTOTYPE_BLOCK_BYTES,
  ) {}

  get maxBlocks(): number {
    return Math.max(1, Math.floor(this.budgetBytes / this.blockBytes));
  }

  /** Ouvre un fichier paginé : rien n'est lu, seul son tampon (à zéro) est alloué. */
  async open(name: string): Promise<PagedFile> {
    const existing = this.byName.get(name);
    if (existing !== undefined) return existing;
    const handle = await (await this.dir.getFileHandle(name)).createSyncAccessHandle();
    const size = handle.getSize();
    const layout = this.cipher === null ? null : sealedLayout(this.cipher, this.blockBytes, size);
    const plainBytes = layout === null ? size : layout.plainBytes;
    const buffer = new ArrayBuffer(plainBytes);
    const blocks = Math.max(1, Math.ceil(plainBytes / this.blockBytes));
    if (blocks >= KEY_SPAN) throw new RangeError(`${name} : trop de blocs (${blocks})`);
    const f: FileState = {
      id: this.files.length,
      name,
      buffer,
      bytes: new Uint8Array(buffer),
      blockBytes: this.blockBytes,
      blocks,
      handle,
      layout,
      pin: new Int32Array(blocks).fill(-1),
      seen: new Int32Array(blocks),
    };
    this.files.push(f);
    this.byName.set(name, f);
    return f;
  }

  /** Blocs (index) couverts par une plage d'octets ; [0, -1] si elle est vide. */
  blocksOf(f: PagedFile, from: number, to: number): [number, number] {
    if (to <= from) return [0, -1];
    return [Math.floor(from / f.blockBytes), Math.floor((to - 1) / f.blockBytes)];
  }

  private touch(f: FileState, b: number): void {
    const key = f.id * KEY_SPAN + b;
    if (f.pin[b]! >= 0) {
      if (f.pin[b] !== this.epoch) {
        f.pin[b] = this.epoch;
        this.pinned++;
      }
      this.stats.hits++;
      this.lru.delete(key);
      this.lru.set(key, f);
      return;
    }
    f.pin[b] = this.epoch;
    this.pinned++;
    this.missing.push({ f, b });
    this.lru.set(key, f);
  }

  /** Rend présentes les plages demandées et les épingle jusqu'au prochain `release()`. */
  async ensure(wants: Iterable<Want>): Promise<void> {
    for (const [pf, from, to] of wants) {
      const f = pf as FileState;
      const [b0, b1] = this.blocksOf(f, from, to);
      for (let b = b0; b <= b1; b++) this.touch(f, b);
    }
    await this.flush();
  }

  /** Comme `ensure`, pour des lignes dans des colonnes (un bloc par ligne et par colonne). */
  async ensureRows(rows: ArrayLike<number>, from: number, to: number, cols: readonly PagedColumnRef[]): Promise<void> {
    for (const c of cols) {
      const f = c.file as FileState;
      let last = -1;
      for (let k = from; k < to; k++) {
        const b = Math.floor((rows[k]! * c.size) / f.blockBytes);
        if (b !== last) this.touch(f, b);
        last = b;
      }
    }
    await this.flush();
  }

  private async flush(): Promise<void> {
    if (this.missing.length > 0) {
      const m = this.missing;
      this.missing = [];
      await this.load(m);
    }
    if (this.pinned > this.stats.peakPinnedBlocks) this.stats.peakPinnedBlocks = this.pinned;
    if (this.residentBytes > this.stats.peakResidentBytes) this.stats.peakResidentBytes = this.residentBytes;
  }

  /** Lit puis déchiffre les blocs manquants ; le déchiffrement est lancé en lot (WebCrypto peut paralléliser). */
  private async load(missing: { f: FileState; b: number }[]): Promise<void> {
    let t0 = performance.now();
    const jobs: { f: FileState; b: number; sealed: Uint8Array; out: Uint8Array }[] = [];
    for (const { f, b } of missing) {
      const at = b * f.blockBytes;
      const plainLen = Math.min(f.blockBytes, f.bytes.length - at);
      const out = f.bytes.subarray(at, at + plainLen);
      if (f.layout === null) {
        if (f.handle.read(out, { at }) !== plainLen) throw new Error(`${f.name} : bloc ${b} illisible`);
      } else {
        const r = blockRange(f.layout, b);
        const sealed = new Uint8Array(r.sealedLen);
        if (f.handle.read(sealed, { at: r.at }) !== r.sealedLen) throw new Error(`${f.name} : bloc ${b} illisible`);
        jobs.push({ f, b, sealed, out });
      }
      this.residentBytes += plainLen;
      this.stats.bytesRead += plainLen;
    }
    this.stats.readMs += performance.now() - t0;
    this.stats.blocksRead += missing.length;
    if (jobs.length > 0) {
      t0 = performance.now();
      const c = this.cipher!;
      await Promise.all(jobs.map((j) => c.open(j.sealed, blockAad(j.f.name, j.b, j.f.layout!.count), j.out)));
      this.stats.decryptMs += performance.now() - t0;
    }
  }

  /** Fin d'une étape : désépingle tout, puis évince les blocs les plus anciens au-delà du budget. */
  release(): void {
    this.epoch++;
    this.pinned = 0;
    for (const [key, f] of this.lru) {
      if (this.residentBytes <= this.budgetBytes) break;
      this.lru.delete(key);
      const b = key - f.id * KEY_SPAN;
      const at = b * f.blockBytes;
      const len = Math.min(f.blockBytes, f.bytes.length - at);
      f.bytes.fill(0, at, at + len);
      f.pin[b] = -1;
      this.residentBytes -= len;
      this.stats.evictions++;
    }
  }

  // ---------- comptage des blocs d'un lot (pour `chunked`) ----------

  /** Commence un nouveau lot : aucun bloc n'y est encore compté. */
  beginChunk(): void {
    this.chunkEpoch++;
  }

  /** Blocs de la plage pas encore comptés dans le lot ; `commit` les compte. */
  newBlocks(pf: PagedFile, from: number, to: number, commit: boolean): number {
    const f = pf as FileState;
    const [b0, b1] = this.blocksOf(f, from, to);
    let n = 0;
    for (let b = b0; b <= b1; b++) {
      if (f.seen[b] === this.chunkEpoch) continue;
      n++;
      if (commit) f.seen[b] = this.chunkEpoch;
    }
    return n;
  }

  /** Rend les compteurs depuis le dernier appel, et les remet à zéro. */
  takeStats(): PagedStats {
    const s = this.stats;
    this.stats = zeroStats(this.residentBytes);
    return s;
  }

  close(): void {
    for (const f of this.files) {
      f.handle.close();
      f.bytes.fill(0);
    }
    this.files = [];
    this.byName.clear();
    this.lru.clear();
    this.residentBytes = 0;
  }
}

/**
 * Découpe une suite d'éléments en lots dont les blocs distincts tiennent dans le budget, puis,
 * pour chaque lot : ensure, traitement, release. Un élément seul qui dépasse le budget forme son
 * propre lot (le pic épinglé le montrera). `process` renvoie true pour arrêter.
 */
export async function chunked<T>(
  store: PagedStore,
  items: readonly T[],
  wantsOf: (item: T) => Want[],
  process: (item: T) => boolean | void,
): Promise<boolean> {
  const max = store.maxBlocks;
  let i = 0;
  while (i < items.length) {
    store.beginChunk();
    let count = 0;
    const wants: Want[] = [];
    const start = i;
    while (i < items.length) {
      const w = wantsOf(items[i]!);
      let fresh = 0;
      for (const [f, from, to] of w) fresh += store.newBlocks(f, from, to, false);
      if (i > start && count + fresh > max) break;
      for (const [f, from, to] of w) store.newBlocks(f, from, to, true);
      count += fresh;
      wants.push(...w);
      i++;
    }
    await store.ensure(wants);
    try {
      for (let k = start; k < i; k++) if (process(items[k]!) === true) return true;
    } finally {
      store.release();
    }
  }
  return false;
}

/**
 * Lignes `rows` lues dans les colonnes `cols`, par lots qui tiennent dans le budget (sans
 * allocation par ligne). `process(k)` reçoit l'indice dans `rows` ; renvoie true pour arrêter.
 */
export async function chunkedRows(
  store: PagedStore,
  rows: ArrayLike<number>,
  cols: readonly PagedColumnRef[],
  process: (k: number) => boolean | void,
): Promise<boolean> {
  const max = store.maxBlocks;
  let i = 0;
  while (i < rows.length) {
    store.beginChunk();
    let count = 0;
    const start = i;
    while (i < rows.length) {
      let fresh = 0;
      const r = rows[i]!;
      for (const c of cols) fresh += store.newBlocks(c.file, r * c.size, (r + 1) * c.size, false);
      if (i > start && count + fresh > max) break;
      for (const c of cols) store.newBlocks(c.file, r * c.size, (r + 1) * c.size, true);
      count += fresh;
      i++;
    }
    await store.ensureRows(rows, start, i, cols);
    try {
      for (let k = start; k < i; k++) if (process(k) === true) return true;
    } finally {
      store.release();
    }
  }
  return false;
}
