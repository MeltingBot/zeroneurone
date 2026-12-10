import type { ReferentialSummary } from '../db/storageSelect';

export type DataLakeSort = 'name' | 'created';

/** The DataLakes of the list: those whose name holds the query (case ignored), by name or newest first. */
export function filterSortDataLakes(rows: readonly ReferentialSummary[], query: string, sort: DataLakeSort): ReferentialSummary[] {
  const needle = query.trim().toLowerCase();
  const kept = needle === '' ? [...rows] : rows.filter((r) => r.name.toLowerCase().includes(needle));
  return kept.sort((a, b) => (sort === 'created' ? b.createdAt - a.createdAt : a.name.localeCompare(b.name)));
}
