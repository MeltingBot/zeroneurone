// Cache borné de blocs déchiffrés, dans une arène de taille fixe (DESIGN §5 « Mémoire »).
//
// - L'arène compte `slots` emplacements de `blockBytes` octets, alloués une fois : la mémoire du cache
//   ne dépend pas de la taille des fichiers. Une zone de travail de 2 × SCRATCH_BLOCKS blocs (environ
//   8 Mio) reçoit les blocs scellés lus, paquet par paquet, et le clair compressé des blocs du format 3 :
//   au total, au plus le budget plus cette zone.
// - On ne lit jamais directement dans l'arène : `read` copie des plages d'octets vers des tampons de
//   l'appelant. Une plage est découpée en morceaux par bloc ; les morceaux sont traités par lots dont
//   les blocs distincts tiennent dans l'arène : lecture et déchiffrement du lot (en parallèle), copie,
//   puis désépinglage. Une plage peut donc franchir des limites de blocs, ou dépasser l'arène.
// - Éviction LRU parmi les emplacements non épinglés ; un emplacement réutilisé est écrasé, et
//   l'arène est remise à zéro à la fermeture.
// - Fichiers au format scellé 3 (crypto/blocks.ts) : blocs compressés de taille variable, décrits par
//   une table en fin de fichier. Les emplacements gardent des blocs de clair : le budget se compte en
//   octets décompressés.

import { blockAadV3, FOOTER_BYTES, footerTableLength, inflateBlock, layoutFromTable, tableAadV3, type SealedLayoutV3 } from '../crypto/blocks';
import type { BlockCipher } from '../crypto/cipher';
import { DecryptError } from '../crypto/cipher';
import { NeuroneDBError } from '../errors';
import type { SyncFile } from './fs';

/** Blocs compressés d'une lecture à partir desquels ils se décompressent dans les Workers auxiliaires (deflatePool). */
const INFLATE_ELSEWHERE_MIN = 4;

/** Fichier paginé : sa source sur disque, son chiffre éventuel et sa table de blocs. */
export interface PagedFile {
  readonly id: number;
  readonly file: SyncFile;
  /** Taille du clair. */
  readonly bytes: number;
  readonly blocks: number;
}

interface Source extends PagedFile {
  cipher: BlockCipher;
  /** Identifiant authentifié dans les données associées de chaque bloc. */
  aadId: string;
  layout: SealedLayoutV3;
  /** Emplacement de chaque bloc présent, ou -1. */
  slotOf: Int32Array;
}

/** Une plage `[from, to)` d'octets du clair, à copier dans `out` à partir de `outAt`. */
export interface Read {
  file: PagedFile;
  from: number;
  to: number;
  out: Uint8Array;
  outAt: number;
}

export interface CacheStats {
  blocksRead: number;
  hits: number;
  /** Temps des lectures OPFS et du déchiffrement (lot entier, attente comprise), en ms. */
  readMs: number;
  decryptMs: number;
}

/** Emplacements par tranche de l'arène (1 Mio pour des blocs de 64 Kio). */
const SLOTS_SHIFT = 4;
const SLOTS_PER_CHUNK = 1 << SLOTS_SHIFT;
/** Blocs lus et déchiffrés à la fois : taille de la zone de travail des blocs scellés (1 Mio en blocs de 64 Kio). */
export const SCRATCH_BLOCKS = 64;
/** Blocs d'un fichier au plus (1 Tio en blocs de 64 Kio) ; la clé (fichier, bloc) reste un entier exact. */
const MAX_BLOCKS = 2 ** 24 - 1;

/**
 * Une lecture à la fois : les emplacements épinglés par un lot ne le sont que pour l'époque de ce lot,
 * et une lecture lancée pendant qu'une autre attend son disque peut les reprendre. Le Worker traite les
 * requêtes une à une (src/worker/index.ts) ; un appel direct du moteur (tests sous Node) doit attendre
 * chaque appel avant le suivant.
 */
