// Client du thread principal : proxy RPC vers le Worker de la base. Rien n'est chargé à l'import ;
// le Worker est créé à `open()` et terminé à `close()`.

import type { CollectionInfo, CommitProgress, RecoveryReport, Contact, Direction, Doc, EdgeCursor, Entries, EntriesRequest, EdgeFields, EngineStats, LiveQuery, TimeWindow, WriteOp } from '../engine';
import type { Condition, Scalar } from '../indexes/fields';
import type { QueryExpr } from '../planner/query';
import type { IndexExpr, IntervalExpr } from '../indexes/specs';
import type { Rect } from '../storage/points';
import { DEFAULT_SHARED_TIMEOUT_MS, isBaseName, READ_OPS, unpackAdjacent, WRITE_OPS, type PackedAdjacent } from '../shared';
import { lockNames } from '../sharedWire';
import { FollowerLink } from './follower';
import { checkDocs, checkWriteOps } from './validate';
import { fromShape, NeuroneDBError } from '../errors';
import type { LiveEvent, OpenArgs, ProgressEvent, Reply, Request } from '../protocol';

/**
 * Fournisseur de plongements de l'hôte (un modèle dans la page, par exemple un plugin) : NeuroneDB n'en
 * embarque aucun. Il ne traverse pas le Worker : l'hôte calcule les vecteurs, les range dans ses
 * documents (`ensureVectorIndex`), et `similarText` l'appelle pour la requête.
 */
export interface EmbeddingProvider {
  readonly dims: number;
  embed(texts: string[]): Promise<ArrayLike<number>[]>;
}

export interface OpenOptions {
  /** Nom de la base (lettres, chiffres, « . », « _ », « - ») : un répertoire OPFS par base. */
  name: string;
  /** Clé brute de 32 octets fournie par l'hôte ; absente : base en clair. NeuroneDB n'en dérive aucune. */
  key?: Uint8Array;
  /** Budget du cache de blocs en clair, en octets (64 Mio par défaut). */
  cacheBytes?: number;
  /** Taille des blocs à la création (64 Kio par défaut). */
  blockBytes?: number;
  /** Attente maximale de fichiers encore pris, en ms (5 000 par défaut). */
  busyTimeoutMs?: number;
  /** Lignes du delta au-delà desquelles il est vidé en segment (50 000 par défaut). */
  deltaMaxRows?: number;
  /** Texte JSON des documents écrits depuis le dernier vidage (caractères) au-delà duquel le delta est vidé (16 Mio par défaut) : borne sa mémoire quand les documents sont gros. */
  deltaMaxBytes?: number;
  /** Documents au plus par segment d'un chargement en masse (500 000 par défaut) : borne la mémoire du chargement. */
  bulkChunkDocs?: number;
  /** Workers auxiliaires qui écrivent les lots d'un chargement en masse (0 : désactivés ; défaut : min(4, max(1, cœurs - 3))). */
  bulkWorkers?: number;
  /** Documents au plus d'une fusion automatique ou d'un paquet fusionné à la fin d'un chargement en masse (1 000 000 par défaut). */
  mergeMaxDocs?: number;
  /** Compaction par niveaux après un vidage : fusion dès que `maxSegments` segments ont le même niveau de taille (8 par défaut). */
  maxSegments?: number;
  /** Blocs compressés à l'écriture (vrai par défaut) ; faux : gardés bruts (bancs de comparaison). */
  compress?: boolean;
  /**
   * Accord pour migrer une base d'un format plus ancien. Irréversible : une version plus ancienne de
   * NeuroneDB ne l'ouvrira plus ; `NeuroneDB.copy` d'abord pour en garder une copie. Sans cet accord,
   * une telle base est refusée (FORMAT, avec `info: { found, current, upgradable }`).
   */
  upgrade?: boolean;
  /**
   * Mode partagé entre onglets : le premier onglet tient la base (meneur), les autres passent par lui
   * (suiveurs) au lieu de recevoir BUSY ; si le meneur part, un suiveur prend la relève. Une base n'est
   * partagée qu'avec des onglets qui l'ouvrent aussi en mode partagé, et avec la même clé.
   */
  shared?: boolean;
  /** Mode partagé : silence du meneur au-delà duquel un suiveur le tient pour injoignable, en ms (30 000 par défaut). */
  sharedTimeoutMs?: number;
}

type Message = Reply | LiveEvent | ProgressEvent;

/**
 * Appels vers le Worker de la base, par un transport : `postMessage` du Worker pour l'onglet meneur (ou
 * sans mode partagé), le lien BroadcastChannel pour un suiveur. Le transport change à une relève.
 */
/** La vérification levée en promesse rejetée (null si elle passe) : une méthode du client ne lève jamais. */
function rejected(check: () => void): Promise<never> | null {
  try {
    check();
    return null;
  } catch (err) {
    return Promise.reject(err);
  }
}

class Rpc {
  private next = 1;
  private pending = new Map<number, { req: Request; resolve: (v: unknown) => void; reject: (e: Error) => void; onProgress?: (p: CommitProgress) => void }>();
  /** Abonnements ouverts : rappels de l'hôte, par id d'abonnement. */
  readonly live = new Map<number, { onResult: (r: unknown) => void; onError?: (e: NeuroneDBError) => void }>();
  /** Worker tombé (événement `error`) : un appel posté ne recevrait jamais de réponse, il est rejeté tout de suite. */
  private deadWith: Error | null = null;

  constructor(private post: (id: number, req: Request, transfer: Transferable[]) => void) {}

  /** Transport du Worker de cet onglet. */
  static ofWorker(worker: Worker): Rpc {
    const rpc = new Rpc((id, req, transfer) => worker.postMessage({ id, req }, transfer));
    rpc.attach(worker);
    return rpc;
  }

  attach(worker: Worker): void {
    this.deadWith = null;
    this.post = (id, req, transfer) => worker.postMessage({ id, req }, transfer);
    worker.onmessage = (ev: MessageEvent<Message>) => this.receive(ev.data);
    worker.onerror = (ev) => {
      ev.preventDefault();
      this.deadWith = new NeuroneDBError('CLOSED', `Worker arrêté : ${ev.message}`);
      this.failAll(this.deadWith);
    };
  }

  /** Le Worker est-il tombé ? */
  get dead(): boolean {
    return this.deadWith !== null;
  }

  setPost(post: (id: number, req: Request, transfer: Transferable[]) => void): void {
    this.post = post;
  }

  receive(data: Message): void {
    if ('progress' in data) {
      const { progress, step, done, total } = data;
      const p = this.pending.get(progress);
      // Une exception du rappel de l'hôte ne casse pas le canal : elle est relancée hors du traitement.
      try {
        p?.onProgress?.({ step: step as CommitProgress['step'], done, total });
      } catch (err) {
        queueMicrotask(() => {
          throw err;
        });
      }
      return;
    }
    if ('live' in data) {
      const s = this.live.get(data.live);
      if (s === undefined) return; // désabonné entre-temps
      // Une exception du rappel de l'hôte ne casse pas le canal : elle est relancée hors du traitement.
      try {
        if ('result' in data) s.onResult(data.result);
        else s.onError?.(fromShape(data.error));
      } catch (err) {
        queueMicrotask(() => {
          throw err;
        });
      }
      return;
    }
    const p = this.pending.get(data.id);
    if (p === undefined) return;
    this.pending.delete(data.id);
    if (data.ok) p.resolve(data.result);
    else p.reject(fromShape(data.error));
  }

