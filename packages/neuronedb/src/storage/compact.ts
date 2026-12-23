// Compaction : fusion en flux de tous les segments d'une collection en un seul, sans les versions
// masquées (DESIGN §7, État de la P1). Tout passe par paquets à travers le cache borné ; les fichiers
// sont écrits en flux (format 2 des blocs). Mémoire : des tableaux typés, 4 octets par nœud et par
// segment (ancien id dense → rang), 8 octets par arête (ancienne position du CSR → nouvelle) et
// 4 octets par nœud (offsets) ; une chaîne sur FENCE des noms, des ids et des clés d'index.
//
// Le dictionnaire fusionné range les nœuds par rang dans l'ordre trié : l'id dense d'un nœud est son
// rang, et l'index trié est l'identité.

import type { KeyRing } from '../crypto/keys';
import { NeuroneDBError } from '../errors';
import { idOfKey, parsePath, valueAt } from '../indexes/fields';
import { IndexBuilder, LongIntervals, specKey, type IndexSpec } from '../indexes/specs';
import { writePointIndex } from './points';
import { writeNgramIndex } from './ngrams';
import { rowValue, setVector, stripVectors, VectorIndex, VectorWriter, type VectorPath } from './vectors';
import { BloomFilter } from './bloom';
import type { Dir } from './fs';
import { checkRows, compactOrigins, FENCE, parseBody, opaqueName, SortedIndex, type FileRole, type IndexFiles, type Segment, type SegmentIndexFiles, type SegmentMask, type SegmentMeta } from './segment';
import { StreamWriter } from './writer';

const encoder = new TextEncoder();
const NONE = 0xffffffff;
const CHUNK = 4096;
/** Entrées de CSR copiées au plus par lot (12 octets chacune). */
const MAX_ENTRIES = 1 << 20;

/** Masques visant un segment (vue de `MaskSet` du moteur). */
export interface MergeMasks {
  has(id: string): boolean;
  readonly byNode: Map<number, Map<number, number[]>>;
}

export interface MergeSource {
  seg: Segment;
  masks?: MergeMasks;
}

/**
 * Taille des paquets lus par source pour une fusion de `k` sources : CHUNK jusqu'à 8 sources, puis en
 * proportion inverse (au moins 64). Les paquets de toutes les sources sont en mémoire à la fois : la
 * fusion finale d'un gros chargement en masse (des centaines de lots) garde ainsi la mémoire d'une
 * fusion de 8 segments (les corps des documents surtout).
 */
function stepFor(k: number): number {
  return k <= 8 ? CHUNK : Math.max(64, Math.floor((8 * CHUNK) / k));
}

/** Lecture par paquets d'une suite de `total` éléments. */
class Cursor<T> {
  private buf: T[] = [];
  private i = 0;
  private pos = 0;

  constructor(
    private readonly total: number,
    private readonly fetch: (from: number, to: number) => Promise<T[]>,
    /** Éléments lus par paquet (moins quand les sources sont nombreuses : voir `stepFor`). */
    private readonly step = CHUNK,
  ) {}

  /** Vrai s'il faut lire un paquet avant `head`. */
  get empty(): boolean {
    return this.i >= this.buf.length && this.pos < this.total;
  }

  async fill(): Promise<void> {
    const to = Math.min(this.total, this.pos + this.step);
    this.buf = await this.fetch(this.pos, to);
    this.i = 0;
    this.pos = to;
  }

  /** Élément courant (undefined à la fin) ; `fill` d'abord si `empty`. */
  get head(): T | undefined {
    return this.buf[this.i];
  }

  next(): void {
    this.i++;
  }
}

async function fillAll(cs: Cursor<unknown>[]): Promise<void> {
  for (const c of cs) if (c.empty) await c.fill();
}

/** Vrai si un curseur doit lire un paquet (`fillAll` alors, sans attente sinon). */
function anyEmpty(cs: Cursor<unknown>[]): boolean {
  for (const c of cs) if (c.empty) return true;
  return false;
}

/**
 * Tas binaire des curseurs non vides, par tête croissante, puis par rang de curseur (le plus ancien
 * segment d'abord à clé égale). `replaceTop` après avoir avancé le curseur du sommet.
 */
class SourceHeap {
  private readonly h: number[] = [];

  constructor(private readonly cur: readonly Cursor<string>[]) {
    cur.forEach((c, s) => {
      if (c.head !== undefined) this.h.push(s);
    });
    for (let i = (this.h.length >> 1) - 1; i >= 0; i--) this.down(i);
  }