export class BlockCache {
  readonly slots: number;
  /**
   * Arène découpée en tranches de SLOTS_PER_CHUNK emplacements, chacune allouée à sa première
   * utilisation : une petite base ne réserve que ce qu'elle lit ; le budget est atteint quand tous les
   * emplacements ont servi (l'éviction ne commence qu'ensuite).
   */
  private readonly chunks: (Uint8Array | undefined)[];
  private sealed: Uint8Array;
  private sources: Source[] = [];
  private ownerSrc: Int32Array;
  private ownerBlock: Int32Array;
  private pin: Int32Array;
  private prev: Int32Array;
  private next: Int32Array;
  private head = -1;
  private tail = -1;
  private free: number[] = [];
  private epoch = 1;
  stats: CacheStats = { blocksRead: 0, hits: 0, readMs: 0, decryptMs: 0 };

  constructor(
    budgetBytes: number,
    readonly blockBytes: number,
  ) {
    if (!Number.isInteger(blockBytes) || blockBytes <= 0) throw new RangeError(`Taille de bloc invalide : ${blockBytes}`);
    this.slots = Math.max(2, Math.floor(budgetBytes / blockBytes));
    this.chunks = new Array(Math.ceil(this.slots / SLOTS_PER_CHUNK));
    this.sealed = new Uint8Array(0);
    this.ownerSrc = new Int32Array(this.slots).fill(-1);
    this.ownerBlock = new Int32Array(this.slots).fill(-1);
    this.pin = new Int32Array(this.slots);
    this.prev = new Int32Array(this.slots).fill(-1);
    this.next = new Int32Array(this.slots).fill(-1);
    for (let s = this.slots - 1; s >= 0; s--) this.free.push(s);
  }

  /**
   * Taille au plus de la zone de travail, pour des blocs de `blockBytes` et un surcoût de chiffre
   * `overhead` : les blocs scellés d'un paquet, et autant pour le clair compressé des blocs du format 3.
   */
  static scratchBytes(blockBytes: number, overhead: number): number {
    return 2 * SCRATCH_BLOCKS * (blockBytes + overhead);
  }

  /** Vue sur l'emplacement `s` (sa tranche est allouée à la première utilisation). */
  private slotView(s: number): Uint8Array {
    const c = s >>> SLOTS_SHIFT;
    let chunk = this.chunks[c];
    if (chunk === undefined) this.chunks[c] = chunk = new Uint8Array(Math.min(SLOTS_PER_CHUNK, this.slots - c * SLOTS_PER_CHUNK) * this.blockBytes);
    const at = (s & (SLOTS_PER_CHUNK - 1)) * this.blockBytes;
    return chunk.subarray(at, at + this.blockBytes);
  }

  /**
   * Mémoire du cache allouée à ce jour (tranches de l'arène et zone de travail), en octets : au plus le
   * budget, plus la zone de travail (`BlockCache.scratchBytes`).
   */
  get allocatedBytes(): number {
    let n = this.sealed.byteLength;
    for (const c of this.chunks) if (c !== undefined) n += c.byteLength;
    return n;
  }

  /**
   * Enregistre un fichier paginé ; sans clé, `cipher` est le contrôle CRC-32 (`CHECKSUM`). Le fichier se
   * lit d'après sa table, ouverte ici : sans elle, ou refusée, le fichier l'est (CORRUPT).
   */
  async add(file: SyncFile, cipher: BlockCipher, aadId: string): Promise<PagedFile> {
    let layout: SealedLayoutV3;
    try {
      layout = await readLayout(file, cipher, aadId, this.blockBytes);
    } catch (err) {
      if (err instanceof DecryptError) throw new NeuroneDBError('CORRUPT', `${aadId} : ${err.message}`);
      throw err;
    }
    const bytes = layout.plainBytes;
    const blocks = Math.max(1, Math.ceil(bytes / this.blockBytes));
    if (blocks > MAX_BLOCKS) throw new NeuroneDBError('CORRUPT', `Fichier trop grand pour le cache : ${blocks} blocs`);
    const src: Source = { id: this.sources.length, file, bytes, blocks, cipher, aadId, layout, slotOf: new Int32Array(blocks).fill(-1) };
    this.sources.push(src);
    return src;
  }

