// Cœur d'un auxiliaire de chargement (`bulkWorker.ts`) : reçoit un répertoire et la clé, écrit des lots ou
// fusionne des paquets de lots, un travail à la fois, comme segments non publiés (mêmes travaux que
// `InlineExecutor`) ; sur annulation supprime ce qu'il a écrit et abat la fusion en cours. Sans accès à Worker : testable sous Node avec un répertoire en mémoire.

import { KeyRing } from '../crypto/keys';
import { NeuroneDBError, toShape, type ErrorShape } from '../errors';
import type { EdgeFields } from '../engine';
import type { IndexSpec } from '../indexes/specs';
import { mergePacket, prepareLot, writeLot } from './bulkJobs';
import { TrackingDir, type Dir, type DirPeer } from './fs';
import { IndexJob, type IndexStart } from './indexBuild';
import { segmentFileNames, type RawDocs, type SegmentIndexFiles, type SegmentMeta } from './segment';

/** Moteur vers auxiliaire. */
export type HelperRequest =
  | { t: 'begin'; peer: DirPeer; key: CryptoKey | null; blockBytes: number; cacheBytes: number; nameCap: number; fields: EdgeFields | null; indexes: readonly IndexSpec[] }
  | { t: 'lot'; seq: number; texts: string[] }
  | { t: 'merge'; seq: number; metas: SegmentMeta[] }
  /** Index déclaré après coup (`indexBuild.ts`) : un segment à la fois, ses documents en plages (`ixc`), puis `ixe` écrit l'index. */
  | ({ t: 'ix'; seq: number; spec: IndexSpec } & IndexStart)
  | { t: 'ixc'; seq: number; raw: RawDocs }
  | { t: 'ixe'; seq: number }
  | { t: 'cancel' };

/** Auxiliaire vers moteur (`ready` est posté par `bulkWorker.ts` au démarrage). */
export type HelperReply =
  | { t: 'ready' }
  | { t: 'done'; seq: number; meta: SegmentMeta }
  | { t: 'built'; seq: number; meta: SegmentMeta }
  | { t: 'merged'; seq: number; meta: SegmentMeta; removed: string[] }
  | { t: 'ixack'; seq: number; n: number }
  | { t: 'ixdone'; seq: number; files: SegmentIndexFiles }
  | { t: 'err'; seq: number; k: 'lot' | 'merge' | 'index'; shape: ErrorShape }
  | { t: 'cancelled' };

export class BulkHelper {
  private dir: Dir | null = null;
  private ring: KeyRing | null = null;
  private blockBytes = 0;
  private cacheBytes = 0;
  private nameCap = 0;
  private fields: EdgeFields | null = null;
  private indexes: readonly IndexSpec[] = [];
  private beginFailure: unknown = null;
  /** Index d'un segment en cours (`ix` à `ixe`) . */
  private ix: { seq: number; job: IndexJob } | null = null;
  private cancelling = false;
  /** Fusion en cours : `cancel` l'abat tout de suite, sans attendre la chaîne. */
  private abort: AbortController | null = null;
  /** Messages traités un à un, dans l'ordre d'arrivée : un seul lot s'écrit à la fois. */
  private chain: Promise<void> = Promise.resolve();

  constructor(
    private readonly post: (reply: HelperReply) => void,
    private readonly openDir: (peer: DirPeer) => Promise<Dir>,
    /** Encadre chaque fusion (le Worker y rouvre la compression hors de son thread) ; appariés, même en cas d'échec. */
    private readonly around: { start(): void; end(): void } | null = null,
  ) {}

