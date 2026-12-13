// Cœur d'un auxiliaire d'écriture de lots (`bulkWorker.ts`) : reçoit un répertoire et la clé, écrit des lots
// un à la fois comme segments non publiés (mêmes travaux que `InlineExecutor`), sur annulation supprime ce
// qu'il a écrit. Sans accès à Worker : testable sous Node avec un répertoire en mémoire.

import { KeyRing } from '../crypto/keys';
import { NeuroneDBError, toShape, type ErrorShape } from '../errors';
import type { EdgeFields } from '../engine';
import type { IndexSpec } from '../indexes/specs';
import { prepareLot, writeLot } from './bulkJobs';
import { TrackingDir, type Dir, type DirPeer } from './fs';
import type { SegmentMeta } from './segment';

/** Moteur vers auxiliaire. */
export type HelperRequest =
  | { t: 'begin'; peer: DirPeer; key: CryptoKey | null; blockBytes: number; fields: EdgeFields | null; indexes: readonly IndexSpec[] }
  | { t: 'lot'; seq: number; texts: string[] }
  | { t: 'cancel' };

/** Auxiliaire vers moteur (`ready` est posté par `bulkWorker.ts` au démarrage). */
export type HelperReply = { t: 'ready' } | { t: 'done'; seq: number; meta: SegmentMeta } | { t: 'err'; seq: number; shape: ErrorShape } | { t: 'cancelled' };

export class BulkHelper {
  private dir: Dir | null = null;
  private ring: KeyRing | null = null;
  private blockBytes = 0;
  private fields: EdgeFields | null = null;
  private indexes: readonly IndexSpec[] = [];
  private beginFailure: unknown = null;
  private cancelling = false;
  /** Messages traités un à un, dans l'ordre d'arrivée : un seul lot s'écrit à la fois. */
  private chain: Promise<void> = Promise.resolve();

  constructor(
    private readonly post: (reply: HelperReply) => void,
    private readonly openDir: (peer: DirPeer) => Promise<Dir>,
  ) {}

  /** Traite un message ; la promesse rendue se tient quand ce message et les précédents sont traités (tests). */
  handle(msg: HelperRequest): Promise<void> {
    if (msg.t === 'cancel') {
      this.cancelling = true; // les lots en attente seront ignorés, le lot en cours supprimera ses fichiers
      return this.enqueue(async () => {
        this.release();
        this.post({ t: 'cancelled' });
      });
    }
    return this.enqueue(() => (msg.t === 'begin' ? this.begin(msg) : this.lot(msg.seq, msg.texts)));
  }

  private enqueue(job: () => Promise<void>): Promise<void> {
    const p = this.chain.then(job);
    this.chain = p.catch(() => {});
    return p;
  }

  private async begin(msg: Extract<HelperRequest, { t: 'begin' }>): Promise<void> {
    try {
      this.ring = msg.key === null ? null : KeyRing.fromHelper(msg.key);
      this.dir = await this.openDir(msg.peer);
      this.blockBytes = msg.blockBytes;
      this.fields = msg.fields;
      this.indexes = msg.indexes;
    } catch (err) {
      this.beginFailure = err;
    }
  }

  private async lot(seq: number, texts: string[]): Promise<void> {
    if (this.cancelling) return;
    const dir = this.dir;
    if (dir === null) {
      this.post({ t: 'err', seq, shape: toShape(this.beginFailure ?? new NeuroneDBError('INTERNAL', 'Auxiliaire sans répertoire')) });
      return;
    }
    const tracking = new TrackingDir(dir);
    try {
      const meta = await writeLot(tracking, this.ring, this.blockBytes, prepareLot(this.fields, this.indexes, texts));
      if (this.cancelling) await tracking.discardAll();
      else this.post({ t: 'done', seq, meta });
    } catch (err) {
      await tracking.discardAll();
      if (!this.cancelling) this.post({ t: 'err', seq, shape: toShape(err) });
    }
  }

  /** Oublie la clé et le répertoire (les handles des lots sont déjà fermés par `writeLot`). */
  private release(): void {
    this.ring?.close();
    this.ring = null;
    this.dir = null;
  }
}