  call<T>(req: Request, transfer: Transferable[] = [], onProgress?: (p: CommitProgress) => void): Promise<T> {
    if (this.deadWith !== null) return Promise.reject(this.deadWith);
    const id = this.next++;
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { req, resolve: resolve as (v: unknown) => void, reject, ...(onProgress ? { onProgress } : {}) });
      this.post(id, req, transfer);
    });
  }

  get waiting(): number {
    return this.pending.size;
  }

  /** Rejette les requêtes en attente (les abonnements restent). */
  failPending(err: Error): void {
    for (const p of this.pending.values()) p.reject(err);
    this.pending.clear();
  }

  failAll(err: Error): void {
    this.failPending(err);
    this.live.clear();
  }

  /**
   * Relève : le meneur a changé, et l'état de ce client chez l'ancien est perdu. Parmi les requêtes
   * envoyées à l'ancien (`sent`), une lecture est renvoyée au nouveau, une écriture échoue en
   * UNKNOWN_OUTCOME (atomique : à relire ou à rejouer), le reste (chargement, abonnement, image
   * figée) en CLOSED. Une requête jamais envoyée part au nouveau meneur telle quelle. Les abonnements
   * sont perdus.
   */
  rehome(sent: Set<number>): void {
    this.live.clear();
    for (const [id, p] of [...this.pending]) {
      if (!sent.has(id) || READ_OPS.has(p.req.op)) {
        this.post(id, p.req, []);
        continue;
      }
      this.pending.delete(id);
      p.reject(
        WRITE_OPS.has(p.req.op)
          ? new NeuroneDBError('UNKNOWN_OUTCOME', `${p.req.op} : l'onglet meneur a changé pendant l'écriture, son sort est inconnu (à relire ou à rejouer)`)
          : new NeuroneDBError('CLOSED', `${p.req.op} : l'onglet meneur a changé, état perdu (à recommencer)`),
      );
    }
  }
}

/** Chargement en masse d'une collection d'arêtes, par lots. */
export class BulkLoad {
  constructor(
    private readonly rpc: Rpc,
    private readonly id: number,
  ) {}

  /** Ajoute un lot ; quand il complète un segment, `onProgress` donne l'avancement de son écriture (`write`, `index`). */
  add(batch: Doc[], opts: { onProgress?: (p: CommitProgress) => void } = {}): Promise<void> {
    const { onProgress } = opts;
    const bad = rejected(() => checkDocs(batch));
    if (bad) return bad;
    return this.rpc.call({ op: 'bulkLoad.add', loader: this.id, batch, ...(onProgress ? { progress: true as const } : {}) }, [], onProgress);
  }

  /**
   * Écrit le dernier lot et publie le chargement ; plusieurs lots sont ensuite fusionnés en un seul
   * segment. `onProgress` : avancement de ces étapes (CommitProgress), au plus tous les 100 ms.
   */
  commit(opts: { onProgress?: (p: CommitProgress) => void } = {}): Promise<{ nodes: number; docs: number; segments: number }> {
    const { onProgress } = opts;
    return this.rpc.call({ op: 'bulkLoad.commit', loader: this.id, ...(onProgress ? { progress: true as const } : {}) }, [], onProgress);
  }

  abort(): Promise<void> {
    return this.rpc.call({ op: 'bulkLoad.abort', loader: this.id });
  }
}

/** Libérations en cours des verrous de ce contexte, par nom de verrou. */
const RELEASING = new Map<string, Promise<unknown>>();

/**
 * Prend un verrou Web Locks et le garde jusqu'à l'appel de la fonction rendue ; le navigateur le libère
 * aussi si l'onglet se ferme ou plante. `ifAvailable` : null tout de suite s'il est pris. Sinon,
 * attend son tour (`signal` pour y renoncer : AbortError).
 */
async function acquire(locks: LockManager, name: string, opts: { ifAvailable?: boolean; signal?: AbortSignal } = {}): Promise<(() => void) | null> {
  // Le même onglet vient de rendre ce verrou : la libération est asynchrone (Firefox ne l'a pas toujours
  // traitée quand la reprise arrive) ; on l'attend, sans attendre un autre onglet.
  await RELEASING.get(name);
  let release!: () => void;
  const held = new Promise<void>((r) => (release = r));
  let done!: Promise<unknown>;
  const granted = await new Promise<boolean>((resolve, reject) => {
    done = locks.request(name, { ...(opts.ifAvailable ? { ifAvailable: true } : {}), ...(opts.signal ? { signal: opts.signal } : {}) }, (lock) => {
      resolve(lock !== null);
      return lock === null ? undefined : held;
    });
    done.catch(reject);
  });
  if (!granted) return null;
  return () => {
    const settled = done.then(
      () => undefined,
      () => undefined,
    );
    RELEASING.set(name, settled);
    void settled.then(() => {
      if (RELEASING.get(name) === settled) RELEASING.delete(name);
    });
    release();
  };
}

const webLocks = (): LockManager | undefined => (globalThis.navigator as Navigator | undefined)?.locks;

/**
 * Workers du moteur en vie, retenus ici jusqu'à leur arrêt (`stopWorker`). Sans cela, pendant un appel
 * (`open`, `copy`, `recover`), seul un cycle Worker ↔ Rpc le désigne : Firefox peut le collecter et
 * l'arrêter sans événement `error`, et l'appel attend alors sans fin (vu à la création d'un DataLake
 * juste après l'ouverture d'un CSV de 3,7 Go : 6 blocages sur 13 essais, aucun sur 8 avec ce registre).
 */
const LIVE_WORKERS = new Set<Worker>();

function engineWorker(name: string): Worker {
  const worker = new Worker(new URL('../worker/index.ts', import.meta.url), { type: 'module', name });
  LIVE_WORKERS.add(worker);
  return worker;
}

function stopWorker(worker: Worker | null | undefined): void {
  if (worker === null || worker === undefined) return;
  LIVE_WORKERS.delete(worker);
  worker.terminate();
}

/** @internal Workers du moteur retenus (tests). */
export function liveEngineWorkers(): number {
  return LIVE_WORKERS.size;
}

const newWorker = (name: string): Worker => engineWorker(`neuronedb:${name}`);

type Role = 'leader' | 'follower';

export class NeuroneDB {
  private nextLive = 1;
  private closed = false;
  private roleNow: Role;
  private readonly leaderListeners = new Set<() => void>();
  /** Suiveur : lien avec le meneur ; null pour le meneur ou sans mode partagé. */
  private link: FollowerLink | null = null;
  /** Suiveur : renonce à l'attente du verrou de la base. */
  private readonly abortWait = new AbortController();
  /** Suiveur : clé brute (copie) et options, gardées pour une relève ; effacées à la relève ou à la fermeture. */
  private key: Uint8Array | null = null;
  private openArgs: OpenArgs | null = null;
  /** Suiveur devenu meneur : la relève a échoué (base non rouverte) ; tout appel échoue avec elle. */
  private broken: Error | null = null;

  private constructor(
    private readonly rpc: Rpc,
    /** Worker de la base dans cet onglet (meneur, ou sans mode partagé) ; null pour un suiveur. */
    private worker: Worker | null,
    /** Verrous de cet onglet (Web Locks), rendus à la fermeture. */
    private readonly unlocks: (() => void)[],
    role: Role,
    /** Mode partagé : id de ce client. */
    private readonly clientId: string | null,
  ) {
    this.roleNow = role;
  }

  /**
   * Rôle de cet onglet : `leader` tient la base (son Worker), `follower` passe par lui (mode partagé).
   * Sans mode partagé : toujours `leader`. Change à la relève.
   */
  get role(): Role {
    return this.roleNow;
  }

  /**
   * Mode partagé : appelé quand l'onglet meneur change (y compris quand cet onglet le devient). L'état
   * propre à ce client est alors perdu : ensembles d'ids, abonnements, chargements en cours, images
   * figées ; l'hôte les recrée. Rend la fonction de désabonnement.
   */
  onLeaderChange(cb: () => void): () => void {
    this.leaderListeners.add(cb);
    return () => this.leaderListeners.delete(cb);
  }

