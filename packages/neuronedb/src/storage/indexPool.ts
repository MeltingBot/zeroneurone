// Construction d'un index déclaré après coup dans des Workers auxiliaires (`bulkWorker.ts`, lancés depuis
// le Worker du moteur). Le moteur lit, segment par segment et par plages de documents, les blocs scellés
// des colonnes d'ids et de corps (`Segment.rawDocs`) et les poste ; l'auxiliaire les déchiffre, construit
// l'index du segment et l'écrit (`indexBuild.ts`). Un auxiliaire construit un segment à la fois ; le moteur,
// seul à lire son cache de blocs, alimente tous les auxiliaires d'une seule boucle, deux plages en vol par
// auxiliaire au plus (mémoire : 2 plages d'au plus `RANGE_BYTES` de clair, scellées, par auxiliaire).
//
// Repli : un segment dont l'auxiliaire tombe (Worker qui ne démarre pas, panne, plage non clonable) est rendu
// à l'appelant, qui le construit sur place ; plus aucun auxiliaire n'est alors lancé. Les erreurs
// déterministes (QUOTA, INVALID, CORRUPT, WRONG_KEY, CLOSED) remontent sans rejeu. Rien n'est publié ici :
// les fichiers d'index écrits sont rendus, l'appelant publie le manifeste.

import { resumeDeflatePool, suspendDeflatePool } from '../crypto/deflatePool';
import type { KeyRing } from '../crypto/keys';
import { fromShape, NeuroneDBError } from '../errors';
import type { IndexSpec } from '../indexes/specs';
import type { HelperReply, HelperRequest } from './bulkHelper';
import { DETERMINISTIC, spawnBulkWorker, type HelperPort } from './bulkPool';
import type { Dir, DirPeer } from './fs';
import type { RawColumn, RawDocs, SegmentIndexFiles } from './segment';

/** Un segment dont l'index se construit dans un auxiliaire. */
export interface IndexSource {
  docs: number;
  /** Colonnes d'ids et de corps sous forme scellée (`Segment.rawColumns`). */
  columns(): { ids: RawColumn; bodies: RawColumn | null };
  /** Les documents à partir de `from`, sous forme scellée (`Segment.rawDocs`). */
  docsFrom(from: number, maxDocs: number, maxBytes: number): Promise<RawDocs>;
}

/** Ce que le moteur donne au pool pour la collection. */
export interface IndexEnv {
  dir: Dir;
  ring: KeyRing | null;
  blockBytes: number;
  /** Budget du cache de blocs d'un auxiliaire. */
  cacheBytes: number;
  /** Demande une purge des fichiers orphelins à la fin (auxiliaire tué en plein écriture). */
  wantSweep?: () => void;
}

export interface IndexHooks {
  /** Documents relus en plus (accusés par les auxiliaires). */
  progress(n: number): void;
  /** Sert les lectures de l'hôte ; appelé entre deux plages et pendant les attentes. */
  pause(): Promise<void>;
}

export interface IndexResult {
  /** Fichiers d'index de chaque source, ou null : à construire sur place. */
  files: (SegmentIndexFiles | null)[];
  /** Documents de la source déjà comptés par `progress` quand elle est rendue (rejeu). */
  credit: number[];
}

export interface IndexExecutor {
  /** Segments construits par un auxiliaire / rendus pour un rejeu sur place (diagnostic). */
  readonly helperSegments: number;
  readonly replayedSegments: number;
  build(spec: IndexSpec, sources: IndexSource[], hooks: IndexHooks): Promise<IndexResult>;
  /** Interrompt les auxiliaires et attend qu'ils aient supprimé leurs fichiers (ou les termine). */
  cancel(): Promise<void>;
  dispose(): void;
}

/** Rend null pour construire sur place (chemin sans auxiliaire). */
export type IndexExecutorFactory = (env: IndexEnv) => IndexExecutor | null;

export interface IndexPoolOptions {
  /** Auxiliaires au plus. */
  workers: number;
  peer: DirPeer;
  spawn?: () => HelperPort;
  readyMs?: number;
  cancelAckMs?: number;
  /** Plage envoyée (documents, octets de clair) : défaut `RANGE_DOCS`, `RANGE_BYTES` ; réglable pour les tests. */
  rangeDocs?: number;
  rangeBytes?: number;
}

const READY_MS = 5000;
const CANCEL_ACK_MS = 8000;
/** Cache de blocs d'un auxiliaire. */
const HELPER_CACHE_BYTES = 32 << 20;
/** Plage envoyée : au plus ce nombre de documents et ce clair (ids et corps), scellés ensuite. */
export const RANGE_DOCS = 16_384;
export const RANGE_BYTES = 8 << 20;
/** Plages en vol par auxiliaire. */
const IN_FLIGHT = 2;
/** Attente au plus entre deux services des lectures de l'hôte. */
const TICK_MS = 50;

