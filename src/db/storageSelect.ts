import type { Table } from 'dexie';
import { storageDb } from './storageDatabase';
import { db } from './database';
import { insertGrouped, setStorage, storage, TABLE_NAMES, type DossierStorage, type OpeningStep, type StorageAdapter, type TableName } from './storage';
import type { BaseFactory, BaseHandle, Markers, NeuroneDBPool, RecoveryProgress, ReferentialRegistry } from './neuronedbPool';
import { BROKEN_COPY } from './brokenCopy';
import type { RecoveryReport } from 'neuronedb';
import { createDexieStorage } from './dexieStorage';
import { useEncryptionStore } from '../stores/encryptionStore';
import { allowMassArchives } from '../services/zipLimits';
import type { DossierId } from '../types';
import { requestPersistence } from '../utils/persistentStorage';
import { IMPORTED_META, REFERENTIAL_DOC, REFERENTIAL_NAME_MAX } from './importedData';
import { referentialOfLake } from '../utils/dataLakeTarget';
import { tracked, watchedBase } from './lakeActivity';
import { storageErrorText } from '../utils/storageErrorText';

/**
 * The data of each dossier lives in its own NeuroneDB base, once the user
 * agreed. Until then (an installation from before: rows in the Dexie tables),
 * every dossier without a base is served by Dexie, a new one too, as an earlier
 * ZN reads it (StorageMoveModal asks). The user moves them all (moveDossiers,
 * which records the agreement) or one at a time (moveDossier, which does not):
 * each one is copied into a new base, recorded in `storageBases`, and its Dexie
 * rows removed. One way: nothing goes back to Dexie. Each step is copy, then
 * marker, then cleanup, so an interruption starts over without loss. An
 * installation with nothing in Dexie has nothing to keep readable: agreed at
 * once (agreed), its dossiers go to NeuroneDB.
 *
 * Turning encryption on or off copies every base under the new key
 * (reencryptStorage, called by the encryption migration). A base that cannot
 * be opened (wrong key, no OPFS, second tab on the same dossier) is an error on
 * every read and write of that dossier.
 */

const PAGE = 5000;
/** Settings of earlier experiments (one base for every dossier), removed at start. */
const OLD_HOLDER = 'zn:storage:holder';

/**
 * The key for the bases: the DEK when encryption is on, null otherwise. Waits
 * until the encryption check is done, and while the session is locked (a base
 * opened without its key would be refused).
 */
function encryptionKey(): Promise<Uint8Array | null> {
  const read = () => {
    const s = useEncryptionStore.getState();
    if (!s.isReady) return undefined;
    if (!s.isEnabled) return null;
    return s.dek ?? undefined;
  };
  const now = read();
  if (now !== undefined) return Promise.resolve(now);
  return new Promise((resolve) => {
    const stop = useEncryptionStore.subscribe(() => {
      const key = read();
      if (key === undefined) return;
      stop();
      resolve(key);
    });
  });
}

/**
 * Whether a referential's base is encrypted, from its record: what it says when it says (a base is
 * recorded with its state at each write), else, as for opening it, the current key (encryption on).
 * The base is not opened.
 */
export async function referentialEncrypted(recorded: boolean | undefined): Promise<boolean> {
  return recorded ?? (await encryptionKey()) !== null;
}

/** The NeuroneDB client, loaded on first use. */
const engine = () => import('neuronedb').then((m) => m.NeuroneDB);


/** Suffix of the copy of a base kept while it moves to a newer NeuroneDB format. */
const BEFORE_MIGRATION = '-avant-migration';

const browserFactory: BaseFactory = {
  /**
   * Opens a base; one of an older NeuroneDB format is migrated (irreversible:
   * an older ZN can no longer open it), after a raw copy of it, refused with
   * QUOTA when the storage left cannot hold it. The copy goes once the migrated
   * base is open: the storage holds two copies only during the migration.
   */
  async open(name, key, onStep, how) {
    const NeuroneDB = await engine();
    // 128 MiB of decrypted blocks: a DataLake question over 5 M calls reads about 1 300 distinct blocks
    // (81 MiB), more than the 1 024 of NeuroneDB's 64 MiB default, which then reads them again and again
    // (docs/bench/2026-11-29-motif-e1.md: 3.3 s against 41 ms warm). The cache fills up to it as it is
    // used and is given back when the base closes: a small base costs no more.
    const cacheBytes = 128 * 2 ** 20;
    const opts = { name, cacheBytes, ...(key ? { key } : {}), ...(how?.shared ? { shared: true } : {}) };
    try {
      return (await NeuroneDB.open(opts)) as unknown as BaseHandle;
    } catch (err) {
      const e = err as { code?: unknown; info?: { upgradable?: unknown } };
      if (e?.code !== 'FORMAT' || e.info?.upgradable !== true) throw err;
      onStep?.({ step: 'upgrade' });
      const copy = name + BEFORE_MIGRATION;
      await NeuroneDB.delete(copy); // left by an interrupted migration: the base itself is still whole
      await NeuroneDB.copy(name, copy);
      const base = (await NeuroneDB.open({ ...opts, upgrade: true })) as unknown as BaseHandle;
      await NeuroneDB.delete(copy).catch((cause) => console.warn('[ZN] Copy kept after the migration', copy, cause));
      return base;
    }
  },
  async delete(name) {
    await (await engine()).delete(name);
  },
  list: async () => (await (await engine()).list()).map((b) => b.name),
  size: async (name) => (await (await engine()).list()).find((b) => b.name === name)?.bytes ?? 0,
  backupOf: (name) => {
    for (const suffix of [BEFORE_MIGRATION, BROKEN_COPY]) if (name.endsWith(suffix)) return name.slice(0, -suffix.length);
    return null;
  },
  async copy(from, to) {
    await (await engine()).copy(from, to);
  },
  async recover(from, to, key, onProgress) {
    // Rows whose id is unreadable kept under a new one: their content back (the graph's rewritten from the Y.Doc)
    return (await engine()).recover(from, to, {
      ...(key === null ? {} : { key }),
      renameLostIds: true,
      ...(onProgress ? { onProgress: (p: { done: number; total: number }) => onProgress({ done: p.done, total: p.total }) } : {}),
    });
  },
};