  private leaderChanged(): void {
    for (const cb of [...this.leaderListeners]) {
      try {
        cb();
      } catch (err) {
        queueMicrotask(() => {
          throw err;
        });
      }
    }
  }

  /**
   * Verrou de la base entre onglets (Web Locks) : pris sans attendre, gardé jusqu'à `close()` ;
   * le navigateur le libère aussi si l'onglet se ferme ou plante. Pris par un autre onglet : BUSY tout
   * de suite (l'hôte bascule alors sur son propre mode de partage, par exemple la collaboration de ZN).
   * Sans Web Locks : pas de verrou (l'exclusivité des fichiers OPFS reste la garde).
   */
  private static async lockTab(name: string): Promise<() => void> {
    const locks = webLocks();
    if (locks === undefined) return () => {};
    const unlock = await acquire(locks, lockNames(name).base, { ifAvailable: true });
    if (unlock === null) throw new NeuroneDBError('BUSY', `Base ${name} déjà ouverte dans un autre onglet`);
    return unlock;
  }

  /**
   * Copie brute d'une base fermée sous un autre nom, quel que soit son format (pour la garder avant
   * une migration, par exemple) : la copie s'ouvre avec la même clé, et prend autant de place que la
   * base. La base source doit être fermée partout (sinon BUSY), la cible ne pas être une base (sinon
   * INVALID), et l'espace libre suffire (vérifié avant de commencer, sinon QUOTA). Une copie qui
   * échoue n'en laisse rien. Rend le nombre de fichiers et d'octets copiés.
   */
  static async copy(name: string, to: string): Promise<{ files: number; bytes: number }> {
    const unlockFrom = await NeuroneDB.lockTab(name);
    let unlockTo: (() => void) | null = null;
    let worker: Worker | null = null;
    try {
      unlockTo = await NeuroneDB.lockTab(to);
      worker = engineWorker(`neuronedb:copie:${name}`);
      return await Rpc.ofWorker(worker).call<{ files: number; bytes: number }>({ op: 'copy', from: name, to });
    } finally {
      stopWorker(worker);
      unlockTo?.();
      unlockFrom();
    }
  }

  /**
   * Récupération (recovery) : recopie ce qui reste lisible d'une base cassée (CORRUPT) `name` dans une
   * base neuve `to`, sous la même clé, sans jamais écrire dans `name`. Les deux bases doivent être
   * fermées partout (sinon BUSY), `to` ne pas être une base (sinon INVALID). Manifeste illisible :
   * CORRUPT, rien d'écrit. Rend, par collection, les documents recopiés et perdus, les segments sautés,
   * et l'état du journal (`RecoveryReport`). Un échec autre qu'une donnée illisible n'en laisse rien.
   * `renameLostIds` : un document dont l'id ne se lit plus, mais le reste oui, est gardé sous un id neuf
   * (`RecoveryCollection.renamed`) au lieu d'être perdu. `onProgress` : documents traités sur ceux à lire
   * (étape `recover`), au plus tous les 100 ms.
   */
  static async recover(name: string, to: string, opts: { key?: Uint8Array; renameLostIds?: boolean; onProgress?: (p: CommitProgress) => void } = {}): Promise<RecoveryReport> {
    if (!isBaseName(name) || !isBaseName(to)) throw new NeuroneDBError('INVALID', `Nom de base invalide : ${!isBaseName(name) ? name : to}`);
    const unlockFrom = await NeuroneDB.lockTab(name);
    let unlockTo: (() => void) | null = null;
    let worker: Worker | null = null;
    try {
      unlockTo = await NeuroneDB.lockTab(to);
      worker = engineWorker(`neuronedb:recuperation:${name}`);
      const key = opts.key === undefined ? null : new Uint8Array(opts.key);
      return await Rpc.ofWorker(worker).call<RecoveryReport>({ op: 'recover', from: name, to, key, renameLostIds: opts.renameLostIds === true, ...(opts.onProgress ? { progress: true as const } : {}) }, key === null ? [] : [key.buffer], opts.onProgress);
    } finally {
      stopWorker(worker);
      unlockTo?.();
      unlockFrom();
    }
  }

  /**
   * Bases présentes dans le stockage de l'origine (répertoires qui ont un manifeste), avec leur taille
   * en octets (null si elle n'est pas lisible, par exemple pendant qu'un autre onglet écrit).
   */
  static async list(): Promise<{ name: string; bytes: number | null }[]> {
    const root = await NeuroneDB.root(false);
    if (root === null) return [];
    const out: { name: string; bytes: number | null }[] = [];
    for await (const [name, h] of root as unknown as AsyncIterable<[string, FileSystemHandle]>) {
      if (h.kind !== 'directory' || !isBaseName(name)) continue;
      let manifest = false;
      let bytes: number | null = 0;
      for await (const [fname, fh] of h as unknown as AsyncIterable<[string, FileSystemHandle]>) {
        if (fh.kind !== 'file') continue;
        if (fname === 'manifest-0' || fname === 'manifest-1') manifest = true;
        try {
          if (bytes !== null) bytes += (await (fh as FileSystemFileHandle).getFile()).size;
        } catch {
          bytes = null;
        }
      }
      if (manifest) out.push({ name, bytes });
    }
    return out.sort((a, b) => (a.name < b.name ? -1 : 1));
  }

  /**
   * Supprime une base et tous ses fichiers (irréversible). La base doit être fermée partout (sinon
   * BUSY). Le manifeste part en premier : une suppression interrompue ne laisse jamais une base qui
   * semblerait valide (les restes sont repris par la tentative suivante). Rend false si la base
   * n'existait pas. Les octets ne sont pas effacés physiquement du disque : seule une base chiffrée
   * (`key`) les rend illisibles.
   */
  static async delete(name: string): Promise<boolean> {
    if (!isBaseName(name)) throw new NeuroneDBError('INVALID', `Nom de base invalide : ${String(name)}`);
    const unlock = await NeuroneDB.lockTab(name);
    try {
      const root = await NeuroneDB.root(false);
      if (root === null) return false;
      let dir: FileSystemDirectoryHandle;
      try {
        dir = await root.getDirectoryHandle(name);
      } catch {
        return false;
      }
      const names: string[] = [];
      for await (const [fname] of dir as unknown as AsyncIterable<[string, FileSystemHandle]>) names.push(fname);
      const busy = (err: unknown) =>
        (err as Error | null)?.name === 'NoModificationAllowedError' || (err as Error | null)?.name === 'InvalidModificationError'
          ? new NeuroneDBError('BUSY', `Base ${name} encore ouverte (fichiers pris)`)
          : err;
      // Manifeste d'abord, puis le reste, puis le répertoire.
      for (const f of [...names.filter((n) => n.startsWith('manifest-')), ...names.filter((n) => !n.startsWith('manifest-'))]) {
        await dir.removeEntry(f, { recursive: true }).catch((err: unknown) => {
          if ((err as Error | null)?.name !== 'NotFoundError') throw busy(err);
        });
      }
      await root.removeEntry(name, { recursive: true }).catch((err: unknown) => {
        if ((err as Error | null)?.name !== 'NotFoundError') throw busy(err);
      });
      return true;
    } finally {
      unlock();
    }
  }

  /** Répertoire OPFS des bases (`neuronedb/`), ou null s'il n'existe pas et `create` est faux. */
  private static async root(create: boolean): Promise<FileSystemDirectoryHandle | null> {
    const top = await navigator.storage.getDirectory();
    try {
      return await top.getDirectoryHandle('neuronedb', { create });
    } catch {
      return null;
    }
  }

