import { storage, type Rows } from '../db/storage';
import { rehydrateElement } from '../db/repositories/elementRepository';
import { rehydrateLink } from '../db/repositories/linkRepository';
import type { CanvasTab, Comment, DossierId, Element, ElementId, Link, Report, SavedQuery, View } from '../types';

/**
 * `api.storage`: what plugins read of each dossier, from its NeuroneDB base,
 * and the engine's queries over it. Read only: a plugin changes a dossier
 * through ZN's actions (`api.stores`), which write the dossier's Y.Doc, the
 * reference of the data and of its collaboration; a write straight into the
 * base would be overwritten by it.
 */

/** Reading methods of a table; `fix` rehydrates each row (dates come back as strings). */
export interface ReadRows<T> {
  get(id: string): Promise<T | undefined>;
  getMany(ids: string[]): Promise<(T | undefined)[]>;
  all(): Promise<T[]>;
  ids(): Promise<string[]>;
  count(): Promise<number>;
}

function readOnly<T extends { id: string }>(rows: Rows<T>, fix: (row: T) => T = (row) => row): ReadRows<T> {
  return {
    get: async (id) => {
      const row = await rows.get(id);
      return row === undefined ? undefined : fix(row);
    },
    getMany: async (ids) => (await rows.getMany(ids)).map((row) => (row === undefined ? undefined : fix(row))),
    all: async () => (await rows.all()).map(fix),
    ids: () => rows.ids(),
    count: () => rows.count(),
  };
}

export interface PluginDossierStorage {
  elements: ReadRows<Element>;
  links: ReadRows<Link>;
  views: ReadRows<View>;
  reports: ReadRows<Report>;
  canvasTabs: ReadRows<CanvasTab>;
  savedQueries: ReadRows<SavedQuery>;
  comments: ReadRows<Comment>;
}

export interface PluginQueries {
  /** Elements reached by following links, up to `depth` (1 by default), the start left out. */
  neighbors(elementId: ElementId, opts?: { depth?: number; limit?: number }): Promise<ElementId[]>;
  /** A shortest chain of elements from one to the other (both ends included), or null. */
  path(fromId: ElementId, toId: ElementId, opts?: { maxDepth?: number }): Promise<ElementId[] | null>;
  /** Elements whose label or notes hold every word (the last one as a word start), no ranking. */
  search(text: string, opts?: { limit?: number }): Promise<Element[]>;
}

export const pluginStorage = {
  /** A dossier's tables, read only. */
  dossier(dossierId: DossierId): PluginDossierStorage {
    const d = storage().dossier(dossierId);
    return {
      elements: readOnly(d.elements, rehydrateElement),
      links: readOnly(d.links, rehydrateLink),
      views: readOnly(d.views),
      reports: readOnly(d.reports),
      canvasTabs: readOnly(d.canvasTabs),
      savedQueries: readOnly(d.savedQueries),
      comments: readOnly(d.comments),
    };
  },
  /** The engine's queries over a dossier. */
  queries(dossierId: DossierId): PluginQueries {
    const q = storage().queries(dossierId);
    return {
      neighbors: (id, opts) => q.neighbors(id, opts),
      path: (a, b, opts) => q.path(a, b, opts),
      search: async (text, opts) => (await q.search(text, opts)).map(rehydrateElement),
    };
  },
};
