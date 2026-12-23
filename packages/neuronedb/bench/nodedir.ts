// Répertoire sur disque pour les bancs sous Node : fichiers lus et écrits par position, comme OPFS
// dans le Worker (MemoryDir garderait les fichiers dans la mémoire du processus).

import { closeSync, fstatSync, fsyncSync, ftruncateSync, mkdirSync, openSync, readdirSync, readSync, unlinkSync, writeSync } from 'node:fs';
import { join } from 'node:path';
import { FileNotFoundError, type Dir, type SyncFile } from '../src/storage/fs';

/** Répertoire sur disque, fichiers lus et écrits par position (comme OPFS dans le Worker). */
export class NodeDir implements Dir {
  constructor(private readonly path: string) {
    mkdirSync(path, { recursive: true });
  }
  async open(name: string, create: boolean): Promise<SyncFile> {
    const p = join(this.path, name);
    try {
      closeSync(openSync(p, create ? 'a+' : 'r+'));
    } catch (e) {
      if ((e as { code?: string }).code === 'ENOENT') throw new FileNotFoundError(name);
      throw e;
    }
    const fd = openSync(p, 'r+');
    return {
      name,
      size: () => fstatSync(fd).size,
      read: (b, at) => readSync(fd, b, 0, b.length, at),
      write: (b, at) => writeSync(fd, b, 0, b.length, at),
      truncate: (n) => ftruncateSync(fd, n),
      flush: () => fsyncSync(fd),
      close: () => closeSync(fd),
    };
  }
  async remove(name: string): Promise<void> {
    try {
      unlinkSync(join(this.path, name));
    } catch {
      // déjà absent
    }
  }
  async list(): Promise<string[]> {
    return readdirSync(this.path);
  }
}