  /**
   * Ouvre (ou crée) une base. Lève une NeuroneDBError typée (WRONG_KEY, BUSY, CORRUPT, FORMAT, INVALID ;
   * en mode partagé, CLOSED si l'onglet meneur ne répond pas).
   */
  static async open(opts: OpenOptions): Promise<NeuroneDB> {
    if (!isBaseName(opts.name)) throw new NeuroneDBError('INVALID', `Nom de base invalide : ${String(opts.name)}`);
    if (opts.shared === true) return NeuroneDB.openShared(opts);
    const unlock = await NeuroneDB.lockTab(opts.name);
    try {
      const { worker, rpc } = await NeuroneDB.start(NeuroneDB.argsOf(opts), opts.key);
      return new NeuroneDB(rpc, worker, [unlock], 'leader', null);
    } catch (err) {
      unlock();
      throw err;
    }
  }

  private static argsOf(opts: OpenOptions): OpenArgs {
    return { name: opts.name, key: null, cacheBytes: opts.cacheBytes, blockBytes: opts.blockBytes, busyTimeoutMs: opts.busyTimeoutMs, deltaMaxRows: opts.deltaMaxRows, deltaMaxBytes: opts.deltaMaxBytes, bulkChunkDocs: opts.bulkChunkDocs, bulkWorkers: opts.bulkWorkers, mergeMaxDocs: opts.mergeMaxDocs, maxSegments: opts.maxSegments, compress: opts.compress, upgrade: opts.upgrade };
  }

  /** Lance le Worker de la base et l'ouvre. */
  private static async start(args: OpenArgs, rawKey: Uint8Array | null | undefined): Promise<{ worker: Worker; rpc: Rpc }> {
    const worker = newWorker(args.name);
    const rpc = Rpc.ofWorker(worker);
    // Copie de la clé, transférée au Worker : celle de l'hôte reste à l'hôte.
    const key = rawKey === undefined || rawKey === null ? null : new Uint8Array(rawKey);
    try {
      await rpc.call({ op: 'open', args: { ...args, key } }, key === null ? [] : [key.buffer]);
    } catch (err) {
      stopWorker(worker);
      throw err;
    }
    return { worker, rpc };
  }

