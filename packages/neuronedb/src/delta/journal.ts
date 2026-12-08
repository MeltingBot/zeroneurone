// Delta (DESIGN §5) : journal en ajout seul des écritures courantes, entre deux vidages en segment.
// Il ne sert qu'à la durabilité : les lectures passent par le miroir en mémoire du moteur,
// reconstruit à l'ouverture en rejouant le journal.
//
// Un fichier de journal par génération de vidage, à nom opaque, référencé par le manifeste. Il
// commence après `flushedSeq` (rangé, authentifié, dans le manifeste) : le premier enregistrement porte
// la séquence flushedSeq + 1, et chacun la suivante. Au vidage, le moteur ouvre un nouveau journal,
// publie le manifeste qui le désigne, puis supprime l'ancien.
//
// Fichier : « NDBJ » ‖ version (u32), une trame d'identité (séquence flushedSeq, lot vide), écrite et
// forcée sur le disque avant que le manifeste ne désigne le journal, puis des trames ‖ longueur (u32) ‖
// corps ‖. Une trame d'identité illisible (autre base, autre fichier, autre point de départ) rend
// CORRUPT : un journal étranger n'est jamais pris pour une fin interrompue. Corps : avec clé,
// l'enregistrement scellé en AES-256-GCM (sous-clé du fichier ; données associées : version, nom du
// fichier, séquence) ; sans clé, l'enregistrement et son CRC32. Une trame est écrite d'un seul appel,
// puis le fichier est forcé sur le disque : une écriture n'est annoncée qu'ensuite. À l'ouverture, une
// trame incomplète ou invalide en fin de fichier (écriture interrompue, jamais annoncée) est coupée ; une
// trame invalide suivie d'une trame valide est une corruption.

import { crc32 } from '../crypto/crc32';
import type { BlockCipher } from '../crypto/cipher';
import type { KeyRing } from '../crypto/keys';
import { NeuroneDBError } from '../errors';
import type { Dir, SyncFile } from '../storage/fs';

export const JOURNAL_VERSION = 1;
const MAGIC = [0x4e, 0x44, 0x42, 0x4a]; // NDBJ
const HEADER = 8;

/** Document écrit : son corps JSON complet (id compris), en texte. */
export interface DeltaDoc {
  coll: string;
  id: string;
  body: string;
}

/** Masque : la version `id` du segment `seg` est cachée ; `u`, `v` : ids denses de ses extrémités. */
export interface DeltaMask {
  coll: string;
  seg: string;
  id: string;
  u: number;
  v: number;
  at: number;
}

/** Écritures d'une transaction : documents écrits, documents du delta supprimés, masques ajoutés. */
export interface DeltaBatch {
  puts: DeltaDoc[];
  deletes: { coll: string; id: string }[];
  masks: DeltaMask[];
}

const encoder = new TextEncoder();
const decoder = new TextDecoder();

export { crc32 };

function aad(name: string, seq: number): Uint8Array {
  return encoder.encode(`neuronedb/journal/v${JOURNAL_VERSION}/${name}/${seq}`);
}

function encodeBatch(seq: number, b: DeltaBatch): Uint8Array {
  return encoder.encode(
    JSON.stringify({
      s: seq,
      p: b.puts.map((d) => [d.coll, d.id, d.body]),
      d: b.deletes.map((d) => [d.coll, d.id]),
      m: b.masks.map((m) => [m.coll, m.seg, m.id, m.u, m.v, m.at]),
    }),
  );
}

/** Trame décodée ; une trame valide (CRC ou étiquette justes) mais mal formée rend CORRUPT. */
function decodeBatch(bytes: Uint8Array): { seq: number; batch: DeltaBatch } {
  let o: unknown;
  try {
    o = JSON.parse(decoder.decode(bytes));
  } catch {
    throw new NeuroneDBError('CORRUPT', 'Journal : trame illisible');
  }
  const str = (x: unknown) => typeof x === 'string';
  const int = (x: unknown) => Number.isSafeInteger(x) && (x as number) >= -1;
  const rows = (x: unknown, ok: (r: unknown[]) => boolean) => Array.isArray(x) && x.every((r) => Array.isArray(r) && ok(r));
  const f = o as { s: unknown; p: unknown; d: unknown; m: unknown };
  if (
    typeof o !== 'object' ||
    o === null ||
    !Number.isSafeInteger(f.s) ||
    !rows(f.p, (r) => r.length === 3 && r.every(str)) ||
    !rows(f.d, (r) => r.length === 2 && r.every(str)) ||
    !rows(f.m, (r) => r.length === 6 && r.slice(0, 3).every(str) && r.slice(3, 5).every(int) && Number.isSafeInteger(r[5]))
  ) {
    throw new NeuroneDBError('CORRUPT', 'Journal : trame mal formée');
  }
  const t = o as { s: number; p: [string, string, string][]; d: [string, string][]; m: [string, string, string, number, number, number][] };
  return {
    seq: t.s,
    batch: {
      puts: t.p.map(([coll, id, body]) => ({ coll, id, body })),
      deletes: t.d.map(([coll, id]) => ({ coll, id })),
      masks: t.m.map(([coll, seg, id, u, v, at]) => ({ coll, seg, id, u, v, at })),
    },
  };
}

