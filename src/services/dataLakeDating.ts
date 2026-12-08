import { IMPORTED_ELEMENTS, TIME_FIELDS, TIME_INDEX, REV_FIELD } from '../db/importedData';
import type { NeuroneDBHandle } from '../db/neuronedbStorage';
import { coerceForTarget } from '../utils/jsonMapping';
import { massKeys } from './query/ndb/importedRun';

/**
 * Dating a DataLake after its import: its elements take their date (`t`, read
 * by the Timeline's index) from one of their properties, as the import does
 * for a column mapped as Date. No re-import: the elements are written again,
 * page by page.
 */

/** Documents read and written again at once. */
const PAGE = 5_000;

const timeOf = (v: unknown): number | null => {
  const d = coerceForTarget(v, 'date');
  return d instanceof Date && Number.isFinite(d.getTime()) ? d.getTime() : null;
};

/**
 * The properties that read as dates in a sample of the DataLake: most of
 * their values a date (as the import reads one), and not all the same one.
 * Most dated first.
 */
export async function dateCandidates(base: Pick<NeuroneDBHandle, 'scan' | 'inBox' | 'getMany' | 'collections'>): Promise<string[]> {
  const { sample } = await massKeys(base);
  const stats = new Map<string, { values: number; dates: number; distinct: Set<number> }>();
  for (const d of sample) {
    const props = d.properties;
    if (!props || typeof props !== 'object' || Array.isArray(props)) continue;
    for (const [k, v] of Object.entries(props as Record<string, unknown>)) {
      if (v === null || v === undefined || v === '' || typeof v === 'boolean') continue;
      // A number alone is no date (a count, an identifier)
      if (typeof v === 'number') continue;
      const s = stats.get(k) ?? { values: 0, dates: 0, distinct: new Set<number>() };
      s.values++;
      const t = timeOf(v);
      if (t !== null) {
        s.dates++;
        if (s.distinct.size < 3) s.distinct.add(t);
      }
      stats.set(k, s);
    }
  }
  return [...stats.entries()]
    .filter(([, s]) => s.dates >= Math.max(2, s.values / 2) && s.distinct.size > 1)
    .sort((a, b) => b[1].dates - a[1].dates)
    .map(([k]) => k);
}

/**
 * Dates every element of the DataLake from its property `key` (an element
 * whose value is no date keeps the date it had, or none). `onProgress(read,
 * total)` after each page. Returns how many were dated.
 */
export async function dateDataLake(
  base: Pick<NeuroneDBHandle, 'scan' | 'putMany' | 'stats' | 'ensurePointIndex'>,
  key: string,
  onProgress: (read: number, total: number) => void = () => {},
): Promise<number> {
  // A DataLake imported before the Timeline's index: declared first
  await base.ensurePointIndex(IMPORTED_ELEMENTS, TIME_INDEX, TIME_FIELDS);
  const total = (await base.stats()).collections[IMPORTED_ELEMENTS]?.docs ?? 0;
  let read = 0;
  let dated = 0;
  for (let after: string | null = null; ; ) {
    const page: { docs: Record<string, unknown>[]; next: string | null } = await base.scan(IMPORTED_ELEMENTS, { limit: PAGE, after });
    const changed: Record<string, unknown>[] = [];
    for (const d of page.docs) {
      const props = d.properties as Record<string, unknown> | undefined;
      const t = props ? timeOf(props[key]) : null;
      if (t === null || d.t === t) continue;
      // Written now (REV_FIELD): a referential's copies are checked again (§7)
      changed.push({ ...d, t, [REV_FIELD]: Date.now() });
    }
    if (changed.length > 0) await base.putMany(IMPORTED_ELEMENTS, changed as never);
    dated += changed.length;
    read += page.docs.length;
    onProgress(read, total);
    if ((after = page.next) === null) return dated;
  }
}