/** Bytes this origin may still write, as the browser tells it; null when it does not. */
async function freeBytes(): Promise<number | null> {
  try {
    const { quota, usage } = await navigator.storage.estimate();
    return quota === undefined || usage === undefined ? null : Math.max(0, quota - usage);
  } catch {
    return null;
  }
}

const markers: Markers = {
  get: async (dossierId) => (await storageDb.storageBases.get(dossierId))?.base ?? null,
  set: async (dossierId, base, encrypted, stale) => {
    if (base === null) await storageDb.storageBases.delete(dossierId);
    else {
      // The last counts stay (a re-encryption copies the same rows)
      const last = (await storageDb.storageBases.get(dossierId))?.last;
      await storageDb.storageBases.put({ dossierId, base, encrypted, ...(last ? { last } : {}), ...(stale ? { stale } : {}) });
    }
  },
  clearStale: async (dossierId) => {
    await storageDb.storageBases.update(dossierId, { stale: undefined });
  },
  encrypted: async (dossierId) => (await storageDb.storageBases.get(dossierId))?.encrypted,
  all: () => storageDb.storageBases.toArray(),
  counts: async (dossierId) => {
    const row = await storageDb.storageBases.get(dossierId);
    return row?.elements !== undefined && row.links !== undefined ? { elements: row.elements, links: row.links, ...(row.lake !== undefined ? { lake: row.lake } : {}) } : null;
  },
  setCounts: async (dossierId, counts) => {
    await storageDb.storageBases.update(dossierId, { elements: counts?.elements, links: counts?.links, lake: counts?.lake, ...(counts ? { last: counts } : {}) });
  },
  lastCounts: async (dossierId) => (await storageDb.storageBases.get(dossierId))?.last ?? null,
};

/** The referentials' records, their attachments to dossiers and their copies (storageDb, version 2). */
export const referentialRegistry: ReferentialRegistry = {
  all: async () => (await storageDb.referentials.toArray()).map(({ id, base, encrypted, stale }) => ({ id, base, encrypted, ...(stale ? { stale } : {}) })),
  setBase: async (id, base, encrypted, stale) => {
    await storageDb.referentials.update(id, { base, encrypted, stale });
  },
  clearStale: async (id) => {
    await storageDb.referentials.update(id, { stale: undefined });
  },
  remove: async (id) => {
    await storageDb.transaction('rw', [storageDb.referentials, storageDb.dossierReferentials, storageDb.referentialCopies], async () => {
      await storageDb.dossierReferentials.where('referentialId').equals(id).delete();
      await storageDb.referentialCopies.where('referentialId').equals(id).delete();
      await storageDb.referentials.delete(id);
    });
  },
  forgetDossier: async (dossierId) => {
    await storageDb.transaction('rw', [storageDb.dossierReferentials, storageDb.referentialCopies], async () => {
      await storageDb.dossierReferentials.where('dossierId').equals(dossierId).delete();
      await storageDb.referentialCopies.where('dossierId').equals(dossierId).delete();
    });
  },
  clear: async () => {
    await storageDb.transaction('rw', [storageDb.referentials, storageDb.dossierReferentials, storageDb.referentialCopies], async () => {
      await Promise.all([storageDb.referentials.clear(), storageDb.dossierReferentials.clear(), storageDb.referentialCopies.clear()]);
    });
  },
};

/** The Dexie table holding a dossier table's rows. */
const dexieTable = (name: TableName) => (db as unknown as Record<TableName, Table<{ id: string; dossierId: string }, string>>)[name];

/** A row's size as JSON text (a BigInt, which JSON refuses, as its digits): the estimate of its copy. */
function jsonBytes(row: unknown): number {
  try {
    return JSON.stringify(row, (_k, v: unknown) => (typeof v === 'bigint' ? v.toString() : v))?.length ?? 0;
  } catch {
    return 0;
  }
}

/** The size of a dossier's rows in the Dexie tables, as JSON: about what its base will take. */
async function dexieDossierBytes(dossierId: DossierId): Promise<number> {
  let bytes = 0;
  for (const name of TABLE_NAMES) {
    await dexieTable(name).where('dossierId').equals(dossierId).each((row) => {
      bytes += jsonBytes(row);
    });
  }
  return bytes;
}

/**
 * The storage a move of these dossiers (all those still in Dexie when not given) needs left free: `needed`
 * for all of them, counted as if all stayed in Dexie until the end (the browser does not always give back at
 * once the room of the rows removed after each move), `largest` for the biggest one alone (below it, none can
 * move); and what the browser says is free (null when it does not say).
 */
export async function moveRoom(ids?: DossierId[]): Promise<{ needed: number; largest: number; free: number | null }> {
  const { roomForCopy } = await import('./neuronedbPool');
  let bytes = 0;
  let largest = 0;
  for (const id of ids ?? (await dossiersToMove())) {
    const size = await dexieDossierBytes(id);
    bytes += size;
    largest = Math.max(largest, size);
  }
  return { needed: roomForCopy(bytes), largest: roomForCopy(largest), free: await freeBytes() };
}

/**
 * Copies a dossier's Dexie rows into its new base. Refused before the first row (StorageFullError) when
 * the storage left would not hold them: the dossier stays in Dexie, as it was.
 */
async function copyDexieToBase(dossierId: DossierId, base: BaseHandle, onStep?: (step: OpeningStep) => void): Promise<void> {
  onStep?.({ step: 'adopt' });
  const { StorageFullError } = await import('./neuronedbPool');
  const { needed, free } = await moveRoom([dossierId]);
  if (free !== null && free < needed) throw new StorageFullError(needed, free);
  const { storableLinks, storedDoc } = await import('./neuronedbStorage');
  for (const name of TABLE_NAMES) {
    const rows = await dexieTable(name).where('dossierId').equals(dossierId).toArray();
    const list = name === 'links' ? storableLinks(rows) : rows;
    // As ZN writes them (rowFormat: the Dates of property values marked, read back as Dates)
    for (let i = 0; i < list.length; i += PAGE) await base.putMany(name, list.slice(i, i + PAGE).map(storedDoc));
  }
}

