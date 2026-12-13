// Écriture des lots d'un chargement en masse et fusion de leurs paquets dans des Workers auxiliaires
// (`bulkWorker.ts`), lancés depuis le Worker du moteur. Le moteur garde les textes d'un lot tant que son
// auxiliaire ne l'a pas confirmé : si l'auxiliaire tombe (Worker qui ne démarre pas, panne, lot non
// clonable), le lot est rejoué sur place. Les erreurs déterministes (QUOTA, INVALID, CORRUPT...) remontent
// sans rejeu. Une fusion n'est jamais rejouée : si son auxiliaire tombe et que les lots du paquet sont
// intacts, elle rend null et le chargeur laisse la compaction finale faire le travail. Au plus `maxMerges`
// auxiliaires fusionnent à la fois, et l'un d'eux au moins reste à l'écriture. Mémoire : jusqu'à slots + 2 lots
// de textes retenus côté moteur (slots + 1 en vol, plus le lot détaché qui attend un créneau ; `bulkChunkBytes` au plus chacun), plus la copie reçue par chaque auxiliaire ;
// chaque fusion a son cache de blocs (au plus `MERGE_CACHE_BYTES`). Par défaut deux fusions de front : un
// paquet fermé à la fin de l'écriture ne recouvre rien, et sa fusion ne doit pas attendre la précédente
// (banc Firefox, 2 M de lignes en 2 paquets, P = 4 : 178 s avec une seule, 148 s avec deux).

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
  postMessage(msg: HelperRequest, transfer?: Transferable[]): void;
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
  /** Fusions de front au plus (défaut : 2, 0 avec un seul auxiliaire ; jamais plus de `workers - 1`). */
  maxMerges?: number;
}

const READY_MS = 5000;
const CANCEL_ACK_MS = 8000;
/** Cache de blocs d'une fusion dans un auxiliaire : borné pour que `maxMerges` fusions tiennent en mémoire. */
const MERGE_CACHE_BYTES = 32 << 20;

/** Erreurs qu'un rejeu sur place reproduirait : elles remontent telles quelles. */
export const DETERMINISTIC: ReadonlySet<ErrorCode> = new Set<ErrorCode>(['QUOTA', 'INVALID', 'CORRUPT', 'WRONG_KEY', 'CLOSED']);

const stopped = (): NeuroneDBError => new NeuroneDBError('CLOSED', 'Chargement interrompu');

interface LotJob {
  kind: 'lot';
  seq: number;
  texts: string[];
  resolve: (meta: SegmentMeta) => void;
  reject: (err: unknown) => void;
}

interface MergeJob {
  kind: 'merge';
  seq: number;
  metas: SegmentMeta[];
  /** Segment fusionné complet annoncé par l'auxiliaire avant la suppression des lots. */
  built: SegmentMeta | null;
  resolve: (res: { meta: SegmentMeta; removed: string[] } | null) => void;
  reject: (err: unknown) => void;
}

type Job = LotJob | MergeJob;

interface Helper {
  port: HelperPort;
  ready: boolean;
  dead: boolean;
  job: Job | null;
  /** Un travail est parti et ni sa réponse ni 'cancelled' n'est revenu : l'auxiliaire peut avoir des fichiers partiels. */
  busy: boolean;
  timer: ReturnType<typeof setTimeout> | undefined;
  /** Accusé d'annulation attendu. */
  ack: (() => void) | null;
}

export function spawnBulkWorker(): HelperPort {
  return new Worker(new URL('./bulkWorker.ts', import.meta.url), { type: 'module', name: 'neuronedb:bulk' }) as unknown as HelperPort;
}

