// Écriture d'un fichier en flux, au format scellé 3 (crypto/blocks.ts) : chaque bloc plein est
// compressé (gardé brut quand la compression ne gagne rien), scellé et écrit aussitôt ; à la fermeture,
// le dernier bloc, puis la table des blocs scellée et la fin. Le fichier se relit par le cache de blocs.
// Sans clé, chaque bloc et la table portent un CRC-32 (`CHECKSUM`).

import { blockAadV3, deflateBlock, encodeFooter, encodeTable, tableAadV3, type BlockEntry } from '../crypto/blocks';
import type { BlockCipher } from '../crypto/cipher';
import { fileCipher, type KeyRing } from '../crypto/keys';
import { writeFully, type Dir, type SyncFile } from './fs';

const bytesOf = (v: ArrayBufferView) => new Uint8Array(v.buffer, v.byteOffset, v.byteLength);

/**
 * Compression des blocs écrits, pour tout le processus (vraie par défaut). Les bancs et les tests de
 * comparaison l'éteignent : les blocs sont alors gardés bruts, au format 3 quand même.
 */
let compressBlocks = true;
export function setBlockCompression(on: boolean): void {
  compressBlocks = on;
}

/**
 * Blocs compressés et scellés en même temps au plus (en tâche de fond, pendant que l'appelant remplit
 * le suivant). Ils sont écrits dans l'ordre : fichier et table identiques à une écriture bloc par bloc.
 */
const IN_FLIGHT = 4;

export class StreamWriter {
  private buf: Uint8Array;
  /** Blocs en cours (compression, scellement, écriture), du plus ancien au plus récent. */
  private readonly pending: Promise<void>[] = [];
  /** Le dernier bloc lancé : le suivant s'écrit après lui. */
  private tail: Promise<void> = Promise.resolve();
  /** Tampons de blocs rendus, effacés, réutilisés. */
  private readonly spare: Uint8Array[] = [];
  private fill = 0;
  private index = 0;
  private at = 0;
  private readonly entries: BlockEntry[] = [];
  private plainBytes = 0;
  private closed = false;
  private aborted = false;

  private constructor(
    private readonly file: SyncFile,
    readonly name: string,
    private readonly cipher: BlockCipher,
    blockBytes: number,
  ) {
    this.buf = new Uint8Array(blockBytes);
  }

  static async create(dir: Dir, ring: KeyRing | null, blockBytes: number, name: string): Promise<StreamWriter> {
    const file = await dir.open(name, true);
    file.truncate(0);
    return new StreamWriter(file, name, await fileCipher(ring, name), blockBytes);
  }

  /** Octets de clair écrits jusqu'ici. */
  get bytes(): number {
    return this.plainBytes;
  }

  async write(data: Uint8Array): Promise<void> {
    let p = 0;
    while (p < data.length) {
      // Bloc plein et données encore à écrire : il part (le dernier attend la fermeture).
      if (this.fill === this.buf.length) await this.emit();
      const n = Math.min(data.length - p, this.buf.length - this.fill);
      this.buf.set(data.subarray(p, p + n), this.fill);
      this.fill += n;
      p += n;
    }
    this.plainBytes += data.length;
  }

  writeView(v: ArrayBufferView): Promise<void> {
    return this.write(bytesOf(v));
  }

  private put(out: Uint8Array): void {
    writeFully(this.file, out, this.at);
    this.at += out.length;
  }

  private async emit(): Promise<void> {
    const block = this.buf;
    const plain = block.subarray(0, this.fill);
    const index = this.index++;
    this.buf = this.spare.pop() ?? new Uint8Array(block.length);
    this.fill = 0;
    // Compression et scellement tout de suite ; l'écriture attend celle du bloc précédent.
    const sealing = (async () => {
      const packed = compressBlocks ? await deflateBlock(plain) : null;
      return { packed, out: await this.cipher.seal(packed ?? plain, blockAadV3(this.name, index, plain.length, packed !== null)) };
    })();
    sealing.catch(() => {}); // relevée par `done`
    const done = this.tail.then(async () => {
      const { packed, out } = await sealing.finally(() => {
        if (this.aborted) block.fill(0);
      });
      if (this.aborted) return;
      this.put(out);
      this.entries.push({ sealedLen: out.length, plainLen: plain.length, compressed: packed !== null });
      block.fill(0);
      this.spare.push(block);
    }, (err: unknown) => {
      // Un bloc précédent a échoué : celui-ci n'est pas écrit
      void sealing.finally(() => block.fill(0)).catch(() => {});
      throw err;
    });
    done.catch(() => {}); // relevée par l'attente de `pending` (écriture suivante ou fermeture)
    this.tail = done;
    this.pending.push(done);
    if (this.pending.length >= IN_FLIGHT) await this.pending.shift();
  }

  /** Attend tous les blocs lancés (l'erreur du premier qui a échoué). */
  private async drain(): Promise<void> {
    while (this.pending.length > 0) await this.pending.shift();
  }

  /** Écrit le dernier bloc (aucun si le fichier est vide), la table et la fin, force l'écriture et ferme. */
  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    try {
      if (this.fill > 0) await this.emit();
      await this.drain();
      const table = await this.cipher.seal(encodeTable(this.buf.length, this.entries), tableAadV3(this.name, this.entries.length));
      this.put(table);
      this.put(encodeFooter(table.length));
      this.buf.fill(0);
      this.file.flush();
    } catch (err) {
      this.aborted = true; // les blocs encore en cours n'écrivent plus rien
      throw err;
    } finally {
      this.file.close();
    }
  }

  /** Ferme sans finir (abandon) : le fichier, incomplet, est supprimé par l'appelant. */
  abort(): void {
    if (this.closed) return;
    this.closed = true;
    this.aborted = true; // les blocs encore en cours n'écrivent plus rien
    this.buf.fill(0);
    this.file.close();
  }
}
