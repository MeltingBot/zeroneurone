import type { CanvasTab, Comment, DossierId, Element, ElementId, Link, LinkId, Report, SavedQuery, View } from '../types';
import { createDexieStorage } from './dexieStorage';

/**
 * Storage of the data of each dossier, kept apart from the tables shared by
 * every dossier (dossier list, tag sets, icons… which stay in Dexie) so that
 * another engine can hold it, one base per dossier. Every read or write names
 * its dossier: `storage().dossier(id)`. Every access to these rows outside this
 * module goes through here.
 *
 * Rows are stored as given: dates may come back as strings, callers rehydrate
 * them (the repositories do).
 */

/** Fields changed on one row, merged shallowly into the stored row. */
export interface RowPatch<T> {
  id: string;
  changes: Partial<T>;
}

/** One table of a dossier. Rows carry the dossier's id; a row of another dossier is refused. */
export interface Rows<T extends { id: string }> {
  /** The row, or undefined if absent from this dossier. */
  get(id: string): Promise<T | undefined>;
  getMany(ids: string[]): Promise<(T | undefined)[]>;
  all(): Promise<T[]>;
  ids(): Promise<string[]>;
  count(): Promise<number>;
  /** Insert or replace. */
  put(rows: T[]): Promise<void>;
  /** Insert rows that do not exist yet (an import): counted by onInsert. */
  insert(rows: T[]): Promise<void>;
  /** Shallow merge into existing rows; ids absent from this dossier are skipped. */
  patch(patches: RowPatch<T>[]): Promise<void>;
  delete(ids: string[]): Promise<void>;
}

export interface ElementRows extends Rows<Element> {
  byParentGroup(groupId: ElementId): Promise<Element[]>;
}

export interface LinkRows extends Rows<Link> {
  /** Links with an end among these elements. */
  touching(elementIds: ElementId[]): Promise<Link[]>;
}

/** The row type of each table of a dossier. */
export interface TableRows {
  elements: Element;
  links: Link;
  views: View;
  reports: Report;
  canvasTabs: CanvasTab;
  savedQueries: SavedQuery;
  comments: Comment;
}

export type TableName = keyof TableRows;

/**
 * The tables of a dossier, and the fields each one is looked up by besides
 * its id. Everything that walks every table (switching engines, re-encrypting,
 * deleting, checking a purge, tests) reads this list, so that no table is
 * forgotten.
 */
export const DOSSIER_TABLES: Record<TableName, { indexes: readonly string[] }> = {
  elements: { indexes: ['dossierId', 'parentGroupId'] },
  links: { indexes: ['dossierId', 'fromId', 'toId'] },
  views: { indexes: ['dossierId'] },
  reports: { indexes: ['dossierId'] },
  canvasTabs: { indexes: ['dossierId'] },
  savedQueries: { indexes: ['dossierId'] },
  comments: { indexes: ['dossierId'] },
};

export const TABLE_NAMES = Object.keys(DOSSIER_TABLES) as TableName[];

/** Rows to write, table by table. */
export type TableLists = { [K in TableName]?: TableRows[K][] };

/** Writes on a dossier's tables, applied together or not at all: deletions first (every table), then writes. */
export type DossierWrite = {
  [K in TableName]?: { put?: TableRows[K][]; insert?: TableRows[K][]; delete?: string[] };
} & {
  links?: { put?: Link[]; insert?: Link[]; delete?: LinkId[]; deleteTouching?: ElementId[] };
};

/** Graph and text queries over a dossier's elements and links. */
export interface DossierQueries {
  /** Elements reached from `elementId` by following links, up to `depth` (1 by default), the start left out. */
  neighbors(elementId: ElementId, opts?: { depth?: number; limit?: number }): Promise<ElementId[]>;
  /** A shortest chain of elements from one to the other (both ends included), or null. */
  path(fromId: ElementId, toId: ElementId, opts?: { maxDepth?: number }): Promise<ElementId[] | null>;
  /** Elements whose label or notes hold every word, the last one as a word start; no ranking. */
  search(text: string, opts?: { limit?: number }): Promise<Element[]>;
}

/** The data of one dossier. */
export interface DossierStorage {
  readonly id: DossierId;
  elements: ElementRows;
  links: LinkRows;
  views: Rows<View>;
  reports: Rows<Report>;
  canvasTabs: Rows<CanvasTab>;
  savedQueries: Rows<SavedQuery>;
  comments: Rows<Comment>;
  write(batch: DossierWrite): Promise<void>;
  /** Removes every row of the dossier (the dossier itself is kept, as for an import that replaces). */
  clear(): Promise<void>;
  /**
   * Takes deleted rows off the disk. An engine that only masks them (NeuroneDB:
   * old versions stay in its files until a compaction) rewrites its files;
   * the others have nothing to do.
   */
  erase(): Promise<void>;
}

export interface StorageAdapter {
  dossier(id: DossierId): DossierStorage;
  queries(id: DossierId): DossierQueries;
  /** Inserts rows grouped by their own dossierId: one atomic write per dossier. */
  insertByDossier(rows: TableLists): Promise<void>;
  /** Removes a dossier's data for good (with one base per dossier: deletes its base). */
  deleteDossier(id: DossierId): Promise<void>;
  /** Removes the data of every dossier. */
  clear(): Promise<void>;
  /** Rows of every dossier (storage statistics). */
  totals(): Promise<Record<TableName, number>>;
  /** Called with the number of rows each insert adds (import progress). */
  onInsert(listener: (table: TableName, rows: number) => void): () => void;
  /**
   * Runs `fn` with the dossier's storage kept open (one base per dossier: an
   * import into a closed dossier opens its base once, not once per write).
   */
  using<T>(dossierId: DossierId, fn: () => Promise<T>): Promise<T>;
  /** As `using`, for a span that is not one function: keeps the storage open until the returned release. */
  hold(dossierId: DossierId): Promise<() => Promise<void>>;
  /**
   * Keeps the dossier's storage open while the dossier is open in ZN; fails at once if it cannot open (BUSY).
   * `onStep` says what the opening is doing (the loading screen shows it).
   */
  pin(dossierId: DossierId, onStep?: (step: OpeningStep) => void): Promise<void>;
  /** Closes it again once every pending operation is done. */
  unpin(dossierId: DossierId): Promise<void>;
}

