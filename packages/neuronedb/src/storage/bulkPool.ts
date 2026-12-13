// Écriture des lots d'un chargement en masse dans des Workers auxiliaires (`bulkWorker.ts`), lancés depuis
// le Worker du moteur. Le moteur garde les textes d'un lot tant que son auxiliaire ne l'a pas confirmé :
// si l'auxiliaire tombe (Worker qui ne démarre pas, panne, lot non clonable), le lot est rejoué sur place.
// Les erreurs déterministes (QUOTA, INVALID, CORRUPT...) remontent sans rejeu. Pas de fusion ici : le
// chargeur fait la compaction finale. Mémoire : slots + 1 lots de textes retenus côté moteur (jusqu'à
// `bulkChunkBytes` chacun), plus la copie reçue par chaque auxiliaire.

import { resumeDeflatePool, suspendDeflatePool } from '../crypto/deflatePool';
import { fromShape, NeuroneDBError, type ErrorCode } from '../errors';
import { InlineExecutor, type BulkEnv, type BulkExecutor } from './bulkExecutor';
import type { HelperReply, HelperRequest } from './bulkHelper';
import type { DirPeer } from './fs';
import { segmentFileNames, type SegmentMeta } from './segment';

/** Ce que `WorkerExecutor` utilise d'un Worker (injectable en test). */
export interface HelperPort {
  onmessage: ((e: { data: HelperReply }) => void) | null;
  onerror: ((e: unknown) => void) | null;
  postMessage(msg: HelperRequest): void;
  terminate(): void;
}

export interface WorkerExecutorOptions {
  /** Auxiliaires au plus. */
  workers: number;
  peer: DirPeer;
  /** Crée un auxiliaire (par défaut : `bulkWorker.ts`). */
  spawn?: () => HelperPort;
  /** Délai du `ready` d'un auxiliaire avant repli sur place. */
  readyMs?: number;
  /** Délai de l'accusé d'annulation avant `terminate`. */
  cancelAckMs?: number;
}

const READY_MS = 5000;
const CANCEL_ACK_MS = 8000;

/** Erreurs qu'un rejeu sur place reproduirait : elles remontent telles quelles. */
const DETERMINISTIC: ReadonlySet<ErrorCode> = new Set<ErrorCode>(['QUOTA', 'INVALID', 'CORRUPT', 'WRONG_KEY', 'CLOSED']);

const stopped = (): NeuroneDBError => new NeuroneDBError('CLOSED', 'Chargement interrompu');

interface Job {
  seq: number;
  texts: string[];
  resolve: (meta: SegmentMeta) => void;
  reject: (err: unknown) => void;
}

interface Helper {
  port: HelperPort;
  ready: boolean;
  dead: boolean;
  job: Job | null;
  /** Un lot est parti et ni 'done' ni 'err' n'est revenu : l'auxiliaire peut avoir des fichiers partiels. */
  writing: boolean;
  timer: ReturnType<typeof setTimeout> | undefined;
  /** Accusé d'annulation attendu. */
  ack: (() => void) | null;
}

function spawnBulkWorker(): HelperPort {
  return new Worker(new URL('./bulkWorker.ts', import.meta.url), { type: 'module', name: 'neuronedb:bulk' }) as unknown as HelperPort;
}

export class WorkerExecutor implements BulkExecutor {
  readonly slots: number;
  readonly maxMerges = 0;
  /** Lots écrits par un auxiliaire / rejoués sur place (diagnostic). */
  helperLots = 0;
  replayedLots = 0;
  private readonly helpers: Helper[] = [];
  private readonly queue: Job[] = [];
  private inline: InlineExecutor | null = null;
  /** Suppressions de fichiers de lots terminés après l'annulation de leur travail. */
  private readonly discards = new Set<Promise<void>>();
  /** Plus de lancement d'auxiliaire : une panne a eu lieu. */
  private spawnOff = false;
  private stop = false;
  private disposed = false;
  private resumed = false;
  private readonly readyMs: number;
  private readonly cancelAckMs: number;

  constructor(
    private readonly env: BulkEnv,
    private readonly opts: WorkerExecutorOptions,
  ) {
    this.slots = Math.max(1, opts.workers);
    this.readyMs = opts.readyMs ?? READY_MS;
    this.cancelAckMs = opts.cancelAckMs ?? CANCEL_ACK_MS;
    this.spawnOff = opts.spawn === undefined && typeof Worker === 'undefined';
    suspendDeflatePool(); // les auxiliaires compressent sur place : un seul budget de cœurs
    if (this.spawnOff) this.resume();
  }

  write(seq: number, texts: string[]): Promise<SegmentMeta> {
    if (this.stop) return Promise.reject(stopped());
    return new Promise<SegmentMeta>((resolve, reject) => {
      this.queue.push({ seq, texts, resolve, reject });
      this.pump();
    });
  }

  merge(): Promise<{ meta: SegmentMeta; removed: string[] }> {
    return Promise.reject(new NeuroneDBError('INTERNAL', 'Fusion non prise en charge par les auxiliaires'));
  }