  /** Traite un message ; la promesse rendue se tient quand ce message et les précédents sont traités (tests). */
  handle(msg: HelperRequest): Promise<void> {
    if (msg.t === 'cancel') {
      this.cancelling = true; // les travaux en attente seront ignorés, le lot en cours supprimera ses fichiers
      this.abort?.abort(); // la fusion en cours s'arrête à son prochain point de pause et supprime ses fichiers
      return this.enqueue(async () => {
        this.release();
        this.post({ t: 'cancelled' });
      });
    }
    if (msg.t === 'begin') return this.enqueue(() => this.begin(msg));
    if (msg.t === 'merge') return this.enqueue(() => this.merge(msg.seq, msg.metas));
    if (msg.t === 'ix') return this.enqueue(() => this.indexStart(msg));
    if (msg.t === 'ixc') return this.enqueue(() => this.indexChunk(msg.seq, msg.raw));
    if (msg.t === 'ixe') return this.enqueue(() => this.indexEnd(msg.seq));
    return this.enqueue(() => this.lot(msg.seq, msg.texts));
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
      this.cacheBytes = msg.cacheBytes;
      this.nameCap = msg.nameCap;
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
      this.post({ t: 'err', seq, k: 'lot', shape: toShape(this.beginFailure ?? new NeuroneDBError('INTERNAL', 'Auxiliaire sans répertoire')) });
      return;
    }
    const tracking = new TrackingDir(dir);
    try {
      const meta = await writeLot(tracking, this.ring, this.blockBytes, prepareLot(this.fields, this.indexes, texts));
      if (this.cancelling) await tracking.discardAll();
      else this.post({ t: 'done', seq, meta });
    } catch (err) {
      await tracking.discardAll();
      if (!this.cancelling) this.post({ t: 'err', seq, k: 'lot', shape: toShape(err) });
    }
  }

  /** Fusionne un paquet de lots (`mergePacket`) : les lots ne sont supprimés qu'en cas de succès. */
  private async merge(seq: number, metas: SegmentMeta[]): Promise<void> {
    if (this.cancelling) return;
    const dir = this.dir;
    if (dir === null) {
      this.post({ t: 'err', seq, k: 'merge', shape: toShape(this.beginFailure ?? new NeuroneDBError('INTERNAL', 'Auxiliaire sans répertoire')) });
      return;
    }
    const abort = new AbortController();
    this.abort = abort;
    this.around?.start();
    try {
      const res = await mergePacket(dir, this.ring, this.blockBytes, metas, { edges: this.fields !== null, indexes: this.indexes, cacheBytes: this.cacheBytes, nameCap: this.nameCap, signal: abort.signal, onBuilt: (meta) => (this.cancelling ? undefined : this.post({ t: 'built', seq, meta })) });
      if (this.cancelling) {
        // Succès tardif : le moteur ne connaît pas ce segment, personne d'autre ne le supprimera (les lots sont déjà partis)
        for (const f of segmentFileNames(res.meta)) await dir.remove(f).catch(() => {});
      } else this.post({ t: 'merged', seq, meta: res.meta, removed: res.removed });
    } catch (err) {
      if (!this.cancelling) this.post({ t: 'err', seq, k: 'merge', shape: toShape(err) });
    } finally {
      this.around?.end();
      this.abort = null;
    }
  }

  private indexFail(seq: number, err: unknown): void {
    this.ix?.job.close();
    this.ix = null;
    if (!this.cancelling) this.post({ t: 'err', seq, k: 'index', shape: toShape(err) });
  }

  private async indexStart(msg: Extract<HelperRequest, { t: 'ix' }>): Promise<void> {
    if (this.cancelling) return;
    try {
      if (this.dir === null) throw this.beginFailure ?? new NeuroneDBError('INTERNAL', 'Auxiliaire sans répertoire');
      this.ix?.job.close();
      this.ix = { seq: msg.seq, job: await IndexJob.open(this.dir, this.ring, this.blockBytes, this.cacheBytes, msg.spec, msg) };
    } catch (err) {
      this.indexFail(msg.seq, err);
    }
  }

  private async indexChunk(seq: number, raw: RawDocs): Promise<void> {
    if (this.cancelling || this.ix?.seq !== seq) return;
    try {
      const n = await this.ix.job.add(raw);
      if (!this.cancelling) this.post({ t: 'ixack', seq, n });
    } catch (err) {
      this.indexFail(seq, err);
    }
  }

  /** Écrit l'index du segment ; les fichiers partiels sont supprimés en cas d'échec ou d'annulation. */
  private async indexEnd(seq: number): Promise<void> {
    if (this.cancelling || this.ix?.seq !== seq || this.dir === null) return;
    const job = this.ix.job;
    this.ix = null;
    const tracking = new TrackingDir(this.dir);
    try {
      const files = await job.finish(tracking);
      if (this.cancelling) await tracking.discardAll();
      else this.post({ t: 'ixdone', seq, files });
    } catch (err) {
      await tracking.discardAll();
        if (!this.cancelling) this.post({ t: 'err', seq, k: 'index', shape: toShape(err) });
    }
  }

  /** Oublie la clé et le répertoire (les handles des lots sont déjà fermés par `writeLot`). */
  private release(): void {
    this.ix?.job.close();
    this.ix = null;
    this.ring?.close();
    this.ring = null;
    this.dir = null;
  }
}
