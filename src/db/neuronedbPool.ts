import type { RecoveryReport } from 'neuronedb';

/** A recovery's progress: documents dealt with (copied, set aside or lost) out of those to read. */
export type RecoveryProgress = (p: { done: number; total: number }) => void;
import type { DossierId } from '../types';
import { insertGrouped, TABLE_NAMES, type DossierStorage, type OpeningStep, type StorageAdapter, type TableName } from './storage';
import { createNeuroneDBStorage, declareCollection, prepareNeuroneDBStorage, type NeuroneDBHandle, type NeuroneDBStorage } from './neuronedbStorage';
import { META_COLLECTION } from './baseCollections';
import { BROKEN_COPY } from './brokenCopy';
import { IMPORTED_ELEMENTS } from './importedData';
import { markStatsStale, staleOnWrite } from './lakeStatsDoc';
import { onRefusedRead } from './refusedReads';

/**
 * One NeuroneDB base per dossier. A base is open while its dossier is open in
 * ZN (pinned by the dossier store), or for the time of an operation on a
 * closed dossier (`using`): each user counts, and the base closes when the
 * last one is done. No timer: a base never closes under a pending write.
 *
 * Which base holds a dossier is written on the dossier itself (`markers`,
 * the `storageBase` field of its row in ZN). A dossier with no base yet gets
 * one at its first use, filled by `adopt` (a copy of its rows from Dexie),
 * and only then is the marker written: interrupted, the next use starts over.
 */

export interface BaseHandle extends NeuroneDBHandle {
  close(): Promise<void> | void;
  exportCollection(collection: string, opts?: { batch?: number }): AsyncIterable<{ id: string; [field: string]: unknown }[]>;
}

/** Opens and deletes bases: the NeuroneDB client in the browser, an in-memory engine in tests. */
export interface BaseFactory {
  /**
   * `onStep`: told when the base moves to a newer NeuroneDB format. `shared`: the other tabs open it too
   * (one leads, the others follow) instead of being refused BUSY.
   */
  open(name: string, key: Uint8Array | null, onStep?: (step: OpeningStep) => void, opts?: { shared?: boolean }): Promise<BaseHandle>;
  /** Deletes a closed base; nothing if it does not exist. */
  delete(name: string): Promise<void>;
  /** Names of the bases present. */
  list(): Promise<string[]>;
  /** Bytes a base takes on the disk (0 if it does not exist); unknown without it. */
  size?(name: string): Promise<number>;
  /**
   * The base this one is the safety copy of (kept while that base moves to a newer format, or the raw
   * copy of a broken base, BROKEN_COPY), or null.
   */
  backupOf?(name: string): string | null;
  /** Raw copy of a closed base, byte for byte (NeuroneDB.copy); `to` must not be a base. */
  copy?(from: string, to: string): Promise<void>;
  /** What is still readable of a broken base, into a new one under the same key (NeuroneDB.recover). */
  recover?(from: string, to: string, key: Uint8Array | null, onProgress?: RecoveryProgress): Promise<RecoveryReport>;
}

/** Elements and links of a dossier, and elements of its DataLake, kept while its base is closed (the home page counts them). */
export type KeptCounts = { elements: number; links: number; lake?: number };

/** Where each dossier's base is recorded, with its counts while the base is closed. */
export interface Markers {
  get(dossierId: DossierId): Promise<string | null>;
  /**
   * The base and whether it is encrypted, written together; `stale`, the base it replaces (a
   * re-encryption), recorded in the same write: deleted next, or by sweepOrphans if that was cut short.
   */
  set(dossierId: DossierId, base: string | null, encrypted?: boolean, stale?: string): Promise<void>;
  /** The replaced base is gone. */
  clearStale?(dossierId: DossierId): Promise<void>;
  /**
   * Whether the dossier's base is encrypted; undefined when not recorded (a base from before the record,
   * under the current key). Each base says it, so that an interrupted re-encryption leaves every
   * dossier readable: the copied ones under the new key, the others under the old one.
   */
  encrypted(dossierId: DossierId): Promise<boolean | undefined>;
  /** Every dossier that has a base. */
  all(): Promise<{ dossierId: DossierId; base: string; encrypted?: boolean; stale?: string }[]>;
  /** The counts written when the base last closed; null once it opened again. */
  counts(dossierId: DossierId): Promise<KeptCounts | null>;
  setCounts(dossierId: DossierId, counts: KeptCounts | null): Promise<void>;
  /** The counts written when the base last closed, kept while it is open: for a base another tab holds. */
  lastCounts?(dossierId: DossierId): Promise<KeptCounts | null>;
}

/** A referential's base, as the registry records it. */
export interface ReferentialRecord {
  id: string;
  /** `znref-<id>`, or `znref-<id>-b` after a re-encryption. */
  base: string;
  /** Whether its base is encrypted; undefined when not recorded (under the current key). */
  encrypted?: boolean;
  /** The base it replaces (a re-encryption, a replacement), until that one is deleted. */
  stale?: string;
}

/**
 * Where the referentials are recorded (DataLakes shared by several dossiers, each in its own base;
 * docs/datalake-commun-v1.md), with which dossiers use them and their copies.
 */
export interface ReferentialRegistry {
  all(): Promise<ReferentialRecord[]>;
  /** Its base and whether it is encrypted, written together (a re-encryption), with the base it replaces. */
  setBase(id: string, base: string, encrypted: boolean, stale?: string): Promise<void>;
  /** The replaced base is gone. */
  clearStale?(id: string): Promise<void>;
  /** Its record, and the dossiers' attachments to it and their copies of its rows. */
  remove(id: string): Promise<void>;
  /** A dossier's attachments to referentials and its copies of their rows (the dossier deleted). */
  forgetDossier(dossierId: DossierId): Promise<void>;
  /** Every referential record, attachment and copy. */
  clear(): Promise<void>;
}

export interface PoolOptions {
  factory: BaseFactory;
  markers: Markers;
  /** The key for the bases: the DEK when encryption is on, null otherwise. */
  key: () => Promise<Uint8Array | null>;
  /** Bytes the browser still lets this origin write; unknown without it. */
  free?: () => Promise<number | null>;
  /** Fills the new base of a dossier that has none yet (its rows copied from Dexie). */
  adopt?: (dossierId: DossierId, base: BaseHandle, onStep?: (step: OpeningStep) => void) => Promise<void>;
  /** Once the marker points to the new base: what `adopt` copied can go from where it was. */
  adopted?: (dossierId: DossierId) => Promise<void>;
  /** A dossier deleted (null: every dossier): its rows that `adopt` would have copied go too. */
  forget?: (dossierId: DossierId | null) => Promise<void>;
  /**
   * Whether the dossier exists: a dossier's first base is made only then. Without it, a read arriving
   * after a deletion would make a new, empty base for the deleted dossier.
   */
  exists?: (dossierId: DossierId) => Promise<boolean>;
  /** The referentials' records: their bases are swept, cleared and re-encrypted with the dossiers'. */
  referentials?: ReferentialRegistry;
  /**
   * Milliseconds without a read after which a referential's base is closed in this tab (5 000 by
   * default): another tab can then delete, replace or re-encrypt it. The next read opens it again.
   */
  referentialIdleMs?: number;
}

/** How long a referential's base stays open in a tab that no longer reads it. */
export const REFERENTIAL_IDLE_MS = 5_000;

