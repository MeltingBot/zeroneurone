import { isBlank, valueToString } from './jsonMapping';

/** Groups of two rows or more needed before a column is said to follow an end. */
const MIN_GROUPS = 10;
/** Share of those groups where the column keeps one value. */
const CONSTANT_SHARE = 0.98;

/**
 * The fields of a table of links that follow one of its ends: for each value
 * of that end (a town), always the same value (its code), whereas the field
 * varies over the table. Such a field describes that end's element, not the
 * link: proposed on that end (`from` or `to`). A field following both ends
 * (one row per pair) or neither is left out. Read on `records` (a sample).
 */
export function guessEndHolders(records: readonly Record<string, unknown>[], keys: readonly string[], fromField: string, toField: string): Record<string, 'from' | 'to'> {
  const follows = (key: string, end: string): boolean => {
    // Per value of the end: its rows, and the values of the field there
    const byEnd = new Map<string, { rows: number; values: Set<string> }>();
    const all = new Set<string>();
    for (const r of records) {
      if (isBlank(r[end]) || isBlank(r[key])) continue;
      const ek = valueToString(r[end]).trim();
      const vk = valueToString(r[key]).trim();
      all.add(vk);
      const g = byEnd.get(ek) ?? byEnd.set(ek, { rows: 0, values: new Set() }).get(ek)!;
      g.rows++;
      g.values.add(vk);
    }
    if (all.size < 2) return false;
    let groups = 0;
    let constant = 0;
    for (const g of byEnd.values()) {
      if (g.rows < 2) continue;
      groups++;
      if (g.values.size === 1) constant++;
    }
    return groups >= MIN_GROUPS && constant >= groups * CONSTANT_SHARE;
  };
  const out: Record<string, 'from' | 'to'> = {};
  for (const key of keys) {
    if (key === fromField || key === toField) continue;
    const to = follows(key, toField);
    const from = follows(key, fromField);
    if (to !== from) out[key] = to ? 'to' : 'from';
  }
  return out;
}