  /** Vrai pendant une lecture : une seconde, lancée avant la fin de la première, est une erreur du moteur. */
  private reading = false;

  /**
   * Copie les plages demandées ; lève une NeuroneDBError CORRUPT si un bloc est refusé. Une lecture à la
   * fois : une lecture qui en chevauche une autre est refusée (INTERNAL), plutôt que de reprendre ses
   * emplacements épinglés.
   */
  async read(reads: readonly Read[]): Promise<void> {
    if (this.reading) throw new NeuroneDBError('INTERNAL', 'Deux lectures du cache se chevauchent');
    this.reading = true;
    try {
      await this.readAll(reads);
    } finally {
      this.reading = false;
    }
  }

  private async readAll(reads: readonly Read[]): Promise<void> {
    // Morceaux par bloc, dans l'ordre des demandes.
    type Piece = { src: Source; block: number; off: number; len: number; out: Uint8Array; outAt: number };
    const pieces: Piece[] = [];
    for (const r of reads) {
      const src = r.file as Source;
      // Les décodeurs vérifient les valeurs lues sur le disque avant de s'en servir (CORRUPT) : une plage
      // hors du fichier ici est une erreur du moteur, pas des données.
      if (!(r.from >= 0 && r.to <= src.bytes && r.to >= r.from && Number.isInteger(r.from) && Number.isInteger(r.to))) {
        throw new NeuroneDBError('INTERNAL', `Lecture hors du fichier : [${r.from}, ${r.to}) sur ${src.bytes}`);
      }
      if (r.outAt < 0 || r.outAt + (r.to - r.from) > r.out.length) throw new NeuroneDBError('INTERNAL', `Lecture plus longue que son tampon : ${r.to - r.from} octets`);
      let at = r.from;
      let outAt = r.outAt;
      while (at < r.to) {
        const block = Math.floor(at / this.blockBytes);
        const off = at - block * this.blockBytes;
        const len = Math.min(this.blockBytes - off, r.to - at);
        pieces.push({ src, block, off, len, out: r.out, outAt });
        at += len;
        outAt += len;
      }
    }
    let i = 0;
    while (i < pieces.length) {
      // Lot : autant de morceaux que l'arène peut épingler de blocs distincts.
      this.epoch++;
      const epoch = this.epoch;
      let distinct = 0;
      const missing: { src: Source; block: number; slot: number }[] = [];
      const pending = new Set<number>();
      const start = i;
      while (i < pieces.length) {
        const p = pieces[i]!;
        const slot = p.src.slotOf[p.block]!;
        const pinned = slot >= 0 && this.pin[slot] === epoch;
        const key = p.src.id * (MAX_BLOCKS + 1) + p.block;
        if (!pinned && !pending.has(key)) {
          if (distinct === this.slots) break;
          distinct++;
          if (slot >= 0) {
            this.pin[slot] = epoch;
            this.touch(slot);
            this.stats.hits++;
          } else {
            const s = this.victim(epoch);
            this.pin[s] = epoch;
            pending.add(key);
            missing.push({ src: p.src, block: p.block, slot: s });
          }
        }
        i++;
      }
      if (missing.length > 0) await this.load(missing);
      for (let k = start; k < i; k++) {
        const p = pieces[k]!;
        p.out.set(this.slotView(p.src.slotOf[p.block]!).subarray(p.off, p.off + p.len), p.outAt);
      }
    }
  }

  /** Emplacement libre, ou le moins récemment utilisé parmi les non épinglés. */
  private victim(epoch: number): number {
    let s = this.free.pop();
    if (s === undefined) {
      s = this.head;
      while (s >= 0 && this.pin[s] === epoch) s = this.next[s]!;
      if (s < 0) throw new Error('Cache : aucun emplacement libre (lot trop grand)');
      this.unlink(s);
      const owner = this.sources[this.ownerSrc[s]!]!;
      owner.slotOf[this.ownerBlock[s]!] = -1;
    }
    this.ownerSrc[s] = -1;
    this.ownerBlock[s] = -1;
    return s;
  }