interface Helper {
  port: HelperPort;
  ready: boolean;
  dead: boolean;
  /** Source en cours, ou -1. */
  seg: number;
  inflight: number;
  /** `ixe` envoyé pour la source en cours. */
  ended: boolean;
  /** Un segment est parti et ni sa fin ni son erreur ni 'cancelled' n'est revenu : l'auxiliaire peut avoir des fichiers partiels. */
  busy: boolean;
  timer: ReturnType<typeof setTimeout> | undefined;
  ack: (() => void) | null;
}

interface Src {
  src: IndexSource;
  state: 'pending' | 'active' | 'done' | 'replay';
  sent: number;
  acked: number;
  files: SegmentIndexFiles | null;
}

export class IndexWorkerPool implements IndexExecutor {
  helperSegments = 0;
  replayedSegments = 0;
  private readonly helpers: Helper[] = [];
  private spawnOff: boolean;
  private stop = false;
  private disposed = false;
  private resumed = false;
  private failure: unknown = null;
  private wake: (() => void) | null = null;
  private cur: { spec: IndexSpec; st: Src[]; hooks: IndexHooks } | null = null;
  private readonly readyMs: number;
  private readonly cancelAckMs: number;

  constructor(
    private readonly env: IndexEnv,
    private readonly opts: IndexPoolOptions,
  ) {
    this.readyMs = opts.readyMs ?? READY_MS;
    this.cancelAckMs = opts.cancelAckMs ?? CANCEL_ACK_MS;
    this.spawnOff = opts.spawn === undefined && typeof Worker === 'undefined';
    suspendDeflatePool(); // les auxiliaires compressent sur place : un seul budget de cœurs
    if (this.spawnOff) this.resume();
  }

  async build(spec: IndexSpec, sources: IndexSource[], hooks: IndexHooks): Promise<IndexResult> {
    const st: Src[] = sources.map((src) => ({ src, state: 'pending', sent: 0, acked: 0, files: null }));
    this.cur = { spec, st, hooks };
    // Les plus gros d'abord : le dernier segment ne doit pas être le plus long
    const order = st.map((_, i) => i).sort((a, b) => st[b]!.src.docs - st[a]!.src.docs || a - b);
    if (!this.spawnOff) for (let i = 0; i < Math.min(this.opts.workers, st.length); i++) this.launch();
    try {
      for (;;) {
        if (this.failure !== null) throw this.failure;
        if (this.stop) throw new NeuroneDBError('CLOSED', 'Construction interrompue');
        // Plus aucun auxiliaire possible : ce qui reste est rendu pour un rejeu sur place
        if (this.alive() === 0 && this.spawnOff) {
          for (const s of st) {
            if (s.state !== 'pending') continue;
            s.state = 'replay';
            this.replayedSegments++;
          }
        }
        if (st.every((s) => s.state === 'done' || s.state === 'replay')) break;
        let acted = false;
        for (const h of this.helpers) {
          if (h.dead || !h.ready || h.seg >= 0) continue;
          const i = order.find((k) => st[k]!.state === 'pending');
          if (i === undefined) break;
          if (this.begin(h, i)) acted = true;
        }
        for (const h of this.helpers) {
          if (h.dead || h.seg < 0 || h.ended) continue;
          const i = h.seg;
          const s = st[i]!;
          if (s.sent >= s.src.docs) {
            this.send(h, { t: 'ixe', seq: i }, []);
            h.ended = true;
            acted = true;
          } else if (h.inflight < IN_FLIGHT) {
            const raw = await s.src.docsFrom(s.sent, this.opts.rangeDocs ?? RANGE_DOCS, this.opts.rangeBytes ?? RANGE_BYTES);
            if (!h.dead && h.seg === i) {
              const transfer = [raw.ids.bytes.buffer, raw.idOffs.buffer, ...(raw.bodies === null ? [] : [raw.bodies.bytes.buffer]), ...(raw.bodyOffs === null ? [] : [raw.bodyOffs.buffer])] as ArrayBuffer[];
              if (this.send(h, { t: 'ixc', seq: i, raw }, transfer)) {
                s.sent += raw.n;
                h.inflight++;
              }
            }
            acted = true;
            await hooks.pause();
          }
        }
        if (!acted) {
          await this.sleep();
          await hooks.pause();
        }
      }
    } catch (err) {
      await this.cancel();
      throw err;
    } finally {
      this.cur = null;
    }
    return { files: st.map((s) => (s.state === 'done' ? s.files : null)), credit: st.map((s) => (s.state === 'replay' ? s.acked : 0)) };
  }

