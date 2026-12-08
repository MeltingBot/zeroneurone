import { generateUUID } from '../../utils';
import { storage } from '../storage';
import type { SavedQuery, SavedQueryId, DossierId } from '../../types';

/** A Date as stored (JSON, `toISOString`): the parser's DATE values come back as this text. */
const STORED_DATE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

/**
 * The query's Dates again: the parser puts a Date in a condition (`date >= 2024-03-05`), which Dexie kept
 * and NeuroneDB, like a ZIP archive, stores as its ISO text; compared as text, the condition then matches
 * nothing. A text value in exactly that form is read as the date it writes.
 */
function reviveDates(node: unknown): unknown {
  if (node === null || typeof node !== 'object') return node;
  const n = node as Record<string, unknown>;
  switch (n.type) {
    case 'and':
    case 'or':
      return Array.isArray(n.children) ? { ...n, children: n.children.map(reviveDates) } : n;
    case 'not':
      return { ...n, child: reviveDates(n.child) };
    case 'within':
    case 'shares':
      return { ...n, target: reviveDates(n.target), ...(n.via !== undefined ? { via: reviveDates(n.via) } : {}) };
    case 'path':
      return { ...n, from: reviveDates(n.from), to: reviveDates(n.to), ...(n.via !== undefined ? { via: reviveDates(n.via) } : {}) };
    case 'condition':
      return typeof n.value === 'string' && STORED_DATE.test(n.value) ? { ...n, value: new Date(n.value) } : n;
    default:
      return n;
  }
}

function rehydrate(q: SavedQuery): SavedQuery {
  return {
    ...q,
    ...(q.ast ? { ast: reviveDates(q.ast) as SavedQuery['ast'] } : {}),
    createdAt: new Date(q.createdAt),
    updatedAt: new Date(q.updatedAt),
  };
}

const store = (dossierId: DossierId) => storage().dossier(dossierId).savedQueries;

export const queryRepository = {
  async getByDossierId(dossierId: DossierId): Promise<SavedQuery[]> {
    const rows = await store(dossierId).all();
    return rows.map(rehydrate);
  },

  async getById(dossierId: DossierId, id: SavedQueryId): Promise<SavedQuery | undefined> {
    const row = await store(dossierId).get(id);
    return row ? rehydrate(row) : undefined;
  },

  async create(
    dossierId: DossierId,
    data: Pick<SavedQuery, 'name' | 'description' | 'ast' | 'queryText' | 'defaultOutput' | 'tableColumns' | 'target'>,
  ): Promise<SavedQuery> {
    const now = new Date();
    const query: SavedQuery = {
      id: generateUUID(),
      dossierId,
      name: data.name,
      description: data.description,
      ast: data.ast,
      queryText: data.queryText,
      defaultOutput: data.defaultOutput,
      tableColumns: data.tableColumns,
      ...(data.target ? { target: { kind: 'referential' as const, id: data.target.id } } : {}),
      createdAt: now,
      updatedAt: now,
    };
    await store(dossierId).insert([query]);
    return query;
  },

  async update(dossierId: DossierId, id: SavedQueryId, changes: Partial<SavedQuery>): Promise<void> {
    await store(dossierId).patch([{ id, changes: { ...changes, updatedAt: new Date() } }]);
  },

  async delete(dossierId: DossierId, id: SavedQueryId): Promise<void> {
    await store(dossierId).delete([id]);
  },

  async deleteByDossierId(dossierId: DossierId): Promise<void> {
    await store(dossierId).delete(await store(dossierId).ids());
  },
};
