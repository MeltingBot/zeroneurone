import { byDossier, storage } from '../storage';
import { generateUUID } from '../../utils';
import type { CanvasTab, TabId, DossierId } from '../../types';

/**
 * Rehydrate CanvasTab dates (IndexedDB stores as strings)
 */
function rehydrateTab(tab: CanvasTab): CanvasTab {
  return {
    ...tab,
    excludedElementIds: tab.excludedElementIds ?? [],
    createdAt: new Date(tab.createdAt),
    updatedAt: new Date(tab.updatedAt),
  };
}

const store = (dossierId: DossierId) => storage().dossier(dossierId).canvasTabs;

export const tabRepository = {
  /**
   * Get all tabs for a dossier, sorted by order
   */
  async getByDossier(dossierId: DossierId): Promise<CanvasTab[]> {
    const tabs = await store(dossierId).all();
    return tabs.sort((a, b) => a.order - b.order).map(rehydrateTab);
  },

  /**
   * Get a tab by ID
   */
  async getById(dossierId: DossierId, id: TabId): Promise<CanvasTab | undefined> {
    const tab = await store(dossierId).get(id);
    return tab ? rehydrateTab(tab) : undefined;
  },

  /**
   * Create a new tab
   */
  async create(
    dossierId: DossierId,
    name: string,
    order: number,
  ): Promise<CanvasTab> {
    const now = new Date();
    const tab: CanvasTab = {
      id: generateUUID(),
      dossierId,
      name,
      order,
      memberElementIds: [],
      excludedElementIds: [],
      viewport: { x: 0, y: 0, zoom: 1 },
      createdAt: now,
      updatedAt: now,
    };
    await store(dossierId).insert([tab]);
    return tab;
  },

  /**
   * Update a tab
   */
  async update(
    dossierId: DossierId,
    id: TabId,
    changes: Partial<Omit<CanvasTab, 'id' | 'dossierId' | 'createdAt'>>,
  ): Promise<void> {
    await store(dossierId).patch([{ id, changes: { ...changes, updatedAt: new Date() } }]);
  },

  /**
   * Delete a tab
   */
  async delete(dossierId: DossierId, id: TabId): Promise<void> {
    await store(dossierId).delete([id]);
  },

  /**
   * Delete all tabs for a dossier
   */
  async deleteByDossier(dossierId: DossierId): Promise<void> {
    await store(dossierId).delete(await store(dossierId).ids());
  },

  /**
   * Bulk upsert tabs (for Y.js sync — insert or update)
   */
  async bulkUpsert(tabs: CanvasTab[]): Promise<void> {
    for (const [dossierId, rows] of byDossier(tabs)) await store(dossierId).put(rows);
  },

  /**
   * Remove an element from all tabs of a dossier
   * (called when an element is deleted)
   */
  async removeElementFromAllTabs(
    dossierId: DossierId,
    elementId: string,
  ): Promise<void> {
    return this.removeElementsFromAllTabs(dossierId, [elementId]);
  },

  /** One read and one write per affected tab, whatever the number of ids */
  async removeElementsFromAllTabs(
    dossierId: DossierId,
    elementIds: string[],
  ): Promise<void> {
    if (elementIds.length === 0) return;
    const gone = new Set(elementIds);
    const tabs = await store(dossierId).all();
    const updates = tabs
      .filter(tab => tab.memberElementIds.some(id => gone.has(id)) || (tab.excludedElementIds ?? []).some(id => gone.has(id)))
      .map(tab => ({
        id: tab.id,
        changes: {
          memberElementIds: tab.memberElementIds.filter(id => !gone.has(id)),
          excludedElementIds: (tab.excludedElementIds ?? []).filter(id => !gone.has(id)),
          updatedAt: new Date(),
        },
      }));

    await store(dossierId).patch(updates);
  },
};