  /** Curseur de plus petite tête (-1 : tous épuisés). */
  get top(): number {
    return this.h.length === 0 ? -1 : this.h[0]!;
  }

  private less(a: number, b: number): boolean {
    const x = this.cur[a]!.head!;
    const y = this.cur[b]!.head!;
    return x < y || (x === y && a < b);
  }

  replaceTop(): void {
    if (this.cur[this.h[0]!]!.head === undefined) {
      const last = this.h.pop()!;
      if (this.h.length === 0) return;
      this.h[0] = last;
    }
    this.down(0);
  }

  private down(i: number): void {
    const h = this.h;
    const n = h.length;
    for (;;) {
      const l = 2 * i + 1;
      if (l >= n) return;
      const r = l + 1;
      const m = r < n && this.less(h[r]!, h[l]!) ? r : l;
      if (!this.less(h[m]!, h[i]!)) return;
      [h[i], h[m]] = [h[m]!, h[i]!];
      i = m;
    }
  }
}

/**
 * Premier id présent dans deux de ces segments (null s'il n'y en a pas) : une passe sur leurs ids triés,
 * fusionnés par un tas (coût par id indépendant du nombre de segments). Sert à la validation d'un
 * chargement en masse, avant de publier ses lots (un id en double ferait deux versions visibles).
 * `onProgress` : ids lus sur le total, tous les 65 536 ; `pause` : point de pause (aucune lecture en cours).
 */
export async function findDuplicateId(segs: readonly Segment[], opts: { onProgress?: (done: number, total: number) => void; pause?: () => Promise<void> } = {}): Promise<string | null> {
  const step = stepFor(segs.length);
  const cur = segs.map((seg) => new Cursor<string>(seg.meta.docs, (a, b) => seg.idsAt(a, b), step));
  await fillAll(cur);
  const heap = new SourceHeap(cur);
  const total = segs.reduce((n, seg) => n + seg.meta.docs, 0);
  let prev: string | null = null;
  let done = 0;
  opts.onProgress?.(0, total);
  for (;;) {
    const from = heap.top;
    if (from < 0) break;
    const c = cur[from]!;
    const id = c.head!;
    if (id === prev) return id;
    prev = id;
    c.next();
    if (c.empty) await c.fill();
    heap.replaceTop();
    if ((++done & 0xffff) === 0) {
      opts.onProgress?.(done, total);
      if (opts.pause !== undefined) await opts.pause();
    }
  }
  opts.onProgress?.(total, total);
  return null;
}

/** Ouvre les écrivains d'une compaction et sait les abandonner. */
class Writers {
  readonly all: StreamWriter[] = [];
  /** Index de vecteurs écrits en flux (abandonnés avec les autres). */
  readonly vectors: VectorWriter[] = [];

  constructor(
    readonly dir: Dir,
    readonly ring: KeyRing | null,
    readonly blockBytes: number,
  ) {}

  async open(): Promise<StreamWriter> {
    const w = await StreamWriter.create(this.dir, this.ring, this.blockBytes, opaqueName());
    this.all.push(w);
    return w;
  }

  /** Fichier écrit d'un coup. */
  async whole(data: Uint8Array): Promise<string> {
    const w = await this.open();
    await w.write(data);
    await w.close();
    return w.name;
  }

  async discard(): Promise<void> {
    for (const v of this.vectors) {
      v.abort();
      await this.dir.remove(v.name).catch(() => {});
    }
    for (const w of this.all) {
      w.abort();
      await this.dir.remove(w.name).catch(() => {});
    }
  }
}

/** Nombres écrits en flux (entiers u32 ou u16, offsets en f64). */
class NumStream<T extends Uint32Array | Uint16Array | Float64Array> {
  private n = 0;
  constructor(
    readonly w: StreamWriter,
    private readonly buf: T,
  ) {}

  get full(): boolean {
    return this.n === this.buf.length;
  }

  push(v: number): void {
    this.buf[this.n++] = v;
  }

  async flush(): Promise<void> {
    if (this.n > 0) await this.w.writeView(this.buf.subarray(0, this.n));
    this.n = 0;
  }

  async close(): Promise<void> {
    await this.flush();
    await this.w.close();
  }
}

/** Octets de chaînes gardés avant écriture (le tampon grandit pour une chaîne plus longue). */
const STRING_FLUSH_BYTES = 1 << 18;

/** Chaînes écrites en flux : octets, offsets cumulés (le premier vaut 0), une chaîne sur FENCE gardée. */
class StringStream {
  readonly fence: string[] = [];
  count = 0;
  // Octets encodés en attente d'écriture : un seul tampon, écrit d'un coup (pas un tableau par chaîne)
  private buf = new Uint8Array(STRING_FLUSH_BYTES);
  private at = 0;
  private total = 0;
  private readonly offs: NumStream<Float64Array>;