/** The names a dossier's base takes, in turn: re-encrypting writes the other one. */
export function baseNames(dossierId: DossierId): [string, string] {
  // UUIDs fit the allowed characters; any other id is hashed (FNV-1a, 2 × 32 bits)
  let base: string;
  if (/^[A-Za-z0-9._-]{1,100}$/.test(dossierId)) base = `zn-${dossierId}`;
  else {
    let h1 = 0x811c9dc5;
    let h2 = 0x01000193;
    for (let i = 0; i < dossierId.length; i++) {
      h1 = Math.imul(h1 ^ dossierId.charCodeAt(i), 0x01000193) >>> 0;
      h2 = Math.imul(h2 ^ dossierId.charCodeAt(i), 0x811c9dc5) >>> 0;
    }
    base = `zn-x${h1.toString(16).padStart(8, '0')}${h2.toString(16).padStart(8, '0')}`;
  }
  return [base, `${base}-b`];
}

/**
 * Prefix of a referential's base. Not `zn-`: what clears or sweeps dossier bases (`zn-…`) never takes
 * a referential's for one of them.
 */
export const REFERENTIAL_PREFIX = 'znref-';

/** The names a referential's base takes, in turn: re-encrypting writes the other one. */
export function referentialBaseNames(id: string): [string, string] {
  // Referential ids are UUIDs made by ZN
  if (!/^[A-Za-z0-9-]{1,100}$/.test(id)) throw new Error(`Invalid referential id: ${id}`);
  return [`${REFERENTIAL_PREFIX}${id}`, `${REFERENTIAL_PREFIX}${id}-b`];
}

interface Entry {
  name: string;
  handle: BaseHandle;
  store: NeuroneDBStorage;
  users: number;
  pinned: boolean;
  /** Settles when the base is free to close (no user left). */
  idle: Promise<void>;
  setIdle: () => void;
}

export interface NeuroneDBPool extends StorageAdapter {
  /**
   * Runs `fn` with the dossier's base itself (data the StorageAdapter does not carry: imported mass data,
   * queries), once the writes asked so far have reached it: a read sees them.
   */
  withBase<T>(dossierId: DossierId, fn: (base: BaseHandle) => Promise<T>): Promise<T>;
  /**
   * Re-encrypts every dossier's base under a new key (a new base each, the old one deleted once the copy
   * is done). Refused before a copy that the storage left cannot hold (StorageFullError). Interrupted,
   * it leaves the dossiers copied under the new key and the others under the old one, all readable; a
   * new call resumes with the ones left. Referentials' bases are copied too, after the dossiers';
   * refused before any copy if one of them is open in another tab (ReferentialBusyError), and so is
   * a dossier's base (DossierBusyError). `onProgress`: the bases copied, out of those to copy.
   */
  rekey(oldKey: Uint8Array | null, newKey: Uint8Array | null, onProgress?: (done: number, total: number) => void): Promise<void>;
  /**
   * The check `rekey` makes before any copy, alone: ReferentialBusyError when a referential to copy
   * (to encrypt, or to decrypt with `oldKey`) is open in another tab, DossierBusyError for a dossier's
   * base; nothing written. Lets the encryption refuse before it migrates anything else, its new key
   * not made yet.
   */
  checkFree(oldKey: Uint8Array | null, encrypt: boolean): Promise<void>;
  /** Closes every open base (tests, shutdown). */
  closeAll(): Promise<void>;
  /**
   * Deletes the bases of dossiers that no longer exist (left by an interrupted deletion, or made by a
   * late read before `exists` guarded it), referential bases without a record, and referential records
   * without a base. Bases still open are left.
   */
  sweepOrphans(): Promise<string[]>;
  /**
   * Runs `fn` with a referential's base, opened shared with the other tabs. The base stays open while a
   * `fn` runs, then until `referentialIdleMs` without a read (or `closeIdleReferentials`); a read
   * opens it again (its id sets are made again: they live on the open base). The handle is valid for
   * the time of `fn` only. ReferentialAbsentError when it has no record.
   */
  withReferential<T>(id: string, fn: (base: BaseHandle) => Promise<T>): Promise<T>;
  /**
   * Closes now every referential's base that no read is using (the tab goes to the background): the
   * other tabs can then delete, replace or re-encrypt it. A base in use closes after its read, with
   * the idle delay.
   */
  closeIdleReferentials(): Promise<void>;
  /**
   * Keeps a referential's base open past the idle delay while it is held (its DataLake's page shown): no
   * reopening, and its caches and id sets kept, between two reads. Opens nothing by itself (the next read
   * does). `closeIdleReferentials` (the tab in the background) and a forced close still close it. Returns
   * the release, to call once; the idle delay starts again when the last hold ends.
   */
  holdReferential(id: string): () => void;
  /**
   * Makes a referential: its base first (opened, kept open), then its record through `record`. Failed,
   * neither is left.
   */
  createReferential(id: string, record: (rec: Required<Omit<ReferentialRecord, 'stale'>>) => Promise<void>): Promise<void>;
  /**
   * Closes a referential's base in this tab, then deletes it (both names) and its record. Refused
   * (ReferentialBusyError), nothing deleted, while another tab holds it: a base deleted under a tab that
   * reads it would be left half gone.
   */
  dropReferential(id: string): Promise<void>;
  /**
   * A referential's rows replaced by what `fill` writes into a new base (its other name), opened alone:
   * the record moves to it once filled, and the old base goes. Refused (ReferentialBusyError) while
   * another tab holds the referential; `fill` failed, the new base goes and the old one stays as it was.
   */
  replaceReferential(id: string, fill: (base: BaseHandle) => Promise<void>): Promise<void>;
  /**
   * Recovery of a referential whose base cannot be read (CORRUPT), as recoverDossier does for a dossier:
   * its raw copy made (`<base>-cassee`), then what is readable recovered into its other base name; the
   * record still points to the broken base. Refused (BUSY) while another tab holds it.
   */
  recoverReferential(id: string, onProgress?: RecoveryProgress): Promise<RecoveryReport>;
  /** The referential moves to its recovered base; the broken one goes (its raw copy stays). */
  keepRecoveredReferential(id: string): Promise<void>;
  /** The recovered base goes; the referential stays on its broken base. */
  discardRecoveredReferential(id: string): Promise<void>;
  /** `fn` is called with the id of a referential whose leading tab changed (its id sets are gone). */
  onReferentialLeader(fn: (id: string) => void): () => void;
  /**
   * `fn` is called with the id of a dossier whose open base refused a read in withBase as damaged
   * (CORRUPT): a base that opened, a block of it read later (its DataLake). Not for a base that does
   * not open: that one fails the opening.
   */
  onCorrupt(fn: (dossierId: DossierId) => void): () => void;
  /**
   * Recovery of a dossier whose base cannot be read (CORRUPT), closed: its raw copy made first
   * (`<base>-cassee`, replacing an earlier one), then what is readable of it recovered into the
   * dossier's other base name. The dossier still uses its broken base: `keepRecovered` moves it to the
   * recovered one, `discardRecovered` deletes that. docs/corrupt-recuperation-v1.md §7.
   */
  recoverDossier(dossierId: DossierId, onProgress?: RecoveryProgress): Promise<RecoveryReport>;
  /** The dossier moves to its recovered base; the broken one goes (its raw copy stays). */
  keepRecovered(dossierId: DossierId): Promise<void>;
  /** The recovered base goes; the dossier stays on its broken base. */
  discardRecovered(dossierId: DossierId): Promise<void>;
  /**
   * In place of a recovery (S6 of docs/corrupt-recuperation-v1.md): an empty base, ready, at the dossier's
   * other base name (what a recovery wrote there replaced); the raw copy of the broken base made first if
   * there is none. `keepRecovered` moves the dossier to it, its graph then written from its Y.Doc.
   */
  emptyRecovered(dossierId: DossierId): Promise<void>;
}