export class Journal {
  private constructor(
    private readonly file: SyncFile,
    readonly name: string,
    private readonly cipher: BlockCipher | null,
    /** Dernière séquence écrite. */
    private seq: number,
    /** Taille utile du fichier (fin de la dernière trame valide). */
    private size: number,
  ) {}

  /** Nouveau journal vide, qui commence après `startSeq`. */
  static async create(dir: Dir, ring: KeyRing | null, name: string, startSeq: number): Promise<Journal> {
    const file = await dir.open(name, true);
    try {
      file.truncate(0);
      const header = new Uint8Array(HEADER);
      header.set(MAGIC, 0);
      new DataView(header.buffer).setUint32(4, JOURNAL_VERSION, true);
      file.write(header, 0);
      const j = new Journal(file, name, ring === null ? null : await ring.cipher(name), startSeq - 1, HEADER);
      await j.append({ puts: [], deletes: [], masks: [] }); // trame d'identité, de séquence startSeq
      return j;
    } catch (err) {
      file.close();
      throw err;
    }
  }

  /**
   * Ouvre un journal et rejoue ses enregistrements (séquences startSeq + 1, + 2, …). Une fin de fichier
   * incomplète ou invalide est coupée ; une trame invalide suivie d'une trame valide rend CORRUPT.
   */
  static async open(dir: Dir, ring: KeyRing | null, name: string, startSeq: number): Promise<{ journal: Journal; batches: DeltaBatch[] }> {
    const file = await dir.open(name, false);
    try {
      const cipher = ring === null ? null : await ring.cipher(name);
      const total = file.size();
      const header = new Uint8Array(HEADER);
      if (total < HEADER || file.read(header, 0) !== HEADER || MAGIC.some((b, i) => header[i] !== b)) throw new NeuroneDBError('CORRUPT', 'Journal sans en-tête valide');
      const version = new DataView(header.buffer).getUint32(4, true);
      if (version > JOURNAL_VERSION) throw new NeuroneDBError('FORMAT', `Journal au format ${version}, plus récent que ${JOURNAL_VERSION}`);
      const j = new Journal(file, name, cipher, startSeq, HEADER);
      const identity = await j.frameAt(HEADER, total, startSeq);
      if (identity === null) throw new NeuroneDBError('CORRUPT', "Journal étranger ou altéré (trame d'identité illisible)");
      const batches: DeltaBatch[] = [];
      let at = identity.end;
      for (;;) {
        const r = await j.frameAt(at, total, j.seq + 1);
        if (r === null) break;
        batches.push(r.batch);
        j.seq++;
        at = r.end;
      }
      if (at < total) {
        // Reste invalide : une écriture interrompue en fin de journal, sauf si une trame valide le suit.
        if (await j.validFrameAfter(at, total)) throw new NeuroneDBError('CORRUPT', 'Journal : trame invalide suivie de trames valides');
        file.truncate(at);
        file.flush();
      }
      j.size = at;
      return { journal: j, batches };
    } catch (err) {
      file.close();
      throw err;
    }
  }

