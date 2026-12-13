// Fichiers synchrones : le moteur ne voit qu'un répertoire (`Dir`) de fichiers lus et écrits par
// position. Dans le navigateur, c'est OPFS avec `FileSystemSyncAccessHandle` (Worker seulement) ;
// sous Node (tests), un répertoire en mémoire, qui sait aussi simuler une écriture interrompue.

import { NeuroneDBError, quotaError } from '../errors';

export interface SyncFile {
  readonly name: string;
  size(): number;
  /** Lit `buf.length` octets à partir de `at` ; rend le nombre d'octets lus. */
  read(buf: Uint8Array, at: number): number;
  /** Écrit `buf` à partir de `at` ; rend le nombre d'octets écrits (peut être moins : voir `writeFully`). */
  write(buf: Uint8Array, at: number): number;
  truncate(size: number): void;
  flush(): void;
  close(): void;
}

export interface Dir {
  /** Ouvre un fichier (le crée si `create`) ; lève `NotFoundError` sinon. */
  open(name: string, create: boolean): Promise<SyncFile>;
  remove(name: string): Promise<void>;
  list(): Promise<string[]>;
  /** Comment un autre contexte (un Worker auxiliaire) rouvre ce répertoire ; absent : il ne le peut pas. */
  peer?(): DirPeer | undefined;
}

/** Adresse d'un répertoire pour un autre contexte du même navigateur. */
export interface DirPeer {
  kind: 'opfs';
  path: string[];
}

/** Fichier absent (code commun aux deux implémentations). */
export class FileNotFoundError extends Error {
  override readonly name = 'FileNotFoundError';
}

/** Fichiers encore pris par un autre contexte (un Worker terminé garde ses handles un moment). */
export class FileBusyError extends Error {
  override readonly name = 'FileBusyError';
}

/**
 * Enveloppe d'un `Dir` qui retient les fichiers créés par ses `open(name, true)` : après un échec ou une
 * annulation, `discardAll` les supprime tous, y compris ceux qu'aucun écrivain ne suit (index annexes).
 */
export class TrackingDir implements Dir {
  private readonly created = new Set<string>();

  constructor(private readonly inner: Dir) {}

  /** Fichiers créés (et pas supprimés depuis) par cette enveloppe. */
  get names(): string[] {
    return [...this.created];
  }

  open(name: string, create: boolean): Promise<SyncFile> {
    if (create) this.created.add(name); // avant l'ouverture : un fichier à moitié créé compte aussi
    return this.inner.open(name, create);
  }

  async remove(name: string): Promise<void> {
    await this.inner.remove(name);
    this.created.delete(name);
  }

  list(): Promise<string[]> {
    return this.inner.list();
  }

  /** Supprime les fichiers créés (un échec de suppression est ignoré : la purge de l'ouverture les reprendra). */
  async discardAll(): Promise<void> {
    for (const name of [...this.created]) {
      await this.inner.remove(name).catch(() => {});
      this.created.delete(name);
    }
  }
}

// ---------- mémoire (tests) ----------

class MemoryFile implements SyncFile {
  constructor(
    readonly name: string,
    private readonly owner: MemoryDir,
  ) {}

  private get data(): Uint8Array {
    return this.owner.bytes(this.name);
  }

  size(): number {
    return this.data.length;
  }

  read(buf: Uint8Array, at: number): number {
    const d = this.data;
    const n = Math.max(0, Math.min(buf.length, d.length - at));
    buf.set(d.subarray(at, at + n));
    return n;
  }

  write(buf: Uint8Array, at: number): number {
    const limit = this.owner.writeBudget;
    // Écriture interrompue simulée : seuls les `limit` premiers octets arrivent, puis tout échoue.
    let n = limit === null ? buf.length : Math.min(buf.length, limit);
    // Quota simulé : le fichier ne grandit pas au-delà de la place restante (écriture partielle, puis QUOTA).
    const room = this.owner.room();
    const len = this.data.length;
    const quotaHit = room !== null && at + n > len + room;
    if (quotaHit) n = Math.max(0, len + room! - at);
    this.owner.writeAt(this.name, buf.subarray(0, n), at);
    if (quotaHit) throw quotaError(this.name);
    if (limit !== null) {
      this.owner.writeBudget = limit - n;
      if (n < buf.length) throw new Error('Écriture interrompue (simulée)');
    }
    return n;
  }

  truncate(size: number): void {
    const room = this.owner.room();
    if (room !== null && size > this.data.length + room) throw quotaError(this.name);
    const d = this.data;
    const out = new Uint8Array(size);
    out.set(d.subarray(0, Math.min(size, d.length)));
    this.owner.store(this.name, out);
  }

  flush(): void {}

  close(): void {}
}

/** Répertoire en mémoire, pour les tests sous Node. */
export class MemoryDir implements Dir {
  /** Contenu de chaque fichier : tampon qui grandit par doublement, et longueur utile. */
  private files = new Map<string, { buf: Uint8Array; len: number }>();
  /** Si non nul : nombre d'octets qu'on peut encore écrire avant une « panne ». */
  writeBudget: number | null = null;
  /** Si non nul : taille totale au plus des fichiers (quota simulé, QUOTA au-delà). */
  quotaBytes: number | null = null;

  /** Octets occupés par tous les fichiers. */
  get usedBytes(): number {
    let n = 0;
    for (const f of this.files.values()) n += f.len;
    return n;
  }