/** Removes a dossier's rows from the Dexie tables. */
async function clearDexie(dossierId: DossierId): Promise<void> {
  const tables = TABLE_NAMES.map(dexieTable);
  await db.transaction('rw', tables, async () => {
    for (const table of tables) await table.where('dossierId').equals(dossierId).delete();
  });
}

let pool: NeuroneDBPool | null = null;

/**
 * The browser refuses its file storage (OPFS), as Safari's and Firefox's private browsing do: NeuroneDB
 * cannot run there. A DataLake asked for then is this error, said in the analyst's language (storageErrorText).
 */
export class StorageUnavailableError extends Error {
  readonly code = 'NO_OPFS';
  constructor() {
    super('The browser refuses its file storage (OPFS): no NeuroneDB base in this session');
  }
}

/** Does the browser refuse its file storage? Only a refusal counts: without the API (outside a browser), the engine is given its own. */
async function opfsRefused(): Promise<boolean> {
  if (typeof navigator === 'undefined' || typeof navigator.storage?.getDirectory !== 'function') return false;
  try {
    await navigator.storage.getDirectory();
    return false;
  } catch (err) {
    console.warn('[ZN] File storage (OPFS) refused by the browser', err);
    return true;
  }
}

let dexieOnly: Promise<boolean> | null = null;

/**
 * Is every dossier served by Dexie in this page, NeuroneDB unavailable? When the browser refuses OPFS, on a
 * storage that never had a base (a private window always starts empty): the dossiers are kept as an earlier
 * ZN keeps them, without a DataLake, and nothing is offered to move. A storage with bases stays an error: a
 * moved dossier has no rows left in Dexie, served from there it would show empty and be written beside its
 * base. Decided once per page, never recorded.
 */
export function servedByDexieOnly(): Promise<boolean> {
  dexieOnly ??= (async () => {
    if (!(await opfsRefused())) return false;
    return (await markers.all()).length === 0 && (await storageDb.referentials.count()) === 0;
  })().catch((err) => {
    console.warn('[ZN] Storage availability not checked', err);
    return false;
  });
  return dexieOnly;
}

/** Whether the NeuroneDB storage has started (known at once: the query panel decides with it). */
export function neuronedbStarted(): boolean {
  return pool !== null;
}

async function createPool(): Promise<NeuroneDBPool> {
  const { createNeuroneDBPool } = await import('./neuronedbPool');
  return createNeuroneDBPool({
    factory: browserFactory,
    markers,
    key: encryptionKey,
    free: freeBytes,
    adopt: copyDexieToBase,
    // Served from its base from now on, whatever this tab decided before
    adopted: async (dossierId) => {
      routes.delete(dossierId);
      await clearDexie(dossierId);
    },
    // A dossier not moved yet keeps its rows in Dexie: deleted there too
    forget: async (dossierId) => {
      if (dossierId !== null) await clearDexie(dossierId);
      else await db.transaction('rw', TABLE_NAMES.map(dexieTable), async () => {
        for (const name of TABLE_NAMES) await dexieTable(name).clear();
      });
    },
    // No base for a dossier that is gone (a read arriving after its deletion)
    exists: async (dossierId) => (await db.dossiers.get(dossierId)) !== undefined,
    referentials: referentialRegistry,
  });
}

/** Earlier experiments kept every dossier in one base: their setting and bases go. */
async function dropOldSingleBase(): Promise<void> {
  try {
    if (localStorage.getItem(OLD_HOLDER) === null) return;
    localStorage.removeItem(OLD_HOLDER);
  } catch {
    return;
  }
  for (const name of ['zeroneurone-graph', 'zeroneurone-graph-2']) await browserFactory.delete(name).catch(() => {});
}

/** Recorded when the user agrees to move the dossiers of an installation from before. */
const MOVE_CONSENT = 'zn:storage:moveConsent';
/** Recorded when the user answers "Later": not asked again on its own (a button on the home page asks). */
const MOVE_LATER = 'zn:storage:moveLater';

function flag(key: string): boolean {
  try {
    return localStorage.getItem(key) !== null;
  } catch {
    return false;
  }
}

function setFlag(key: string, on: boolean): void {
  try {
    if (on) localStorage.setItem(key, new Date().toISOString());
    else localStorage.removeItem(key);
  } catch {
    // No localStorage: asked again at the next opening
  }
}

/** Is there anything at all in the Dexie tables (an installation from before)? */
async function anythingInDexie(): Promise<boolean> {
  for (const name of TABLE_NAMES) if ((await dexieTable(name).count()) > 0) return true;
  return false;
}

/** Whether the Dexie tables are empty: read once per page, and again after a dossier moved. */
let dexieEmpty: Promise<boolean> | null = null;

/**
 * Has the user agreed to the new storage? Recorded when the user agrees. An
 * installation with no row in the Dexie tables (new, from before but empty, or
 * every dossier moved one by one) has nothing an earlier ZN would lose: agreed
 * too, without asking, but for as long as Dexie stays empty, never recorded:
 * dossiers an earlier ZN writes there later (the same address used by both)
 * are asked about, not moved unasked.
 */
async function agreed(): Promise<boolean> {
  if (flag(MOVE_CONSENT)) return true;
  dexieEmpty ??= anythingInDexie().then(
    (any) => !any,
    (err) => {
      console.warn('[ZN] Storage state not checked', err);
      return false;
    },
  );
  return dexieEmpty;
}

/** Does this dossier still have rows in the Dexie tables (an installation from before)? */
async function inDexie(dossierId: DossierId): Promise<boolean> {
  for (const name of TABLE_NAMES) if ((await dexieTable(name).where('dossierId').equals(dossierId).count()) > 0) return true;
  return false;
}

/**
 * Is this dossier served by Dexie? Without its base: always before the user
 * agreed (a new dossier too); after, while it still has rows there (its move
 * failed, or not done yet).
 */
async function servedByDexie(dossierId: DossierId): Promise<boolean> {
  if ((await markers.get(dossierId)) !== null) return false;
  return !(await agreed()) || (await inDexie(dossierId));
}

/** Where each dossier is served from, decided once per dossier until the next move. */
const routes = new Map<DossierId, Promise<StorageAdapter>>();