/** A referential asked for that has no record (deleted, or never made). */
export class ReferentialAbsentError extends Error {
  readonly code = 'ABSENT';
  constructor(id: string) {
    super(`No such referential: ${id}`);
  }
}

/** A base asked for a dossier that does not exist (deleted): none is made. */
export class DossierAbsentError extends Error {
  readonly code = 'ABSENT';
  constructor(dossierId: string) {
    super(`No such dossier: ${dossierId}`);
  }
}

/** A copy refused before it starts (a re-encryption, a dossier's move): the storage left would not hold it. Nothing was written. */
export class StorageFullError extends Error {
  readonly code = 'QUOTA';
  readonly neededBytes: number;
  readonly freeBytes: number;
  constructor(neededBytes: number, freeBytes: number) {
    super(`Not enough storage to copy a dossier: ${Math.ceil(neededBytes / 2 ** 20)} MiB needed, ${Math.floor(freeBytes / 2 ** 20)} MiB free`);
    this.neededBytes = neededBytes;
    this.freeBytes = freeBytes;
  }
}

/**
 * A re-encryption refused before any copy: a referential's base is open in another tab, and a base
 * cannot change key under it (D7 of docs/datalake-commun-v1.md). Nothing was written. Also a deletion or
 * a replacement of a referential refused for the same reason, nothing deleted.
 */
export class ReferentialBusyError extends Error {
  readonly code = 'REFERENTIAL_BUSY';
  readonly referentialId: string;
  constructor(referentialId: string) {
    super(`Referential ${referentialId} is open in another tab: close the other ZeroNeurone tabs`);
    this.referentialId = referentialId;
  }
}

/** A dossier's base another tab holds: a re-encryption cannot copy it (nothing copied, or the copy stops there). */
export class DossierBusyError extends Error {
  readonly code = 'DOSSIER_BUSY';
  readonly dossierId: DossierId;
  constructor(dossierId: DossierId) {
    super(`Dossier ${dossierId} is open in another tab: close the other ZeroNeurone tabs`);
    this.dossierId = dossierId;
  }
}

/** A base's copy that does not hold every row of the source: the copy is dropped, the source kept. */
export class CopyIncompleteError extends Error {
  readonly code = 'COPY_INCOMPLETE';
  constructor(collection: string, copied: number, expected: number) {
    super(`Copy incomplete: ${collection} ${copied}/${expected} rows; the base is kept as it was`);
  }
}

const isBusy = (err: unknown) => (err as { code?: unknown } | null)?.code === 'BUSY';

/** Room kept beyond a base's size for its copy (indexes rebuilt, manifests, the journal). */
const COPY_MARGIN = 1.1;
const COPY_SLACK_BYTES = 64 * 2 ** 20;

/** The storage a copy of `bytes` needs left free: the copy, a margin, and room for the rest of ZN meanwhile. */
export function roomForCopy(bytes: number): number {
  return bytes * COPY_MARGIN + COPY_SLACK_BYTES;
}

