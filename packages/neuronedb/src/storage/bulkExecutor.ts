// Exécuteurs des travaux d'un chargement en masse : écrire un lot (depuis des textes JSON), fusionner un
// paquet de lots. `InlineExecutor` les fait sur place, un à la fois ; `LoopbackExecutor` (tests) y ajoute
// ce qu'un autre contexte imposerait : messages copiés, latences, fins dans le désordre, pannes.

import type { KeyRing } from '../crypto/keys';
import { fromShape, NeuroneDBError, toShape } from '../errors';
import type { EdgeFields } from '../engine';
import type { IndexSpec } from '../indexes/specs';
import { mergePacket, prepareLot, writeLot } from './bulkJobs';
import { TrackingDir, type Dir } from './fs';
import type { SegmentMeta } from './segment';

/** Ce que le moteur donne à un exécuteur pour la collection chargée. */
export interface BulkEnv {
  dir: Dir;
  ring: KeyRing | null;
  blockBytes: number;
  /** Budget du cache de blocs d'une fusion. */
  cacheBytes: number;
  nameCap: number;
  fields: EdgeFields | null;
  indexes: readonly IndexSpec[];
  /** Demande une purge des fichiers orphelins à la fin du chargement (fichiers d'un auxiliaire tué en cours de lot). */
  wantSweep?: () => void;
}

/** Rend null pour écrire sur place (chemin sans exécuteur). */
export type BulkExecutorFactory = (env: BulkEnv) => BulkExecutor | null;

export interface BulkExecutor {
  /** Écritures de lots menées de front (le chargeur en garde `slots + 1` en vol). */
  readonly slots: number;
  /** Fusions de paquets menées de front (0 : le chargeur ne fusionne pas, la compaction finale s'en charge). */
  readonly maxMerges: number;
  /** Écrit un lot (un texte JSON par document) comme segment non publié. */
  write(seq: number, texts: string[]): Promise<SegmentMeta>;
  /**
   * Fusionne des lots écrits (du plus ancien au plus récent) en un segment non publié ; les lots ne sont
   * supprimés qu'en cas de succès. Rend null quand la fusion est indisponible (panne d'infrastructure,
   * lots intacts) : le chargeur n'en demande plus et laisse la compaction finale faire le travail.
   */
  merge(seq: number, metas: SegmentMeta[]): Promise<{ meta: SegmentMeta; removed: string[] } | null>;
  /** Interrompt les travaux et attend leur fin ; ceux qui échouent ou sont interrompus ne laissent aucun fichier. */
  cancel(): Promise<void>;
  dispose(): void;
}

const stopped = (): NeuroneDBError => new NeuroneDBError('CLOSED', 'Chargement interrompu');

export class InlineExecutor implements BulkExecutor {
  readonly slots = 1;
  private readonly abort = new AbortController();
  private readonly running = new Set<Promise<unknown>>();
  private stop = false;

  constructor(
    private readonly env: BulkEnv,
    readonly maxMerges = 0,
  ) {}

  write(_seq: number, texts: string[]): Promise<SegmentMeta> {
    return this.track(this.runWrite(texts));
  }

  merge(_seq: number, metas: SegmentMeta[]): Promise<{ meta: SegmentMeta; removed: string[] }> {
    return this.track(this.runMerge(metas));
  }

  async cancel(): Promise<void> {
    this.stop = true;
    this.abort.abort();
    await Promise.allSettled([...this.running]);
  }

  dispose(): void {
    this.stop = true;
  }

  private track<T>(p: Promise<T>): Promise<T> {
    this.running.add(p);
    const done = (): void => void this.running.delete(p);
    p.then(done, done);
    return p;
  }

  private async runWrite(texts: string[]): Promise<SegmentMeta> {
    if (this.stop) throw stopped();
    const { dir, ring, blockBytes, fields, indexes } = this.env;
    const tracking = new TrackingDir(dir);
    try {
      return await writeLot(tracking, ring, blockBytes, prepareLot(fields, indexes, texts));
    } catch (err) {
      await tracking.discardAll();
      throw err;
    }
  }

  private async runMerge(metas: SegmentMeta[]): Promise<{ meta: SegmentMeta; removed: string[] }> {
    if (this.stop) throw stopped();
    const { dir, ring, blockBytes, cacheBytes, nameCap, fields, indexes } = this.env;
    return mergePacket(dir, ring, blockBytes, metas, { edges: fields !== null, indexes, cacheBytes, nameCap, signal: this.abort.signal });
  }
}