/**
 * A store that sends each dossier to its engine: its NeuroneDB base once it
 * has one; until then, Dexie (servedByDexie): every dossier before the user
 * agreed, a new one too; after, a dossier from before until moveDossiers moves
 * it (one whose move failed stays readable). A dossier with nothing in Dexie (a
 * new one) then goes to NeuroneDB.
 */
function routed(target: NeuroneDBPool, dexie: StorageAdapter): StorageAdapter {
  const route = (dossierId: DossierId): Promise<StorageAdapter> => {
    let found = routes.get(dossierId);
    if (found === undefined) {
      found = (async () => ((await servedByDexie(dossierId)) ? dexie : target))();
      routes.set(dossierId, found);
    }
    return found;
  };
  const adapter: StorageAdapter = {
    dossier: (id) => {
      const forward = <T extends object>(pick: (s: StorageAdapter) => T): T =>
        new Proxy({} as T, {
          get: (_, method) => async (...args: unknown[]) => {
            const part = pick(await route(id)) as Record<PropertyKey, (...a: unknown[]) => unknown>;
            return part[method](...args);
          },
        });
      const tables = Object.fromEntries(TABLE_NAMES.map((name) => [name, forward((s) => s.dossier(id)[name])]));
      return {
        id,
        ...(tables as Pick<DossierStorage, TableName>),
        write: async (batch) => (await route(id)).dossier(id).write(batch),
        clear: async () => (await route(id)).dossier(id).clear(),
        erase: async () => (await route(id)).dossier(id).erase(),
      };
    },
    queries: (id) => ({
      neighbors: async (elementId, o) => (await route(id)).queries(id).neighbors(elementId, o),
      path: async (a, b, o) => (await route(id)).queries(id).path(a, b, o),
      search: async (text, o) => (await route(id)).queries(id).search(text, o),
    }),
    insertByDossier: (rows) => insertGrouped(adapter, rows),
    // The pool deletes the base, and the dossier's Dexie rows with it (forget)
    deleteDossier: async (id) => {
      routes.delete(id);
      await target.deleteDossier(id);
    },
    clear: async () => {
      routes.clear();
      await target.clear();
    },
    totals: async () => {
      // Dexie holds only the dossiers not moved yet
      const [a, b] = await Promise.all([target.totals(), dexie.totals()]);
      return Object.fromEntries(TABLE_NAMES.map((name) => [name, a[name] + b[name]])) as Record<TableName, number>;
    },
    using: async (id, fn) => (await route(id)).using(id, fn),
    hold: async (id) => (await route(id)).hold(id),
    pin: async (id, onStep) => (await route(id)).pin(id, onStep),
    unpin: async (id) => (await route(id)).unpin(id),
    onInsert(listener) {
      const stops = [target.onInsert(listener), dexie.onInsert(listener)];
      return () => stops.forEach((stop) => stop());
    },
  };
  return adapter;
}

/** The dossiers of an installation from before, still in the Dexie tables. */
export async function dossiersToMove(): Promise<DossierId[]> {
  const moved = new Set((await markers.all()).map((m) => m.dossierId));
  const out: DossierId[] = [];
  for (const id of (await db.dossiers.toCollection().primaryKeys()) as DossierId[]) {
    if (!moved.has(id) && (await inDexie(id))) out.push(id);
  }
  return out;
}

/**
 * The dossiers a move interrupted leaves to move again, without asking: only
 * once the user agreed (recorded). An agreement taken from an empty Dexie is
 * not one for dossiers that appear there afterwards (written by an earlier ZN
 * meanwhile): none, they are asked about at the next opening of the home page.
 */
export async function dossiersToResume(): Promise<DossierId[]> {
  if (await servedByDexieOnly()) return [];
  return flag(MOVE_CONSENT) ? dossiersToMove() : [];
}

/**
 * The dossiers served by Dexie: before the user agreed, every one without a
 * base (a new one too); after, those dossiersToMove lists.
 */
export async function dossiersInOldStorage(): Promise<DossierId[]> {
  if (await servedByDexieOnly()) return [];
  if (await agreed()) return dossiersToMove();
  const moved = new Set((await markers.all()).map((m) => m.dossierId));
  return ((await db.dossiers.toCollection().primaryKeys()) as DossierId[]).filter((id) => !moved.has(id));
}

/**
 * Where the user stands: `agreed`, the new storage for every dossier (a move
 * interrupted then resumes without asking again); `later`, not now, not asked
 * again on its own; `ask`, never answered; `unavailable`, no NeuroneDB in this
 * page (servedByDexieOnly): nothing asked, no DataLake.
 */
export async function storageMoveState(): Promise<'agreed' | 'later' | 'ask' | 'unavailable'> {
  if (await servedByDexieOnly()) return 'unavailable';
  if (await agreed()) return 'agreed';
  return flag(MOVE_LATER) ? 'later' : 'ask';
}

/** The user answered "Later": kept until the user agrees. */
export function moveLater(): void {
  setFlag(MOVE_LATER, true);
}

/**
 * One dossier moves to its own base, without the user's agreement for the
 * others (they stay in Dexie, new ones too). The dossier must be closed: the
 * rows written to Dexie during the copy would be lost. One way.
 */
export async function moveDossier(dossierId: DossierId): Promise<void> {
  if (await servedByDexieOnly()) throw new StorageUnavailableError();
  if ((await markers.get(dossierId)) !== null) return;
  await storage().using(dossierId, async () => {}); // the store started (the dossier itself still in Dexie)
  const target = pool;
  if (target === null) throw new Error('NeuroneDB storage not started');
  routes.delete(dossierId);
  try {
    // Its first use in its base moves it (pool: adopt, marker, Dexie rows removed)
    await target.using(dossierId, async () => {
      await target.dossier(dossierId).elements.count();
    });
  } finally {
    routes.delete(dossierId);
    // The last one moved: nothing left in Dexie, agreed from now on (agreed)
    dexieEmpty = null;
  }
}

/**
 * The user agreed: every dossier still in Dexie moves to its own base, one
 * after the other (copy, marker, then its Dexie rows removed). One way. A
 * dossier that cannot be moved (a row that is not JSON, no room…) stays in
 * Dexie, served from there, and the others go on; the failures are thrown at
 * the end, each named, and tried again at the next move.
 */