  private constructor(
    private readonly bytes: StreamWriter,
    offsets: StreamWriter,
  ) {
    this.offs = new NumStream(offsets, new Float64Array(CHUNK));
    this.offs.push(0);
  }

  static async open(ws: Writers): Promise<StringStream> {
    return new StringStream(await ws.open(), await ws.open());
  }

  get names(): [string, string] {
    return [this.bytes.name, this.offs.w.name];
  }

  get full(): boolean {
    return this.at >= STRING_FLUSH_BYTES || this.offs.full;
  }

  push(s: string): void {
    if (this.count % FENCE === 0) this.fence.push(s);
    let at = this.at;
    // Au plus 3 octets par unité UTF-16
    if (at + 3 * s.length > this.buf.length) {
      const grown = new Uint8Array(Math.max(at + 3 * s.length, 2 * this.buf.length));
      grown.set(this.buf.subarray(0, at));
      this.buf = grown;
    }
    const buf = this.buf;
    let k = 0;
    // Chemin ASCII : un octet par caractère
    for (; k < s.length; k++) {
      const c = s.charCodeAt(k);
      if (c >= 0x80) break;
      buf[at + k] = c;
    }
    if (k === s.length) at += k;
    else at += k + encoder.encodeInto(s.slice(k), buf.subarray(at + k)).written;
    this.total += at - this.at;
    this.at = at;
    this.offs.push(this.total);
    this.count++;
  }

  async flush(): Promise<void> {
    if (this.at > 0) await this.bytes.write(this.buf.subarray(0, this.at));
    this.buf.fill(0, 0, this.at);
    this.at = 0;
    await this.offs.flush();
  }

  async close(): Promise<void> {
    await this.flush();
    await this.bytes.close();
    await this.offs.close();
  }
}

/**
 * Fusionne les segments (du plus ancien au plus récent) en un seul, sans les versions masquées, et
 * écrit ses index pour les chemins donnés. Ne publie rien : l'appelant publie le segment rendu. En
 * cas d'échec, les fichiers écrits sont supprimés.
 */
export async function mergeSegments(
  dir: Dir,
  ring: KeyRing | null,
  blockBytes: number,
  sources: MergeSource[],
  opts: MergeOptions,
): Promise<SegmentMeta> {
  const ws = new Writers(dir, ring, blockBytes);
  try {
    if (opts.signal !== undefined) {
      throwIfAborted(opts.signal, 'Fusion interrompue');
      opts = { ...opts, pause: abortable(opts.signal, opts.pause) };
    }
    return await merge(ws, sources, opts);
  } catch (err) {
    await ws.discard();
    throw err;
  }
}

export interface MergeOptions {
  edges: boolean;
  /** Index déclarés : les index triés sont fusionnés, les index de points reconstruits. */
  indexes: readonly IndexSpec[];
  /** Masques que les segments fusionnés portent sur d'autres segments : le segment fusionné les porte à son tour. */
  carryMasks?: readonly SegmentMask[];
  /**
   * Index de vecteurs retirés : leurs vecteurs, gardés par leur seule colonne dans les segments qui les
   * avaient retirés des corps, y sont remis (`dropIndex`).
   */
  restore?: readonly (VectorPath & { path: string; key: string })[];
  /** Avancement : documents relus (`merge`, tous les 4 096), puis index écrits (`mergeIndex`). */
  onProgress?: (p: { step: 'merge' | 'mergeIndex'; done: number; total: number }) => void;
  /**
   * Point de pause, appelé tous les PAUSE_EVERY éléments traités, quand aucune lecture du cache n'est
   * en cours : l'hôte peut y servir des lectures (une à la fois), la fusion reprend ensuite.
   */
  pause?: () => Promise<void>;
  /** Un id visible dans deux sources est un doublon de chargement (INVALID), non une corruption (CORRUPT). */
  duplicateIsInvalid?: boolean;
  /**
   * Annulation coopérative, testée aux points de pause (tous les PAUSE_EVERY éléments, index de points et
   * de n-grammes) après une vraie cession à la boucle d'événements ; pas dans les étapes sans boucle comptée.
   */
  signal?: AbortSignal;
}

function throwIfAborted(signal: AbortSignal, message: string): void {
  if (!signal.aborted) return;
  throw signal.reason instanceof Error ? signal.reason : new DOMException(message, 'AbortError');
}