  async cancel(): Promise<void> {
    this.stop = true;
    const waits: Promise<void>[] = [];
    for (const h of this.helpers) {
      if (h.dead) continue;
      if (!h.ready || !h.busy) {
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
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.stop = true;
    for (const h of this.helpers) this.kill(h);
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

  private sleep(): Promise<void> {
    return new Promise((resolve) => {
      const done = (): void => {
        clearTimeout(t);
        this.wake = null;
        resolve();
      };
      const t = setTimeout(done, TICK_MS);
      this.wake = done;
    });
  }

  private notify(): void {
    this.wake?.();
  }

  private launch(): void {
    let port: HelperPort;
    try {
      port = (this.opts.spawn ?? spawnBulkWorker)();
    } catch {
      this.spawnOff = true;
      return;
    }
    const h: Helper = { port, ready: false, dead: false, seg: -1, inflight: 0, ended: false, busy: false, timer: undefined, ack: null };
    this.helpers.push(h);
    h.timer = setTimeout(() => this.fail(h), this.readyMs);
    port.onerror = (ev) => {
      (ev as { preventDefault?: () => void } | null)?.preventDefault?.();
      this.fail(h);
    };
    port.onmessage = (e) => this.onReply(h, e.data);
  }

  /** Envoie `msg` ; faux (et l'auxiliaire est en panne) si le message n'est pas clonable. */
  private send(h: Helper, msg: HelperRequest, transfer: ArrayBuffer[]): boolean {
    try {
      h.port.postMessage(msg, transfer);
      return true;
    } catch {
      this.fail(h);
      return false;
    }
  }

  /** Confie la source `i` à `h` : vrai si elle est partie. */
  private begin(h: Helper, i: number): boolean {
    const cur = this.cur!;
    const s = cur.st[i]!;
    let cols: ReturnType<IndexSource['columns']>;
    try {
      cols = s.src.columns();
    } catch (err) {
      this.failure = err;
      return false;
    }
    s.state = 'active';
    h.seg = i;
    h.inflight = 0;
    h.ended = false;
    h.busy = true;
    if (!this.send(h, { t: 'ix', seq: i, spec: cur.spec, docs: s.src.docs, ids: cols.ids, bodies: cols.bodies }, [])) return false;
    return true;
  }

  private onReply(h: Helper, msg: HelperReply): void {
    if (h.dead) return;
    const cur = this.cur;
    switch (msg.t) {
      case 'ready':
        clearTimeout(h.timer);
        try {
          const key = this.env.ring === null ? null : this.env.ring.forHelper();
          h.port.postMessage({ t: 'begin', peer: this.opts.peer, key, blockBytes: this.env.blockBytes, cacheBytes: Math.min(this.env.cacheBytes, HELPER_CACHE_BYTES), nameCap: 1, fields: null, indexes: [] });
        } catch {
          this.fail(h); // clé non clonable
          return;
        }
        h.ready = true;
        this.notify();
        return;
      case 'ixack': {
        const s = cur?.st[msg.seq];
        if (s === undefined || h.seg !== msg.seq) return;
        s.acked += msg.n;
        h.inflight--;
        cur!.hooks.progress(msg.n);
        this.notify();
        return;
      }
      case 'ixdone': {
        h.busy = false;
        const s = cur?.st[msg.seq];
        if (s === undefined || h.seg !== msg.seq) return;
        s.state = 'done';
        s.files = msg.files;
        h.seg = -1;
        this.helperSegments++;
        this.notify();
        return;
      }
      case 'err':
        if (msg.k !== 'index') return;
        h.busy = false; // l'auxiliaire a supprimé lui-même ses fichiers partiels
        if (DETERMINISTIC.has(msg.shape.code)) {
          this.failure = fromShape(msg.shape);
          this.notify();
        } else this.fail(h);
        return;
      case 'cancelled':
        h.busy = false;
        h.ack?.();
    }
  }

  /** Auxiliaire en panne : plus de lancement, son segment en cours est rendu pour un rejeu sur place. */
  private fail(h: Helper): void {
    if (h.dead) return;
    const s = h.seg >= 0 ? this.cur?.st[h.seg] : undefined;
    h.seg = -1;
    this.kill(h);
    this.spawnOff = true;
    if (s !== undefined && s.state === 'active' && !this.stop) {
      s.state = 'replay';
      this.replayedSegments++;
    }
    this.notify();
  }

  private kill(h: Helper): void {
    if (h.dead) return;
    h.dead = true;
    // Terminé en plein écriture, il ne supprimera pas ses fichiers partiels : purge à la fin
    if (h.busy) this.env.wantSweep?.();
    clearTimeout(h.timer);
    h.port.onmessage = null;
    h.port.onerror = null;
    h.port.terminate();
    h.ack?.();
  }
}
