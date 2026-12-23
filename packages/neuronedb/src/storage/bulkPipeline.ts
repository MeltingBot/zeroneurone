// Chargement en masse en mode pipeline : les lots (textes JSON) partent à un exécuteur qui les écrit
// pendant que les suivants s'accumulent ; les lots voisins sont réunis en paquets (mêmes paquets que
// `runsOf` sur les segments finaux, quel que soit l'ordre d'arrivée des fins). Rien n'est publié avant
// le commit, qui ouvre les segments finaux, compare leurs ids et publie d'un coup.

import { isQuota, NeuroneDBError, quotaAfterCommit } from '../errors';
import type { Engine, ProgressFn } from '../engine';
import type { BulkExecutor } from './bulkExecutor';
import { BUSY_RETRY_MS, BUSY_TRIES, retryBusy } from './bulkJobs';
import { findDuplicateId } from './compact';
import { segmentFileNames, type Segment, type SegmentMeta } from './segment';

/** Essais d'ouverture d'un segment dont un fichier est encore pris. */
const OPEN_TRIES = 3;
const OPEN_RETRY_MS = 20;

interface Run {
  /** Rangs (seq) des lots du paquet, dans l'ordre de soumission. */
  lots: number[];
  docs: number;
  /** Segment fusionné, quand le paquet l'a été par l'exécuteur. */
  merged: SegmentMeta | null;
}

export class BulkPipeline {
  private current: string[] = [];
  private chars = 0;
  private total = 0;
  /** Description de chaque lot, à son rang de soumission ; null tant qu'il n'est pas écrit. */
  private readonly lots: (SegmentMeta | null)[] = [];
  private readonly runs: Run[] = [];
  /** Premier lot pas encore affecté à un paquet. */
  private next = 0;
  private readonly inFlight = new Set<Promise<void>>();
  private readonly merging = new Set<Promise<void>>();
  private readonly queue: Run[] = [];
  private mergeStopped = false;
  /** Lots d'un paquet dont la fusion a manqué : un auxiliaire terminé peut encore tenir leurs fichiers. */
  private readonly slow = new Set<SegmentMeta>();
  private mergedDocs = 0;
  private queuedDocs = 0;
  private failed = false;
  private failure: unknown = null;
  private stopping = false;
  private done = false;
  private published = false;
  /** Le commit est en cours et rien n'est encore publié : `abort` l'interrompt. */
  private committing = false;
  private progress: ProgressFn | undefined;
  private ended = false;
  /** Résolue quand le commit a fini son nettoyage (publié ou non) : `abort` pendant le commit l'attend. */
  private finished: Promise<void> = Promise.resolve();
  private finish: () => void = () => {};
  /** Résolue par un `abort` pendant le commit : les attentes du commit sur l'hôte cessent. */
  private stoppedSignal: Promise<void> = new Promise<void>(() => {});
  private signalStop: () => void = () => {};
  /** Nettoyage d'un `abort` hors commit, rendu aux appels suivants. */
  private cleanup: Promise<void> = Promise.resolve();
  /** Fichiers inscrits comme non publiés par ce chargement, pour les supprimer s'il échoue. */
  private readonly claimed = new Set<string>();

  constructor(
    private readonly engine: Engine,
    private readonly collection: string,
    private readonly exec: BulkExecutor,
    private readonly chunk: { docs: number; bytes: number },
  ) {
    engine.beginBulk();
  }

  get count(): number {
    return this.total;
  }