  /**
   * Lecture seule, pour la récupération : les enregistrements valides jusqu'à la première trame
   * invalide, sans rien couper ni écrire. `cut` : le fichier continue après (fin interrompue, ou
   * cassure au milieu : les écritures d'après sont perdues). En-tête ou trame d'identité illisible :
   * CORRUPT, comme `open`.
   */
  static async read(dir: Dir, ring: KeyRing | null, name: string, startSeq: number): Promise<{ batches: DeltaBatch[]; cut: boolean }> {
    const file = await dir.open(name, false);
    try {
      const cipher = ring === null ? null : await ring.cipher(name);
      const total = file.size();
      const header = new Uint8Array(HEADER);
      if (total < HEADER || file.read(header, 0) !== HEADER || MAGIC.some((b, i) => header[i] !== b)) throw new NeuroneDBError('CORRUPT', 'Journal sans en-tête valide');
      const version = new DataView(header.buffer).getUint32(4, true);
      if (version > JOURNAL_VERSION) throw new NeuroneDBError('FORMAT', `Journal au format ${version}, plus récent que ${JOURNAL_VERSION}`);
      const j = new Journal(file, name, cipher, startSeq, HEADER);
      const identity = await j.frameAt(HEADER, total, startSeq);
      if (identity === null) throw new NeuroneDBError('CORRUPT', "Journal étranger ou altéré (trame d'identité illisible)");
      const batches: DeltaBatch[] = [];
      let at = identity.end;
      for (;;) {
        const r = await j.frameAt(at, total, j.seq + 1);
        if (r === null) break;
        batches.push(r.batch);
        j.seq++;
        at = r.end;
      }
      return { batches, cut: at < total };
    } finally {
      file.close();
    }
  }

  /** Trame valide de séquence `seq` à la position `at` (null si absente, incomplète ou invalide). */
  private async frameAt(at: number, total: number, seq: number): Promise<{ batch: DeltaBatch; end: number } | null> {
    if (at + 4 > total) return null;
    const lenBuf = new Uint8Array(4);
    this.file.read(lenBuf, at);
    const len = new DataView(lenBuf.buffer).getUint32(0, true);
    if (len === 0 || at + 4 + len > total) return null;
    const body = new Uint8Array(len);
    this.file.read(body, at + 4);
    let plain: Uint8Array;
    if (this.cipher === null) {
      if (len < 4) return null;
      plain = body.subarray(0, len - 4);
      if (crc32(plain) !== new DataView(body.buffer, body.byteOffset + len - 4, 4).getUint32(0, true)) return null;
    } else {
      if (len < this.cipher.nonceBytes + this.cipher.tagBytes) return null;
      plain = new Uint8Array(len - this.cipher.nonceBytes - this.cipher.tagBytes);
      try {
        await this.cipher.open(body, aad(this.name, seq), plain);
      } catch {
        return null;
      }
    }
    let decoded: { seq: number; batch: DeltaBatch };
    try {
      decoded = decodeBatch(plain);
    } catch {
      return null;
    } finally {
      plain.fill(0);
    }
    if (decoded.seq !== seq) return null;
    return { batch: decoded.batch, end: at + 4 + len };
  }

  /** Vrai si une trame valide commence quelque part après `at` (à une séquence quelconque proche). */
  private async validFrameAfter(at: number, total: number): Promise<boolean> {
    // La trame invalide annonce une longueur : si elle tient dans le fichier, on regarde la suivante.
    if (at + 4 > total) return false;
    const lenBuf = new Uint8Array(4);
    this.file.read(lenBuf, at);
    const next = at + 4 + new DataView(lenBuf.buffer).getUint32(0, true);
    if (next >= total) return false;
    for (let k = 1; k <= 2; k++) if ((await this.frameAt(next, total, this.seq + 1 + k)) !== null) return true;
    return false;
  }

  /** Dernière séquence écrite : c'est le `flushedSeq` d'un vidage de tout le delta. */
  get lastSeq(): number {
    return this.seq;
  }

  /** Octets du journal (en-tête compris). */
  get bytes(): number {
    return this.size;
  }

  /** Ajoute un lot comme un enregistrement, forcé sur le disque avant de rendre ; rend sa séquence. */
  async append(batch: DeltaBatch): Promise<number> {
    const seq = this.seq + 1;
    const plain = encodeBatch(seq, batch);
    let body: Uint8Array;
    if (this.cipher === null) {
      body = new Uint8Array(plain.length + 4);
      body.set(plain, 0);
      new DataView(body.buffer).setUint32(plain.length, crc32(plain), true);
    } else {
      body = await this.cipher.seal(plain, aad(this.name, seq));
      plain.fill(0);
    }
    const frame = new Uint8Array(4 + body.length);
    new DataView(frame.buffer).setUint32(0, body.length, true);
    frame.set(body, 4);
    try {
      let w = 0;
      while (w < frame.length) w += this.file.write(frame.subarray(w), this.size + w);
      this.file.flush();
    } catch (err) {
      // Trame à moitié écrite (stockage plein) : coupée tout de suite, la suivante s'écrira à sa place.
      try {
        this.file.truncate(this.size);
      } catch {
        // la relecture coupera de toute façon une fin de fichier invalide
      }
      throw err;
    }
    this.size += frame.length;
    this.seq = seq;
    return seq;
  }

  close(): void {
    this.file.close();
  }
}
