import type { Table } from 'dexie';
import { db } from './database';
import type { DossierId, ElementId, Link } from '../types';
import {
  checkDossier,
  insertGrouped,
  queriesFromRows,
  TABLE_NAMES,
  type TableRows,
  type DossierStorage,
  type DossierWrite,
  type ElementRows,
  type LinkRows,
  type RowPatch,
  type Rows,
  type StorageAdapter,
  type TableName,
} from './storage';

type Listener = (table: TableName, rows: number) => void;

/** One Dexie table seen from one dossier: rows of other dossiers are invisible. */
function rows<T extends { id: string; dossierId: DossierId }>(
  dossierId: DossierId,
  table: () => Table<T, string>,
  name: TableName,
  listeners: Set<Listener>,
): Rows<T> {
  const mine = (row: T | undefined) => (row !== undefined && row.dossierId === dossierId ? row : undefined);
  const scoped = () => table().where('dossierId').equals(dossierId);
  return {
    get: async (id) => mine(await table().get(id)),
    getMany: async (ids) => (await table().bulkGet(ids)).map(mine),
    all: () => scoped().toArray(),
    ids: async () => (await scoped().primaryKeys()) as string[],
    count: () => scoped().count(),
    put: async (list) => {
      checkDossier(dossierId, list);
      if (list.length > 0) await table().bulkPut(list);
    },
    insert: async (list) => {
      if (list.length === 0) return;
      checkDossier(dossierId, list);
      await table().bulkAdd(list);
      for (const listener of listeners) listener(name, list.length);
    },
    // Ids are unique across the whole Dexie table, so a row of another dossier
    // cannot carry one of these: written as given, with no read first (with
    // encryption, a read decrypts the row)
    patch: async (patches: RowPatch<T>[]) => {
      // Dexie's own types want key paths; a shallow merge of fields is what is meant
      if (patches.length > 0) await table().bulkUpdate(patches.map(({ id, changes }) => ({ key: id, changes: changes as never })));
    },
    delete: async (ids) => {
      if (ids.length > 0) await table().bulkDelete(ids);
    },
  };
}

/** The Dexie table that holds a dossier table's rows. */
function tableOf<K extends TableName>(name: K): Table<TableRows[K], string> {
  return (db as unknown as Record<TableName, Table<TableRows[K], string>>)[name];
}

const allTables = () => TABLE_NAMES.map((name) => tableOf(name));

function dossierStorage(dossierId: DossierId, listeners: Set<Listener>): DossierStorage {
  const plain = <K extends TableName>(name: K) => rows<TableRows[K]>(dossierId, () => tableOf(name), name, listeners);
  const elements: ElementRows = {
    ...plain('elements'),
    byParentGroup: (groupId: ElementId) => db.elements.where({ parentGroupId: groupId }).filter((e) => e.dossierId === dossierId).toArray(),
  };
  const links: LinkRows = {
    ...plain('links'),
    touching: async (elementIds) => {
      if (elementIds.length === 0) return [];
      const [from, to] = await Promise.all([
        db.links.where('fromId').anyOf(elementIds).toArray(),
        db.links.where('toId').anyOf(elementIds).toArray(),
      ]);
      const found = new Map<string, Link>();
      for (const l of [...from, ...to]) if (l.dossierId === dossierId) found.set(l.id, l);
      return [...found.values()];
    },
  };
  const tables = {
    elements,
    links,
    views: plain('views'),
    reports: plain('reports'),
    canvasTabs: plain('canvasTabs'),
    savedQueries: plain('savedQueries'),
    comments: plain('comments'),
  };
  return {
    id: dossierId,
    ...tables,
    async write(batch: DossierWrite) {
      const ops = batch as Record<TableName, { put?: unknown[]; insert?: unknown[]; delete?: string[] } | undefined>;
      // Deletions first (every table), then writes, as in one engine transaction
      await db.transaction('rw', allTables(), async () => {
        if (batch.links?.deleteTouching?.length) await links.delete((await links.touching(batch.links.deleteTouching)).map((x) => x.id));
        for (const name of TABLE_NAMES) await tables[name].delete(ops[name]?.delete ?? []);
        for (const name of TABLE_NAMES) {
          await (tables[name] as Rows<{ id: string }>).put((ops[name]?.put ?? []) as { id: string }[]);
          await (tables[name] as Rows<{ id: string }>).insert((ops[name]?.insert ?? []) as { id: string }[]);
        }
      });
    },
    async clear() {
      await db.transaction('rw', allTables(), async () => {
        for (const name of TABLE_NAMES) await tableOf(name).where('dossierId').equals(dossierId).delete();
      });
    },
    // IndexedDB rows are deleted in place, as for every other Dexie table
    async erase() {},
  };
}

/** Each dossier's rows in the shared Dexie tables, found by their dossierId (encrypted by its middleware). */
export function createDexieStorage(): StorageAdapter {
  const listeners = new Set<Listener>();
  const adapter: StorageAdapter = {
    dossier: (id) => dossierStorage(id, listeners),
    queries: (id) => queriesFromRows(dossierStorage(id, listeners)),
    insertByDossier: (rows) => insertGrouped(adapter, rows),
    deleteDossier: (id) => dossierStorage(id, listeners).clear(),
    async clear() {
      await db.transaction('rw', allTables(), async () => {
        for (const name of TABLE_NAMES) await tableOf(name).clear();
      });
    },
    totals: async () => {
      const out = {} as Record<TableName, number>;
      for (const name of TABLE_NAMES) out[name] = await tableOf(name).count();
      return out;
    },
    onInsert(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    // One database for every dossier, always open
    using: (_dossierId, fn) => fn(),
    hold: async () => async () => {},
    pin: async () => {},
    unpin: async () => {},
  };
  return adapter;
}
