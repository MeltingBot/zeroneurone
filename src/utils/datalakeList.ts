import type { ReferentialSummary } from '../db/storageSelect';
import { isRedacted } from './discreetRedaction';

export type DataLakeSort = 'name' | 'created';

/**
 * The DataLakes of the list: those whose name holds the query (case ignored), by name or newest first. In
 * discreet mode a masked DataLake never matches a query, and the order by name puts it after the others
 * (newest first): its place in the alphabet would tell something of its name.
 */
export function filterSortDataLakes(rows: readonly ReferentialSummary[], query: string, sort: DataLakeSort, discreet = false): ReferentialSummary[] {
  const needle = query.trim().toLowerCase();
  const kept = needle === '' ? [...rows] : rows.filter((r) => !isRedacted(r, discreet) && r.name.toLowerCase().includes(needle));
  return kept.sort((a, b) => {
    if (sort === 'created') return b.createdAt - a.createdAt;
    const ra = isRedacted(a, discreet);
    const rb = isRedacted(b, discreet);
    if (ra !== rb) return ra ? 1 : -1;
    return ra ? b.createdAt - a.createdAt : a.name.localeCompare(b.name);
  });
}