export function createNeuroneDBPool(opts: PoolOptions): NeuroneDBPool {
  const entries = new Map<DossierId, Entry>();
  const opening = new Map<DossierId, Promise<Entry>>();
  /** Bases being closed: a new opening of the same base waits for it (otherwise BUSY). */
  const closing = new Map<DossierId, Promise<void>>();
  /**
   * Dossiers whose base a re-encryption is checking or copying: no opening of this tab starts meanwhile
   * (it waits, outside `opening`, so that closing the base for the copy never waits for it).
   */
  const copying = new Map<DossierId, Promise<void>>();
  type Listener = (table: TableName, rows: number) => void;
  const listeners = new Set<Listener>();
  /** The keys of the last re-encryption, for the rest of the session (the encryption state may lag). */
  let rekeyed: { key: Uint8Array | null; old: Uint8Array | null } | null = null;
  /** Referential bases open in this tab, by id (kept for the session); and those being opened. */
  const refs = new Map<string, BaseHandle>();
  const refOpening = new Map<string, Promise<BaseHandle>>();
  /** Referential bases being closed (idle): a new opening, or a forced close, waits for it (otherwise BUSY). */
  const refClosing = new Map<string, Promise<void>>();
  /** Reads running on each referential (counted from before their base is open), and its idle timer. */
  const refUsers = new Map<string, number>();
  const refTimers = new Map<string, ReturnType<typeof setTimeout>>();
  /** Holds on each referential (holdReferential): no idle close while there is one. */
  const refHolds = new Map<string, number>();
  const idleMs = opts.referentialIdleMs ?? REFERENTIAL_IDLE_MS;
  /** Settles when the re-encryption running ends: no referential base opens meanwhile. */
  let refPause: Promise<void> | null = null;
  const leaderListeners = new Set<(id: string) => void>();
  const corruptListeners = new Set<(dossierId: DossierId) => void>();

  function clearIdle(id: string): void {
    const timer = refTimers.get(id);
    if (timer !== undefined) clearTimeout(timer);
    refTimers.delete(id);
  }

  /** (Re)starts the delay after which an open, unused referential base closes (none when the tab is hidden). */
  function armIdle(id: string): void {
    clearIdle(id);
    const hidden = typeof document !== 'undefined' && document.visibilityState === 'hidden';
    // A hold keeps it open while the tab is in front only
    if (!refs.has(id) || (refUsers.get(id) ?? 0) > 0 || (!hidden && (refHolds.get(id) ?? 0) > 0)) return;
    const timer = setTimeout(() => {
      refTimers.delete(id);
      void closeIfIdle(id);
    }, hidden ? 0 : idleMs);
    (timer as { unref?: () => void }).unref?.();
    refTimers.set(id, timer);
  }

  /** Closes the base unless a read uses it, or it is being opened (its reads count before that). */
  function closeIfIdle(id: string): Promise<void> {
    const handle = refs.get(id);
    if (!handle || (refUsers.get(id) ?? 0) > 0 || refOpening.has(id)) return refClosing.get(id) ?? Promise.resolve();
    clearIdle(id);
    return startClose(id, handle);
  }

  /** The base leaves `refs` at once, so that no read takes it; closed, it is no longer in `refClosing`. */
  function startClose(id: string, handle: BaseHandle): Promise<void> {
    refs.delete(id);
    const closed: Promise<void> = Promise.resolve()
      .then(() => handle.close())
      .catch((err: unknown) => console.warn('[ZN] Referential base not closed', id, err))
      .finally(() => {
        if (refClosing.get(id) === closed) refClosing.delete(id);
      });
    refClosing.set(id, closed);
    return closed;
  }

  async function lendReferential<T>(id: string, fn: (base: BaseHandle) => Promise<T>): Promise<T> {
    refUsers.set(id, (refUsers.get(id) ?? 0) + 1);
    clearIdle(id);
    try {
      // A write to the elements marks the statistics stale (lakeStatsDoc.ts)
      return await fn(staleOnWrite(await openReferential(id)));
    } finally {
      const left = (refUsers.get(id) ?? 1) - 1;
      if (left > 0) refUsers.set(id, left);
      else {
        refUsers.delete(id);
        armIdle(id);
      }
    }
  }

  function keepReferential(id: string, handle: BaseHandle): void {
    refs.set(id, handle);
    armIdle(id);
    const watch = (handle as { onLeaderChange?: (cb: () => void) => () => void }).onLeaderChange;
    watch?.call(handle, () => {
      for (const fn of leaderListeners) {
        try {
          fn(id);
        } catch (err) {
          console.warn('[ZN] Referential leader listener failed', id, err);
        }
      }
    });
  }

  async function openReferential(id: string): Promise<BaseHandle> {
    for (;;) {
      if (refPause) await refPause;
      else if (refClosing.has(id)) await refClosing.get(id);
      else break;
    }
    const held = refs.get(id);
    if (held) return held;
    let pending = refOpening.get(id);
    if (!pending) {
      pending = (async () => {
        const rec = (await opts.referentials?.all())?.find((ref) => ref.id === id);
        if (!rec) throw new ReferentialAbsentError(id);
        const handle = await opts.factory.open(rec.base, await keyFor(rec.encrypted), undefined, { shared: true });
        keepReferential(id, handle);
        return handle;
      })().finally(() => refOpening.delete(id));
      refOpening.set(id, pending);
    }
    return pending;
  }

  async function closeReferential(id: string): Promise<void> {
    clearIdle(id);
    await refOpening.get(id)?.catch(() => {});
    await refClosing.get(id);
    const handle = refs.get(id);
    if (handle) await startClose(id, handle);
  }

  /** Closes this tab's referential bases whoever reads them (a re-encryption, a deletion): no timer is left. */
  async function closeReferentials(): Promise<void> {
    for (const id of new Set([...refs.keys(), ...refOpening.keys(), ...refClosing.keys()])) {
      await closeReferential(id).catch((err) => console.warn('[ZN] Referential base not closed', id, err));
    }
  }

  /** The key that opens a base, from what its marker says (an interrupted re-encryption mixes both). */
  async function keyFor(encrypted: boolean | undefined): Promise<Uint8Array | null> {
    const current = rekeyed ? rekeyed.key : await opts.key();
    if (encrypted === undefined || encrypted === (current !== null)) return current;
    if (!encrypted) return null;
    const old = rekeyed?.old ?? null;
    if (old === null) throw new Error('Encrypted dossier base, and no key for it');
    return old;
  }

  /** Throws StorageFullError unless the storage left holds a whole copy of this base (when both are known). */
  async function roomFor(base: string): Promise<void> {
    const needed = await opts.factory.size?.(base);
    const free = await opts.free?.();
    if (needed !== undefined && free !== undefined && free !== null && free < roomForCopy(needed)) {
      throw new StorageFullError(roomForCopy(needed), free);
    }
  }

  async function openEntry(dossierId: DossierId, onStep?: (step: OpeningStep) => void): Promise<Entry> {
    const closed = closing.get(dossierId);
    if (closed) {
      onStep?.({ step: 'closing' });
      await closed;
    }
    onStep?.({ step: 'base' });
    let name = await opts.markers.get(dossierId);
    const key = await keyFor(name === null ? undefined : await opts.markers.encrypted(dossierId));
    let handle: BaseHandle;
    if (name === null) {
      if (opts.exists && !(await opts.exists(dossierId))) throw new DossierAbsentError(dossierId);
      name = baseNames(dossierId)[0];
      await opts.factory.delete(name); // what an interrupted first use left there
      handle = await opts.factory.open(name, key, onStep);
      try {
        await prepareNeuroneDBStorage(handle, { dedicated: true, onStep });
        await opts.adopt?.(dossierId, handle, onStep);
        await opts.markers.set(dossierId, name, key !== null);
      } catch (err) {
        await handle.close();
        throw err;
      }
      // Failing here leaves a stale copy behind, not a loss: the marker already points to the base
      await opts.adopted?.(dossierId).catch((err) => console.warn('[ZN] Rows left in Dexie after their move', dossierId, err));
    } else {
      handle = await opts.factory.open(name, key, onStep);
      try {
        // Tables added since the base was made; an earlier row format rewritten, if the storage holds it
        await prepareNeuroneDBStorage(handle, { room: () => roomFor(name!), dedicated: true, onStep });
      } catch (err) {
        await handle.close();
        throw err;
      }
    }
    // Counts kept from the last closing are stale as soon as the base can be written
    await opts.markers.setCounts(dossierId, null);
    const store = createNeuroneDBStorage(handle, { dedicated: true });
    store.onInsert((table, rows) => listeners.forEach((l) => l(table, rows)));
    let setIdle!: () => void;
    const idle = new Promise<void>((r) => (setIdle = r));
    const entry: Entry = { name, handle, store, users: 0, pinned: false, idle, setIdle };
    entries.set(dossierId, entry);
    return entry;
  }

  /** `onStep`: what the opening does, when this call is the one that opens the base. */
  async function acquire(dossierId: DossierId, onStep?: (step: OpeningStep) => void): Promise<Entry> {
    let entry = entries.get(dossierId);
    // Checked or copied by a re-encryption: opened once it is done, from the base the record then names
    while (entry === undefined && !opening.has(dossierId) && copying.has(dossierId)) {
      await copying.get(dossierId);
      entry = entries.get(dossierId);
    }
    if (entry === undefined) {
      let pending = opening.get(dossierId);
      if (pending === undefined) {
        pending = openEntry(dossierId, onStep).finally(() => opening.delete(dossierId));
        opening.set(dossierId, pending);
      }
      entry = await pending;
    }
    entry.users++;
    return entry;
  }

  async function closeEntry(dossierId: DossierId, entry: Entry): Promise<void> {
    entries.delete(dossierId);
    const done = (async () => {
      try {
        const t = await entry.store.totals();
        const lake = (await entry.handle.stats()).collections[IMPORTED_ELEMENTS]?.docs ?? 0;
        await opts.markers.setCounts(dossierId, { elements: t.elements, links: t.links, lake });
      } catch (err) {
        console.warn('[ZN] Counts not kept for', dossierId, err);
      } finally {
        entry.setIdle();
        await entry.handle.close();
      }
    })();
    closing.set(dossierId, done);
    try {
      await done;
    } finally {
      if (closing.get(dossierId) === done) closing.delete(dossierId);
    }
  }

  async function release(dossierId: DossierId, entry: Entry): Promise<void> {
    entry.users--;
    if (entry.users === 0 && !entry.pinned) await closeEntry(dossierId, entry);
  }

  /** Runs `fn` with the dossier's base open; closes it after, unless someone else still uses it. */
  async function using<T>(dossierId: DossierId, fn: (store: StorageAdapter) => Promise<T>): Promise<T> {
    const entry = await acquire(dossierId);
    try {
      return await fn(entry.store);
    } finally {
      await release(dossierId, entry);
    }
  }

  /** Waits until no operation uses the dossier's base, then closes it. */
  async function shut(dossierId: DossierId): Promise<void> {
    const pending = opening.get(dossierId);
    if (pending) await pending.catch(() => {});
    const entry = entries.get(dossierId);
    if (entry === undefined) {
      // Closed already, or still closing (out of `entries` before its base is): free once that is done
      await closing.get(dossierId);
      return;
    }
    entry.pinned = false;
    if (entry.users > 0) {
      // release() closes it once the last user is done. Its own idle, made at its opening: every caller
      // waiting for it is woken (a new promise per call left the earlier callers waiting for ever).
      // Idle is said before the base is closed, so its closing is awaited too (a copy opening it right
      // after would find it held)
      await entry.idle;
      await closing.get(dossierId);
      return;
    }
    await closeEntry(dossierId, entry);
  }

  /**
   * Copies every collection of `source` into `target`, as declared (with its indexes), each one empty
   * in `target`, so copied by bulk load (segments written at once, no delta, no flushes). `skip`: a
   * collection the target already has.
   */
  async function copyCollections(source: BaseHandle, target: BaseHandle, skip?: string): Promise<void> {
    const copied: string[] = [];
    for (const info of await source.collections()) {
      if (info.name === skip) continue;
      await declareCollection(target, info);
      const load = await target.bulkLoad(info.name, { edges: info.edges });
      try {
        for await (const docs of source.exportCollection(info.name, { batch: 5000 })) await load.add(docs);
        await load.commit();
      } catch (err) {
        await load.abort().catch(() => {});
        throw err;
      }
      copied.push(info.name);
    }
    // Every row there before the source goes: a copy short of one throws, the caller drops it and keeps the source
    const [from, to] = await Promise.all([source.stats(), target.stats()]);
    for (const name of copied) {
      const expected = from.collections[name]?.docs ?? 0;
      const got = to.collections[name]?.docs ?? 0;
      if (got !== expected) throw new CopyIncompleteError(name, got, expected);
    }
  }

  /** The key that opened a base before a re-encryption, from what its record says. */
  const sourceKey = (encrypted: boolean | undefined, oldKey: Uint8Array | null, newKey: Uint8Array | null) =>
    encrypted === undefined ? oldKey : encrypted ? (oldKey ?? newKey) : null;

  /**
   * Copies a referential's base, opened by `source` (closed here), under the new key (into its other
   * name), then the record points to the copy and the old base goes.
   */
  async function rekeyReferential(ref: ReferentialRecord, source: BaseHandle, newKey: Uint8Array | null): Promise<void> {
    const [first, second] = referentialBaseNames(ref.id);
    const to = ref.base === first ? second : first;
    let copied = false;
    try {
      try {
        await opts.factory.delete(to); // what an interrupted copy left there
        await roomFor(ref.base);
        const target = await opts.factory.open(to, newKey);
        try {
          // No working graph in a referential's base: its collections only, as they are
          await copyCollections(source, target);
        } finally {
          await target.close();
        }
      } finally {
        await source.close();
      }
      await opts.referentials!.setBase(ref.id, to, newKey !== null, ref.base);
      copied = true;
    } finally {
      if (!copied) await opts.factory.delete(to).catch((err) => console.warn('[ZN] Partial copy left', to, err));
    }
    await opts.factory.delete(ref.base);
    await opts.referentials!.clearStale?.(ref.id);
  }

  /**
   * Deletes the base a re-encryption or a replacement left behind when cut short between its new base's
   * record and the old one's deletion (recorded `stale`: an unencrypted copy, after encryption was turned
   * on). Held by a tab: kept for the next sweep.
   */
  /** The dossier's base (closed: a base open in this tab reads fine) and its other name. */
  async function recoveryNames(dossierId: DossierId): Promise<{ name: string; other: string }> {
    if (entries.has(dossierId) || opening.has(dossierId)) throw new Error(`Dossier base open: ${dossierId}`);
    const name = await opts.markers.get(dossierId);
    if (name === null) throw new DossierAbsentError(dossierId);
    const [first, second] = baseNames(dossierId);
    return { name, other: name === first ? second : first };
  }

  async function dropStale(stale: string | undefined, current: string, cleared: () => Promise<void> | undefined, deleted: string[]): Promise<void> {
    if (stale === undefined || stale === current) return;
    try {
      await opts.factory.delete(stale);
      deleted.push(stale);
      await cleared();
    } catch (err) {
      console.warn('[ZN] Replaced base kept', stale, err);
    }
  }

  /** Deletes referential bases that have no record, and records whose base is gone (with their attachments and copies). */
  async function sweepReferentials(names: string[]): Promise<string[]> {
    const registry = opts.referentials;
    if (!registry) return [];
    const present = new Set(names);
    const kept = new Set<string>();
    const deleted: string[] = [];
    // A listing without any base may be a failed one (NeuroneDB lists nothing when it cannot read its
    // folder): no record is removed on it
    for (const ref of names.length === 0 ? [] : await registry.all()) {
      if (present.has(ref.base) || (await opts.factory.list()).includes(ref.base)) {
        for (const n of referentialBaseNames(ref.id)) kept.add(n);
        await dropStale(ref.stale, ref.base, () => registry.clearStale?.(ref.id), deleted);
        continue;
      }
      await registry.remove(ref.id).catch((err) => console.warn('[ZN] Referential record kept', ref.id, err));
    }
    for (const name of names) {
      if (!name.startsWith(REFERENTIAL_PREFIX) || kept.has(name) || deleted.includes(name)) continue;
      // A safety copy goes with its base: kept while that one is
      const of = opts.factory.backupOf?.(name) ?? null;
      if (of !== null && kept.has(of)) continue;
      // Read again: a referential recorded meanwhile keeps its base
      const id = (of ?? name).slice(REFERENTIAL_PREFIX.length).replace(/-b$/, '');
      if ((await registry.all()).some((ref) => ref.id === id)) continue;
      try {
        // Open in a tab (being made, or used): refused, kept
        await opts.factory.delete(name);
        deleted.push(name);
      } catch (err) {
        console.warn('[ZN] Orphan referential base kept', name, err);
      }
    }
    return deleted;
  }

  /** Elements or links of a closed dossier, from the counts kept at its closing: no base opened. */
  async function keptCount(dossierId: DossierId, table: TableName): Promise<number | null> {
    if ((table !== 'elements' && table !== 'links') || entries.has(dossierId) || opening.has(dossierId)) return null;
    return (await opts.markers.counts(dossierId))?.[table] ?? null;
  }

  function dossier(dossierId: DossierId): DossierStorage {
    const forward = <T extends object>(table: TableName, pick: (d: DossierStorage) => T): T =>
      new Proxy({} as T, {
        get: (_, method) => async (...args: unknown[]) => {
          if (method === 'count') {
            const kept = await keptCount(dossierId, table);
            if (kept !== null) return kept;
          }
          return using(dossierId, async (store) => {
            const part = pick(store.dossier(dossierId)) as Record<PropertyKey, (...a: unknown[]) => unknown>;
            return part[method](...args);
          });
        },
      });
    const tables = Object.fromEntries(TABLE_NAMES.map((name) => [name, forward(name, (d) => d[name])]));
    return {
      id: dossierId,
      ...(tables as Pick<DossierStorage, TableName>),
      write: (batch) => using(dossierId, (store) => store.dossier(dossierId).write(batch)),
      clear: () => using(dossierId, (store) => store.dossier(dossierId).clear()),
      erase: () => using(dossierId, (store) => store.dossier(dossierId).erase()),
    };
  }

  /**
   * The raw copies a recovery left of the dossier's broken base (BROKEN_COPY): gone with the dossier,
   * and at a re-encryption (else readable under the old key). Kept otherwise, for a later look.
   * Failed (a copy taken), it is left to sweepOrphans.
   */
  async function dropBrokenCopies(dossierId: DossierId): Promise<void> {
    for (const n of baseNames(dossierId)) await opts.factory.delete(n + BROKEN_COPY).catch((err) => console.warn('[ZN] Broken copy left', n + BROKEN_COPY, err));
  }

  async function deleteDossier(dossierId: DossierId): Promise<void> {
    await shut(dossierId);
    await closing.get(dossierId);
    const name = await opts.markers.get(dossierId);
    if (name !== null) {
      await opts.factory.delete(name);
      await opts.markers.setCounts(dossierId, null);
      await opts.markers.set(dossierId, null);
    }
    await dropBrokenCopies(dossierId);
    await opts.forget?.(dossierId);
    // Its attachments to referentials and its copies' records; the referentials themselves stay
    await opts.referentials?.forgetDossier(dossierId);
  }

  const pool: NeuroneDBPool = {
    dossier,
    queries: (dossierId) => ({
      neighbors: (id, o) => using(dossierId, (store) => store.queries(dossierId).neighbors(id, o)),
      path: (a, b, o) => using(dossierId, (store) => store.queries(dossierId).path(a, b, o)),
      search: (text, o) => using(dossierId, (store) => store.queries(dossierId).search(text, o)),
    }),
    insertByDossier: (rows) => insertGrouped(pool, rows),
    deleteDossier,
    async sweepOrphans() {
      // Bases listed first: one made after (by a dossier created meanwhile) is not seen
      const listed = await opts.factory.list();
      const deleted = await sweepReferentials(listed);
      if (!opts.exists) return deleted;
      // Dossier bases only (a referential's, `znref-…`, does not start with `zn-`)
      const names = listed.filter((n) => n.startsWith('zn-'));
      const kept = new Set<string>();
      for (const { dossierId, base, stale } of await opts.markers.all()) {
        if (await opts.exists(dossierId)) {
          for (const n of baseNames(dossierId)) kept.add(n);
          await dropStale(stale, base, () => opts.markers.clearStale?.(dossierId), deleted);
        } else if (!entries.has(dossierId)) {
          // Its marker too, and its rows left in Dexie (forget)
          await deleteDossier(dossierId).then(() => deleted.push(...baseNames(dossierId)), (err) => console.warn('[ZN] Orphan base kept', dossierId, err));
        }
      }
      for (const name of names) {
        if (kept.has(name) || deleted.includes(name)) continue;
        // A safety copy goes with its base: kept while that one is
        const of = opts.factory.backupOf?.(name) ?? null;
        if (of !== null && kept.has(of)) continue;
        const stem = of ?? name;
        // A dossier id is in the name (zn-<id>, or zn-<id>-b), unless it was hashed
        const id = stem.replace(/^zn-/, '').replace(/-b$/, '') as DossierId;
        if (!stem.startsWith('zn-x') && (await opts.exists(id))) continue;
        if ([...entries.values()].some((e) => e.name === name || e.name === stem)) continue;
        try {
          await opts.factory.delete(name);
          deleted.push(name);
        } catch (err) {
          console.warn('[ZN] Orphan base kept', name, err);
        }
      }
      return deleted;
    },
    async clear() {
      await closeReferentials();
      for (const { dossierId } of await opts.markers.all()) await deleteDossier(dossierId);
      // Bases no dossier or referential points to any more (an interrupted deletion), and every
      // referential's base
      for (const name of await opts.factory.list()) if (name.startsWith('zn-') || name.startsWith(REFERENTIAL_PREFIX)) await opts.factory.delete(name);
      await opts.forget?.(null);
      await opts.referentials?.clear();
    },
    async totals() {
      const out = Object.fromEntries(TABLE_NAMES.map((name) => [name, 0])) as Record<TableName, number>;
      for (const { dossierId } of await opts.markers.all()) {
        let t: Partial<Record<TableName, number>>;
        try {
          t = await using(dossierId, (store) => store.totals());
        } catch (err) {
          // Open in another tab: its elements and links when it last closed
          const last = (err as { code?: unknown } | null)?.code === 'BUSY' ? await opts.markers.lastCounts?.(dossierId) : null;
          if (!last) throw err;
          t = { elements: last.elements, links: last.links };
        }
        for (const name of TABLE_NAMES) out[name] += t[name] ?? 0;
      }
      return out;
    },
    onInsert(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    using: (dossierId, fn) => using(dossierId, () => fn()),
    async hold(dossierId) {
      const entry = await acquire(dossierId);
      let released = false;
      return async () => {
        if (released) return;
        released = true;
        await release(dossierId, entry);
      };
    },
    async pin(dossierId, onStep) {
      const entry = await acquire(dossierId, onStep);
      entry.pinned = true;
      entry.users--;
    },
    unpin: (dossierId) => shut(dossierId),
    async recoverDossier(dossierId, onProgress) {
      const { copy, recover } = opts.factory;
      if (copy === undefined || recover === undefined) throw new Error('Recovery not available');
      const { name, other } = await recoveryNames(dossierId);
      const key = await keyFor(await opts.markers.encrypted(dossierId));
      const broken = name + BROKEN_COPY;
      await opts.factory.delete(broken); // an earlier copy: of the same broken base, never written since
      await opts.factory.delete(other); // what an interrupted recovery left there
      await roomFor(name);
      await copy(name, broken);
      try {
        return await recover(broken, other, key, onProgress);
      } catch (err) {
        await opts.factory.delete(other).catch((e) => console.warn('[ZN] Recovered base left', other, e));
        throw err;
      }
    },
    async keepRecovered(dossierId) {
      const { name, other } = await recoveryNames(dossierId);
      if (!(await opts.factory.list()).includes(other)) throw new Error(`No recovered base for ${dossierId}`);
      const key = await keyFor(await opts.markers.encrypted(dossierId));
      // The marker moves first, the broken base recorded as replaced: deleted next, or by sweepOrphans
      await opts.markers.set(dossierId, other, key !== null, name);
      await dropStale(name, other, () => opts.markers.clearStale?.(dossierId), []);
    },
    async discardRecovered(dossierId) {
      const { other } = await recoveryNames(dossierId);
      await opts.factory.delete(other);
    },
    async emptyRecovered(dossierId) {
      const { copy } = opts.factory;
      if (copy === undefined) throw new Error('Recovery not available');
      const { name, other } = await recoveryNames(dossierId);
      const key = await keyFor(await opts.markers.encrypted(dossierId));
      const broken = name + BROKEN_COPY;
      if (!(await opts.factory.list()).includes(broken)) {
        await roomFor(name);
        await copy(name, broken);
      }
      await opts.factory.delete(other);
      const handle = await opts.factory.open(other, key);
      let made = false;
      try {
        await prepareNeuroneDBStorage(handle, { dedicated: true });
        made = true;
      } finally {
        await handle.close();
        if (!made) await opts.factory.delete(other).catch((e) => console.warn('[ZN] Empty base left', other, e));
      }
    },
    async rekey(oldKey, newKey, onProgress) {
      await withReferentialsClosed(() => rekeyAll(oldKey, newKey, onProgress));
    },
    async checkFree(oldKey, encrypt) {
      const keyOf = (e: boolean | undefined) => sourceKey(e, oldKey, null);
      await withReferentialsClosed(async () => (await holdReferentials(encrypt, keyOf)).release());
      await checkDossiersFree(encrypt, keyOf);
    },
    async withReferential(id, fn) {
      return lendReferential(id, fn);
    },
    holdReferential(id) {
      refHolds.set(id, (refHolds.get(id) ?? 0) + 1);
      clearIdle(id);
      let held = true;
      return () => {
        if (!held) return;
        held = false;
        const left = (refHolds.get(id) ?? 1) - 1;
        if (left > 0) refHolds.set(id, left);
        else {
          refHolds.delete(id);
          armIdle(id);
        }
      };
    },
    async closeIdleReferentials() {
      await Promise.all([...new Set([...refs.keys(), ...refClosing.keys()])].map((id) => closeIfIdle(id)));
    },
    async createReferential(id, record) {
      if (!opts.referentials) throw new Error('No referential registry');
      while (refPause) await refPause;
      const [first, second] = referentialBaseNames(id);
      const key = await keyFor(undefined);
      let handle: BaseHandle | null = null;
      try {
        handle = await opts.factory.open(first, key, undefined, { shared: true });
        await record({ id, base: first, encrypted: key !== null });
        keepReferential(id, handle);
      } catch (err) {
        await handle?.close();
        await opts.referentials.remove(id).catch(() => {});
        for (const name of [first, second]) await opts.factory.delete(name).catch((e) => console.warn('[ZN] Referential base left', name, e));
        throw err;
      }
    },
    async recoverReferential(id, onProgress) {
      const { copy, recover } = opts.factory;
      if (copy === undefined || recover === undefined) throw new Error('Recovery not available');
      let report!: RecoveryReport;
      await withReferentialsClosed(async () => {
        const { rec, other } = await referentialRecoveryNames(id);
        const broken = rec.base + BROKEN_COPY;
        await opts.factory.delete(broken); // an earlier copy: of the same broken base, never written since
        await opts.factory.delete(other); // what an interrupted recovery left there
        await roomFor(rec.base);
        await copy(rec.base, broken);
        try {
          report = await recover(broken, other, await keyFor(rec.encrypted), onProgress);
        } catch (err) {
          await opts.factory.delete(other).catch((e) => console.warn('[ZN] Recovered base left', other, e));
          throw err;
        }
      });
      return report;
    },
    async keepRecoveredReferential(id) {
      await withReferentialsClosed(async () => {
        const { rec, other } = await referentialRecoveryNames(id);
        if (!(await opts.factory.list()).includes(other)) throw new Error(`No recovered base for ${id}`);
        // Rows may be missing from the recovered base: its statistics (copied with it) are no longer to be trusted
        const recovered = await opts.factory.open(other, await keyFor(rec.encrypted), undefined, { shared: true });
        try {
          await markStatsStale(recovered);
        } finally {
          await Promise.resolve(recovered.close()).catch(() => {});
        }
        // The record moves first, the broken base recorded as replaced: deleted next, or by sweepOrphans
        await opts.referentials!.setBase(id, other, (await keyFor(rec.encrypted)) !== null, rec.base);
        await opts.factory.delete(rec.base).then(
          () => opts.referentials!.clearStale?.(id),
          (e: unknown) => console.warn('[ZN] Broken referential base left', rec.base, e),
        );
      });
    },
    async discardRecoveredReferential(id) {
      await withReferentialsClosed(async () => {
        const { other } = await referentialRecoveryNames(id);
        await opts.factory.delete(other);
      });
    },
    async dropReferential(id) {
      await withReferentialsClosed(async () => {
        const rec = (await opts.referentials?.all())?.find((ref) => ref.id === id);
        // Opened alone once, as a check that no other tab holds it (the delete itself would go half way)
        if (rec) await (await probeReferential(rec)).close();
        const [first, second] = referentialBaseNames(id);
        // The base first: a record left without it is swept at the next start
        for (const name of [first, second]) await opts.factory.delete(name);
        await dropReferentialCopies(id);
        await opts.referentials?.remove(id);
      });
    },
    async replaceReferential(id, fill) {
      if (!opts.referentials) throw new Error('No referential registry');
      const registry = opts.referentials;
      await withReferentialsClosed(async () => {
        const rec = (await registry.all()).find((ref) => ref.id === id);
        if (!rec) throw new ReferentialAbsentError(id);
        const probe = await probeReferential(rec);
        try {
          const [first, second] = referentialBaseNames(id);
          const to = rec.base === first ? second : first;
          await opts.factory.delete(to); // what an interrupted replacement left there
          const key = await keyFor(undefined);
          const handle = await opts.factory.open(to, key);
          try {
            await fill(handle);
          } catch (err) {
            await Promise.resolve().then(() => handle.close()).catch(() => {});
            await opts.factory.delete(to).catch((e: unknown) => console.warn('[ZN] Referential base left', to, e));
            throw err;
          }
          await handle.close();
          await registry.setBase(id, to, key !== null, rec.base);
        } finally {
          await probe.close();
        }
        await opts.factory.delete(rec.base).then(
          () => registry.clearStale?.(id),
          (e: unknown) => console.warn('[ZN] Old referential base left', rec.base, e),
        );
      });
    },
    onReferentialLeader(fn) {
      leaderListeners.add(fn);
      return () => {
        leaderListeners.delete(fn);
      };
    },
    onCorrupt(fn) {
      corruptListeners.add(fn);
      return () => {
        corruptListeners.delete(fn);
      };
    },
    async withBase(dossierId, fn) {
      const entry = await acquire(dossierId);
      const tell = () => {
        for (const l of corruptListeners) l(dossierId);
      };
      // A refusal `fn` gets past flags the dossier too
      const stop = onRefusedRead((base) => {
        if (base === entry.handle) tell();
      });
      try {
        await entry.store.settled();
        return await fn(entry.handle);
      } catch (err) {
        if ((err as { code?: unknown } | null)?.code === 'CORRUPT') tell();
        throw err;
      } finally {
        stop();
        await release(dossierId, entry);
      }
    },
    async closeAll() {
      for (const dossierId of [...entries.keys()]) await shut(dossierId);
      await closeReferentials();
    },
  };

  /**
   * This tab's own referential bases closed first (else the check finds them taken), and none opened
   * again until `fn` is done.
   */
  async function withReferentialsClosed(fn: () => Promise<void>): Promise<void> {
    let endPause!: () => void;
    const pause = new Promise<void>((r) => (endPause = r));
    while (refPause) await refPause;
    refPause = pause;
    try {
      await closeReferentials();
      await fn();
    } finally {
      refPause = null;
      endPause();
    }
  }

  /** A referential's base opened alone (no other tab: ReferentialBusyError), to be closed by the caller. */
  /** A referential's record and its other base name, for its recovery. */
  async function referentialRecoveryNames(id: string): Promise<{ rec: ReferentialRecord; other: string }> {
    const rec = (await opts.referentials?.all())?.find((ref) => ref.id === id);
    if (!rec) throw new ReferentialAbsentError(id);
    const [first, second] = referentialBaseNames(id);
    return { rec, other: rec.base === first ? second : first };
  }

  /** The raw copies a recovery left of a referential's broken base: gone with it, and at a re-encryption. */
  async function dropReferentialCopies(id: string): Promise<void> {
    for (const n of referentialBaseNames(id)) await opts.factory.delete(n + BROKEN_COPY).catch((err) => console.warn('[ZN] Broken copy left', n + BROKEN_COPY, err));
  }

  async function probeReferential(rec: ReferentialRecord): Promise<BaseHandle> {
    try {
      return await opts.factory.open(rec.base, await keyFor(rec.encrypted));
    } catch (err) {
      throw isBusy(err) ? new ReferentialBusyError(rec.id) : err;
    }
  }

  /**
   * The referentials left to copy (to encrypt or to decrypt), each opened alone with the key `keyOf`
   * gives (no other tab: D7), or ReferentialBusyError with none kept open. Held open until `release`,
   * so no tab takes them meanwhile.
   */
  async function holdReferentials(encrypt: boolean, keyOf: (encrypted: boolean | undefined) => Uint8Array | null): Promise<{
    toCopy: ReferentialRecord[];
    held: Map<string, BaseHandle>;
    release: () => Promise<void>;
  }> {
    const toCopy = opts.referentials ? (await opts.referentials.all()).filter((ref) => ref.encrypted !== encrypt) : [];
    const held = new Map<string, BaseHandle>();
    const release = async () => {
      for (const [id, h] of held) {
        held.delete(id);
        await Promise.resolve()
          .then(() => h.close())
          .catch((err: unknown) => console.warn('[ZN] Referential base not closed', id, err));
      }
    };
    try {
      for (const ref of toCopy) {
        try {
          held.set(ref.id, await opts.factory.open(ref.base, keyOf(ref.encrypted)));
        } catch (err) {
          throw isBusy(err) ? new ReferentialBusyError(ref.id) : err;
        }
      }
    } catch (err) {
      await release();
      throw err;
    }
    return { toCopy, held, release };
  }

  /**
   * Throws DossierBusyError when a dossier's base left to copy (to encrypt or to decrypt) is open in
   * another tab: each one this tab does not hold is opened alone, with the key `keyOf` gives, then
   * closed. Nothing written.
   */
  async function checkDossiersFree(encrypt: boolean, keyOf: (encrypted: boolean | undefined) => Uint8Array | null): Promise<void> {
    for (const { dossierId, base, encrypted } of await opts.markers.all()) {
      if (encrypted === encrypt) continue;
      await whileCopying(dossierId, async () => {
        // Open in this tab (closed by the copy itself), or being opened before the mark: this tab's
        if (entries.has(dossierId) || opening.has(dossierId)) return;
        await closing.get(dossierId);
        const handle = await openDossierSource(dossierId, base, keyOf(encrypted));
        await handle.close();
      });
    }
  }

  /** Runs `fn` with the dossier's base marked as checked or copied: this tab's new openings of it wait for the end. */
  async function whileCopying<T>(dossierId: DossierId, fn: () => Promise<T>): Promise<T> {
    let done!: () => void;
    const mark = new Promise<void>((r) => (done = r));
    copying.set(dossierId, mark);
    try {
      return await fn();
    } finally {
      if (copying.get(dossierId) === mark) copying.delete(dossierId);
      done();
    }
  }



  /** A dossier's base opened alone, for a copy or a check: DossierBusyError when another tab holds it. */
  async function openDossierSource(dossierId: DossierId, base: string, key: Uint8Array | null): Promise<BaseHandle> {
    try {
      return await opts.factory.open(base, key);
    } catch (err) {
      throw isBusy(err) ? new DossierBusyError(dossierId) : err;
    }
  }

  async function rekeyAll(oldKey: Uint8Array | null, newKey: Uint8Array | null, onProgress?: (done: number, total: number) => void): Promise<void> {
    const encrypt = newKey !== null;
    const keyOf = (e: boolean | undefined) => sourceKey(e, oldKey, newKey);
    // Referentials left to copy: each must be free (no other tab) before anything is copied (D7). Held
    // open from here to its copy, so no tab takes it meanwhile.
    const { toCopy, held, release: releaseHeld } = await holdReferentials(encrypt, keyOf);
    // The keys before this run: back to them if it fails, so that the bases opened afterwards follow the
    // encryption state again (a new dossier's base under the key in force, not under the one tried)
    const before = rekeyed;
    let done = false;
    try {
      // Every dossier's base left to copy free as well: refused before any copy rather than stopped
      // halfway (the tab holding one may also have been opened since the encryption's own check)
      await checkDossiersFree(encrypt, keyOf);
      rekeyed = { key: newKey, old: oldKey };
      const all = await opts.markers.all();
      const total = all.filter((m) => m.encrypted !== encrypt).length + toCopy.length;
      let copies = 0;
      if (total > 0) onProgress?.(0, total);
      for (const { dossierId, base, encrypted } of all) {
        if (encrypted === encrypt) {
          // Copied already (a re-encryption resumed): its raw copies may be left by the interrupted run
          await dropBrokenCopies(dossierId);
          continue;
        }
        const wasPinned = entries.get(dossierId)?.pinned ?? false;
        const [first, second] = baseNames(dossierId);
        const to = base === first ? second : first;
        try {
          // Marked as copied before its closing: no opening of this tab starts until the copy is done
          // (then it opens the base the record names), so none takes the base from the copy
          await whileCopying(dossierId, async () => {
            await shut(dossierId);
            // The counts kept at its closing: the copy holds the same rows
            const kept = await opts.markers.counts(dossierId);
            await opts.factory.delete(to); // what an interrupted copy left there
            let copied = false;
            try {
              const source = await openDossierSource(dossierId, base, keyOf(encrypted));
              try {
                // The source in the current row format first (once, in place, its own room checked), so
                // that the new base's mark holds; then room for a whole copy of it as it now is, since the
                // old base stays until the copy is done
                await prepareNeuroneDBStorage(source, { room: () => roomFor(base), dedicated: true });
                await roomFor(base);
                const target = await opts.factory.open(to, newKey);
                try {
                  // Every collection of the base (the working graph's tables and any other, such as
                  // imported mass data), each one checked complete. The row format mark is the new
                  // base's own (META_COLLECTION, written by its preparation).
                  await prepareNeuroneDBStorage(target, { dedicated: true });
                  await copyCollections(source, target, META_COLLECTION);
                } finally {
                  await target.close();
                }
              } finally {
                await source.close();
              }
              await opts.markers.set(dossierId, to, encrypt, base);
              copied = true;
            } finally {
              // Failed: the partial copy goes, the dossier stays in its base under its key
              if (!copied) await opts.factory.delete(to).catch((err) => console.warn('[ZN] Partial copy left', to, err));
            }
            // The counts kept are a cache: failing to write them back decides nothing about the copy
            if (kept) await opts.markers.setCounts(dossierId, kept).catch((err) => console.warn('[ZN] Counts not kept for', dossierId, err));
          });
        } finally {
          // Reopened once the copy is no longer marked (its opening would otherwise wait for itself)
          if (wasPinned) await pool.pin(dossierId).catch((err) => console.warn('[ZN] Dossier base not reopened', dossierId, err));
        }
        await opts.factory.delete(base);
        await opts.markers.clearStale?.(dossierId);
        await dropBrokenCopies(dossierId);
        onProgress?.(++copies, total);
      }
      for (const ref of toCopy) {
        const source = held.get(ref.id)!;
        held.delete(ref.id);
        await rekeyReferential(ref, source, newKey);
        onProgress?.(++copies, total);
      }
      // Raw copies of broken referential bases, under the old key: gone (a resumed run included)
      for (const ref of (await opts.referentials?.all()) ?? []) await dropReferentialCopies(ref.id);
      done = true;
    } finally {
      if (!done) rekeyed = before;
      await releaseHeld();
    }
  }

  return pool;
}
