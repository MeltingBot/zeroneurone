import { db } from '../database';
import { byDossier, storage } from '../storage';
import { generateUUID } from '../../utils';
import { oneAtATime } from './oneAtATime';
import type { Link, LinkId, LinkVisual, ElementId, DossierId } from '../../types';
import { DEFAULT_LINK_VISUAL } from '../../types';

// Helper to rehydrate dates from IndexedDB (they come back as strings)
// Also migrates old curveOffset format (number) to new format ({ x, y })
export function rehydrateLink(link: Link): Link {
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
    dateRange: link.dateRange ? {
      ...link.dateRange, // keeps precision / approximate
      start: link.dateRange.start ? new Date(link.dateRange.start) : null,
      end: link.dateRange.end ? new Date(link.dateRange.end) : null,
    } : null,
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

const store = (dossierId: DossierId) => storage().dossier(dossierId).links;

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

    await store(dossierId).insert([link]);
    await db.dossiers.update(dossierId, { updatedAt: new Date() });

    return link;
  },

  async getById(dossierId: DossierId, id: LinkId): Promise<Link | undefined> {
    const link = await store(dossierId).get(id);
    return link ? rehydrateLink(link) : undefined;
  },

  async getByDossier(dossierId: DossierId): Promise<Link[]> {
    const links = await store(dossierId).all();
    return links.map(rehydrateLink);
  },

  async getByElement(dossierId: DossierId, elementId: ElementId): Promise<Link[]> {
    const links = await store(dossierId).touching([elementId]);
    return links.map(rehydrateLink);
  },

  async getLinksBetween(dossierId: DossierId, fromId: ElementId, toId: ElementId): Promise<Link[]> {
    const links = (await store(dossierId).touching([fromId])).filter(
      (link) => (link.fromId === fromId && link.toId === toId) || (link.fromId === toId && link.toId === fromId),
    );
    // Forward links first, then reverse ones
    links.sort((a, b) => Number(a.fromId !== fromId) - Number(b.fromId !== fromId));
    return links.map(rehydrateLink);
  },

  async update(
    dossierId: DossierId,
    id: LinkId,
    changes: Omit<Partial<Link>, 'id' | 'dossierId' | 'createdAt' | 'visual'> & { visual?: Partial<LinkVisual> }
  ): Promise<void> {
    const link = await store(dossierId).get(id);
    if (!link) return;

    // Callers send only the visual fields they change: merge, since the store
    // replaces a nested object as a whole
    const { visual, ...rest } = changes;
    await store(dossierId).patch([{
      id,
      changes: {
        ...rest,
        ...(visual ? { visual: { ...link.visual, ...visual } } : {}),
        updatedAt: new Date(),
      },
    }]);

    await db.dossiers.update(dossierId, {
      updatedAt: new Date(),
    });
  },

  /** The same changes on many links, in one write (as elementRepository.updateMany); ids no longer stored are skipped. */
  async updateMany(
    dossierId: DossierId,
    ids: LinkId[],
    changes: Omit<Partial<Link>, 'id' | 'dossierId' | 'createdAt' | 'visual'> & { visual?: Partial<LinkVisual> }
  ): Promise<void> {
    if (ids.length === 0) return;
    const { visual, ...rest } = changes;
    const updatedAt = new Date();
    if (visual) {
      const current = await store(dossierId).getMany(ids);
      await store(dossierId).patch(current.flatMap((l) => (l ? [{ id: l.id, changes: { ...rest, visual: { ...l.visual, ...visual }, updatedAt } }] : [])));
    } else {
      await store(dossierId).patch(ids.map((id) => ({ id, changes: { ...rest, updatedAt } })));
    }
    await db.dossiers.update(dossierId, { updatedAt });
  },

  /**
   * Different changes per link, in one write; ids no longer stored are skipped.
   * A visual change is merged into each one's, as update() does.
   */
  async updateEach(
    dossierId: DossierId,
    updates: { id: LinkId; changes: Omit<Partial<Link>, 'id' | 'dossierId' | 'createdAt' | 'visual'> & { visual?: Partial<LinkVisual> } }[]
  ): Promise<void> {
    if (updates.length === 0) return;
    const updatedAt = new Date();
    const withVisual = updates.filter((u) => u.changes.visual);
    const current = withVisual.length > 0 ? await store(dossierId).getMany(withVisual.map((u) => u.id)) : [];
    const visualOf = new Map(current.flatMap((x) => (x ? [[x.id, x.visual] as const] : [])));
    await store(dossierId).patch(updates.flatMap(({ id, changes }) => {
      const { visual, ...rest } = changes;
      if (!visual) return [{ id, changes: { ...rest, updatedAt } }];
      const before = visualOf.get(id);
      return before ? [{ id, changes: { ...rest, visual: { ...before, ...visual }, updatedAt } }] : [];
    }));
    await db.dossiers.update(dossierId, { updatedAt });
  },

  /** A file attached to the link (ZN 2.96: files on links), as on an element */
  async addAsset(dossierId: DossierId, id: LinkId, assetId: string): Promise<void> {
    // One at a time per link: files attached at the same time to one link all stay
    await oneAtATime(`link:${dossierId}:${id}`, async () => {
      const link = await store(dossierId).get(id);
      const current = link?.assetIds ?? [];
      if (!link || current.includes(assetId)) return;
      await store(dossierId).patch([{ id, changes: { assetIds: [...current, assetId], updatedAt: new Date() } }]);
    });
  },

  async removeAsset(dossierId: DossierId, id: LinkId, assetId: string): Promise<void> {
    const link = await store(dossierId).get(id);
    if (!link) return;
    await store(dossierId).patch([{ id, changes: { assetIds: (link.assetIds ?? []).filter((a) => a !== assetId), updatedAt: new Date() } }]);
  },

  async delete(dossierId: DossierId, id: LinkId): Promise<void> {
    await store(dossierId).delete([id]);
    await db.dossiers.update(dossierId, {
      updatedAt: new Date(),
    });
  },

  async deleteMany(dossierId: DossierId, ids: LinkId[]): Promise<void> {
    if (ids.length === 0) return;
    await store(dossierId).delete(ids);
    await db.dossiers.update(dossierId, {
      updatedAt: new Date(),
    });
  },

  async deleteByElement(dossierId: DossierId, elementId: ElementId): Promise<void> {
    await storage().dossier(dossierId).write({ links: { deleteTouching: [elementId] } });
  },

  /**
   * Bulk upsert links (insert or update)
   * Used for syncing from Y.Doc to the store
   */
  async bulkUpsert(links: Link[]): Promise<void> {
    for (const [dossierId, rows] of byDossier(links)) await store(dossierId).put(rows);
  },

  /**
   * Delete links not in the given list of IDs
   * Used for syncing deletions from Y.Doc to the store
   */
  async deleteNotIn(dossierId: DossierId, keepIds: LinkId[]): Promise<void> {
    const keepSet = new Set<string>(keepIds);
    const toDelete = (await store(dossierId).ids()).filter((id) => !keepSet.has(id));
    await store(dossierId).delete(toDelete);
  },
};