export interface LoopbackOptions {
  slots?: number;
  maxMerges?: number;
  /** Latence (ms) d'un travail ; des valeurs inégales font finir les lots dans le désordre. */
  latency?: (kind: 'write' | 'merge', seq: number) => number;
  /** Panne injectée avant le travail : l'erreur à lever, ou undefined. */
  fail?: (kind: 'write' | 'merge', seq: number) => unknown;
  /** Fusion indisponible : rend null au lieu de fusionner (lots intacts). */
  unavailable?: (seq: number) => boolean;
  /** Retient un travail (après sa latence) tant que la promesse rendue n'est pas tenue : fins scriptées. */
  gate?: (kind: 'write' | 'merge', seq: number) => Promise<void> | undefined;
  /** Appelé à la fin de chaque travail, réussi ou non, juste après la mise à jour des compteurs. */
  after?: (kind: 'write' | 'merge', seq: number) => void;
}

/** @internal Exécuteur de test : mêmes travaux que `InlineExecutor`, mais comme à travers un Worker. */
export class LoopbackExecutor implements BulkExecutor {
  readonly slots: number;
  readonly maxMerges: number;
  /** Travaux en cours, et le plus grand nombre vu en même temps. */
  running = 0;
  maxConcurrency = 0;
  /** Même mesure par sorte de travail. */
  readonly runningBy = { write: 0, merge: 0 };
  readonly maxBy = { write: 0, merge: 0 };
  /** Travaux terminés, dans l'ordre de leur fin. */
  readonly completions: { kind: 'write' | 'merge'; seq: number }[] = [];
  readonly calls = { write: 0, merge: 0 };
  cancels = 0;
  disposes = 0;
  private readonly inner: InlineExecutor;
  private readonly pending = new Set<Promise<unknown>>();
  private stop = false;

  constructor(
    env: BulkEnv,
    private readonly opts: LoopbackOptions = {},
  ) {
    this.slots = opts.slots ?? 2;
    this.maxMerges = opts.maxMerges ?? 0;
    this.inner = new InlineExecutor(env, 0);
  }

  write(seq: number, texts: string[]): Promise<SegmentMeta> {
    const sent = structuredClone(texts);
    return this.run('write', seq, () => this.inner.write(seq, sent));
  }

  merge(seq: number, metas: SegmentMeta[]): Promise<{ meta: SegmentMeta; removed: string[] } | null> {
    const sent = structuredClone(metas);
    return this.run('merge', seq, () => (this.opts.unavailable?.(seq) ? Promise.resolve(null) : this.inner.merge(seq, sent)));
  }

  async cancel(): Promise<void> {
    this.cancels++;
    this.stop = true;
    await this.inner.cancel();
    await Promise.allSettled([...this.pending]);
  }

  dispose(): void {
    this.disposes++;
    this.stop = true;
    this.inner.dispose();
  }

  private run<T>(kind: 'write' | 'merge', seq: number, job: () => Promise<T>): Promise<T> {
    this.calls[kind]++;
    const p = this.exec(kind, seq, job);
    this.pending.add(p);
    const done = (): void => void this.pending.delete(p);
    p.then(done, done);
    return p;
  }

  private async exec<T>(kind: 'write' | 'merge', seq: number, job: () => Promise<T>): Promise<T> {
    this.running++;
    this.maxConcurrency = Math.max(this.maxConcurrency, this.running);
    this.maxBy[kind] = Math.max(this.maxBy[kind], ++this.runningBy[kind]);
    try {
      await new Promise((r) => setTimeout(r, this.opts.latency?.(kind, seq) ?? 0));
      await this.opts.gate?.(kind, seq);
      if (this.stop) throw stopped();
      const injected = this.opts.fail?.(kind, seq);
      if (injected !== undefined) throw injected;
      return structuredClone(await job());
    } catch (err) {
      throw fromShape(structuredClone(toShape(err))); // code et info survivent, comme à travers un Worker
    } finally {
      this.running--;
      this.runningBy[kind]--;
      this.completions.push({ kind, seq });
      this.opts.after?.(kind, seq);
    }
  }
}
