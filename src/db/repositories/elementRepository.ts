import { db } from '../database';
import { byDossier, storage } from '../storage';
import { generateUUID } from '../../utils';
import { oneAtATime } from './oneAtATime';
import type {
  Element,
  ElementId,
  ElementVisual,
  DossierId,
  Position,
} from '../../types';
import { DEFAULT_ELEMENT_VISUAL as defaultVisual } from '../../types';

// Helper to rehydrate dates from IndexedDB (they come back as strings)
export function rehydrateElement(element: Element): Element {
  return {
    ...element,
    date: element.date ? new Date(element.date) : null,
    dateRange: element.dateRange ? {
      ...element.dateRange, // keeps precision / approximate
      start: element.dateRange.start ? new Date(element.dateRange.start) : null,
      end: element.dateRange.end ? new Date(element.dateRange.end) : null,
    } : null,
    events: (element.events || []).map(event => ({
      ...event,
      date: new Date(event.date),
      dateEnd: event.dateEnd ? new Date(event.dateEnd) : undefined,
    })),
    createdAt: new Date(element.createdAt),
    updatedAt: new Date(element.updatedAt),
  };
}

function createDefaultElement(
  dossierId: DossierId,
  label: string,
  position: Position
): Element {
  return {
    id: generateUUID(),
    dossierId,
    label,
    notes: '',
    tags: [],
    properties: [],
    confidence: null,
    source: '',
    date: null,
    dateRange: null,
    position,
    isPositionLocked: false,
    geo: null,
    events: [],
    visual: { ...defaultVisual },
    assetIds: [],
    parentGroupId: null,
    isGroup: false,
    isAnnotation: false,
    childIds: [],
    createdAt: new Date(),
    updatedAt: new Date(),
  };
}

const store = (dossierId: DossierId) => storage().dossier(dossierId).elements;

