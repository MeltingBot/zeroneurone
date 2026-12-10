import { IMPORTED_ELEMENTS, TIME_FIELDS, TIME_INDEX, REV_FIELD } from '../db/importedData';
import type { NeuroneDBHandle } from '../db/neuronedbStorage';
import { lakeDate, lakeDateTime } from '../utils/jsonMapping';
import { ELEMENT_DAY_FIELD } from '../utils/dayStamp';
import { massKeys } from './query/ndb/importedRun';

/**
 * Dating a DataLake after its import: its elements take their date (`t`, read
 * by the Timeline's index) from one of their properties, as the import does
 * for a column mapped as Date. No re-import: the elements are written again,
 * page by page.
 */

/** Documents read and written again at once. */
const PAGE = 5_000;

/** The time field of a property value, and whether it is a calendar day: as the import dates a row (a day alone is its UTC midnight, marked; an instant is itself). */
const timeOf = (v: unknown): { t: number; day: boolean } | null => {
  const d = lakeDate(v);
  const t = d ? lakeDateTime(d) : NaN;
  return d && Number.isFinite(t) ? { t, day: 'day' in d } : null;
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
      const t = timeOf(v)?.t ?? null;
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
      const when = props ? timeOf(props[key]) : null;
      // The same date and the same kind (day or instant): nothing to write; a row of before the markers gets its marker
      if (when === null || (d.t === when.t && (d[ELEMENT_DAY_FIELD] === true) === when.day)) continue;
      // Written now (REV_FIELD): a referential's copies are checked again (§7)
      const row: Record<string, unknown> = { ...d, t: when.t, [REV_FIELD]: Date.now() };
      if (when.day) row[ELEMENT_DAY_FIELD] = true;
      else delete row[ELEMENT_DAY_FIELD];
      changed.push(row);
    }
    if (changed.length > 0) await base.putMany(IMPORTED_ELEMENTS, changed as never);
    dated += changed.length;
    read += page.docs.length;
    onProgress(read, total);
    if ((after = page.next) === null) return dated;
  }
}