  /** Ajoute des documents déjà validés (texte JSON nettoyé) ; une erreur d'un lot précédent sort ici. */
  async add(texts: readonly string[], sizes: readonly number[], onProgress?: ProgressFn): Promise<void> {
    if (this.done) throw new NeuroneDBError('CLOSED', 'Chargement déjà terminé');
    try {
      this.engine.ensureOpen();
      if (this.failed) throw this.failure;
      for (const [i, t] of texts.entries()) {
        this.current.push(t);
        this.chars += sizes[i]!; // mesure de `LotBuilder.chars`, pas la longueur du texte
        this.total++;
        // Coupé au milieu d'un lot d'ajout, comme le chemin sur place
        if (this.current.length >= this.chunk.docs || this.chars >= this.chunk.bytes) await this.submit(onProgress);
      }
    } catch (err) {
      // Échec collant d'un lot : le chargement est perdu, il ne doit pas retenir les purges de la base
      if (this.failed && !this.done) await this.abort().catch(() => {});
      throw err;
    }
  }

  async commit(onProgress?: ProgressFn): Promise<{ nodes: number; docs: number; segments: number }> {
    if (this.done) throw new NeuroneDBError('CLOSED', 'Chargement déjà terminé');
    this.done = true;
    this.committing = true;
    this.finished = new Promise<void>((r) => (this.finish = r));
    this.stoppedSignal = new Promise<void>((r) => (this.signalStop = r));
    this.progress = onProgress;
    const opened: Segment[] = [];
    try {
      try {
        if (this.current.length > 0 || this.lots.length === 0) await this.submit(onProgress);
        await this.settle();
        this.raise();
        const last = this.runs.at(-1);
        if (last !== undefined) this.closeRun(last); // le dernier paquet reste ouvert jusqu'ici
        await this.settle();
        this.raise();
        onProgress?.({ step: 'write', done: this.lots.length, total: this.lots.length });
        this.checkStopped();
        for (const meta of this.finalMetas()) opened.push(await this.open(meta));
        if (opened.length > 1) {
          const dup = await findDuplicateId(opened, {
            onProgress: onProgress ? (done, total) => onProgress({ step: 'check', done, total }) : undefined,
            pause: () => this.pause(),
          });
          if (dup !== null) throw new NeuroneDBError('INVALID', `Id en double dans le chargement : ${dup}`);
        }
        this.checkStopped();
        this.committing = false;
        await this.engine.publishBulk(this.collection, opened);
        this.published = true;
      } catch (err) {
        if (!this.published) {
          this.stopping = true;
          // La collection est libérée même si le nettoyage échoue
          try {
            await this.exec.cancel().catch(() => {});
            await this.settle(true);
            for (const seg of opened) await this.engine.discardSegment(seg);
            await this.engine.dropFiles(this.claimed);
          } finally {
            this.engine.abandon(this.collection);
          }
        }
        throw err;
      }
    } finally {
      this.committing = false;
      this.current = [];
      try {
        await this.end();
      } finally {
        this.finish();
      }
    }
    // Les paquets sont ceux de `runsOf` : cette compaction ne réécrit rien, sauf ce que l'exécuteur n'a pas fusionné
    if (this.lots.length > 1) {
      try {
        // La compaction finale continue l'échelle des fusions en fond : `merge` ne revient jamais en arrière
        const base = this.mergedDocs;
        const shifted = onProgress && base > 0 ? (p: Parameters<ProgressFn>[0]) => onProgress(p.step === 'merge' ? { ...p, done: base + p.done, total: base + p.total } : p) : onProgress;
        await this.engine.compact(this.collection, { onProgress: shifted, maxDocs: this.engine.mergeMax });
      } catch (err) {
        throw isQuota(err) ? quotaAfterCommit(err) : err;
      }
    }
    return { nodes: this.engine.nodeCount(this.collection), docs: this.total, segments: this.engine.stats().collections[this.collection]!.segments };
  }

  async abort(): Promise<void> {
    if (this.done) {
      // Pendant le commit, avant la publication : les travaux sont interrompus et le commit échoue (CLOSED)
      if (this.committing) {
        if (!this.stopping) {
          this.stopping = true;
          this.signalStop();
          await this.exec.cancel().catch(() => {});
        }
        await this.finished; // rend la main une fois le nettoyage du commit fait
      } else await this.cleanup; // un second abort attend le nettoyage du premier
      return;
    }
    this.done = true;
    this.stopping = true;
    this.cleanup = (async () => {
      try {
        await this.exec.cancel().catch(() => {});
        await this.settle(true);
        await this.engine.dropFiles(this.claimed);
      } finally {
        this.engine.abandon(this.collection);
        this.current = [];
        await this.end();
      }
    })();
    await this.cleanup;
  }