/**
 * Cède vraiment la main à la boucle d'événements (un message d'annulation y est traité). Pas de
 * `scheduler.yield` : Chromium reprend la tâche avant de lire les messages d'un Worker, l'annulation
 * d'une fusion n'y serait jamais vue.
 */
function yieldToLoop(): Promise<void> {
  return new Promise<void>((r) => setTimeout(r, 0));
}

/** Pause qui teste le signal avant et après la pause de l'hôte et une cession réelle. */
function abortable(signal: AbortSignal, pause: (() => Promise<void>) | undefined): () => Promise<void> {
  return async () => {
    throwIfAborted(signal, 'Fusion interrompue');
    await pause?.();
    await yieldToLoop();
    throwIfAborted(signal, 'Fusion interrompue');
  };
}

/** Éléments (noms, entrées, documents, clés) traités entre deux points de pause. */
const PAUSE_EVERY = 4096;

/**
 * Un compteur qui rend la promesse de `pause` tous les PAUSE_EVERY éléments, undefined sinon (rien sans
 * pause) : l'appelant n'attend que quand il y a lieu.
 */
function pauser(pause: (() => Promise<void>) | undefined): (n?: number) => Promise<void> | undefined {
  let count = 0;
  return (n = 1) => {
    if (pause === undefined) return undefined;
    count += n;
    if (count < PAUSE_EVERY) return undefined;
    count = 0;
    return pause();
  };
}

