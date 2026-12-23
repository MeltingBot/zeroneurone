/**
 * The order the views draw elements and links in: by creation date, then by
 * id. The Y.Map's own order differs from one peer to another (it follows the
 * order keys arrived in); this one is the same everywhere, and the storage
 * engine can give it back from its indexes (createdAt, id).
 *
 * A missing or unreadable creation date sorts first.
 */

type Dated = { id: string; createdAt?: Date | string | number | null };

function msOf(v: Dated['createdAt']): number {
  const t = v instanceof Date ? v.getTime() : typeof v === 'string' ? Date.parse(v) : typeof v === 'number' ? v : NaN;
  return Number.isFinite(t) ? t : Number.NEGATIVE_INFINITY;
}

export function compareCanonical(a: Dated, b: Dated): number {
  const ta = msOf(a.createdAt);
  const tb = msOf(b.createdAt);
  if (ta !== tb) return ta < tb ? -1 : 1;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/**
 * The items in canonical order. Returns the same array when it is already in
 * that order (one pass, no copy): the store keeps its arrays sorted, and new
 * items, created now, land at the end.
 */
export function inCanonicalOrder<T extends Dated>(items: T[]): T[] {
  for (let i = 1; i < items.length; i++) {
    if (compareCanonical(items[i - 1]!, items[i]!) > 0) return [...items].sort(compareCanonical);
  }
  return items;
}