  /** @internal Place restante sous le quota simulé (null : sans quota). */
  room(): number | null {
    return this.quotaBytes === null ? null : Math.max(0, this.quotaBytes - this.usedBytes);
  }

  bytes(name: string): Uint8Array {
    const f = this.files.get(name);
    if (f === undefined) throw new FileNotFoundError(name);
    return f.buf.subarray(0, f.len);
  }

  store(name: string, data: Uint8Array): void {
    this.files.set(name, { buf: data.slice(), len: data.length });
  }

  /** @internal Écriture à une position, le fichier s'allongeant au besoin (sans recopie quadratique). */
  writeAt(name: string, data: Uint8Array, at: number): void {
    const f = this.files.get(name);
    if (f === undefined) throw new FileNotFoundError(name);
    const end = at + data.length;
    if (end > f.buf.length) {
      const grown = new Uint8Array(Math.max(end, 2 * f.buf.length, 1024));
      grown.set(f.buf.subarray(0, f.len));
      f.buf = grown;
    }
    f.buf.set(data, at);
    if (end > f.len) f.len = end;
  }

  async open(name: string, create: boolean): Promise<SyncFile> {
    if (!this.files.has(name)) {
      if (!create) throw new FileNotFoundError(name);
      this.files.set(name, { buf: new Uint8Array(0), len: 0 });
    }
    return new MemoryFile(name, this);
  }

  async remove(name: string): Promise<void> {
    this.files.delete(name);
  }

  async list(): Promise<string[]> {
    return [...this.files.keys()];
  }
}

/**
 * Écrit tout `buf` à partir de `at`, en reprenant après une écriture partielle. Une écriture qui
 * n'avance pas est un stockage plein : Firefox, quota atteint, ne lève pas d'erreur mais rend 0
 * octet écrit, et une boucle « jusqu'à tout écrire » tournerait alors sans fin.
 */
export function writeFully(file: SyncFile, buf: Uint8Array, at: number): void {
  let w = 0;
  while (w < buf.length) {
    const n = file.write(buf.subarray(w), at + w);
    if (!(n > 0)) throw quotaError(file.name);
    w += n;
  }
}

// ---------- OPFS (navigateur, dans un Worker) ----------

/** QuotaExceededError d'OPFS : erreur typée QUOTA ; toute autre erreur telle quelle. */
function quota(err: unknown, name: string): unknown {
  return (err as Error | null)?.name === 'QuotaExceededError' ? quotaError(name) : err;
}

class OpfsFile implements SyncFile {
  constructor(
    readonly name: string,
    private readonly h: FileSystemSyncAccessHandle,
  ) {}

  size(): number {
    return this.h.getSize();
  }

  read(buf: Uint8Array, at: number): number {
    return this.h.read(buf as Uint8Array<ArrayBuffer>, { at });
  }

  write(buf: Uint8Array, at: number): number {
    try {
      return this.h.write(buf as Uint8Array<ArrayBuffer>, { at });
    } catch (err) {
      throw quota(err, this.name);
    }
  }

  truncate(size: number): void {
    try {
      this.h.truncate(size);
    } catch (err) {
      throw quota(err, this.name);
    }
  }

  flush(): void {
    try {
      this.h.flush();
    } catch (err) {
      throw quota(err, this.name);
    }
  }

  close(): void {
    this.h.close();
  }
}

/** Répertoire OPFS. Les handles synchrones sont exclusifs : un fichier pris lève `FileBusyError`. */
export class OpfsDir implements Dir {
  constructor(
    private readonly dir: FileSystemDirectoryHandle,
    private readonly path?: string[],
  ) {}

  static async at(path: string[]): Promise<OpfsDir> {
    let dir = await navigator.storage.getDirectory();
    for (const part of path) dir = await dir.getDirectoryHandle(part, { create: true });
    return new OpfsDir(dir, [...path]);
  }

  peer(): DirPeer | undefined {
    return this.path === undefined ? undefined : { kind: 'opfs', path: [...this.path] };
  }

  async open(name: string, create: boolean): Promise<SyncFile> {
    let fh: FileSystemFileHandle;
    try {
      fh = await this.dir.getFileHandle(name, { create });
    } catch (err) {
      if ((err as Error).name === 'NotFoundError') throw new FileNotFoundError(name);
      // Créer un fichier quand le stockage est plein : QUOTA comme une écriture
      throw quota(err, name);
    }
    try {
      return new OpfsFile(name, await fh.createSyncAccessHandle());
    } catch (err) {
      if ((err as Error).name === 'NoModificationAllowedError') throw new FileBusyError(name);
      throw quota(err, name);
    }
  }

  async remove(name: string): Promise<void> {
    await this.dir.removeEntry(name).catch((err: Error) => {
      if (err.name !== 'NotFoundError') throw err;
    });
  }

  async list(): Promise<string[]> {
    const out: string[] = [];
    for await (const [name, h] of this.dir as unknown as AsyncIterable<[string, FileSystemHandle]>) if (h.kind === 'file') out.push(name);
    return out;
  }
}

/** Lit un fichier entier. */
export function readAll(f: SyncFile): Uint8Array {
  const buf = new Uint8Array(f.size());
  if (f.read(buf, 0) !== buf.length) throw new NeuroneDBError('CORRUPT', `${f.name} : lecture courte`);
  return buf;
}

/** Remplace le contenu d'un fichier, puis le force sur le disque. */
export function writeAll(f: SyncFile, data: Uint8Array): void {
  f.truncate(0);
  writeFully(f, data, 0);
  f.flush();
}