export async function moveDossiers(onProgress: (done: number, total: number) => void = () => {}): Promise<void> {
  // Before the agreement is recorded: none given where nothing can move
  if (await servedByDexieOnly()) throw new StorageUnavailableError();
  setFlag(MOVE_CONSENT, true);
  setFlag(MOVE_LATER, false);
  routes.clear();
  const list = await dossiersToMove();
  onProgress(0, list.length);
  if (list.length === 0) return;
  await storage().using(list[0], async () => {}); // the store started (the dossier itself still in Dexie)
  const target = pool;
  if (target === null) throw new Error('NeuroneDB storage not started');
  const failed: string[] = [];
  for (const [i, id] of list.entries()) {
    try {
      // Its first use in its base moves it (pool: adopt, marker, Dexie rows removed)
      await target.using(id, async () => {
        await target.dossier(id).elements.count();
      });
    } catch (err) {
      console.warn('[ZN] Dossier not moved, left in Dexie', id, err);
      failed.push(`"${(await db.dossiers.get(id))?.name ?? id}": ${storageErrorText(err)}`);
    }
    routes.delete(id);
    onProgress(i + 1, list.length);
  }
  if (failed.length > 0) throw new Error(failed.join('; '));
}

/** NeuroneDB, each dossier in its base; the dossiers from before wait for the user's agreement. */
async function startNeuroneDB(): Promise<StorageAdapter> {
  // No OPFS (private browsing): every dossier in Dexie, no pool, none of its sweeps
  if (await servedByDexieOnly()) return createDexieStorage();
  await dropOldSingleBase();
  pool = await createPool();
  pool.onReferentialLeader((id) => {
    for (const fn of leaderListeners) fn(id);
  });
  pool.onCorrupt((id) => {
    for (const fn of corruptListeners) fn(id);
  });
  // A tab in the background lets go of the DataLakes it is not reading: another tab can delete, replace or
  // re-encrypt them (the pool closes the others 5 s after their last read)
  if (typeof document !== 'undefined') {
    const started = pool;
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') void started.closeIdleReferentials().catch((err) => console.warn('[ZN] Referential bases not released', err));
    });
  }
  // Bases of dossiers deleted meanwhile go (in the background: nothing waits on them)
  void pool.sweepOrphans().catch((err) => console.warn('[ZN] Orphan bases not swept', err));
  void clearMovedLeftovers().catch((err) => console.warn('[ZN] Rows of moved dossiers left in Dexie', err));
  return routed(pool, createDexieStorage());
}

/**
 * The Dexie rows of dossiers already moved: a move stopped between the marker and the removal of its rows
 * (the tab closed) leaves them there, never read again (the marker routes the dossier to its base), taking
 * the room of a second copy. Removed in the background at the start; returns how many dossiers had some.
 */
export async function clearMovedLeftovers(): Promise<number> {
  let cleared = 0;
  for (const { dossierId } of await markers.all()) {
    if (!(await inDexie(dossierId))) continue;
    await clearDexie(dossierId);
    cleared++;
  }
  return cleared;
}

/** A dossier that is served by Dexie before the user agreed: it has no base, and none is made unasked. */
export class DossierNotMovedError extends Error {
  readonly code = 'NOT_MOVED';
  readonly dossierId: DossierId;
  constructor(dossierId: DossierId) {
    super(`Dossier ${dossierId} is in the former storage`);
    this.dossierId = dossierId;
  }
}

/** Does this dossier need moving (moveDossier) before its base can be used (withDossierBase)? */
export async function needsMove(dossierId: DossierId): Promise<boolean> {
  if (await servedByDexieOnly()) return false;
  return (await markers.get(dossierId)) === null && !(await agreed());
}

/**
 * Runs `fn` with a dossier's NeuroneDB base itself, for what the
 * StorageAdapter does not carry (imported mass data, importedData.ts). Once
 * the user agreed, a dossier still in Dexie moves to its base here (the pool
 * adopts its rows); before, DossierNotMovedError (needsMove, moveDossier).
 */
export async function withDossierBase<T>(dossierId: DossierId, fn: (base: BaseHandle) => Promise<T>): Promise<T> {
  if (await servedByDexieOnly()) throw new StorageUnavailableError();
  if (await needsMove(dossierId)) throw new DossierNotMovedError(dossierId);
  await storage().using(dossierId, async () => {}); // the store started
  if (pool === null) throw new Error('NeuroneDB storage not started');
  return pool.withBase(dossierId, fn);
}

/**
 * Like withDossierBase, for a dossier that already has its base: null when it
 * has none (a dossier still in Dexie, or no NeuroneDB), and no base is created.
 */
export async function withExistingDossierBase<T>(dossierId: DossierId, fn: (base: BaseHandle) => Promise<T>): Promise<T | null> {
  // The marker first: storage().using would make the base it lacks
  if ((await markers.get(dossierId)) === null) return null;
  await storage().using(dossierId, async () => {});
  if (pool === null || (await markers.get(dossierId)) === null) return null;
  return pool.withBase(dossierId, fn);
}

/**
 * Where a dossier's data stands, without creating or moving anything:
 * `base`, it has its NeuroneDB base; `new`, none yet, and one is made at its
 * first use (a new dossier, once the user agreed); `not-moved`, served by
 * Dexie (servedByDexie: the user not agreed yet, or its move failed); `none`,
 * no such dossier.
 */
export async function dossierBaseState(dossierId: DossierId): Promise<'base' | 'new' | 'not-moved' | 'none'> {
  if ((await db.dossiers.get(dossierId)) === undefined) return 'none';
  // No NeuroneDB in this page: every dossier stays in the former storage
  if (await servedByDexieOnly()) return 'not-moved';
  if ((await markers.get(dossierId)) !== null) return 'base';
  return (await servedByDexie(dossierId)) ? 'not-moved' : 'new';
}

/**
 * Dossiers and referentials left out of the encryption state by an
 * interrupted re-encryption (encryption on, their base still in plaintext on
 * the disk: readable, but not encrypted), and the room the copy of the
 * largest of them needs; null when there are none. Bases from before the
 * record are not counted.
 */