  async cancel(): Promise<void> {
    this.stop = true;
    for (const job of this.queue.splice(0)) job.reject(stopped());
    const waits: Promise<void>[] = [];
    for (const h of this.helpers) {
      if (h.dead) continue;
      const job = h.job;
      h.job = null;
      job?.reject(stopped());
      if (!h.ready) {
        this.kill(h);
        continue;
      }
      waits.push(
        new Promise<void>((resolve) => {
          const done = (): void => {
            clearTimeout(timer);
            h.ack = null;
            resolve();
          };
          const timer = setTimeout(() => {
            this.kill(h); // dernier recours : pas d'accusé
            done();
          }, this.cancelAckMs);
          h.ack = done;
          try {
            h.port.postMessage({ t: 'cancel' });
          } catch {
            this.kill(h);
            done();
          }
        }),
      );
    }
    await Promise.all(waits);
    await Promise.all([...this.discards]);
    await this.inline?.cancel();
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.stop = true;
    for (const job of this.queue.splice(0)) job.reject(stopped());
    for (const h of this.helpers) {
      h.job?.reject(stopped());
      h.job = null;
      this.kill(h);
    }
    this.inline?.dispose();
    this.resume();
  }

  private resume(): void {
    if (this.resumed) return;
    this.resumed = true;
    resumeDeflatePool();
  }

  private alive(): number {
    let n = 0;
    for (const h of this.helpers) if (!h.dead) n++;
    return n;
  }

  /** Auxiliaires vivants sans lot (prêts ou en démarrage). */
  private idle(): number {
    let n = 0;
    for (const h of this.helpers) if (!h.dead && h.job === null) n++;
    return n;
  }

  /** Affecte les lots en attente aux auxiliaires libres, en lance au besoin ; sans auxiliaire possible, rejoue sur place. */
  private pump(): void {
    while (this.queue.length > 0 && !this.stop) {
      const free = this.helpers.find((h) => !h.dead && h.ready && h.job === null);
      if (free !== undefined) {
        this.dispatch(free, this.queue.shift()!);
        continue;
      }
      // Pas plus d'auxiliaires libres (ou en démarrage) que de lots en attente
      if (!this.spawnOff && this.alive() < this.slots && this.idle() < this.queue.length) {
        this.launch();
        continue;
      }
      if (this.alive() === 0) {
        this.replay(this.queue.shift()!);
        continue;
      }
      return; // tous les auxiliaires sont pris ou démarrent : le lot attend
    }
  }

  private launch(): void {
    let port: HelperPort;
    try {
      port = (this.opts.spawn ?? spawnBulkWorker)();
    } catch {
      this.spawnOff = true;
      this.resume();
      return;
    }
    const h: Helper = { port, ready: false, dead: false, job: null, writing: false, timer: undefined, ack: null };
    this.helpers.push(h);
    h.timer = setTimeout(() => this.fail(h), this.readyMs);
    port.onerror = (ev) => {
      (ev as { preventDefault?: () => void } | null)?.preventDefault?.();
      this.fail(h);
    };
    port.onmessage = (e) => this.onReply(h, e.data);
  }

  private onReply(h: Helper, msg: HelperReply): void {
    if (h.dead) return;
    switch (msg.t) {
      case 'ready':
        clearTimeout(h.timer);
        try {
          const key = this.env.ring === null ? null : this.env.ring.forHelper();
          h.port.postMessage({ t: 'begin', peer: this.opts.peer, key, blockBytes: this.env.blockBytes, fields: this.env.fields, indexes: this.env.indexes });
        } catch {
          this.fail(h); // clé ou paramètres non clonables
          return;
        }
        h.ready = true;
        this.pump();
        return;
      case 'done': {
        h.writing = false;
        const job = h.job;
        if (job === null || job.seq !== msg.seq) {
          if (this.stop) this.discard(msg.meta); // lot fini pendant l'annulation : personne ne le réclamera
          return;
        }
        h.job = null;
        this.helperLots++;
        job.resolve(msg.meta);
        this.pump();
        return;
      }
      case 'err': {
        h.writing = false; // l'auxiliaire a supprimé lui-même ses fichiers partiels
        const job = h.job;
        if (job === null || job.seq !== msg.seq) return;
        if (DETERMINISTIC.has(msg.shape.code)) {
          h.job = null;
          job.reject(fromShape(msg.shape));
          this.pump();
        } else this.fail(h);
        return;
      }
      case 'cancelled':
        h.writing = false; // il a supprimé ses fichiers avant d'accuser
        h.ack?.();
    }
  }

  private dispatch(h: Helper, job: Job): void {
    h.job = job;
    h.writing = true;
    try {
      h.port.postMessage({ t: 'lot', seq: job.seq, texts: job.texts });
    } catch {
      this.fail(h); // DataCloneError : le lot est rejoué sur place
    }
  }

  /** Auxiliaire en panne : plus de lancement, son lot en vol est rejoué sur place. */
  private fail(h: Helper): void {
    if (h.dead) return;
    const job = h.job;
    h.job = null;
    this.kill(h);
    this.spawnOff = true;
    if (job !== null && !this.stop) {
      if (this.alive() > 0) this.queue.unshift(job); // un autre auxiliaire le reprendra
      else this.replay(job);
    }
    this.pump();
    if (this.alive() === 0) this.resume();
  }

  private kill(h: Helper): void {
    if (h.dead) return;
    h.dead = true;
    // Terminé en plein lot, il ne supprimera pas ses fichiers partiels : purge à la fin du chargement
    if (h.writing) this.env.wantSweep?.();
    clearTimeout(h.timer);
    h.port.onmessage = null;
    h.port.onerror = null;
    h.port.terminate();
    h.ack?.();
  }

  private discard(meta: SegmentMeta): void {
    const p = (async () => {
      for (const f of segmentFileNames(meta)) await this.env.dir.remove(f).catch(() => {});
    })();
    this.discards.add(p);
    void p.then(() => this.discards.delete(p));
  }

  private replay(job: Job): void {
    this.inline ??= new InlineExecutor(this.env);
    this.replayedLots++;
    this.inline.write(job.seq, job.texts).then(job.resolve, job.reject);
  }
}
