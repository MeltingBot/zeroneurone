import { storageDb } from '../db/storageDatabase';
import { db } from '../db/database';
import { storage } from '../db/storage';
import { elementRepository } from '../db/repositories/elementRepository';
import { linkRepository } from '../db/repositories/linkRepository';
import { syncService } from '../services/syncService';
import { markPending, pushRowsToYDoc, type RowRef } from '../services/rowsToYDoc';
import type { DossierId, Element, ElementId, Link, LinkId, Position } from '../types';

/**
 * The element and link repositories as plugins know them: methods that take an
 * id without its dossier. Inside ZN, the repositories name the dossier of every
 * row they touch (one storage base per dossier); here, the dossier is found
 * from the id, as Dexie found the row before, wherever it is: a row created
 * through these methods, the open dossier, the Dexie tables, then the bases of
 * the other dossiers. An id found nowhere behaves as before: nothing to read,
 * nothing written.
 *
 * An import plugin, for one, writes into a dossier it creates (often from the home
 * page, no dossier open), then attaches events with `update(id, changes)`.
 *
 * Every write lands in the dossier's copy, then reaches its Y.Doc, the
 * reference: at once if the dossier is open, at its next opening otherwise
 * (pendingRows). Before, these writes stayed in the copy, and the opening of a
 * dossier that already had a Y.Doc dropped them.
 */

type Table = 'elements' | 'links';

/** Dossier of the rows created or found through here (ids are unique across dossiers). */
const known = new Map<string, DossierId>();

function remember<T extends { id: string; dossierId: DossierId }>(row: T): T {
  known.set(row.id, row.dossierId);
  return row;
}

/** The dossier holding this row, or null if no dossier has it. */
async function locate(table: Table, id: string): Promise<DossierId | null> {
  const hit = known.get(id);
  if (hit) return hit;
  const has = async (dossierId: DossierId) => (await storage().dossier(dossierId)[table].get(id)) !== undefined;
  const found = (dossierId: DossierId) => {
    known.set(id, dossierId);
    return dossierId;
  };
  const open = syncService.getDossierId() as DossierId | null;
  if (open && (await has(open))) return found(open);
  // Dossiers kept in Dexie (all of them unless NeuroneDB is on)
  const row = await (table === 'elements' ? db.elements : db.links).get(id);
  if (row) return found(row.dossierId);
  // Dossiers in their own NeuroneDB base: each one opened in turn
  for (const { dossierId } of await storageDb.storageBases.toArray()) {
    if (dossierId !== open && (await has(dossierId))) return found(dossierId);
  }
  return null;
}

/** A method on one row: its dossier found from the id; `absent` when no dossier has it. */
function byRow<A extends unknown[], R>(
  table: Table,
  method: (dossierId: DossierId, id: string, ...rest: A) => Promise<R>,
  absent: R,
): (id: string, ...rest: A) => Promise<R> {
  return async (id, ...rest) => {
    const dossierId = await locate(table, id);
    return dossierId ? method(dossierId, id, ...rest) : absent;
  };
}

/** Ids grouped by their dossier; ids found nowhere are left out. */
async function groupByDossier<T>(table: Table, items: T[], idOf: (item: T) => string): Promise<Map<DossierId, T[]>> {
  const out = new Map<DossierId, T[]>();
  for (const item of items) {
    const dossierId = await locate(table, idOf(item));
    if (!dossierId) continue;
    let list = out.get(dossierId);
    if (list === undefined) out.set(dossierId, (list = []));
    list.push(item);
  }
  return out;
}

/** After a write: the rows reach the dossier's Y.Doc now if it is open, at its next opening otherwise. */
async function synced(dossierId: DossierId, rows: RowRef[]): Promise<void> {
  if (rows.length === 0) return;
  const ydoc = syncService.getDossierId() === dossierId ? syncService.getYDoc() : null;
  if (ydoc) await pushRowsToYDoc(ydoc, dossierId, rows);
  else await markPending(dossierId, rows);
}

/** Rows touched by a write; `fields` the fields it changed (null: the whole row). */
const refs = (table: RowRef['table'], ids: string[], fields: string[] | null = null): RowRef[] => ids.map((id) => ({ table, id, fields }));
/** The fields a change object sets, with the update date the repositories add. */
const changed = (changes: object): string[] => [...Object.keys(changes), 'updatedAt'];

/** Links that a deletion of these elements takes with it. */
async function linksTouching(dossierId: DossierId, elementIds: string[]): Promise<RowRef[]> {
  return refs('links', (await storage().dossier(dossierId).links.touching(elementIds as ElementId[])).map((x) => x.id));
}

const e = elementRepository;
const l = linkRepository;