export async function unfinishedEncryption(): Promise<{ dossiers: number; referentials: number; largestBytes: number } | null> {
  const s = useEncryptionStore.getState();
  if (!s.isReady || !s.isEnabled) return null;
  const left = (await markers.all()).filter((m) => m.encrypted === false);
  const refs = (await referentialRegistry.all()).filter((r) => r.encrypted === false);
  if (left.length === 0 && refs.length === 0) return null;
  let largestBytes = 0;
  for (const base of [...left.map((m) => m.base), ...refs.map((r) => r.base)]) largestBytes = Math.max(largestBytes, await browserFactory.size!(base));
  return { dossiers: left.length, referentials: refs.length, largestBytes };
}

/**
 * Finishes an interrupted encryption: the dossiers and referentials left in
 * plaintext are copied under the DEK, the others skipped. Refused before a
 * copy the storage left cannot hold (StorageFullError), or while a
 * referential is open in another tab (ReferentialBusyError), as the
 * encryption itself; interrupted again, it leaves every base readable, as
 * before.
 */
export async function finishEncryption(onProgress?: (done: number, total: number) => void): Promise<void> {
  const { isEnabled, dek } = useEncryptionStore.getState();
  if (!isEnabled || !dek) throw new Error('Encryption is off or the session locked');
  const left = (await markers.all()).find((m) => m.encrypted === false);
  const refLeft = (await referentialRegistry.all()).some((r) => r.encrypted === false);
  if (!left && !refLeft) return;
  if (left) await storage().using(left.dossierId, async () => {}); // the store started
  else if (opening) await opening.catch(() => {});
  const target = pool ?? (await createPool());
  await target.rekey(null, dek, onProgress);
}

/**
 * Turning encryption on or off: every dossier's and referential's base moves
 * to a new base under the new key (NeuroneDB cannot change a base's key).
 * Does nothing for the dossiers kept in Dexie. `oldKey` opens the bases.
 * Refused before any copy while a referential or a dossier's base is open in
 * another tab (ReferentialBusyError, DossierBusyError). `onProgress`: the
 * bases copied, out of those to copy.
 */
export async function reencryptStorage(oldKey: Uint8Array | null, newKey: Uint8Array | null, onProgress?: (done: number, total: number) => void): Promise<void> {
  if ((await markers.all()).length === 0 && (await referentialRegistry.all()).length === 0) return;
  if (opening) await opening.catch(() => {});
  const target = pool ?? (await createPool());
  await target.rekey(oldKey, newKey, onProgress);
}

/**
 * Refused when a referential (ReferentialBusyError) or a dossier's base (DossierBusyError) to encrypt
 * (`encrypt`) or to decrypt with `oldKey` is open in another tab: the encryption checks it before it
 * migrates anything (D7). Nothing written.
 */
export async function checkBasesFree(oldKey: Uint8Array | null, encrypt: boolean): Promise<void> {
  if ((await markers.all()).length === 0 && (await referentialRegistry.all()).length === 0) return;
  if (opening) await opening.catch(() => {});
  const target = pool ?? (await createPool());
  await target.checkFree(oldKey, encrypt);
}

let opening: Promise<StorageAdapter> | null = null;
/** Starts the store (the lazy store's own start), set by selectStorage. */
let startStore: (() => Promise<StorageAdapter>) | null = null;

/** The pool, the store started: referentials live in it, apart from any dossier. */
async function startedPool(): Promise<NeuroneDBPool> {
  if (startStore === null) throw new Error('Storage not selected');
  await startStore();
  if (pool === null) throw (await servedByDexieOnly()) ? new StorageUnavailableError() : new Error('NeuroneDB storage not started');
  return pool;
}

/** A referential as the home page lists it, with the number of dossiers attached to it. */
export interface ReferentialSummary {
  id: string;
  name: string;
  elements?: number;
  links?: number;
  createdAt: number;
  dossiers: number;
  hiddenInDiscreet?: boolean;
}