  /**
   * Mode partagé : le premier onglet tient la base (meneur), les suivants passent par lui (suiveurs) et
   * attendent son verrou ; le premier qui l'obtient prend la relève.
   */
  private static async openShared(opts: OpenOptions): Promise<NeuroneDB> {
    const locks = webLocks();
    if (locks === undefined || typeof BroadcastChannel === 'undefined') throw new NeuroneDBError('INVALID', 'Mode partagé : Web Locks et BroadcastChannel requis');
    const timeoutMs = opts.sharedTimeoutMs ?? DEFAULT_SHARED_TIMEOUT_MS;
    if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) throw new NeuroneDBError('INVALID', "Délai d'attente du mode partagé invalide");
    if (opts.key !== undefined && (!(opts.key instanceof Uint8Array) || opts.key.length !== 32)) throw new NeuroneDBError('INVALID', 'Clé de 32 octets attendue');
    const names = lockNames(opts.name);
    const clientId = crypto.randomUUID();
    const args = NeuroneDB.argsOf(opts);
    // Meneur : le verrou de la base est libre.
    const base = await acquire(locks, names.base, { ifAvailable: true });
    if (base !== null) {
      const marker = (await acquire(locks, names.shared, { ifAvailable: true })) ?? (() => {});
      const unlocks = [marker, base];
      try {
        const { worker, rpc } = await NeuroneDB.start({ ...args, shared: { clientId } }, opts.key);
        return new NeuroneDB(rpc, worker, unlocks, 'leader', clientId);
      } catch (err) {
        for (const u of unlocks) u();
        throw err;
      }
    }
    // Base tenue par un autre onglet : en mode partagé (il tient aussi la marque), on le suit ; sinon BUSY.
    if (!(await NeuroneDB.sharedLeaderPresent(locks, names.shared))) throw new NeuroneDBError('BUSY', `Base ${opts.name} déjà ouverte dans un autre onglet`);
    // Verrou de ce client, pris avant `hello` : le meneur l'obtient quand cet onglet part.
    const mine = await acquire(locks, names.client(clientId), { ifAvailable: true });
    if (mine === null) throw new NeuroneDBError('INTERNAL', 'Verrou de client déjà pris');
    const rpc = new Rpc(() => {});
    const db = new NeuroneDB(rpc, null, [mine], 'follower', clientId);
    db.key = opts.key === undefined ? null : new Uint8Array(opts.key);
    db.openArgs = args;
    const link = new FollowerLink(opts.name, clientId, opts.key !== undefined, timeoutMs, {
      receive: (m) => {
        if (m.k === 'reply') rpc.receive(m.reply as Reply);
        else if (m.k === 'progress') rpc.receive(m.ev as ProgressEvent);
        else if (m.k === 'live') rpc.receive(m.ev as LiveEvent);
      },
      leaderChanged: (sent) => {
        rpc.rehome(sent);
        db.leaderChanged();
      },
      unreachable: () => rpc.failPending(new NeuroneDBError('CLOSED', `Base ${opts.name} : onglet meneur injoignable`)),
      pendingCount: () => rpc.waiting,
    });
    db.link = link;
    rpc.setPost((id, req) => link.send(id, req));
    const tookOver = db.waitForLeadership(locks);
    tookOver.catch(() => {}); // après l'ouverture, un échec de la relève passe par `broken`
    try {
      await Promise.race([link.connect(db.key), tookOver]);
    } catch (err) {
      await db.close().catch(() => {});
      throw err;
    }
    return db;
  }

  /** La marque du mode partagé est-elle tenue ? (Un meneur la prend juste après le verrou de la base.) */
  private static async sharedLeaderPresent(locks: LockManager, marker: string): Promise<boolean> {
    for (let i = 0; i < 10; i++) {
      const q = await locks.query();
      if ((q.held ?? []).some((l) => l.name === marker)) return true;
      await new Promise((r) => setTimeout(r, 50));
    }
    return false;
  }

  /**
   * Suiveur : attend le verrou de la base. Obtenu (le meneur a fermé, ou son onglet est parti), cet
   * onglet ouvre la base et devient meneur. Résolue à la relève ; rejetée si elle échoue.
   */
  private waitForLeadership(locks: LockManager): Promise<void> {
    const names = lockNames(this.openArgs!.name);
    return new Promise<void>((resolve, reject) => {
      let releaseBase!: () => void;
      const held = new Promise<void>((r) => (releaseBase = r));
      locks
        .request(names.base, { signal: this.abortWait.signal }, async () => {
          if (this.closed) return;
          try {
            await this.takeOver(locks, releaseBase);
            resolve();
          } catch (err) {
            reject(err);
            return; // verrou rendu : un autre suiveur peut essayer
          }
          return held;
        })
        .catch(() => {}); // AbortError : fermé avant d'être meneur
    });
  }

  private async takeOver(locks: LockManager, releaseBase: () => void): Promise<void> {
    const names = lockNames(this.openArgs!.name);
    // La marque n'est tenue que par un meneur, qui la rend juste avant le verrou de la base : on l'attend.
    const marker = (await acquire(locks, names.shared)) ?? (() => {});
    let worker: Worker;
    let started: Rpc;
    try {
      ({ worker, rpc: started } = await NeuroneDB.start({ ...this.openArgs!, shared: { clientId: this.clientId! } }, this.key));
    } catch (err) {
      marker();
      this.broken = err as Error;
      this.link?.close(false);
      this.link = null;
      this.rpc.failAll(err as Error);
      throw err;
    }
    this.key?.fill(0);
    this.key = null;
    const sent = this.link?.takeSent() ?? new Set<number>();
    this.link?.close(false);
    this.link = null;
    if (this.closed) {
      // Fermée pendant l'ouverture : le moteur ferme la base qu'il vient d'ouvrir avant d'être arrêté
      await started.call({ op: 'close' }).catch(() => {});
      stopWorker(worker);
      marker();
      releaseBase();
      return;
    }
    this.worker = worker;
    this.unlocks.push(marker, releaseBase);
    this.rpc.attach(worker);
    this.roleNow = 'leader';
    this.rpc.rehome(sent);
    this.leaderChanged();
  }

  private call<T>(req: Request, onProgress?: (p: CommitProgress) => void): Promise<T> {
    if (this.closed) return Promise.reject(new NeuroneDBError('CLOSED', 'Base fermée'));
    if (this.broken !== null) return Promise.reject(this.broken);
    return this.rpc.call<T>(req, [], onProgress);
  }

  /** Commence le chargement en masse d'une collection d'arêtes (une fois par collection pour l'instant). */
  async bulkLoad(collection: string, opts: { edges?: EdgeFields | null } = {}): Promise<BulkLoad> {
    return new BulkLoad(this.rpc, await this.call<number>({ op: 'bulkLoad.begin', collection, edges: opts.edges ?? null }));
  }

  /**
   * Déclare une collection avant sa première écriture : `edges` (champs `from`, `to`, et `at`
   * facultatif) en fait une collection d'arêtes, indexée dans le voisinage ; null (défaut) : documents
   * simples. Sans effet si elle existe déjà ainsi déclarée ; INVALID si elle l'est autrement.
   */
  ensureCollection(collection: string, opts: { edges?: EdgeFields | null } = {}): Promise<void> {
    return this.call({ op: 'ensureCollection', collection, edges: opts.edges ?? null });
  }

  /** Paires (nœud demandé, voisin) des arêtes de la fenêtre, dans les deux sens, chaque voisin une fois par nœud. */
  async adjacent(collection: string, ids: string[], opts: { window?: TimeWindow } = {}): Promise<[string, string][]> {
    return unpackAdjacent(ids, await this.call<PackedAdjacent>({ op: 'adjacent', collection, ids, window: opts.window }));
  }

  /**
   * Suit une requête de lecture (get, getMany, find, scan, inBox, inWindow, search, neighbors, path) :
   * `onResult` reçoit tout de suite le résultat initial, puis le nouveau résultat chaque fois qu'il
   * change. La réévaluation se fait quand le moteur n'a plus de requête en attente : plusieurs écritures
   * rapprochées donnent une seule notification. `onError` reçoit une erreur de réévaluation (CORRUPT…).
   * Une requête invalide est refusée tout de suite (INVALID). Rend la fonction de désabonnement.
   *
   *   const stop = await db.subscribe({ op: 'inBox', collection: 'elements', name: 'canevas', rect }, (r) => store.set(r));
   */
  async subscribe<T = unknown>(query: LiveQuery, onResult: (result: T) => void, onError?: (err: NeuroneDBError) => void): Promise<() => Promise<void>> {
    const sub = this.nextLive++;
    this.rpc.live.set(sub, { onResult: onResult as (r: unknown) => void, onError });
    let initial: T;
    try {
      initial = await this.call<T>({ op: 'subscribe', sub, query });
    } catch (err) {
      this.rpc.live.delete(sub);
      throw err;
    }
    onResult(initial);
    return async () => {
      if (!this.rpc.live.delete(sub) || this.closed) return;
      await this.call({ op: 'unsubscribe', sub });
    };
  }

  /**
   * Écritures et suppressions sur plusieurs collections en une seule transaction (tout ou rien, même
   * après un crash) : par exemple un élément et ses liens. Entrées appliquées dans l'ordre ; dans une
   * entrée, les suppressions avant les écritures ; pour un même id, la dernière action l'emporte. Un
   * document invalide fait refuser tout le lot (INVALID).
   *
   *   await db.writeMany([{ collection: 'liens', delete: ['l1', 'l2'] }, { collection: 'elements', delete: ['e1'] }]);
   */
  writeMany(ops: WriteOp[]): Promise<void> {
    return rejected(() => checkWriteOps(ops)) ?? this.call({ op: 'writeMany', ops });
  }

  /**
   * Écrit des documents (nouveaux ou retouchés) en une transaction du delta ; dans un lot, le dernier
   * document d'un id l'emporte. Grouper les écritures : une transaction par lot, pas par document.
   */
  putMany(collection: string, docs: Doc[]): Promise<void> {
    return rejected(() => checkDocs(docs)) ?? this.call({ op: 'putMany', collection, docs });
  }

  /** Supprime des documents par id, en une transaction du delta ; un id inconnu est ignoré. */
  deleteMany(collection: string, ids: string[]): Promise<void> {
    return this.call({ op: 'deleteMany', collection, ids });
  }

  /**
   * Réunit les segments de la collection en un seul, sans les versions masquées (le delta est vidé
   * d'abord). Fait aussi automatiquement après un chargement en masse de plusieurs lots. Durée
   * proportionnelle à la taille de la collection, pendant laquelle la base ne répond pas : à lancer au
   * repos (après un vidage, la compaction automatique est par niveaux et ne réécrit que les petits segments).
   */
  compact(collection: string): Promise<void> {
    return this.call({ op: 'compact', collection });
  }

  /**
   * Supprime une collection, ses documents et ses index (irréversible) ; faux si elle n'existait pas.
   * Ses fichiers sont supprimés du disque. Les abonnements qui la lisent reçoivent une erreur.
   */
  dropCollection(collection: string): Promise<boolean> {
    return this.call({ op: 'dropCollection', collection });
  }

  /** Vide le delta en segments (sinon fait automatiquement au-delà de `deltaMaxRows`). */
  flush(): Promise<void> {
    return this.call({ op: 'flush' });
  }

  /**
   * Déclare un index sur un champ (chemin pointé `a.b` ; un tableau est indexé élément par élément).
   * Construit l'index des segments existants : sur une grosse collection, c'est une opération longue.
   * `fold` : textes rangés et cherchés sans accents ni majuscules (« Émilie » avec « emilie », avant
   * « Zoé ») ; se fixe à la déclaration. `onProgress` : avancement de cette construction (étape `build`,
   * documents relus sur total, au plus tous les 100 ms), rien si l'index existe déjà ; même option pour
   * tous les `ensure…Index`.
   */
  ensureIndex(collection: string, path: string, opts: { fold?: boolean | 'case'; onProgress?: (p: CommitProgress) => void } & IndexExpr = {}): Promise<void> {
    const { fold, onProgress, ...expr } = opts;
    return this.call({ op: 'ensureIndex', collection, path, fold, ...(Object.keys(expr).length > 0 ? { expr } : {}), ...(onProgress ? { progress: true as const } : {}) }, onProgress);
  }

  /**
   * Index de morceaux de mots (trigrammes) des valeurs texte d'un chemin ou d'une expression, pliées
   * selon `fold` : sert `query` pour `contains` (au moins trois caractères), `starts` et `ends` (au
   * moins deux), candidats revérifiés sur les documents.
   */
  ensureNgramIndex(collection: string, path: string, opts: { fold?: boolean | 'case'; onProgress?: (p: CommitProgress) => void } & Omit<IndexExpr, 'keyed'> = {}): Promise<void> {
    const { fold, onProgress, ...expr } = opts;
    return this.call({ op: 'ensureNgramIndex', collection, path, fold, ...(Object.keys(expr).length > 0 ? { expr } : {}), ...(onProgress ? { progress: true as const } : {}) }, onProgress);
  }

  /**
   * Index géographique des points { lat, lng } d'un chemin ou d'une expression (repli, choix) : tous les
   * points de chaque document ; sert `query` pour `near` sur la même expression, exactement.
   */
  ensureGeoIndex(collection: string, path: string, opts: { fallback?: string[]; pick?: IndexExpr['pick']; onProgress?: (p: CommitProgress) => void } = {}): Promise<void> {
    const { onProgress, ...expr } = opts;
    return this.call({ op: 'ensureGeoIndex', collection, path, ...(Object.keys(expr).length > 0 ? { expr } : {}), ...(onProgress ? { progress: true as const } : {}) }, onProgress);
  }

  /**
   * Index de mots (sans accents ni majuscules) des valeurs texte d'un chemin ou d'une expression : avec un
   * index de morceaux de mots `fold: true` de la même expression, sert `query` pour `fuzzy`.
   */
  ensureWordIndex(collection: string, path: string, opts: Omit<IndexExpr, 'keyed'> & { onProgress?: (p: CommitProgress) => void } = {}): Promise<void> {
    const { onProgress, ...expr } = opts;
    return this.call({ op: 'ensureWordIndex', collection, path, ...(Object.keys(expr).length > 0 ? { expr } : {}), ...(onProgress ? { progress: true as const } : {}) }, onProgress);
  }

  /**
   * Retire l'index de champ de ce chemin et de cette expression (quel que soit son pliage) et ses
   * fichiers ; faux s'il n'existait pas. Pour changer le pliage d'un index : le retirer, le redéclarer.
   * `kind: 'text'` : l'index plein texte de ce nom (`path`), pour le redéclarer sur d'autres champs.
   * `kind: 'vector'` : l'index de vecteurs de ce nom ; ses vecteurs, gardés par sa seule colonne, sont
   * remis dans les documents par une compaction complète (longue sur une grosse collection), sauf avec
   * `discard: true`, qui les abandonne sans rien réécrire (changement de modèle : ils seront recalculés).
   */
  dropIndex(collection: string, path: string, opts: IndexExpr & { kind?: 'field' | 'ngram' | 'words' | 'geo' | 'text' | 'point' | 'vector'; discard?: boolean } = {}): Promise<boolean> {
    const { kind, discard, ...expr } = opts;
    return this.call({ op: 'dropIndex', collection, path, ...(kind ? { kind } : {}), ...(discard ? { discard } : {}), ...(Object.keys(expr).length > 0 ? { expr } : {}) });
  }

  /**
   * Parcours complet d'une collection, sans index, une page de `limit` documents (1 000 par défaut,
   * 10 000 au plus) dans l'ordre des ids ; `next` se passe en `after` pour la page suivante (null à la
   * fin). Une écriture entre deux pages peut y apparaître ou non.
   */
  scan(collection: string, q: { limit?: number; after?: string | null } = {}): Promise<{ docs: Doc[]; next: string | null }> {
    return this.call({ op: 'scan', collection, limit: q.limit, after: q.after });
  }

  /**
   * Export en flux d'une collection : ses documents par lots de `batch` (1 000 par défaut), dans
   * l'ordre des ids, sans tout charger. **Cohérent** : l'export lit une image figée de la collection,
   * prise au premier lot ; les écritures faites pendant l'export n'y apparaissent pas. L'image est
   * libérée à la fin, ou si la boucle s'arrête (`break`, exception) ; une boucle abandonnée sans fin la
   * garde jusqu'à la fermeture de la base (elle retient les segments remplacés entre-temps).
   *
   *   for await (const docs of db.exportCollection('fiches')) zip.add(docs);
   */
  async *exportCollection(collection: string, opts: { batch?: number } = {}): AsyncGenerator<Doc[], void, undefined> {
    const snapshot = await this.call<number>({ op: 'snapshot.open', collection });
    try {
      let after: string | null = null;
      do {
        const page: { docs: Doc[]; next: string | null } = await this.call({ op: 'snapshot.scan', snapshot, limit: opts.batch ?? 1000, after });
        if (page.docs.length > 0) yield page.docs;
        after = page.next;
      } while (after !== null);
    } finally {
      if (!this.closed) await this.call({ op: 'snapshot.release', snapshot }).catch(() => {});
    }
  }

  /** Collections et leurs déclarations (champs d'arête, index), pour un export complet et sa relecture. */
  collections(): Promise<CollectionInfo[]> {
    return this.call({ op: 'collections' });
  }

  /**
   * Documents dont le champ indexé satisfait la condition (égalité, `{ in: [...] }` jusqu'à 10 000
   * valeurs, ou { gt, gte, lt, lte }), triés par (valeur, id), une page de `limit` (100 par défaut,
   * 10 000 au plus) ; `next` se passe en `after` pour la page suivante (null à la fin). Un seul champ
   * par requête, déclaré par ensureIndex.
   */
  find(collection: string, q: { where: Record<string, Condition>; limit?: number; after?: string | null }): Promise<{ docs: Doc[]; next: string | null }> {
    return this.call({ op: 'find', collection, where: q.where, limit: q.limit, after: q.after });
  }

  /**
   * Ids des documents dont le champ indexé est égal à une valeur ou à l'une des valeurs de `in`, sans
   * relire les documents ; pages de `limit` (1 000 par défaut, 100 000 au plus), `next` comme `find`.
   * Un intervalle est refusé (INVALID).
   */
  findIds(collection: string, q: { where: Record<string, Condition>; limit?: number; after?: string | null }): Promise<{ ids: string[]; next: string | null }> {
    return this.call({ op: 'findIds', collection, where: q.where, limit: q.limit, after: q.after });
  }

  /**
   * Nombre de documents dont le champ indexé est égal à une valeur ou à l'une des valeurs de `in`,
   * sans relire les documents (le coût croît avec le nombre compté). Un intervalle est refusé (INVALID).
   */
  count(collection: string, q: { where: Record<string, Condition> }): Promise<number> {
    return this.call({ op: 'count', collection, where: q.where });
  }

  /**
   * Nombre de documents par valeur d'un champ indexé (GROUP BY … COUNT), les plus fréquentes d'abord,
   * sans relire les documents : parcourt toutes les clés de l'index. Un document compte une fois par
   * valeur distincte (un tableau, par élément) ; sans valeur, il n'est dans aucun groupe. L'index
   * compté est celui que décrivent les options, comme pour `ensureIndex` (`fold`, `cast`…) : ses valeurs
   * égales forment un groupe, rendu tel qu'écrit dans un de ses documents. `limit` : groupes rendus (100 par défaut, 10 000 au plus) ;
   * `order: 'asc'` : les moins fréquentes d'abord (à égalité, dans l'ordre des valeurs) ;
   * `idSet` : limité à ces documents (un ensemble gardé par `idSet`). Au-delà de 200 000 valeurs
   * distinctes : `tooMany`, sans groupe (un champ d'identifiants).
   */
  countBy(collection: string, path: string, q: { limit?: number; idSet?: string; order?: 'desc' | 'asc'; fold?: boolean | 'case' } & IndexExpr = {}): Promise<{ groups: { value: Scalar; count: number }[]; distinct: number; total: number; tooMany: boolean; folded: boolean }> {
    const { limit, idSet, order, ...index } = q;
    return this.call({ op: 'countBy', collection, path, ...(limit === undefined ? {} : { limit }), ...(idSet === undefined ? {} : { idSet }), ...(order === undefined ? {} : { order }), ...(Object.keys(index).length > 0 ? { index } : {}) });
  }

  /**
   * Index de points `name` sur deux chemins de coordonnées (canevas : `position.x`/`position.y` ; carte :
   * `geo.lng`/`geo.lat`), requis par `inBox`. Un document sans deux nombres finis n'y est pas.
   */
  /** `where` : seulement les documents dont le champ `path` vaut le texte `equals` (un index par tag, par exemple). */
  ensurePointIndex(collection: string, name: string, fields: { x: string; y: string; where?: { path: string; equals: string }; onProgress?: (p: CommitProgress) => void }): Promise<void> {
    return this.call({ op: 'ensurePointIndex', collection, name, x: fields.x, y: fields.y, ...(fields.where ? { where: { path: fields.where.path, equals: fields.where.equals } } : {}), ...(fields.onProgress ? { progress: true as const } : {}) }, fields.onProgress);
  }

  /**
   * Index d'intervalles `name` (début, et fin facultative, en nombres : des ms), requis par `inWindow`.
   * Un document sans début n'y est pas (comme dans une timeline) ; sans fin, c'est un instant.
   */
  ensureIntervalIndex(collection: string, name: string, fields: { start: string; end?: string; onProgress?: (p: CommitProgress) => void } & IntervalExpr): Promise<void> {
    const { start, end, onProgress, ...expr } = fields;
    return this.call({ op: 'ensureIntervalIndex', collection, name, start, end, ...(Object.keys(expr).length > 0 ? { expr } : {}), ...(onProgress ? { progress: true as const } : {}) }, onProgress);
  }

  /**
   * Documents dont le point est dans le rectangle (bornes comprises), sans ordre particulier ; au plus
   * `limit` (1 000 par défaut), `truncated` vrai s'il y en avait davantage (pas de curseur). `idSet` :
   * seulement les documents d'un ensemble d'ids gardé par `idSet()`.
   */
  inBox(collection: string, name: string, rect: Rect, q: { limit?: number; idSet?: string } = {}): Promise<{ docs: Doc[]; truncated: boolean }> {
    return this.call({ op: 'inBox', collection, name, rect, limit: q.limit, ...(q.idSet === undefined ? {} : { idSet: q.idSet }) });
  }

  /**
   * Garde un ensemble d'ids dans le Worker et rend son nom, à passer en option `idSet` à `inBox` et
   * `gridCount` : les ids ne voyagent qu'une fois, quel que soit le nombre d'appels (une carte qui se
   * déplace sur le résultat d'une requête). Les ids ne sont liés à aucune collection. Au plus 16
   * ensembles à la fois (INVALID au-delà) ; `dropIdSet` libère, la fermeture aussi.
   */
  idSet(ids: string[]): Promise<string> {
    return this.call({ op: 'idSet', ids });
  }

  /**
   * Garde comme ensemble d'ids (`idSet`) toute la réponse d'une requête par ses index (`query`), sans
   * que ses ids voyagent : son nom et son nombre d'ids. Une requête que ses index ne servent pas : INVALID.
   */
  idSetOfQuery(collection: string, expr: QueryExpr): Promise<{ set: string; total: number }> {
    return this.call({ op: 'idSetOfQuery', collection, expr });
  }

  /** Libère un ensemble d'ids (`idSet`) ; faux s'il n'existait pas. */
  dropIdSet(set: string): Promise<boolean> {
    return this.call({ op: 'dropIdSet', set });
  }

  /**
   * Correspondants d'un nœud (collection d'arêtes) dans la fenêtre, avec pour chacun le nombre d'arêtes
   * qui les relient, dont `out` partant du nœud (il en est l'origine) et `in` y arrivant, et la première
   * et la dernière date (null si toutes sont sans date), triés par nombre
   * décroissant : le résumé des appels d'un numéro. Au plus `limit` (1 000 par défaut, 100 000 au plus) ;
   * `total` : nombre de correspondants. Exact.
   */
  contacts(collection: string, id: string, opts: { window?: TimeWindow; limit?: number } = {}): Promise<{ contacts: Contact[]; total: number }> {
    return this.call({ op: 'contacts', collection, id, window: opts.window, limit: opts.limit });
  }

  /**
   * Entrées du CSR de plusieurs nœuds (collection d'arêtes), chacun dans sa fenêtre : pour chaque arête,
   * son voisin, sa date (null sans date) et son sens (`out` : 1 si elle part du nœud), en colonnes ;
   * la requête i a les entrées `starts[i]` .. `starts[i + 1]`, par date croissante. Sans id d'arête :
   * les arêtes d'un numéro et leurs dates en un appel. `direction` : 'out', 'in' ou 'both' (défaut).
   * Au plus `limit` entrées par requête (10 000 par défaut, 1 000 000 au plus ; `truncated` au-delà),
   * 100 000 requêtes et 1 000 000 d'entrées rendues par appel (INVALID au-delà). Exact.
   *
   *   const r = await db.entriesOf('appels', [{ id: '+33600000001', window: [t0, t1] }], { direction: 'out' });
   */
  entriesOf(collection: string, requests: EntriesRequest[], opts: { direction?: Direction; limit?: number } = {}): Promise<Entries> {
    return this.call({ op: 'entriesOf', collection, requests, direction: opts.direction, limit: opts.limit });
  }

  /**
   * Ids des documents qui satisfont une requête composée : `{ and: [...] }`, `{ or: [...] }`,
   * `{ not: ... }`, ou une condition `{ path, op, value?, fold?, flags? }` (op : eq, neq, in, gt, gte,
   * lt, lte, exists, contains, starts, ends, regex ; fold : 'case' ou 'all'). Une condition est vraie si
   * une valeur du champ la satisfait (`neq` : si aucune n'est égale). Dans l'ordre des ids, `limit`
   * (1 000 par défaut, 100 000 au plus), `after` ← `next`. Les égalités, `in` et intervalles sur un
   * champ indexé passent par l'index ; le reste relit les documents (toute la collection pour un `not`
   * ou des conditions non indexées seules).
   */
  query(
    collection: string,
    expr: QueryExpr,
    opts: { limit?: number; after?: string | null; indexOnly?: boolean } = {},
  ): Promise<{ ids: string[]; next: string | null; unplanned?: true }> {
    return this.call({ op: 'query', collection, expr, limit: opts.limit, after: opts.after, ...(opts.indexOnly ? { indexOnly: true } : {}) });
  }

  /**
   * Nœuds atteints depuis `ids` (collection d'arêtes) en au plus `depth` sauts (1 par défaut) dans la
   * fenêtre, sans tenir compte du sens, départs compris, dans l'ordre des ids.
   */
  reach(collection: string, ids: string[], opts: { depth?: number; window?: TimeWindow } = {}): Promise<string[]> {
    return this.call({ op: 'reach', collection, ids, depth: opts.depth, window: opts.window });
  }

  /**
   * Ids des arêtes dont les deux extrémités sont parmi ces nœuds (boucles comprises), dans la fenêtre,
   * triés : le sous-graphe induit. Exact, sans relire les documents (CSR, puis les positions des
   * arêtes des segments concernés).
   */
  edgesAmong(collection: string, ids: string[], opts: { window?: TimeWindow } = {}): Promise<string[]> {
    return this.call({ op: 'edgesAmong', collection, ids, window: opts.window });
  }

  /**
   * Arêtes entre deux nœuds, dans les deux sens, par date puis id (sans date après), page par page :
   * `limit` au plus (1 000 par défaut), après le curseur `after` ; `next` pour la page suivante, null
   * après la dernière. Aucune arête n'est sautée, quel que soit leur nombre à une même date.
   */
  edgesBetween(
    collection: string,
    a: string,
    b: string,
    opts: { window?: TimeWindow; limit?: number; after?: EdgeCursor } = {},
  ): Promise<{ edges: { id: string; at: number | null }[]; next: EdgeCursor | null }> {
    return this.call({ op: 'edgesBetween', collection, a, b, window: opts.window, limit: opts.limit, after: opts.after });
  }

  /**
   * Arêtes datées d'un nœud comptées par tranche de temps (toutes, ou `direction` 'out' : celles qui en
   * partent, 'in' : celles qui y arrivent) : `buckets` tranches égales de la fenêtre, ou à
   * défaut de la première à la dernière date du nœud ; `undated` : ses arêtes sans date (sans fenêtre).
   * Exact, sans relire les documents. `buckets` : de 1 à 10 000.
   */
  histogram(collection: string, id: string, opts: { window?: TimeWindow; buckets: number; direction?: 'out' | 'in' | 'both' }): Promise<{ from: number; to: number; counts: Uint32Array; undated: number }> {
    return this.call({ op: 'histogram', collection, id, window: opts.window, buckets: opts.buckets, direction: opts.direction });
  }

  /**
   * Rectangle englobant des points de l'index `name` (`ensurePointIndex`), ou null s'il n'y en a aucun.
   * Sans E/S : bornes de blocs et delta. Les versions masquées (document déplacé ou supprimé depuis)
   * comptent : c'est un majorant, pas toujours le rectangle exact des documents courants.
   */
  extent(collection: string, name: string): Promise<{ minX: number; minY: number; maxX: number; maxY: number } | null> {
    return this.call({ op: 'extent', collection, name });
  }

  /**
   * Documents dont le point est dans le rectangle, comptés par case d'une grille `cols` × `rows` posée
   * sur lui (case (i, j) en `counts[j * cols + i]`), sans relire les documents : la densité d'une zone
   * où il y en a trop pour `inBox`. Exact. `cols`, `rows` : de 1 à 4 096, 2^20 cases au plus. `idSet` :
   * seulement les documents d'un ensemble d'ids gardé par `idSet()`.
   */
  gridCount(collection: string, name: string, rect: Rect, grid: { cols: number; rows: number }, q: { idSet?: string } = {}): Promise<{ counts: Uint32Array; total: number }> {
    return this.call({ op: 'gridCount', collection, name, rect, cols: grid.cols, rows: grid.rows, ...(q.idSet === undefined ? {} : { idSet: q.idSet }) });
  }

  /**
   * Documents dont l'intervalle chevauche la fenêtre [t0, t1] (bornes comprises), triés par début ;
   * pagination comme `find` (`limit` 100 par défaut, `after` ← `next`).
   */
  inWindow(collection: string, name: string, window: TimeWindow, q: { limit?: number; after?: string | null } = {}): Promise<{ docs: Doc[]; next: string | null }> {
    return this.call({ op: 'inWindow', collection, name, window, limit: q.limit, after: q.after });
  }

  /** Index plein texte `name` sur des champs texte (mots découpés comme FTS5 unicode61 : minuscules, sans accents). */
  /**
   * Nœuds au voisinage proche d'un nœud (voisins communs, chacun pondéré par sa rareté ; un voisin de
   * plus de 1 000 voisins ne compte pas) : les `k` meilleurs (20 par défaut), avec leur nombre de voisins
   * communs, sur la fenêtre `window`. Par exemple, un nouveau numéro qui reprend les correspondants d'un ancien.
   */
  similarNodes(collection: string, id: string, opts: { k?: number; window?: TimeWindow } = {}): Promise<{ id: string; score: number; common: number }[]> {
    return this.call({ op: 'similarNodes', collection, id, k: opts.k, window: opts.window });
  }

  /**
   * Index de vecteurs `name` : au chemin `path`, un tableau de `dims` nombres par document, calculé par
   * l'hôte (NeuroneDB n'embarque aucun modèle : voir `EmbeddingProvider` et `similarText`). Sert
   * `similar` ; un document sans vecteur valide n'y est pas.
   */
  ensureVectorIndex(collection: string, name: string, opts: { path: string; dims: number; onProgress?: (p: CommitProgress) => void }): Promise<void> {
    return this.call({ op: 'ensureVectorIndex', collection, name, path: opts.path, dims: opts.dims, ...(opts.onProgress ? { progress: true as const } : {}) }, opts.onProgress);
  }

  /**
   * Les `k` documents les plus proches d'un vecteur (cosinus), du plus proche au plus lointain, `scores`
   * alignés ; préfiltre `among` (ids) et `where` (requête, 100 000 premiers ids, `partial` au-delà).
   */
  similar(collection: string, name: string, vector: ArrayLike<number>, opts: { k?: number; among?: string[]; where?: QueryExpr } = {}): Promise<{ ids: string[]; scores: number[]; partial?: true }> {
    return this.call({ op: 'similar', collection, name, vector: Array.from(vector), k: opts.k, among: opts.among, where: opts.where });
  }

  /** `similar` d'un texte : son plongement est calculé par le fournisseur de l'hôte, dans la page. */
  async similarText(collection: string, name: string, text: string, provider: EmbeddingProvider, opts: { k?: number; among?: string[]; where?: QueryExpr } = {}): Promise<{ ids: string[]; scores: number[]; partial?: true }> {
    const [v] = await provider.embed([text]);
    if (v === undefined || v.length !== provider.dims) throw new NeuroneDBError('INVALID', `similarText : le fournisseur doit rendre un vecteur de ${provider.dims} nombres`);
    return this.similar(collection, name, v, opts);
  }

  ensureTextIndex(collection: string, name: string, paths: string[], opts: { onProgress?: (p: CommitProgress) => void } = {}): Promise<void> {
    return this.call({ op: 'ensureTextIndex', collection, name, paths, ...(opts.onProgress ? { progress: true as const } : {}) }, opts.onProgress);
  }

  /**
   * Documents qui contiennent tous les mots du texte, le dernier pouvant n'être qu'un début de mot
   * (`prefix`, par défaut, deux lettres au moins) ; lu en flux depuis le mot le plus rare (mémoire bornée
   * par une page), dans l'ordre des ids ; pagination `after` ← `next` (`limit` 100 par défaut).
   * `rank` : classés par pertinence (BM25 sur les mots distincts : documents courts et mots rares
   * d'abord), `scores` à côté ; au plus 20 000 candidats notés, `partial` au-delà.
   */
  search(collection: string, name: string, text: string, q: { limit?: number; after?: string | null; prefix?: boolean; rank?: boolean } = {}): Promise<{ docs: Doc[]; next: string | null; scores?: number[]; partial?: true }> {
    return this.call({ op: 'search', collection, name, text, limit: q.limit, after: q.after, prefix: q.prefix, rank: q.rank });
  }

  /** Document d'id donné, ou null. */
  get(collection: string, id: string): Promise<Doc | null> {
    return this.call({ op: 'get', collection, id });
  }

  /** Documents de ces ids, dans le même ordre (null pour un id absent). */
  getMany(collection: string, ids: string[]): Promise<(Doc | null)[]> {
    return this.call({ op: 'getMany', collection, ids });
  }

  /**
   * Plus court chemin de `a` à `b` en au plus `maxDepth` sauts (4 par défaut) dans la fenêtre : les
   * nœuds du chemin, extrémités comprises, ou null.
   */
  path(collection: string, a: string, b: string, opts: { maxDepth?: number; window?: TimeWindow } = {}): Promise<string[] | null> {
    return this.call({ op: 'path', collection, a, b, ...opts });
  }

  /** Nœuds atteints en au plus `depth` sauts (sans le nœud de départ), par ordre de découverte. */
  neighbors(collection: string, id: string, opts: { depth?: number; window?: TimeWindow; limit?: number } = {}): Promise<string[]> {
    return this.call({ op: 'neighbors', collection, id, ...opts });
  }

  stats(): Promise<EngineStats> {
    return this.call({ op: 'stats' });
  }

  /**
   * Ferme la base (handles relâchés, cache effacé), puis termine le Worker. Meneur en mode partagé :
   * les requêtes déjà reçues des suiveurs sont servies d'abord, puis l'un d'eux prend la relève.
   * Suiveur : son état chez le meneur est libéré.
   */
  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    this.abortWait.abort();
    this.key?.fill(0);
    this.key = null;
    try {
      // Worker tombé : rien à fermer de son côté, mais le reste (arrêt, verrous) se fait quand même
      if (this.worker !== null && !this.rpc.dead) await this.rpc.call({ op: 'close' });
    } finally {
      this.link?.close(true);
      this.link = null;
      stopWorker(this.worker);
      this.rpc.failAll(new NeuroneDBError('CLOSED', 'Base fermée'));
      for (const u of this.unlocks) u();
      this.unlocks.length = 0;
    }
  }
}