export const pluginElementRepository = {
  async create(...args: Parameters<typeof e.create>): Promise<Element> {
    const element = remember(await e.create(...args));
    await synced(element.dossierId, refs('elements', [element.id]));
    return element;
  },
  async createGroup(...args: Parameters<typeof e.createGroup>): Promise<Element> {
    const group = remember(await e.createGroup(...args));
    await synced(group.dossierId, [...refs('elements', [group.id]), ...refs('elements', args[2], ['parentGroupId'])]);
    return group;
  },
  getByDossier: e.getByDossier,
  bulkUpsert: async (rows: Element[]): Promise<void> => {
    await e.bulkUpsert(rows);
    for (const row of rows) await synced(row.dossierId, refs('elements', [row.id]));
  },
  deleteNotIn: e.deleteNotIn,
  getById: byRow('elements', (d, id: ElementId) => e.getById(d, id), undefined),
  getByParentGroup: byRow('elements', (d, groupId: ElementId) => e.getByParentGroup(d, groupId), [] as Element[]),
  update: byRow('elements', async (d, id: ElementId, changes: Parameters<typeof e.update>[2]) => {
    await e.update(d, id, changes);
    await synced(d, refs('elements', [id], changed(changes)));
  }, undefined),
  delete: byRow('elements', async (d, id: ElementId) => {
    const element = await e.getById(d, id);
    const children = element?.isGroup ? (await e.getByParentGroup(d, id)).map((c) => c.id) : [];
    const links = await linksTouching(d, [id]);
    await e.delete(d, id);
    await synced(d, [...refs('elements', [id, ...children]), ...links]);
  }, undefined),
  async deleteMany(ids: ElementId[]): Promise<void> {
    for (const [d, list] of await groupByDossier('elements', ids, (id) => id)) {
      const links = await linksTouching(d, list);
      await e.deleteMany(d, list);
      await synced(d, [...refs('elements', list), ...links]);
    }
  },
  addToGroup: byRow('elements', async (d, elementId: ElementId, groupId: ElementId) => {
    await e.addToGroup(d, elementId, groupId);
    await synced(d, [...refs('elements', [elementId], ['parentGroupId']), ...refs('elements', [groupId], ['childIds', 'updatedAt'])]);
  }, undefined),
  removeFromGroup: byRow('elements', async (d, elementId: ElementId) => {
    const parent = (await e.getById(d, elementId))?.parentGroupId;
    await e.removeFromGroup(d, elementId);
    await synced(d, [...refs('elements', [elementId], ['parentGroupId']), ...(parent ? refs('elements', [parent], ['childIds', 'updatedAt']) : [])]);
  }, undefined),
  updatePosition: byRow('elements', async (d, id: ElementId, position: Position) => {
    await e.updatePosition(d, id, position);
    await synced(d, refs('elements', [id], ['position', 'updatedAt']));
  }, undefined),
  async updatePositions(updates: { id: ElementId; position: Position }[]): Promise<void> {
    for (const [d, list] of await groupByDossier('elements', updates, (u) => u.id)) {
      await e.updatePositions(d, list);
      await synced(d, refs('elements', list.map((u) => u.id), ['position', 'updatedAt']));
    }
  },
  addTag: byRow('elements', async (d, id: ElementId, tag: string) => {
    await e.addTag(d, id, tag);
    await synced(d, refs('elements', [id], ['tags', 'updatedAt']));
  }, undefined),
  removeTag: byRow('elements', async (d, id: ElementId, tag: string) => {
    await e.removeTag(d, id, tag);
    await synced(d, refs('elements', [id], ['tags', 'updatedAt']));
  }, undefined),
  addAsset: byRow('elements', async (d, id: ElementId, assetId: string) => {
    await e.addAsset(d, id, assetId);
    await synced(d, refs('elements', [id], ['assetIds', 'updatedAt']));
  }, undefined),
  removeAsset: byRow('elements', async (d, id: ElementId, assetId: string) => {
    await e.removeAsset(d, id, assetId);
    await synced(d, refs('elements', [id], ['assetIds', 'updatedAt']));
  }, undefined),
};

export const pluginLinkRepository = {
  async create(...args: Parameters<typeof l.create>): Promise<Link> {
    const link = remember(await l.create(...args));
    await synced(link.dossierId, refs('links', [link.id]));
    return link;
  },
  getByDossier: l.getByDossier,
  bulkUpsert: async (rows: Link[]): Promise<void> => {
    await l.bulkUpsert(rows);
    for (const row of rows) await synced(row.dossierId, refs('links', [row.id]));
  },
  deleteNotIn: l.deleteNotIn,
  getById: byRow('links', (d, id: LinkId) => l.getById(d, id), undefined),
  // Methods given an element: its dossier is the links' dossier
  getByElement: byRow('elements', (d, elementId: ElementId) => l.getByElement(d, elementId), [] as Link[]),
  getLinksBetween: byRow('elements', (d, fromId: ElementId, toId: ElementId) => l.getLinksBetween(d, fromId, toId), [] as Link[]),
  deleteByElement: byRow('elements', async (d, elementId: ElementId) => {
    const links = await linksTouching(d, [elementId]);
    await l.deleteByElement(d, elementId);
    await synced(d, links);
  }, undefined),
  update: byRow('links', async (d, id: LinkId, changes: Parameters<typeof l.update>[2]) => {
    await l.update(d, id, changes);
    await synced(d, refs('links', [id], changed(changes)));
  }, undefined),
  delete: byRow('links', async (d, id: LinkId) => {
    await l.delete(d, id);
    await synced(d, refs('links', [id]));
  }, undefined),
  async deleteMany(ids: LinkId[]): Promise<void> {
    for (const [d, list] of await groupByDossier('links', ids, (id) => id)) {
      await l.deleteMany(d, list);
      await synced(d, refs('links', list));
    }
  },
};