export const elementRepository = {
  async create(
    dossierId: DossierId,
    label: string,
    position: Position,
    options: Partial<Element> = {}
  ): Promise<Element> {
    const element = createDefaultElement(dossierId, label, position);
    Object.assign(element, options);

    await store(dossierId).insert([element]);
    await db.dossiers.update(dossierId, { updatedAt: new Date() });

    return element;
  },

  async getById(dossierId: DossierId, id: ElementId): Promise<Element | undefined> {
    const element = await store(dossierId).get(id);
    return element ? rehydrateElement(element) : undefined;
  },

  async getByDossier(dossierId: DossierId): Promise<Element[]> {
    const elements = await store(dossierId).all();
    return elements.map(rehydrateElement);
  },

  async getByParentGroup(dossierId: DossierId, parentGroupId: ElementId): Promise<Element[]> {
    const elements = await store(dossierId).byParentGroup(parentGroupId);
    return elements.map(rehydrateElement);
  },

  async update(
    dossierId: DossierId,
    id: ElementId,
    changes: Omit<Partial<Element>, 'id' | 'dossierId' | 'createdAt' | 'visual'> & { visual?: Partial<ElementVisual> }
  ): Promise<void> {
    const element = await store(dossierId).get(id);
    if (!element) return;

    // Callers send only the visual fields they change: merge, since the store
    // replaces a nested object as a whole
    const { visual, ...rest } = changes;
    await store(dossierId).patch([{
      id,
      changes: {
        ...rest,
        ...(visual ? { visual: { ...element.visual, ...visual } } : {}),
        updatedAt: new Date(),
      },
    }]);

    await db.dossiers.update(dossierId, {
      updatedAt: new Date(),
    });
  },

  async delete(dossierId: DossierId, id: ElementId): Promise<void> {
    const element = await store(dossierId).get(id);
    if (!element) return;

    // A group takes its children with it (their own links stay, as before)
    const children = element.isGroup ? (await store(dossierId).byParentGroup(id)).map((c) => c.id) : [];
    await storage().dossier(dossierId).write({
      links: { deleteTouching: [id] },
      elements: { delete: [id, ...children] },
    });

    await db.dossiers.update(dossierId, {
      updatedAt: new Date(),
    });
  },

  async deleteMany(dossierId: DossierId, ids: ElementId[]): Promise<void> {
    if (ids.length === 0) return;

    // Links touching them go too, in the same write
    await storage().dossier(dossierId).write({ links: { deleteTouching: ids }, elements: { delete: ids } });

    await db.dossiers.update(dossierId, {
      updatedAt: new Date(),
    });
  },

  async addToGroup(dossierId: DossierId, elementId: ElementId, groupId: ElementId): Promise<void> {
    const group = await store(dossierId).get(groupId);
    if (!group || !group.isGroup) {
      throw new Error('Target is not a group');
    }

    await store(dossierId).patch([
      { id: elementId, changes: { parentGroupId: groupId } },
      { id: groupId, changes: { childIds: [...group.childIds, elementId], updatedAt: new Date() } },
    ]);
  },

  async removeFromGroup(dossierId: DossierId, elementId: ElementId): Promise<void> {
    const element = await store(dossierId).get(elementId);
    if (!element || !element.parentGroupId) return;

    const group = await store(dossierId).get(element.parentGroupId);
    if (group) {
      await store(dossierId).patch([{
        id: group.id,
        changes: { childIds: group.childIds.filter((id) => id !== elementId), updatedAt: new Date() },
      }]);
    }

    await store(dossierId).patch([{ id: elementId, changes: { parentGroupId: null } }]);
  },

  async createGroup(
    dossierId: DossierId,
    name: string,
    elementIds: ElementId[],
    position: Position
  ): Promise<Element> {
    const group = await this.create(dossierId, name, position, {
      isGroup: true,
      childIds: elementIds,
    });

    await store(dossierId).patch(elementIds.map((id) => ({ id, changes: { parentGroupId: group.id } })));

    return group;
  },

  async updatePosition(dossierId: DossierId, id: ElementId, position: Position): Promise<void> {
    await store(dossierId).patch([{ id, changes: { position, updatedAt: new Date() } }]);
  },

  /**
   * The same changes on many elements, in one write (update() does one read
   * and one write each). The elements are read only when `visual` must be
   * merged into each one's; ids no longer stored are skipped.
   */
  async updateMany(
    dossierId: DossierId,
    ids: ElementId[],
    changes: Omit<Partial<Element>, 'id' | 'dossierId' | 'createdAt' | 'visual'> & { visual?: Partial<ElementVisual> }
  ): Promise<void> {
    if (ids.length === 0) return;
    const { visual, ...rest } = changes;
    const updatedAt = new Date();
    if (visual) {
      const current = await store(dossierId).getMany(ids);
      await store(dossierId).patch(current.flatMap((el) => (el ? [{ id: el.id, changes: { ...rest, visual: { ...el.visual, ...visual }, updatedAt } }] : [])));
    } else {
      await store(dossierId).patch(ids.map((id) => ({ id, changes: { ...rest, updatedAt } })));
    }
    await db.dossiers.update(dossierId, { updatedAt });
  },

  /**
   * Different changes per element, in one write; ids no longer stored are skipped.
   * A visual change is merged into each one's, as update() does.
   */
  async updateEach(
    dossierId: DossierId,
    updates: { id: ElementId; changes: Omit<Partial<Element>, 'id' | 'dossierId' | 'createdAt' | 'visual'> & { visual?: Partial<ElementVisual> } }[]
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

  async updatePositions(dossierId: DossierId, updates: { id: ElementId; position: Position }[]): Promise<void> {
    // One write for the whole batch (a layout moves thousands); ids no longer
    // stored are skipped, as update() does.
    const updatedAt = new Date();
    await store(dossierId).patch(updates.map(({ id, position }) => ({ id, changes: { position, updatedAt } })));
  },

  async addTag(dossierId: DossierId, id: ElementId, tag: string): Promise<void> {
    const element = await store(dossierId).get(id);
    if (!element) return;

    if (!element.tags.includes(tag)) {
      await store(dossierId).patch([{ id, changes: { tags: [...element.tags, tag], updatedAt: new Date() } }]);
    }
  },

  async removeTag(dossierId: DossierId, id: ElementId, tag: string): Promise<void> {
    const element = await store(dossierId).get(id);
    if (!element) return;

    await store(dossierId).patch([{ id, changes: { tags: element.tags.filter((t) => t !== tag), updatedAt: new Date() } }]);
  },

  async addAsset(dossierId: DossierId, id: ElementId, assetId: string): Promise<void> {
    // One at a time per element: files attached at the same time to one element all stay
    await oneAtATime(`element:${dossierId}:${id}`, async () => {
      const element = await store(dossierId).get(id);
      if (!element || element.assetIds.includes(assetId)) return;
      await store(dossierId).patch([{ id, changes: { assetIds: [...element.assetIds, assetId], updatedAt: new Date() } }]);
    });
  },

  async removeAsset(dossierId: DossierId, id: ElementId, assetId: string): Promise<void> {
    const element = await store(dossierId).get(id);
    if (!element) return;

    await store(dossierId).patch([{ id, changes: { assetIds: element.assetIds.filter((a) => a !== assetId), updatedAt: new Date() } }]);
  },

  /**
   * Bulk upsert elements (insert or update)
   * Used for syncing from Y.Doc to the store
   */
  async bulkUpsert(elements: Element[]): Promise<void> {
    for (const [dossierId, rows] of byDossier(elements)) await store(dossierId).put(rows);
  },

  /**
   * Delete elements not in the given list of IDs
   * Used for syncing deletions from Y.Doc to the store
   */
  async deleteNotIn(dossierId: DossierId, keepIds: ElementId[]): Promise<void> {
    const keepSet = new Set<string>(keepIds);
    const toDelete = (await store(dossierId).ids()).filter((id) => !keepSet.has(id));
    await store(dossierId).delete(toDelete);
  },
};