  /**
   * Point de pause de l'hôte. Un `abort` lancé pendant que l'hôte est en pause (et qu'il attend) ne doit pas
   * attendre le commit qui attend ce crochet : l'attente cède, le commit échoue en CLOSED et nettoie.
   */
  private async pause(): Promise<void> {
    const hook = this.engine.pauseAt();
    hook.catch(() => {}); // si l'attente cède, une panne tardive du crochet n'est plus à signaler
    await Promise.race([hook, this.stoppedSignal]);
    if (this.committing) this.checkStopped();
  }

  private checkStopped(): void {
    if (this.stopping) throw new NeuroneDBError('CLOSED', 'Chargement interrompu');
  }

  private raise(): void {
    if (this.failed) throw this.failure;
  }

  private fail(err: unknown): void {
    if (!this.failed) {
      this.failed = true;
      this.failure = err;
    }
  }

  private async end(): Promise<void> {
    if (this.ended) return;
    this.ended = true;
    this.exec.dispose();
    await this.engine.endBulk();
  }

  /** Envoie le lot en cours à l'exécuteur, après avoir attendu un créneau (contre-pression). */
  private async submit(onProgress?: ProgressFn): Promise<void> {
    const texts = this.current;
    this.current = [];
    this.chars = 0;
    while (this.inFlight.size >= this.exec.slots + 1 && !this.stopping) {
      try {
        await this.pause(); // l'hôte sert ses lectures pendant l'attente
      } catch (err) {
        this.fail(err); // le lot détaché n'ira nulle part : le chargement est perdu, sans trou silencieux
        throw err;
      }
      if (this.inFlight.size >= this.exec.slots + 1) await Promise.race(this.inFlight);
    }
    this.engine.ensureOpen();
    if (this.stopping) throw new NeuroneDBError('CLOSED', 'Chargement interrompu');
    this.raise();
    const seq = this.lots.length;
    try {
      onProgress?.({ step: 'write', done: this.lots.filter((m) => m !== null).length, total: seq + 1 });
    } catch (err) {
      this.fail(err); // le lot n'ira nulle part : le chargement est perdu, sans trou silencieux
      throw err;
    }
    this.lots.push(null);
    const p: Promise<void> = (async () => this.exec.write(seq, texts))().then(
      (meta) => {
        this.lots[seq] = meta;
        this.claim(meta);
        this.closeRuns();
      },
      (err) => {
        if (!this.stopping) this.fail(err); // une annulation n'est pas une panne
      },
    ).then(
      () => {},
      (e) => this.fail(e),
    ).then(() => void this.inFlight.delete(p));
    this.inFlight.add(p);
  }

  private claim(meta: SegmentMeta): void {
    const names = segmentFileNames(meta);
    this.engine.claimFiles(names);
    for (const n of names) this.claimed.add(n);
  }

  private release(meta: SegmentMeta): void {
    const names = segmentFileNames(meta);
    this.engine.releaseFiles(names);
    for (const n of names) this.claimed.delete(n);
  }

  /** Affecte aux paquets les lots écrits, dans l'ordre de soumission et avec la règle de `runsOf`. */
  private closeRuns(): void {
    if (this.stopping) return;
    const cap = this.engine.mergeMax;
    for (let meta = this.lots[this.next]; meta !== null && meta !== undefined; meta = this.lots[this.next]) {
      let run = this.runs.at(-1);
      if (run !== undefined && run.docs + meta.docs > cap) {
        this.closeRun(run);
        run = undefined;
      }
      if (run === undefined) {
        run = { lots: [], docs: 0, merged: null };
        this.runs.push(run);
      }
      run.lots.push(this.next++);
      run.docs += meta.docs;
    }
  }