  /**
   * Lit et déchiffre les blocs manquants d'un lot, par paquets d'au plus SCRATCH_BLOCKS : la zone de
   * travail des blocs scellés reste bornée (environ 4 Mio), quelle que soit la taille du lot. Un paquet
   * refusé laisse libres ses emplacements et ceux des paquets suivants ; les précédents sont publiés.
   */
  private async load(missing: { src: Source; block: number; slot: number }[]): Promise<void> {
    for (let from = 0; from < missing.length; from += SCRATCH_BLOCKS) {
      const part = missing.slice(from, from + SCRATCH_BLOCKS);
      try {
        await this.loadPart(part);
      } catch (err) {
        for (const m of missing.slice(from)) this.free.push(m.slot);
        if (err instanceof DecryptError) throw new NeuroneDBError('CORRUPT', `Bloc refusé : ${err.message}`);
        throw err;
      }
    }
  }

  private async loadPart(part: { src: Source; block: number; slot: number }[]): Promise<void> {
    let t0 = performance.now();
    let sealedAt = 0;
    const need = part.reduce((n, m) => n + this.blockBytes + m.src.layout.overhead, 0);
    // Zone des blocs scellés, et autant pour le clair compressé des blocs du format 3
    if (this.sealed.length < 2 * need) this.sealed = new Uint8Array(2 * need);
    const pending: { m: (typeof part)[number]; sealed: Uint8Array; out: Uint8Array; packed: Uint8Array | null; aad: Uint8Array }[] = [];
    for (const m of part) {
      const at = m.block * this.blockBytes;
      const plainLen = Math.min(this.blockBytes, m.src.bytes - at);
      const out = this.slotView(m.slot).subarray(0, plainLen);
      const l = m.src.layout;
      const r = { at: l.at[m.block]!, sealedLen: l.sealedLen[m.block]! };
      const compressed = l.compressed[m.block] === 1;
      const packed = compressed ? this.sealed.subarray(need + sealedAt, need + sealedAt + r.sealedLen - l.overhead) : null;
      const aad = blockAadV3(m.src.aadId, m.block, l.plainLen[m.block]!, compressed);
      const sealed = this.sealed.subarray(sealedAt, sealedAt + r.sealedLen);
      sealedAt += r.sealedLen;
      if (m.src.file.read(sealed, r.at) !== r.sealedLen) throw new NeuroneDBError('CORRUPT', `Bloc ${m.block} illisible`);
      pending.push({ m, sealed, out, packed, aad });
    }
    this.stats.readMs += performance.now() - t0;
    this.stats.blocksRead += part.length;
    t0 = performance.now();
    // Rien d'à moitié déchiffré n'est publié : les emplacements ne sont attribués qu'après le paquet entier.
    // Assez de blocs compressés : décompressés en parallèle dans les Workers auxiliaires
    let packed = 0;
    for (const p of pending) if (p.packed !== null) packed++;
    const elsewhere = packed >= INFLATE_ELSEWHERE_MIN;
    await Promise.all(pending.map(async (p) => {
      if (p.packed === null) return p.m.src.cipher.open(p.sealed, p.aad, p.out);
      await p.m.src.cipher.open(p.sealed, p.aad, p.packed);
      await inflateBlock(p.packed, p.out, elsewhere);
    }));
    this.stats.decryptMs += performance.now() - t0;
    for (const m of part) {
      m.src.slotOf[m.block] = m.slot;
      this.ownerSrc[m.slot] = m.src.id;
      this.ownerBlock[m.slot] = m.block;
      this.append(m.slot);
    }
  }

  private unlink(s: number): void {
    const p = this.prev[s]!;
    const n = this.next[s]!;
    if (p >= 0) this.next[p] = n;
    else this.head = n;
    if (n >= 0) this.prev[n] = p;
    else this.tail = p;
    this.prev[s] = -1;
    this.next[s] = -1;
  }

  private append(s: number): void {
    this.prev[s] = this.tail;
    this.next[s] = -1;
    if (this.tail >= 0) this.next[this.tail] = s;
    else this.head = s;
    this.tail = s;
  }