export async function listReferentials(): Promise<ReferentialSummary[]> {
  const [rows, attached] = await Promise.all([storageDb.referentials.toArray(), storageDb.dossierReferentials.toArray()]);
  const count = new Map<string, number>();
  for (const a of attached) count.set(a.referentialId, (count.get(a.referentialId) ?? 0) + 1);
  return rows
    .map(({ id, name, elements, links, createdAt, hiddenInDiscreet }) => ({ id, name, elements, links, createdAt, hiddenInDiscreet, dossiers: count.get(id) ?? 0 }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * The referentials the dossier is attached to (a row of theirs copied into its graph, D2) and still in
 * the registry, by name.
 */
export async function attachedReferentials(dossierId: string): Promise<{ id: string; name: string }[]> {
  const attached = await storageDb.dossierReferentials.where('dossierId').equals(dossierId).toArray();
  const rows = await storageDb.referentials.bulkGet(attached.map((a) => a.referentialId));
  return rows
    .filter((r): r is NonNullable<typeof r> => r !== undefined)
    .map(({ id, name }) => ({ id, name }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** Whether the referential `id` is in the registry (a saved query may name one deleted, or of another browser). */
export async function referentialExists(id: string): Promise<boolean> {
  return (await storageDb.referentials.get(id)) !== undefined;
}

/**
 * Makes a referential named `name`: its base (shared with the other tabs), its record, and the document
 * that names it in the base. Returns its id: `id` when given (one read back from its archive, so that the
 * dossiers' copies find it), else a new one.
 */
export async function createReferential(name: string, id: string = crypto.randomUUID()): Promise<string> {
  requestPersistence();
  const target = await startedPool();
  await target.createReferential(id, async (rec) => {
    await storageDb.referentials.add({ ...rec, name, createdAt: Date.now() });
  });
  try {
    await target.withReferential(id, async (base) => {
      await base.ensureCollection(IMPORTED_META);
      await base.putMany(IMPORTED_META, [{ id: REFERENTIAL_DOC, referentialId: id, name, format: 1 }]);
    });
  } catch (err) {
    await target.dropReferential(id).catch((e) => console.warn('[ZN] Referential left', id, e));
    throw err;
  }
  return id;
}

/**
 * Renames a referential: the document that names it in its base (opened shared, so also while another
 * tab uses it), then its record. The dossiers name it by its id: nothing of theirs changes. An empty name
 * changes nothing; a longer one is cut at REFERENTIAL_NAME_MAX.
 */
export async function renameReferential(id: string, name: string): Promise<void> {
  const next = name.trim().slice(0, REFERENTIAL_NAME_MAX);
  if (next === '') return;
  await withReferentialBase(id, async (base) => {
    await base.ensureCollection(IMPORTED_META);
    await base.putMany(IMPORTED_META, [{ id: REFERENTIAL_DOC, referentialId: id, name: next, format: 1 }]);
  });
  await storageDb.referentials.update(id, { name: next });
}

/** Marks a referential hidden (or not) in discreet mode: a display preference of this device, in its record only. */
export async function setReferentialHiddenInDiscreet(id: string, hidden: boolean): Promise<void> {
  await storageDb.referentials.update(id, { hiddenInDiscreet: hidden });
}

/**
 * Runs `fn` with a referential's base (opened shared). The base stays open while `fn` runs, then 5 s after the
 * last read or until the tab goes to the background; a later read opens it again. Do not keep `base` past `fn`.
 */
export async function withReferentialBase<T>(id: string, fn: (base: BaseHandle) => Promise<T>): Promise<T> {
  // Counted while it runs, its index builds named (lakeActivity): the DataLake page shows that it works
  return tracked(id, async () => (await startedPool()).withReferential(id, (base) => fn(watchedBase(id, base))));
}

/**
 * Keeps a referential's base open while its DataLake's page is shown (holdReferential): no reopening between
 * two reads. Returns the release. Nothing held without NeuroneDB storage.
 */
export function holdReferentialBase(id: string): () => void {
  let release: (() => void) | null = null;
  let ended = false;
  void startedPool()
    .then((p) => {
      if (!ended) release = p.holdReferential(id);
    })
    .catch(() => {});
  return () => {
    ended = true;
    release?.();
    release = null;
  };
}

/**
 * Runs `fn` with the base of a DataLake named by its key (lakeKey): a referential's, or a dossier's that
 * already has its base; null when the dossier has none.
 */
export async function withLakeBase<T>(key: string, fn: (base: BaseHandle) => Promise<T>): Promise<T | null> {
  const referential = referentialOfLake(key);
  if (referential !== null) return withReferentialBase(referential, fn);
  // A dossier's DataLake, counted and watched like a referential's (lakeActivity, under the dossier's id)
  return tracked(key, () => withExistingDossierBase(key as DossierId, (base) => fn(watchedBase(key, base))));
}

/** Deletes a referential: its base in every name, its record, the attachments and copies of it. */
export async function dropReferential(id: string): Promise<void> {
  await (await startedPool()).dropReferential(id);
}

/**
 * A referential's rows replaced by what `fill` writes into a new base, opened alone (BaseHandle): its
 * record moves to it once filled. Refused (ReferentialBusyError) while another tab holds the referential;
 * failed, the referential stays as it was.
 */
export async function replaceReferential(id: string, fill: (base: BaseHandle) => Promise<void>): Promise<void> {
  requestPersistence();
  await (await startedPool()).replaceReferential(id, fill);
}

/**
 * Recovery of a dossier whose base cannot be read (CORRUPT): its raw copy made, then what is readable
 * recovered into a new base (NeuroneDBPool.recoverDossier). `knownLake`: the DataLake elements counted when
 * the base last closed, to compare with.
 */
export async function recoverDossierBase(dossierId: DossierId, onProgress?: RecoveryProgress): Promise<{ report: RecoveryReport; knownLake: number | null }> {
  const p = await startedPool();
  const last = (await storageDb.storageBases.get(dossierId))?.last;
  return { report: await p.recoverDossier(dossierId, onProgress), knownLake: last?.lake ?? null };
}

/** The dossier moves to its recovered base (the broken one goes, its raw copy stays). */
export async function keepRecoveredBase(dossierId: DossierId): Promise<void> {
  await (await startedPool()).keepRecovered(dossierId);
}

/** An empty base in place of the recovered one (NeuroneDBPool.emptyRecovered), to keep. */
export async function emptyRecoveredBase(dossierId: DossierId): Promise<void> {
  await (await startedPool()).emptyRecovered(dossierId);
}

/** The recovered base goes: the dossier stays as it was. */
export async function discardRecoveredBase(dossierId: DossierId): Promise<void> {
  await (await startedPool()).discardRecovered(dossierId);
}

/**
 * Recovery of a referential whose base cannot be read (CORRUPT): its raw copy made, then what is readable
 * recovered into its other base name (NeuroneDBPool.recoverReferential). `knownLake`: its elements as last
 * counted, to compare with.
 */
export async function recoverReferentialBase(id: string, onProgress?: RecoveryProgress): Promise<{ report: RecoveryReport; knownLake: number | null }> {
  const p = await startedPool();
  const known = (await storageDb.referentials.get(id))?.elements;
  return { report: await p.recoverReferential(id, onProgress), knownLake: typeof known === 'number' ? known : null };
}

/** The referential moves to its recovered base (the broken one goes, its raw copy stays). */
export async function keepRecoveredReferentialBase(id: string): Promise<void> {
  await (await startedPool()).keepRecoveredReferential(id);
}

/** The recovered base goes: the referential stays as it was. */
export async function discardRecoveredReferentialBase(id: string): Promise<void> {
  await (await startedPool()).discardRecoveredReferential(id);
}

/**
 * The elements and links of a referential, kept for the home page, and the time its rows changed
 * (`updatedAt`; `touch: false` for a recount that changes no row, as a recovery).
 */
export async function setReferentialCounts(id: string, counts: { elements: number; links: number }, opts: { touch?: boolean } = {}): Promise<void> {
  await storageDb.referentials.update(id, opts.touch === false ? counts : { ...counts, updatedAt: Date.now() });
}

/** A NeuroneDB base on the disk, with what it holds: a dossier, a shared DataLake, or neither (a safety copy, a leftover). */
export interface StoredBase {
  name: string;
  bytes: number;
  dossierId?: string;
  referential?: { id: string; name: string };
}

/** The NeuroneDB bases on the disk (read from their files, none opened), the largest first; none when unreadable. */
export async function storedBases(): Promise<StoredBase[]> {
  try {
    const [listed, dossiers, referentials] = await Promise.all([
      (await engine()).list(),
      storageDb.storageBases.toArray(),
      storageDb.referentials.toArray(),
    ]);
    const ofDossier = new Map(dossiers.map((d) => [d.base, d.dossierId]));
    const ofReferential = new Map(referentials.map((r) => [r.base, { id: r.id, name: r.name }]));
    return listed
      .map((b) => {
        const dossierId = ofDossier.get(b.name);
        const referential = ofReferential.get(b.name);
        return { name: b.name, bytes: b.bytes ?? 0, ...(dossierId ? { dossierId } : {}), ...(referential ? { referential } : {}) };
      })
      .sort((a, b) => b.bytes - a.bytes);
  } catch (err) {
    console.warn('[ZN] NeuroneDB bases not listed', err);
    return [];
  }
}

/** Bytes a referential's base takes on disk (read from its files, without opening it); null when unknown. */
export async function referentialBaseSize(id: string): Promise<number | null> {
  const rec = await storageDb.referentials.get(id);
  if (!rec) return null;
  try {
    const bytes = (await (await engine()).list()).find((b) => b.name === rec.base)?.bytes;
    return typeof bytes === 'number' ? bytes : null;
  } catch {
    return null;
  }
}

const leaderListeners = new Set<(id: string) => void>();
const corruptListeners = new Set<(dossierId: DossierId) => void>();

/**
 * `fn` is called with the id of a dossier whose open base refused a read as damaged (CORRUPT): its
 * DataLake, read after the opening. Does not start the storage: told once it runs.
 */
export function onDossierCorrupt(fn: (dossierId: DossierId) => void): () => void {
  corruptListeners.add(fn);
  return () => {
    corruptListeners.delete(fn);
  };
}

/**
 * `fn` is called with the id of a referential whose leading tab changed (its id sets are gone). Does not
 * start the storage: told once it runs.
 */
export function onReferentialLeader(fn: (id: string) => void): () => void {
  leaderListeners.add(fn);
  return () => {
    leaderListeners.delete(fn);
  };
}

/**
 * A store that starts on its first call. If starting fails, every call fails
 * with that error (logged once).
 */
function lazyStore(start: () => Promise<StorageAdapter>): StorageAdapter {
  let current: StorageAdapter | null = null;
  const target = async (): Promise<StorageAdapter> => {
    opening ??= start().catch((err) => {
      console.error('[ZN] Dossier storage unavailable', err);
      throw err;
    });
    return (current ??= await opening);
  };
  /** An object whose every method waits for the store, then calls the same method on `pick(store)`. */
  const forward = <T extends object>(pick: (s: StorageAdapter) => T): T =>
    new Proxy({} as T, {
      get: (_, method) => async (...args: unknown[]) => {
        const part = pick(await target()) as Record<PropertyKey, (...a: unknown[]) => unknown>;
        return part[method](...args);
      },
    });
  const listeners = new Set<(table: TableName, rows: number) => void>();
  let forwarding = false;
  return {
    dossier: (id) => {
      const d = (s: StorageAdapter) => s.dossier(id);
      const tables = Object.fromEntries(TABLE_NAMES.map((name) => [name, forward((s) => d(s)[name])]));
      return {
        id,
        ...(tables as Pick<DossierStorage, TableName>),
        write: async (batch) => d(await target()).write(batch),
        clear: async () => d(await target()).clear(),
        erase: async () => d(await target()).erase(),
      };
    },
    queries: (id) => ({
      neighbors: async (elementId, o) => (await target()).queries(id).neighbors(elementId, o),
      path: async (a, b, o) => (await target()).queries(id).path(a, b, o),
      search: async (text, o) => (await target()).queries(id).search(text, o),
    }),
    insertByDossier: async (rows) => (await target()).insertByDossier(rows),
    deleteDossier: async (id) => (await target()).deleteDossier(id),
    clear: async () => (await target()).clear(),
    totals: async () => (await target()).totals(),
    using: async (id, fn) => (await target()).using(id, fn),
    hold: async (id) => (await target()).hold(id),
    pin: async (id, onStep) => (await target()).pin(id, onStep),
    unpin: async (id) => (await target()).unpin(id),
    onInsert(listener) {
      listeners.add(listener);
      if (!forwarding) {
        forwarding = true;
        void target().then((s) => s.onInsert((table, rows) => listeners.forEach((l) => l(table, rows)))).catch(() => {});
      }
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

/**
 * Development only: every stored row of a dossier table. Elements and links are
 * read through their repositories (dates rehydrated), the other tables as
 * stored. The e2e tests read the Dexie tables directly; with NeuroneDB, the
 * bases are open in this page and they read here.
 */
function exposeRowsForTests(): void {
  (window as unknown as { __znGraphRows: (table: string) => Promise<unknown[]> }).__znGraphRows = async (table) => {
    const [{ elementRepository }, { linkRepository }] = await Promise.all([import('./repositories/elementRepository'), import('./repositories/linkRepository')]);
    const rows: unknown[] = [];
    for (const dossier of await db.dossiers.toArray()) {
      if (table === 'elements') rows.push(...(await elementRepository.getByDossier(dossier.id)));
      else if (table === 'links') rows.push(...(await linkRepository.getByDossier(dossier.id)));
      else if ((TABLE_NAMES as readonly string[]).includes(table)) rows.push(...(await storage().dossier(dossier.id)[table as TableName].all()));
    }
    return rows;
  };
}

/** Called once at startup, before any dossier data is read. */
export function selectStorage(): void {
  setStorage(lazyStore(startNeuroneDB));
  // The same start as the store's first call (shared `opening`), for the referentials
  startStore = async () => {
    opening ??= startNeuroneDB().catch((err) => {
      console.error('[ZN] Dossier storage unavailable', err);
      throw err;
    });
    return opening;
  };
  allowMassArchives();
  if (import.meta.env.DEV) exposeRowsForTests();
}
