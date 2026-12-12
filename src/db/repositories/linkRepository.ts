import { db } from '../database';
import { generateUUID } from '../../utils';
import type { Link, LinkId, LinkVisual, ElementId, DossierId } from '../../types';
import { DEFAULT_LINK_VISUAL } from '../../types';
import { deleteDossierRowsNotIn, rehydrateDateRange, touchDossier } from './repositoryHelpers';

// Helper to rehydrate dates from IndexedDB (they come back as strings)
// Also migrates old curveOffset format (number) to new format ({ x, y })
function rehydrateLink(link: Link): Link {
  // Migrate old curveOffset format (number) to new 2D format ({ x, y })
  let curveOffset = link.curveOffset;
  if (typeof curveOffset === 'number') {
    // Old format was perpendicular offset - reset to zero for simplicity
    curveOffset = { x: 0, y: 0 };
  } else if (!curveOffset || typeof curveOffset !== 'object') {
    curveOffset = { x: 0, y: 0 };
  }

  return {
    ...link,
    tags: link.tags || [], // Ensure tags array exists for old links
    date: link.date ? new Date(link.date) : null,
    dateRange: rehydrateDateRange(link.dateRange),
    curveOffset,
    assetIds: Array.isArray(link.assetIds) ? link.assetIds : [],
    createdAt: new Date(link.createdAt),
    updatedAt: new Date(link.updatedAt),
  };
}

function createDefaultLink(
  dossierId: DossierId,
  fromId: ElementId,
  toId: ElementId
): Link {
  return {
    id: generateUUID(),
    dossierId,
    fromId,
    toId,
    sourceHandle: null,
    targetHandle: null,
    label: '',
    notes: '',
    tags: [],
    properties: [],
    directed: false,
    direction: 'none',
    confidence: null,
    source: '',
    date: null,
    dateRange: null,
    visual: { ...DEFAULT_LINK_VISUAL },
    curveOffset: { x: 0, y: 0 },
    assetIds: [],
    createdAt: new Date(),
    updatedAt: new Date(),
  };
}

export const linkRepository = {
  async create(
    dossierId: DossierId,
    fromId: ElementId,
    toId: ElementId,
    options: Partial<Link> = {}
  ): Promise<Link> {
    // Prevent self-loops
    if (fromId === toId) {
      throw new Error('Self-loops are not allowed');
    }

    const link = createDefaultLink(dossierId, fromId, toId);
    Object.assign(link, options);

    await db.links.add(link);
    await touchDossier(dossierId);

    return link;
  },

  async getById(id: LinkId): Promise<Link | undefined> {
    const link = await db.links.get(id);
    return link ? rehydrateLink(link) : undefined;
  },

  async getByDossier(dossierId: DossierId): Promise<Link[]> {
    const links = await db.links.where({ dossierId }).toArray();
    return links.map(rehydrateLink);
  },

  async getByElement(elementId: ElementId): Promise<Link[]> {
    const links = await db.links
      .where('fromId')
      .equals(elementId)
      .or('toId')
      .equals(elementId)
      .toArray();
    return links.map(rehydrateLink);
  },

  async getLinksBetween(fromId: ElementId, toId: ElementId): Promise<Link[]> {
    const links = await db.links
      .where('fromId')
      .equals(fromId)
      .and((link) => link.toId === toId)
      .toArray();

    const reverseLinks = await db.links
      .where('fromId')
      .equals(toId)
      .and((link) => link.toId === fromId)
      .toArray();

    return [...links, ...reverseLinks].map(rehydrateLink);
  },

  async update(
    id: LinkId,
    changes: Omit<Partial<Link>, 'id' | 'dossierId' | 'createdAt' | 'visual'> & { visual?: Partial<LinkVisual> }
  ): Promise<void> {
    const link = await db.links.get(id);
    if (!link) return;

    // Callers send only the visual fields they change: merge, since Dexie
    // replaces a nested object as a whole
    const { visual, ...rest } = changes;
    await db.links.update(id, {
      ...rest,
      ...(visual ? { visual: { ...link.visual, ...visual } } : {}),
      updatedAt: new Date(),
    });

    await touchDossier(link.dossierId);
  },

  async addAsset(id: LinkId, assetId: string): Promise<void> {
    // One write transaction: files attached at the same time to one link all stay
    await db.transaction('rw', db.links, async () => {
      const link = await db.links.get(id);
      const current = link?.assetIds ?? [];
      if (!link || current.includes(assetId)) return;
      await db.links.update(id, { assetIds: [...current, assetId], updatedAt: new Date() });
    });
  },

  async removeAsset(id: LinkId, assetId: string): Promise<void> {
    const link = await db.links.get(id);
    if (!link) return;
    await db.links.update(id, {
      assetIds: (link.assetIds ?? []).filter((a) => a !== assetId),
      updatedAt: new Date(),
    });
  },

  async delete(id: LinkId): Promise<void> {
    const link = await db.links.get(id);
    if (!link) return;

    await db.links.delete(id);
    await touchDossier(link.dossierId);
  },

  async deleteMany(ids: LinkId[]): Promise<void> {
    if (ids.length === 0) return;

    // Read and delete in one transaction (see elementRepository.deleteMany)
    await db.transaction('rw', [db.links, db.dossiers], async () => {
      const first = await db.links.where('id').anyOf(ids).first();
      if (!first) return;
      const dossierId = first.dossierId;

      await db.links.where('id').anyOf(ids).delete();
      await touchDossier(dossierId);
    });
  },

  async deleteByElement(elementId: ElementId): Promise<void> {
    await db.links
      .where('fromId')
      .equals(elementId)
      .or('toId')
      .equals(elementId)
      .delete();
  },

  /**
   * Bulk upsert links (insert or update)
   * Used for syncing from Y.Doc to IndexedDB
   */
  async bulkUpsert(links: Link[]): Promise<void> {
    if (links.length === 0) return;
    await db.links.bulkPut(links);
  },

  /**
   * Delete links not in the given list of IDs
   * Used for syncing deletions from Y.Doc to IndexedDB
   */
  async deleteNotIn(dossierId: DossierId, keepIds: LinkId[]): Promise<void> {
    await deleteDossierRowsNotIn(db.links, dossierId, keepIds);
  },
};