export class WorkerExecutor implements BulkExecutor {
  readonly slots: number;
  /** Lots écrits par un auxiliaire / rejoués sur place, fusions faites par un auxiliaire / rendues null (diagnostic). */
  helperLots = 0;
  replayedLots = 0;
  helperMerges = 0;
  nullMerges = 0;
  private readonly limit: number;
  private readonly helpers: Helper[] = [];
  private readonly queue: LotJob[] = [];
  /** Fusions en attente d'un auxiliaire : servies avant les lots. */
  private readonly mergeQueue: MergeJob[] = [];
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
    this.limit = Math.max(0, Math.min(opts.maxMerges ?? (opts.workers <= 1 ? 0 : 2), opts.workers - 1));
    this.readyMs = opts.readyMs ?? READY_MS;
    this.cancelAckMs = opts.cancelAckMs ?? CANCEL_ACK_MS;
    this.spawnOff = opts.spawn === undefined && typeof Worker === 'undefined';
    suspendDeflatePool(); // les auxiliaires compressent sur place : un seul budget de cœurs
    if (this.spawnOff) this.resume();
  }

  write(seq: number, texts: string[]): Promise<SegmentMeta> {
    if (this.stop) return Promise.reject(stopped());
    return new Promise<SegmentMeta>((resolve, reject) => {
      this.queue.push({ kind: 'lot', seq, texts, resolve, reject });
      this.pump();
    });
  }

  /** Fusions de front permises : 0 s'il ne reste pas deux auxiliaires possibles (un fusionne, un écrit) ou après l'arrêt. */
  get maxMerges(): number {
    if (this.stop || (this.spawnOff && this.alive() < 2)) return 0;
    return this.limit;
  }

  merge(seq: number, metas: SegmentMeta[]): Promise<{ meta: SegmentMeta; removed: string[] } | null> {
    if (this.stop) return Promise.reject(stopped());
    return new Promise((resolve, reject) => {
      this.mergeQueue.push({ kind: 'merge', seq, metas, built: null, resolve, reject });
      this.pump();
    });
  }

  async cancel(): Promise<void> {
    this.stop = true;
    for (const job of [...this.queue.splice(0), ...this.mergeQueue.splice(0)]) job.reject(stopped());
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
    for (const job of [...this.queue.splice(0), ...this.mergeQueue.splice(0)]) job.reject(stopped());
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

  /** Auxiliaires vivants qui n'en sont pas à une fusion : ceux qui peuvent écrire. */
  private writers(): number {
    return this.alive() - this.merging();
  }

  /** Sans auxiliaire pour fusionner, les fusions en attente rendent null (lots intacts : la compaction finale s'en charge). */
  private dropMerges(): void {
    if (this.maxMerges > 0) return;
    for (const job of this.mergeQueue.splice(0)) {
      this.nullMerges++;
      job.resolve(null);
    }
  }

  /** Auxiliaires occupés à une fusion. */
  private merging(): number {
    let n = 0;
    for (const h of this.helpers) if (!h.dead && h.job?.kind === 'merge') n++;
    return n;
  }

  /**
   * Affecte les fusions puis les lots en attente aux auxiliaires libres, en lance au besoin ; sans
   * auxiliaire possible, les lots sont rejoués sur place et les fusions rendues null. Une fusion ne
   * prend jamais le dernier auxiliaire qui n'en fait pas.
   */
  private pump(): void {
    if (this.stop) return;
    this.dropMerges();
    while (this.mergeQueue.length > 0 && this.merging() < this.limit) {
      const free = this.helpers.find((h) => !h.dead && h.ready && h.job === null);
      if (free !== undefined && this.alive() - this.merging() >= 2) {
        this.dispatch(free, this.mergeQueue.shift()!);
        continue;
      }
      // Un auxiliaire de plus : pour fusionner sans prendre le dernier qui écrit, ou parce que tous sont pris
      if (!this.spawnOff && this.alive() < this.slots && (free !== undefined || this.idle() === 0)) {
        this.launch();
        continue;
      }
      break;
    }
    this.dropMerges(); // un lancement a pu échouer
    while (this.queue.length > 0) {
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
      if (this.writers() === 0) {
        // Plus aucun auxiliaire pour écrire (tous fusionnent, aucun ne peut démarrer) : sur place, sans attendre la fin des fusions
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
    const h: Helper = { port, ready: false, dead: false, job: null, busy: false, timer: undefined, ack: null };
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
          h.port.postMessage({ t: 'begin', peer: this.opts.peer, key, blockBytes: this.env.blockBytes, cacheBytes: Math.min(this.env.cacheBytes, MERGE_CACHE_BYTES), nameCap: this.env.nameCap, fields: this.env.fields, indexes: this.env.indexes });
        } catch {
          this.fail(h); // clé ou paramètres non clonables
          return;
        }
        h.ready = true;
        this.pump();
        return;
      case 'done': {
        h.busy = false;
        const job = h.job;
        if (job === null || job.kind !== 'lot' || job.seq !== msg.seq) {
          if (this.stop) this.discard(msg.meta); // lot fini pendant l'annulation : personne ne le réclamera
          return;
        }
        h.job = null;
        this.helperLots++;
        job.resolve(msg.meta);
        this.pump();
        return;
      }
      case 'built':
        if (h.job?.kind === 'merge' && h.job.seq === msg.seq) h.job.built = msg.meta;
        return;
      case 'merged': {
        h.busy = false;
        const job = h.job;
        if (job === null || job.kind !== 'merge' || job.seq !== msg.seq) {
          this.discard(msg.meta); // fusion finie pendant l'annulation : ses lots sont déjà supprimés, personne ne la réclamera
          return;
        }
        h.job = null;
        this.helperMerges++;
        job.resolve({ meta: msg.meta, removed: msg.removed });
        this.pump();
        return;
      }
      case 'err': {
        h.busy = false; // l'auxiliaire a supprimé lui-même ses fichiers partiels
        const job = h.job;
        if (job === null || job.kind !== msg.k || job.seq !== msg.seq) return;
        if (DETERMINISTIC.has(msg.shape.code)) {
          h.job = null;
          job.reject(fromShape(msg.shape));
          this.pump();
        } else this.fail(h);
        return;
      }
      case 'cancelled':
        h.busy = false; // il a supprimé ses fichiers avant d'accuser
        h.ack?.();
    }
  }

  private dispatch(h: Helper, job: Job): void {
    h.job = job;
    h.busy = true;
    try {
      h.port.postMessage(job.kind === 'lot' ? { t: 'lot', seq: job.seq, texts: job.texts } : { t: 'merge', seq: job.seq, metas: job.metas });
    } catch {
      this.fail(h); // DataCloneError : le lot est rejoué sur place
    }
  }

  /** Auxiliaire en panne : plus de lancement, son lot en vol est rejoué sur place, sa fusion en vol abandonnée. */
  private fail(h: Helper): void {
    if (h.dead) return;
    const job = h.job;
    h.job = null;
    this.kill(h);
    this.spawnOff = true;
    if (job?.kind === 'merge') {
      if (!this.stop) void this.abandon(job);
    } else if (job !== null && !this.stop) {
      if (this.writers() > 0) this.queue.unshift(job); // un autre auxiliaire le reprendra
      else this.replay(job);
    }
    this.pump();
    if (this.alive() === 0) this.resume();
  }

  private kill(h: Helper): void {
    if (h.dead) return;
    h.dead = true;
    // Terminé en plein lot, il ne supprimera pas ses fichiers partiels : purge à la fin du chargement
    if (h.busy) this.env.wantSweep?.();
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

  /**
   * Fusion perdue avec son auxiliaire. Segment fusionné déjà annoncé : il est complet, on le retient (les
   * lots que la suppression n'a pas retirés partent à la purge de fin de chargement). Sinon les lots n'ont
   * pas été touchés : null si leurs fichiers existent encore (le chargeur les garde et la compaction finale
   * fusionne), sinon le répertoire a été altéré et le chargement est perdu.
   */
  private async abandon(job: MergeJob): Promise<void> {
    if (job.built !== null) {
      this.helperMerges++;
      job.resolve({ meta: job.built, removed: [] });
      return;
    }
    let intact = false;
    try {
      const names = new Set(await this.env.dir.list());
      intact = job.metas.every((m) => segmentFileNames(m).every((f) => names.has(f)));
    } catch {
      // répertoire illisible : on ne peut pas garantir les lots
    }
    if (intact) {
      this.nullMerges++;
      job.resolve(null);
    } else job.reject(new NeuroneDBError('INTERNAL', 'Fusion interrompue : lots perdus'));
  }

  private replay(job: LotJob): void {
    this.inline ??= new InlineExecutor(this.env);
    this.replayedLots++;
    this.inline.write(job.seq, job.texts).then(job.resolve, job.reject);
  }
}