  private touch(s: number): void {
    if (this.tail === s) return;
    this.unlink(s);
    this.append(s);
  }

  /**
   * Octets scellés, tels que sur le disque, des blocs qui couvrent la plage `[from, to)` du clair : un
   * seul morceau contigu, à la position `at` du fichier (vide si la plage l'est). Sans déchiffrer : pour
   * les confier à un autre contexte (`indexBuild.ts`), qui les déchiffre avec la même clé.
   */
  rawRange(file: PagedFile, from: number, to: number): { at: number; bytes: Uint8Array } {
    const src = file as Source;
    if (!(from >= 0 && to <= src.bytes && to >= from && Number.isInteger(from) && Number.isInteger(to))) throw new NeuroneDBError('INTERNAL', `Lecture hors du fichier : [${from}, ${to}) sur ${src.bytes}`);
    if (to === from) return { at: 0, bytes: new Uint8Array(0) };
    const first = Math.floor(from / this.blockBytes);
    const last = Math.floor((to - 1) / this.blockBytes);
    const l = src.layout;
    const at = l.at[first]!;
    const bytes = new Uint8Array(l.at[last]! + l.sealedLen[last]! - at);
    if (src.file.read(bytes, at) !== bytes.length) throw new NeuroneDBError('CORRUPT', `Blocs ${first} à ${last} illisibles`);
    return { at, bytes };
  }

  /** Fin scellée d'un fichier (table des blocs et pied), à la position `at` : de quoi rouvrir sa disposition sans lire ses blocs. */
  rawTail(file: PagedFile): { at: number; bytes: Uint8Array } {
    const src = file as Source;
    const at = src.layout.at[src.layout.count]!;
    const bytes = new Uint8Array(src.file.size() - at);
    if (src.file.read(bytes, at) !== bytes.length) throw new NeuroneDBError('CORRUPT', `${src.aadId} : fin de fichier illisible`);
    return { at, bytes };
  }

  /** Rend les compteurs depuis le dernier appel, et les remet à zéro. */
  takeStats(): CacheStats {
    const s = this.stats;
    this.stats = { blocksRead: 0, hits: 0, readMs: 0, decryptMs: 0 };
    return s;
  }

  /** Efface l'arène et oublie les fichiers (ne les ferme pas : ils appartiennent à l'appelant). */
  clear(): void {
    for (const c of this.chunks) c?.fill(0);
    this.sealed.fill(0);
    this.sources = [];
  }
}

/** Disposition d'un fichier scellé, d'après sa table ; lève DecryptError sans elle ou si elle est refusée. */
async function readLayout(file: SyncFile, cipher: BlockCipher, aadId: string, blockBytes: number): Promise<SealedLayoutV3> {
  const size = file.size();
  if (size < FOOTER_BYTES) throw new DecryptError('Fichier sans table de blocs');
  const tail = new Uint8Array(FOOTER_BYTES);
  if (file.read(tail, size - FOOTER_BYTES) !== FOOTER_BYTES) throw new DecryptError('Fin de fichier illisible');
  const tableSealedLen = footerTableLength(tail);
  if (tableSealedLen === null) throw new DecryptError('Fichier sans table de blocs');
  const overhead = cipher.nonceBytes + cipher.tagBytes;
  if (tableSealedLen < overhead + 12 || tableSealedLen > size - FOOTER_BYTES) throw new DecryptError('Table de blocs : longueur incohérente');
  const sealed = new Uint8Array(tableSealedLen);
  if (file.read(sealed, size - FOOTER_BYTES - tableSealedLen) !== tableSealedLen) throw new DecryptError('Table de blocs illisible');
  const table = new Uint8Array(tableSealedLen - overhead);
  const count = (tableSealedLen - overhead - 12) / 8;
  if (!Number.isInteger(count)) throw new DecryptError('Table de blocs : longueur incohérente');
  await cipher.open(sealed, tableAadV3(aadId, count), table);
  return layoutFromTable(table, cipher, blockBytes, size, tableSealedLen);
}
