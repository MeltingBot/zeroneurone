// Construction d'un index déclaré après coup, côté auxiliaire (`bulkHelper.ts`) : le moteur lit les blocs
// scellés des colonnes d'ids et de corps d'un segment, par plages de documents, et les poste tels quels ;
// l'auxiliaire les déchiffre et les décompresse avec le même cache de blocs que le moteur, reconstruit
// les documents dans l'ordre, les ajoute à un `IndexBuilder`, puis écrit l'index annexe du segment (fichiers
// neufs). Les fichiers du segment, que le moteur garde ouverts, ne sont jamais rouverts ici.

import { fileCipher, type KeyRing } from '../crypto/keys';
import { NeuroneDBError } from '../errors';
import { IndexBuilder, specKey, type IndexSpec } from '../indexes/specs';
import { rebuild, writeIndexes } from './bulkJobs';
import { BlockCache, type PagedFile, type Read } from './cache';
import { type Dir, type SyncFile } from './fs';
import { utf8, type RawColumn, type RawDocs, type SegmentIndexFiles } from './segment';

/** Début de la construction d'un segment : ce que l'auxiliaire doit savoir de ses colonnes. */
export interface IndexStart {
  docs: number;
  ids: RawColumn;
  bodies: RawColumn | null;
}

/**
 * Fichier scellé reconstitué par morceaux : la fin (table et pied) à demeure, et les blocs de la plage en
 * cours. Une lecture hors de ce que le moteur a posté est une erreur du moteur (INTERNAL).
 */
class SparseFile implements SyncFile {
  private pieces: { at: number; bytes: Uint8Array }[] = [];

  constructor(
    readonly name: string,
    private readonly total: number,
    private readonly tail: { at: number; bytes: Uint8Array },
  ) {}

  /** Remplace les blocs disponibles. */
  set(piece: { at: number; bytes: Uint8Array } | null): void {
    this.pieces = piece === null || piece.bytes.length === 0 ? [this.tail] : [this.tail, piece];
  }

  size(): number {
    return this.total;
  }

  read(buf: Uint8Array, at: number): number {
    for (const p of this.pieces) {
      if (at >= p.at && at + buf.length <= p.at + p.bytes.length) {
        buf.set(p.bytes.subarray(at - p.at, at - p.at + buf.length));
        return buf.length;
      }
    }
    throw new NeuroneDBError('INTERNAL', `${this.name} : octets [${at}, ${at + buf.length}) non transmis`);
  }

  write(): number {
    throw new NeuroneDBError('INTERNAL', `${this.name} : fichier en lecture seule`);
  }

  truncate(): void {
    throw new NeuroneDBError('INTERNAL', `${this.name} : fichier en lecture seule`);
  }

  flush(): void {}

  close(): void {
    this.pieces = [];
  }
}

/** Colonne rouverte dans le cache de l'auxiliaire. */
interface Column {
  file: SparseFile;
  paged: PagedFile;
}

/** Construction de l'index d'un segment dans un auxiliaire : un `IndexBuilder`, alimenté plage par plage. */
export class IndexJob {
  private readonly builder: IndexBuilder;
  private done = 0;

  private constructor(
    private readonly dir: Dir,
    private readonly ring: KeyRing | null,
    private readonly blockBytes: number,
    private readonly cache: BlockCache,
    private readonly spec: IndexSpec,
    private readonly docs: number,
    private readonly ids: Column,
    private readonly bodies: Column | null,
  ) {
    this.builder = new IndexBuilder(spec);
  }

  static async open(dir: Dir, ring: KeyRing | null, blockBytes: number, cacheBytes: number, spec: IndexSpec, start: IndexStart): Promise<IndexJob> {
    const cache = new BlockCache(cacheBytes, blockBytes);
    const column = async (c: RawColumn): Promise<Column> => {
      const file = new SparseFile(c.name, c.size, { at: c.tailAt, bytes: c.tail });
      file.set(null);
      return { file, paged: await cache.add(file, await fileCipher(ring, c.name), c.name) };
    };
    return new IndexJob(dir, ring, blockBytes, cache, spec, start.docs, await column(start.ids), start.bodies === null ? null : await column(start.bodies));
  }

  /** Ajoute les documents d'une plage (dans l'ordre) ; rend leur nombre. */
  async add(raw: RawDocs): Promise<number> {
    if (raw.from !== this.done || raw.n < 1 || raw.from + raw.n > this.docs) throw new NeuroneDBError('INTERNAL', `Plage de documents inattendue : ${raw.from} + ${raw.n} (attendu : ${this.done})`);
    const idBase = raw.idOffs[0]!;
    const idText = new Uint8Array(raw.idOffs[raw.n]! - idBase);
    const reads: Read[] = [{ file: this.ids.paged, from: idBase, to: idBase + idText.length, out: idText, outAt: 0 }];
    this.ids.file.set(raw.ids);
    let bodyText: Uint8Array | null = null;
    let bodyBase = 0;
    if (this.bodies !== null && raw.bodies !== null && raw.bodyOffs !== null) {
      bodyBase = raw.bodyOffs[0]!;
      bodyText = new Uint8Array(raw.bodyOffs[raw.n]! - bodyBase);
      reads.push({ file: this.bodies.paged, from: bodyBase, to: bodyBase + bodyText.length, out: bodyText, outAt: 0 });
      this.bodies.file.set(raw.bodies);
    }
    await this.cache.read(reads);
    for (let i = 0; i < raw.n; i++) {
      const id = utf8(idText.subarray(raw.idOffs[i]! - idBase, raw.idOffs[i + 1]! - idBase));
      const body = bodyText === null ? '' : utf8(bodyText.subarray(raw.bodyOffs![i]! - bodyBase, raw.bodyOffs![i + 1]! - bodyBase));
      this.builder.add(rebuild(id, body, null, null), raw.from + i);
    }
    idText.fill(0);
    bodyText?.fill(0);
    this.ids.file.set(null);
    this.bodies?.file.set(null);
    this.done += raw.n;
    return raw.n;
  }

  /** Écrit l'index annexe du segment (`dir` : ce que l'appelant suit pour supprimer les fichiers en cas d'échec). */
  async finish(dir: Dir = this.dir): Promise<SegmentIndexFiles> {
    if (this.done !== this.docs) throw new NeuroneDBError('INTERNAL', `Segment incomplet : ${this.done} documents sur ${this.docs}`);
    this.close();
    return (await writeIndexes(dir, this.ring, this.blockBytes, [this.builder], (r) => r))[specKey(this.spec)]!;
  }

  /** Oublie le cache (et ses blocs en clair). */
  close(): void {
    this.cache.clear();
  }
}
