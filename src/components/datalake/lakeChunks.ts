import type { BrowseRow } from '../../services/referentialBrowse';
import { MAX_LOADED } from './tableWindow';

/** The chunks of rows a DataLake table has reached, in order: what is kept of each, and where to read it again. */
export interface Chunk {
  /** The cursor this chunk was read from: to read it again after it was dropped */
  cursor: string | null;
  /** Rank (0-based) of its first row, and its number of rows */
  start: number;
  count: number;
  rows: BrowseRow[] | null;
}

export const knownOf = (s: { chunks: Chunk[] }) => {
  const last = s.chunks[s.chunks.length - 1];
  return last ? last.start + last.count : 0;
};

/** The chunk holding a rank (binary search over their starts), -1 when none. */
export function chunkAt(chunks: Chunk[], rank: number): number {
  let lo = 0;
  let hi = chunks.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const c = chunks[mid];
    if (rank < c.start) hi = mid - 1;
    else if (rank >= c.start + c.count) lo = mid + 1;
    else return mid;
  }
  return -1;
}

/** Drops the rows of the chunks farthest from the view until no more than MAX_LOADED stay (at least six chunks). */
export function evict(s: { chunks: Chunk[]; view: { first: number; last: number } }, pageSize: number) {
  const cap = Math.max(MAX_LOADED, pageSize * 6);
  let total = 0;
  for (const c of s.chunks) total += c.rows?.length ?? 0;
  if (total <= cap) return;
  const mid = Math.max(0, chunkAt(s.chunks, Math.floor((s.view.first + s.view.last) / 2)));
  const order = s.chunks.map((_, i) => i).filter((i) => s.chunks[i].rows !== null).sort((a, b) => Math.abs(b - mid) - Math.abs(a - mid));
  for (const i of order) {
    if (total <= cap) break;
    // The chunks the view stands on stay
    if (Math.abs(i - mid) <= 1) break;
    total -= s.chunks[i].rows!.length;
    s.chunks[i].rows = null;
  }
}
