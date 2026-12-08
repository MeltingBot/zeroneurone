import { createWriteStream, type WriteStream } from 'node:fs';
import { once } from 'node:events';
import { join } from 'node:path';

/** Écrit un flux NDJSON découpé en fichiers de `linesPerChunk` lignes, en respectant la contre-pression. */
export class NdjsonChunkWriter {
  private stream: WriteStream | null = null;
  private linesInChunk = 0;
  private readonly files: string[] = [];
  count = 0;

  constructor(
    private readonly dir: string,
    private readonly prefix: string,
    private readonly linesPerChunk: number,
  ) {}

  async write(record: unknown): Promise<void> {
    if (this.stream === null || this.linesInChunk >= this.linesPerChunk) await this.rotate();
    this.linesInChunk++;
    this.count++;
    if (!this.stream!.write(JSON.stringify(record) + '\n')) await once(this.stream!, 'drain');
  }

  /** Ferme le fichier courant et renvoie la liste des fichiers produits (noms relatifs). */
  async close(): Promise<string[]> {
    if (this.stream === null) await this.rotate();
    await this.endCurrent();
    return [...this.files];
  }

  private async rotate(): Promise<void> {
    await this.endCurrent();
    const name = `${this.prefix}-${String(this.files.length).padStart(4, '0')}.ndjson`;
    this.files.push(name);
    this.stream = createWriteStream(join(this.dir, name), { encoding: 'utf8' });
    this.linesInChunk = 0;
  }

  private async endCurrent(): Promise<void> {
    if (this.stream === null) return;
    const s = this.stream;
    this.stream = null;
    s.end();
    await once(s, 'finish');
  }
}