/** What opening a dossier's storage is doing. */
export type OpeningStep =
  /** Waiting for its previous closing to end. */
  | { step: 'closing' }
  /** Opening its base. */
  | { step: 'base' }
  /** Moving the base to a newer NeuroneDB format. */
  | { step: 'upgrade' }
  /** First use: its rows copied from Dexie into its new base. */
  | { step: 'adopt' }
  /** Its rows rewritten in the current row format. */
  | { step: 'rows' }
  /** Its indexes checked, built when missing. */
  | { step: 'indexes'; done: number; total: number };

/** Rows grouped by their dossierId, in first-seen order. */
export function byDossier<T extends { dossierId: DossierId }>(rows: T[] | undefined): Map<DossierId, T[]> {
  const out = new Map<DossierId, T[]>();
  for (const row of rows ?? []) {
    let list = out.get(row.dossierId);
    if (list === undefined) out.set(row.dossierId, (list = []));
    list.push(row);
  }
  return out;
}

/** insertByDossier, the same for every engine: one dossier write per dossier present. */
export async function insertGrouped(adapter: StorageAdapter, rows: TableLists): Promise<void> {
  const grouped = new Map<DossierId, DossierWrite>();
  for (const table of TABLE_NAMES) {
    for (const [id, list] of byDossier<{ id: string; dossierId: DossierId }>(rows[table] as { id: string; dossierId: DossierId }[] | undefined)) {
      let batch = grouped.get(id);
      if (batch === undefined) grouped.set(id, (batch = {}));
      (batch as Record<string, { insert: unknown[] }>)[table] = { insert: list };
    }
  }
  for (const [id, batch] of grouped) await adapter.dossier(id).write(batch);
}

/** Words of a text, lower case and without accents (as the engine's text index cuts them). */
export function words(text: string): string[] {
  return text.normalize('NFD').replace(/\p{M}+/gu, '').toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
}

/**
 * Queries computed from the rows (an engine without graph or text index: Dexie,
 * kept for tests and as the source of the move to NeuroneDB).
 */
export function queriesFromRows(dossier: DossierStorage): DossierQueries {
  const adjacency = async () => {
    const out = new Map<string, Set<string>>();
    const add = (a: string, b: string) => {
      let s = out.get(a);
      if (s === undefined) out.set(a, (s = new Set()));
      s.add(b);
    };
    for (const l of await dossier.links.all()) {
      add(l.fromId, l.toId);
      add(l.toId, l.fromId);
    }
    return out;
  };
  return {
    async neighbors(start, opts = {}) {
      const adj = await adjacency();
      const seen = new Set([start]);
      const found: ElementId[] = [];
      let frontier = [start];
      for (let d = 0; d < (opts.depth ?? 1) && frontier.length > 0; d++) {
        const next: ElementId[] = [];
        for (const n of frontier) for (const m of adj.get(n) ?? []) {
          if (seen.has(m)) continue;
          seen.add(m);
          next.push(m as ElementId);
          found.push(m as ElementId);
          if (found.length >= (opts.limit ?? Infinity)) return found;
        }
        frontier = next;
      }
      return found;
    },
    async path(fromId, toId, opts = {}) {
      if (fromId === toId) return [fromId];
      const adj = await adjacency();
      const prev = new Map<string, string>([[fromId, '']]);
      let frontier = [fromId as string];
      for (let d = 0; d < (opts.maxDepth ?? 4) && frontier.length > 0; d++) {
        const next: string[] = [];
        for (const n of frontier) for (const m of adj.get(n) ?? []) {
          if (prev.has(m)) continue;
          prev.set(m, n);
          if (m === toId) {
            const chain = [m];
            for (let c = n; c !== ''; c = prev.get(c)!) chain.unshift(c);
            return chain as ElementId[];
          }
          next.push(m);
        }
        frontier = next;
      }
      return null;
    },
    async search(text, opts = {}) {
      const wanted = words(text);
      if (wanted.length === 0) return [];
      const last = wanted[wanted.length - 1];
      const out: Element[] = [];
      for (const e of await dossier.elements.all()) {
        const have = words(`${e.label ?? ''} ${e.notes ?? ''}`);
        if (wanted.slice(0, -1).every((w) => have.includes(w)) && have.some((w) => w.startsWith(last))) out.push(e);
        if (out.length >= (opts.limit ?? 50)) break;
      }
      return out;
    },
  };
}

/** Refuses rows that do not belong to the dossier they are written to. */
export function checkDossier(dossierId: DossierId, rows: { id: string; dossierId?: unknown }[]): void {
  const stray = rows.find((r) => r.dossierId !== dossierId);
  if (stray) throw new Error(`Row ${stray.id} belongs to dossier ${String(stray.dossierId)}, not ${dossierId}`);
}

let current: StorageAdapter | null = null;

/** The store in use: Dexie unless another one was set. */
export function storage(): StorageAdapter {
  return (current ??= createDexieStorage());
}

/** Swaps the store (another engine, tests); null goes back to Dexie. */
export function setStorage(store: StorageAdapter | null): void {
  current = store;
}
