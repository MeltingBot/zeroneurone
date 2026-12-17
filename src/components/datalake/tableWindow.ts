import { KIND_COLUMN, clampWidth } from '../../db/lakeTableDoc';

/** Height of a row, in px: fixed, so that the scroll position gives the rows to draw. */
export const ROW_HEIGHT = 24;
/** Height of the header row. */
export const HEADER_HEIGHT = 26;
/** Rows drawn beyond the viewport, above and below. */
export const OVERSCAN = 8;
/** Rows kept in memory at most (more are dropped from the far end and read again when scrolled back to). */
export const MAX_LOADED = 3000;

export interface RowWindow {
  /** First row drawn (0-based) and the one after the last */
  start: number;
  end: number;
  /** Space standing for the rows not drawn, above and below, in px */
  before: number;
  after: number;
}

/** The rows to draw for a viewport: those it shows and a few around. */
export function rowWindow(scrollTop: number, viewport: number, count: number, overscan = OVERSCAN, rowHeight = ROW_HEIGHT): RowWindow {
  if (count <= 0) return { start: 0, end: 0, before: 0, after: 0 };
  const first = Math.floor(Math.max(0, scrollTop) / rowHeight);
  const last = Math.ceil((Math.max(0, scrollTop) + Math.max(0, viewport)) / rowHeight);
  const start = Math.min(count - 1, Math.max(0, first - overscan));
  const end = Math.min(count, Math.max(start + 1, last + overscan));
  return { start, end, before: start * rowHeight, after: (count - end) * rowHeight };
}

/**
 * The scroll position that shows a row whole under the sticky part (`head`: the header, and the pinned row if any),
 * moving as little as possible; null when it is shown already.
 */
export function scrollToShow(scrollTop: number, viewport: number, row: number, head: number, rowHeight = ROW_HEIGHT): number | null {
  const top = row * rowHeight;
  if (top < scrollTop) return top;
  const bottom = head + top + rowHeight;
  if (bottom > scrollTop + viewport) return Math.max(0, bottom - viewport);
  return null;
}

/** The rows the viewport shows (0-based, last included), under the sticky header; null when none. */
export function visibleRows(scrollTop: number, viewport: number, count: number, rowHeight = ROW_HEIGHT, header = HEADER_HEIGHT): { first: number; last: number } | null {
  if (count <= 0) return null;
  const top = Math.max(0, scrollTop);
  const first = Math.min(count - 1, Math.floor(top / rowHeight));
  const last = Math.min(count - 1, Math.max(first, Math.ceil((top + Math.max(0, viewport) - header) / rowHeight) - 1));
  return { first, last };
}

/** Rows a chunk may leave unread below the view before the next one is asked: half a chunk, at least 40. */
export const nearEnd = (pageSize: number): number => Math.max(40, Math.floor(pageSize / 2));

/** The page number (1-based) of a row (0-based) for a page size. */
export const pageOf = (row: number, pageSize: number): number => Math.floor(row / pageSize) + 1;

/** Number of pages, null when the count of rows is not known. */
export const pageCount = (rows: number | undefined, pageSize: number): number | null => (rows === undefined ? null : Math.max(1, Math.ceil(rows / pageSize)));

/**
 * The columns to show, in order: the saved order first (those that exist), the others after in the order they
 * were met (a column that appears later goes to the end). KIND_COLUMN comes first by default.
 */
export function orderColumns(available: string[], order: string[]): string[] {
  const have = new Set(available);
  const listed = order.filter((k) => have.has(k));
  const seen = new Set(listed);
  return [...listed, ...available.filter((k) => !seen.has(k))];
}

/** The order to keep once `from` is dropped on `to` (both in `shown`): it takes the place of the target. Columns not shown keep their relative place at the end. */
export function moveColumn(shown: string[], stored: string[], from: string, to: string): string[] {
  const i = shown.indexOf(from);
  const j = shown.indexOf(to);
  if (i < 0 || j < 0 || i === j) return stored.length > 0 ? stored : shown;
  const next = shown.slice();
  next.splice(i, 1);
  next.splice(j, 0, from);
  const have = new Set(next);
  return [...next, ...stored.filter((k) => !have.has(k))];
}

/** Width that fits a column: its header and the longest of the values met, clamped. */
export function autoWidth(header: string, values: Iterable<string>): number {
  let chars = header.length + 2;
  for (const v of values) if (v.length > chars) chars = v.length;
  return clampWidth(Math.min(chars * 6.6 + 20, 300));
}

export const DEFAULT_KIND_WIDTH = 120;
export const DEFAULT_LABEL_WIDTH = 240;

/** The columns as the table holds them: kind first, then the properties met, in the order the page found. */
export const availableColumns = (properties: string[]): string[] => [KIND_COLUMN, ...properties];