async function merge(ws: Writers, sources: MergeSource[], opts: MergeOptions): Promise<SegmentMeta> {
  const k = sources.length;
  const step = stepFor(k);
  // Bornes hautes (versions masquées comprises), vérifiées avant toute écriture.
  checkRows(
    sources.reduce((a, { seg }) => a + seg.meta.docs, 0),
    sources.reduce((a, { seg }) => a + seg.meta.n, 0),
  );
  const files = {} as Record<FileRole, string>;
  const tick = pauser(opts.pause);

  // ---------- 1. dictionnaire des nœuds (fusion des listes triées) ----------
  const remap = sources.map(({ seg }) => new Uint32Array(seg.meta.n).fill(NONE));
  const dict = await StringStream.open(ws);
  const sorted = await StringStream.open(ws);
  const sortedIds = new NumStream(await ws.open(), new Uint32Array(CHUNK));
  // Taille finale inconnue (les sources partagent des nœuds) : puissance de deux, repliée à la fin
  const bloom = BloomFilter.emptyPow2(sources.reduce((n, { seg }) => n + seg.meta.n, 0));
  let n = 0;
  if (opts.edges) {
    const cur = sources.map(
      ({ seg }) =>
        new Cursor(seg.meta.n, async (a, b) => {
          // Lectures l'une après l'autre : le cache épingle les blocs d'une lecture à la fois.
          const names = await seg.sortedNamesAt(a, b);
          const ids = await seg.sortedIdsAt(a, b);
          return names.map((name, i) => ({ name, id: ids[i]! }));
        }, step),
    );
    for (;;) {
      if (anyEmpty(cur)) await fillAll(cur);
      let min: string | undefined;
      for (const c of cur) {
        const h = c.head;
        if (h !== undefined && (min === undefined || h.name < min)) min = h.name;
      }
      if (min === undefined) break;
      for (let s = 0; s < k; s++) {
        const h = cur[s]!.head;
        if (h !== undefined && h.name === min) {
          remap[s]![h.id] = n;
          cur[s]!.next();
        }
      }
      dict.push(min);
      sorted.push(min);
      sortedIds.push(n);
      bloom.add(min);
      n++;
      if (dict.full || sorted.full) await Promise.all([dict.flush(), sorted.flush()]);
      if (sortedIds.full) await sortedIds.flush();
      { const p = tick(); if (p !== undefined) await p; }
    }
  }
  await dict.close();
  await sorted.close();
  await sortedIds.close();
  [files.dictBytes, files.dictOffsets] = dict.names;
  [files.sortedBytes, files.sortedOffsets] = sorted.names;
  files.sortedIds = sortedIds.w.name;
  files.fence = await ws.whole(encoder.encode(JSON.stringify(sorted.fence)));
  files.bloom = await ws.whole(bloom.fold(n).encode());

  // ---------- 2. CSR : voisins de chaque nœud, fusionnés par horodatage, masques déduits ----------
  // entryMap[s][ancienne position] = nouvelle position (NONE : entrée masquée).
  const entryMap = sources.map(({ seg }) => (opts.edges ? new Uint32Array(2 * seg.meta.edges).fill(NONE) : new Uint32Array(0)));
  // Un masque saute une entrée de son triplet (nœud, voisin, horodatage), pas forcément celle du document
  // masqué : quand deux arêtes ont le même triplet, l'entrée d'un document vivant peut avoir été sautée.
  // Les entrées d'un même triplet sont interchangeables : pour ces triplets seulement (bornés par les
  // masques), les entrées conservées sont gardées en liste, et chaque arête vivante du triplet prend la
  // suivante, qu'elle ait gardé son entrée ou non. Une entrée n'est l'origine que d'une arête (docPos
  // injectif) : le sens de chacune reste juste (outEntries).
  const spare = sources.map(() => new Map<string, number[]>());
  // Nouvelle position d'une entrée conservée d'un de ces triplets → son triplet
  const spareOf = sources.map(() => new Map<number, string>());
  const offsets = new Uint32Array(n + 1);
  const nbr = new NumStream(await ws.open(), new Uint32Array(CHUNK));
  const ts = new NumStream(await ws.open(), new Float64Array(CHUNK));
  let entries = 0;
  let minKey = Infinity;
  let maxKey = -Infinity;
  if (opts.edges) {
    // Anciens ids, par segment, dans l'ordre trié : leur rang croît.
    const cur = sources.map(({ seg }) => new Cursor(seg.meta.n, async (a, b) => Array.from(await seg.sortedIdsAt(a, b)), step));
    let r = 0;
    while (r < n) {
      // Lot de rangs [r, r1) dont les plages copiées tiennent dans MAX_ENTRIES.
      const parts: { s: number; u: number; rank: number }[] = [];
      let total = 0;
      let r1 = r;
      while (r1 < n) {
        if (anyEmpty(cur)) await fillAll(cur);
        const here: { s: number; u: number; rank: number }[] = [];
        let len = 0;
        for (let s = 0; s < k; s++) {
          const u = cur[s]!.head;
          if (u !== undefined && remap[s]![u] === r1) {
            here.push({ s, u, rank: r1 });
            len += sources[s]!.seg.offsets[u + 1]! - sources[s]!.seg.offsets[u]!;
          }
        }
        if (parts.length > 0 && total + len > MAX_ENTRIES) break;
        for (const p of here) cur[p.s]!.next();
        parts.push(...here);
        total += len;
        r1++;
      }
      // Copie des plages, segment par segment.
      const copies = new Map<number, Awaited<ReturnType<Segment['ranges']>>>();
      const bySeg = new Map<number, number[]>();
      parts.forEach((p, i) => {
        let l = bySeg.get(p.s);
        if (l === undefined) bySeg.set(p.s, (l = []));
        l.push(i);
      });
      const slot = new Array<number>(parts.length);
      for (const [s, idx] of bySeg) {
        copies.set(s, await sources[s]!.seg.ranges(idx.map((i) => parts[i]!.u)));
        idx.forEach((i, j) => (slot[i] = j));
      }
      let p = 0;
      for (let rank = r; rank < r1; rank++) {
        // Entrées du nœud : (horodatage, segment, ancienne position, voisin) de chaque segment qui le contient.
        const list: { t: number; s: number; old: number; v: number; spare: string | null }[] = [];
        while (p < parts.length && parts[p]!.rank === rank) {
          const { s, u } = parts[p]!;
          const c = copies.get(s)!;
          const a = c.starts[slot[p]!]!;
          const b = c.starts[slot[p]! + 1]!;
          const base = sources[s]!.seg.offsets[u]!;
          const skipOf = sources[s]!.masks?.byNode.get(u);
          let used: Map<number, number[]> | null = null;
          for (let x = a; x < b; x++) {
            const t = c.t[x]!;
            const v = c.nbr[x]!;
            if (skipOf !== undefined) {
              const ats = used?.get(v) ?? skipOf.get(v);
              const at = ats?.indexOf(t) ?? -1;
              if (at >= 0) {
                const rest = ats!.slice();
                rest.splice(at, 1);
                (used ??= new Map()).set(v, rest);
                continue;
              }
            }
            const nv = remap[s]![v]!;
            if (nv === NONE) throw new NeuroneDBError('CORRUPT', 'Compaction : voisin hors du dictionnaire');
            const masked = skipOf?.get(v)?.includes(t) === true;
            list.push({ t, s, old: base + (x - a), v: nv, spare: masked ? `${u}:${v}:${t}` : null });
          }
          p++;
        }
        list.sort((x, y) => x.t - y.t || x.s - y.s || x.old - y.old);
        for (const e of list) {
          if (e.spare !== null) {
            let l = spare[e.s]!.get(e.spare);
            if (l === undefined) spare[e.s]!.set(e.spare, (l = []));
            l.push(entries);
            spareOf[e.s]!.set(entries, e.spare);
          }
          entryMap[e.s]![e.old] = entries++;
          nbr.push(e.v);
          ts.push(e.t);
          if (e.t < minKey) minKey = e.t;
          if (e.t > maxKey) maxKey = e.t;
          if (nbr.full) await Promise.all([nbr.flush(), ts.flush()]);
        }
        offsets[rank + 1] = entries;
      }
      for (const c of copies.values()) (c.nbr.fill(0), c.t.fill(0));
      { const p = tick(total); if (p !== undefined) await p; }
      r = r1;
    }
  }
  await nbr.close();
  await ts.close();
  files.nbr = nbr.w.name;
  files.t = ts.w.name;
  files.offsets = await ws.whole(new Uint8Array(offsets.buffer));

  // ---------- 3. documents, par id (fusion), versions masquées écartées ----------
  // Vecteurs : chaque colonne est recopiée ligne à ligne ; le segment fusionné retire des corps les
  // vecteurs de ses index (décision 29), et remet dans les corps ceux des index retirés (`restore`).
  const strip = opts.indexes.flatMap((x) => (x.kind === 'vector' ? [{ path: x.path, parts: parsePath(x.path), dims: x.dims, key: specKey(x) }] : []));
  const restore = opts.restore ?? [];
  const columns = [...strip, ...restore];
  const restoring = restore.some((r) => sources.some(({ seg }) => seg.meta.stripped?.includes(r.path)));
  const hasBodies = sources.some(({ seg }) => seg.meta.hasBodies) || restoring;
  const ids = await StringStream.open(ws);
  const bodies = hasBodies ? await StringStream.open(ws) : null;
  const docPos = new NumStream(await ws.open(), new Uint32Array(CHUNK));
  const cur = sources.map(
    ({ seg }) =>
      new Cursor(seg.meta.docs, async (a, b) => {
        const i = await seg.idsAt(a, b);
        const bo = await seg.bodiesAt(a, b);
        const pos = opts.edges ? await seg.docPosAt(a, b) : null;
        // Lignes de chaque colonne de vecteurs du segment (null : il n'a pas cet index)
        const rows: (Int8Array | null)[] = [];
        for (const v of columns) {
          const idx = seg.indexes.get(v.key);
          rows.push(idx instanceof VectorIndex ? await idx.range(a, b) : null);
        }
        return i.map((id, j) => ({ id, body: bo[j]!, pos: pos?.[j] ?? 0, at: a + j, rows, j }));
      }, step),
  );
  // Index de points et de morceaux de mots : reconstruits sur les documents fusionnés (leurs valeurs ne
  // sont pas des champs d'arête), en mémoire comme à l'écriture d'un segment.
  const points = opts.indexes.filter((x) => x.kind === 'point' || x.kind === 'ngram' || x.kind === 'words' || x.kind === 'geo').map((x) => new IndexBuilder(x));
  // Vecteurs : écrits en flux, une ligne par document émis (jamais tous en mémoire)
  const vectors: { spec: Extract<IndexSpec, { kind: 'vector' }>; parts: string[]; w: VectorWriter }[] = [];
  for (const spec of opts.indexes) if (spec.kind === 'vector') vectors.push({ spec, parts: parsePath(spec.path), w: await VectorWriter.create(ws.dir, ws.ring, ws.blockBytes, spec.dims) });
  ws.vectors.push(...vectors.map((v) => v.w));
  let docs = 0;
  // Index inverse (format 13) : la ligne de chaque entrée origine, en mémoire (4 octets par entrée, comme
  // entryMap), écrit après les documents
  const originOf = opts.edges ? new Uint32Array(entries).fill(NONE) : null;
  // Une entrée origine de deux arêtes (segment fusionné avant le correctif des triplets, décision 32) :
  // le segment fusionné est écrit sans index inverse, relu par docPos qui tolère ce partage
  let sharedOrigin = false;
  // Entrées de secours déjà prises, par triplet
  const taken = sources.map(() => new Map<string, number>());
  // Documents à relire (versions masquées comprises) : la borne de l'avancement
  const toRead = sources.reduce((n, { seg }) => n + seg.meta.docs, 0);
  let read = 0;
  opts.onProgress?.({ step: 'merge', done: 0, total: toRead });
  for (;;) {
    if (anyEmpty(cur)) await fillAll(cur);
    let min: string | undefined;
    for (const c of cur) {
      const h = c.head;
      if (h !== undefined && (min === undefined || h.id < min)) min = h.id;
    }
    if (min === undefined) break;
    let live: { s: number; body: string; pos: number; at: number; rows: (Int8Array | null)[]; j: number } | null = null;
    for (let s = 0; s < k; s++) {
      const h = cur[s]!.head;
      if (h === undefined || h.id !== min) continue;
      cur[s]!.next();
      if (++read % 4096 === 0) opts.onProgress?.({ step: 'merge', done: read, total: toRead });
      if (sources[s]!.masks?.has(min)) continue;
      if (live !== null) {
        if (opts.duplicateIsInvalid === true) throw new NeuroneDBError('INVALID', `Id en double dans le chargement : ${min}`);
        throw new NeuroneDBError('CORRUPT', `Compaction : deux versions visibles de ${min}`);
      }
      live = { s, body: h.body, pos: h.pos, at: h.at, rows: h.rows, j: h.j };
    }
    if (live === null) continue;
    ids.push(min);
    const gone = sources[live.s]!.seg.meta.stripped ?? [];
    const toStrip = strip.filter((v) => !gone.includes(v.path));
    const toRestore = restore.filter((r) => gone.includes(r.path));
    const needDoc = points.length > 0 || toStrip.length > 0 || toRestore.length > 0 || strip.some((_, k) => live!.rows[k] === null);
    let body = live.body;
    const parsed = needDoc && body !== '' ? parseBody(body) : {};
    if (toStrip.length > 0 || toRestore.length > 0) {
      let rest: Record<string, unknown> = parsed;
      for (const r of toRestore) {
        const rows = live.rows[strip.length + restore.indexOf(r)];
        if (rows === null || rows === undefined) throw new NeuroneDBError('CORRUPT', `Compaction : vecteurs ${r.path} retirés des corps sans leur index`);
        const at = live.j * (r.dims + 1);
        if (rows[at] === 1) {
          rest = rest === parsed ? structuredClone(parsed) : rest;
          setVector(rest, r.parts, rowValue(rows, at, r.dims));
        }
      }
      if (toStrip.length > 0) rest = stripVectors(rest, toStrip);
      body = Object.keys(rest).length === 0 ? '' : JSON.stringify(rest);
    }
    bodies?.push(body);
    if (points.length > 0) {
      const doc = { id: min, ...parsed };
      for (const b of points) b.add(doc, docs);
    }
    for (const [k, v] of vectors.entries()) {
      const rows = live.rows[k];
      if (rows !== null && rows !== undefined) await v.w.addRow(rows, live.j * (v.spec.dims + 1));
      else await v.w.add(valueAt({ id: min, ...parsed }, v.parts)); // segment sans cet index : le vecteur est dans son corps
    }
    if (opts.edges) {
      let np = entryMap[live.s]![live.pos]!;
      let triplet = np === NONE ? null : (spareOf[live.s]!.get(np) ?? null);
      if (np === NONE) {
        // Son entrée a été sautée à la place de celle d'une arête masquée de même triplet.
        const [e] = await sources[live.s]!.seg.edgesAt([live.at]);
        triplet = `${e!.src}:${e!.dst}:${e!.at}`;
      }
      if (triplet !== null) {
        // La suivante des entrées conservées de son triplet (aucune ne sert deux fois)
        const n = taken[live.s]!.get(triplet) ?? 0;
        np = spare[live.s]!.get(triplet)?.[n] ?? NONE;
        taken[live.s]!.set(triplet, n + 1);
        if (np === NONE) throw new NeuroneDBError('CORRUPT', `Compaction : arête visible ${min} sans entrée dans le CSR`);
      }
      if (originOf![np] !== NONE) sharedOrigin = true;
      originOf![np] = docs;
      docPos.push(np);
    }
    docs++;
    if (ids.full || bodies?.full) await Promise.all([ids.flush(), bodies?.flush()]);
    if (docPos.full) await docPos.flush();
    { const p = tick(); if (p !== undefined) await p; }
  }
  if (opts.edges && entries !== 2 * docs) throw new NeuroneDBError('CORRUPT', `Compaction : ${entries} entrées pour ${docs} arêtes`);
  await ids.close();
  await bodies?.close();
  await docPos.close();
  [files.docBytes, files.docOffsets] = ids.names;
  files.docFence = await ws.whole(encoder.encode(JSON.stringify(ids.fence)));
  files.docPos = docPos.w.name;
  let origins: SegmentMeta['origins'];
  if (originOf !== null && docs > 0 && !sharedOrigin) {
    const o = compactOrigins(originOf);
    originOf.fill(0);
    origins = { bits: await ws.whole(o.bits), rows: await ws.whole(new Uint8Array(o.rows.buffer)) };
  }
  if (bodies !== null) [files.bodyBytes, files.bodyOffsets] = bodies.names;
  else {
    files.bodyBytes = await ws.whole(new Uint8Array(0));
    files.bodyOffsets = await ws.whole(new Uint8Array(0));
  }
  files.masks = await ws.whole(encoder.encode(JSON.stringify((opts.carryMasks ?? []).map((x) => [x.seg, x.id, x.u, x.v, x.at]))));

  opts.onProgress?.({ step: 'merge', done: toRead, total: toRead });

  // ---------- 4. index : fusion des index triés de chaque segment, écriture des index de points ----------
  const indexes: Record<string, SegmentIndexFiles> = {};
  const sortedSpecs = opts.indexes.filter((spec) => !(spec.kind === 'point' || spec.kind === 'ngram' || spec.kind === 'words' || spec.kind === 'geo' || spec.kind === 'vector'));
  for (const v of vectors) indexes[specKey(v.spec)] = await v.w.close();
  const indexTotal = points.length + sortedSpecs.length;
  let indexDone = 0;
  const indexStep = () => opts.onProgress?.({ step: 'mergeIndex', done: indexDone++, total: indexTotal });
  for (const b of points) {
    await opts.pause?.();
    indexStep();
    indexes[specKey(b.spec)] =
      b.spec.kind === 'ngram' || b.spec.kind === 'words'
        ? await writeNgramIndex(ws.dir, ws.ring, ws.blockBytes, b.grams, b.spec.kind === 'ngram' ? { at: b.valueRows, texts: b.valueTexts } : undefined)
        : await writePointIndex(ws.dir, ws.ring, ws.blockBytes, b.xs, b.ys, b.rows, b.spec.kind === 'geo');
  }
  for (const spec of sortedSpecs) {
    indexStep();
    const key = specKey(spec);
    const out = await StringStream.open(ws);
    let maxSpan = 0;
    const longs = new LongIntervals();
    const icur = sources.map(({ seg, masks }) => {
      const idx = seg.indexes.get(key);
      if (!(idx instanceof SortedIndex)) throw new NeuroneDBError('CORRUPT', `Compaction : index ${key} manquant dans un segment`);
      const f = seg.meta.indexes?.[key] as IndexFiles | undefined;
      maxSpan = Math.max(maxSpan, f?.maxSpan ?? 0);
      for (const [id, st, en] of f?.long ?? []) if (!masks?.has(id)) longs.add(id, st, en);
      return new Cursor(idx.count, (a, b) => idx.read(a, b), step);
    });
    // Tas des segments par clé de tête (à égalité, le plus ancien d'abord, comme un parcours dans l'ordre) :
    // le coût d'une clé ne dépend pas du nombre de segments ; seul le curseur avancé est relu, à sec.
    await fillAll(icur);
    const heap = new SourceHeap(icur);
    let since = 0;
    for (;;) {
      const from = heap.top;
      if (from < 0) break;
      const c = icur[from]!;
      const key = c.head!;
      c.next();
      if (c.empty) await c.fill();
      heap.replaceTop();
      if (sources[from]!.masks?.has(idOfKey(key)) !== true) {
        out.push(key);
        if (out.full) await out.flush();
      }
      // Point de pause hors de toute lecture du cache (tous les PAUSE_EVERY clés)
      if (opts.pause !== undefined && ++since >= PAUSE_EVERY) {
        since = 0;
        await opts.pause();
      }
    }
    await out.close();
    const [bytes, offs] = out.names;
    const files: IndexFiles = { bytes, offsets: offs, fence: await ws.whole(encoder.encode(JSON.stringify(out.fence))), count: out.count };
    // Borne supérieure : les versions masquées écartées ne peuvent que la réduire.
    if (spec.kind === 'interval') {
      files.long = longs.finish();
      files.maxSpan = Math.max(maxSpan, longs.restMax);
    }
    indexes[key] = files;
  }

  return {
    kind: 'edges',
    id: opaqueName(),
    n,
    edges: opts.edges ? docs : 0,
    docs,
    hasBodies,
    ...(strip.length > 0 ? { stripped: strip.map((v) => v.path) } : {}),
    minKey: entries === 0 ? 0 : minKey,
    maxKey: entries === 0 ? -1 : maxKey,
    files,
    indexes,
    ...(origins ? { origins } : sharedOrigin ? { origins: null } : {}),
  };
}