  /** Un paquet fermé de plusieurs lots est fusionné, si l'exécuteur le permet. */
  private closeRun(run: Run): void {
    if (run.lots.length < 2 || this.mergeStopped || this.exec.maxMerges <= 0 || this.queue.includes(run) || run.merged !== null) return;
    this.queue.push(run);
    this.queuedDocs += run.docs;
    this.tryMerge();
  }

  /** Plus de fusion en fond : les paquets non fusionnés (dont `failed`) sortent du total de la progression. */
  private stopMerges(failed: Run): void {
    this.mergeStopped = true;
    this.queuedDocs -= failed.docs + this.queue.reduce((n, r) => n + r.docs, 0);
    this.queue.length = 0;
    if (this.mergedDocs > 0) this.reportMerge(); // le dernier événement atteint son total
  }

  private reportMerge(): void {
    try {
      this.progress?.({ step: 'merge', done: this.mergedDocs, total: this.queuedDocs });
    } catch (e) {
      this.fail(e); // comme sur place : l'erreur de l'hôte fait échouer le chargement
    }
  }

  private tryMerge(): void {
    while (this.queue.length > 0 && this.merging.size < this.exec.maxMerges && !this.mergeStopped && !this.failed && !this.stopping) {
      const run = this.queue.shift()!;
      const metas = run.lots.map((s) => this.lots[s]!);
      const p: Promise<void> = (async () => this.exec.merge(run.lots[0]!, metas))().then(
        (res) => {
          if (res === null) {
            // Fusion indisponible, lots intacts : ils deviennent des segments finaux, la compaction finale fusionne
            for (const m of metas) this.slow.add(m);
            this.stopMerges(run);
            return;
          }
          for (const m of metas) this.release(m);
          // Un lot que la suppression n'a pas pu retirer n'est plus suivi : la purge de fin de chargement le reprend
          if (res.removed.length < metas.reduce((n, m) => n + segmentFileNames(m).length, 0)) this.engine.wantSweep();
          this.claim(res.meta);
          run.merged = res.meta;
          this.mergedDocs += run.docs;
          this.reportMerge();
        },
        (err) => {
          if (this.stopping) return; // annulation : le commit échoue en CLOSED (checkStopped)
          if (isQuota(err) || (err as { code?: unknown } | null)?.code === 'INVALID') {
            // QUOTA : les lots du paquet, intacts, deviennent des segments finaux. INVALID (doublon dans le
            // paquet) : la comparaison finale de tous les lots nomme le plus petit doublon, comme sur place
            this.stopMerges(run);
          } else this.fail(err);
        },
      ).then(
        () => {},
        (e) => this.fail(e),
      ).then(() => {
        this.merging.delete(p);
        this.tryMerge();
      });
      this.merging.add(p);
    }
  }

  /** Attend les travaux en cours, en laissant l'hôte servir ses lectures entre deux messages. */
  private async settle(quiet = false): Promise<void> {
    while (this.inFlight.size + this.merging.size > 0) {
      // Nettoyage : une panne du crochet de l'hôte ne doit pas le sauter
      if (quiet) await this.engine.pauseAt().catch(() => {});
      else await this.pause();
      await Promise.allSettled([...this.inFlight, ...this.merging]);
    }
  }

  private finalMetas(): SegmentMeta[] {
    return this.runs.flatMap((r) => (r.merged !== null ? [r.merged] : r.lots.map((s) => this.lots[s]!)));
  }

  private open(meta: SegmentMeta): Promise<Segment> {
    const slow = this.slow.has(meta);
    return retryBusy(() => this.engine.openBulkSegment(meta), slow ? BUSY_TRIES : OPEN_TRIES, slow ? BUSY_RETRY_MS : OPEN_RETRY_MS);
  }
}
