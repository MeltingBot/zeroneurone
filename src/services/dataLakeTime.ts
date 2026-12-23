import { isDayRow } from '../utils/dayStamp';
import { IMPORTED_ELEMENTS, IMPORTED_LINKS, TIME_INDEX } from '../db/importedData';
import type { NeuroneDBHandle } from '../db/neuronedbStorage';
import { elementRowOf, linkRowOf } from './dataLakeReads';
import type { DataLakeActionRow } from '../types/plugins';

/**
 * The imported mass over time, for the DataLake's timeline: read by query
 * from the time index (TIME_INDEX, a point index on (t, t)), never the whole
 * mass. A one-row grid over [t0, t1]² counts per slice of time without
 * reading the documents; a box gives the dated items of a period.
 */

type Base = Pick<NeuroneDBHandle, 'collections' | 'gridCount' | 'inBox' | 'getMany'>;
export type Span = [number, number];
export type TimeSource = 'elements' | 'links';

const COLLECTION: Record<TimeSource, string> = { elements: IMPORTED_ELEMENTS, links: IMPORTED_LINKS };
/** Bounds of JavaScript dates. */
const MIN = -8.64e15;
const MAX = 8.64e15;
/** Bands of each pass of the extent search. */
const BANDS = 4096;

const square = ([t0, t1]: Span) => ({ minX: t0, minY: t0, maxX: t1, maxY: t1 });

/** The sources of the mass that are dated (their collection has the time index). */
export async function datedSources(base: Pick<NeuroneDBHandle, 'collections'>): Promise<TimeSource[]> {
  const infos = await base.collections();
  return (Object.keys(COLLECTION) as TimeSource[]).filter((s) =>
    infos.some((c) => c.name === COLLECTION[s] && c.indexes.some((x) => x.kind === 'point' && x.name === TIME_INDEX)));
}

/**
 * First and last date of a source, from counts only: four passes of BANDS
 * bands narrow each end to about 60 ms over the whole range of dates
 * (rounded outward). Null when nothing is dated.
 */
export async function timeExtent(base: Pick<NeuroneDBHandle, 'gridCount'>, source: TimeSource): Promise<Span | null> {
  const count = async (span: Span) => (await base.gridCount(COLLECTION[source], TIME_INDEX, square(span), { cols: BANDS, rows: 1 })).counts;
  const narrow = async (pick: (counts: Uint32Array) => number): Promise<number | null> => {
    let span: Span = [MIN, MAX];
    for (let pass = 0; pass < 4; pass++) {
      const counts = await count(span);
      const i = pick(counts);
      if (i < 0) return null;
      const w = (span[1] - span[0]) / BANDS;
      span = [span[0] + i * w, span[0] + (i + 1) * w];
    }
    return pick === firstOf ? Math.floor(span[0]) : Math.ceil(span[1]);
  };
  const lo = await narrow(firstOf);
  const hi = lo === null ? null : await narrow(lastOf);
  return lo === null || hi === null ? null : [lo, Math.max(lo, hi)];
}

function firstOf(counts: Uint32Array): number {
  return counts.findIndex((n) => n > 0);
}

function lastOf(counts: Uint32Array): number {
  for (let i = counts.length - 1; i >= 0; i--) if (counts[i]! > 0) return i;
  return -1;
}

/** Items of a source dated in `span`, per `buckets` equal slices, and their total. */
export async function timeHistogram(base: Pick<NeuroneDBHandle, 'gridCount'>, source: TimeSource, span: Span, buckets: number): Promise<{ counts: Uint32Array; total: number }> {
  return base.gridCount(COLLECTION[source], TIME_INDEX, square(span), { cols: buckets, rows: 1 });
}

export interface TimeItem {
  id: string;
  t: number;
  /** `t` is a calendar day (marked on the row), not an instant */
  day: boolean;
  /** An element's label; for a link, its type */
  label: string;
  /** A link's ends (ids and labels) */
  from?: { id: string; label: string };
  to?: { id: string; label: string };
  /** The row as api.datalake reads it back (for the plugins' actions on it) */
  row: DataLakeActionRow;
}

/**
 * The items of a source dated in `span`, by date (then id), at most `limit`;
 * `truncated` when there were more. A link comes with the labels of its ends.
 */
export async function timeItems(base: Base, source: TimeSource, span: Span, limit: number): Promise<{ items: TimeItem[]; truncated: boolean }> {
  const { docs, truncated } = await base.inBox(COLLECTION[source], TIME_INDEX, square(span), { limit });
  const items: TimeItem[] = docs
    .filter((d) => typeof d.t === 'number')
    .map((d) => ({
      id: d.id,
      t: d.t as number,
      day: isDayRow(d),
      label: typeof d.label === 'string' ? d.label : typeof d.type === 'string' ? d.type : '',
      row: source === 'links' ? linkRowOf(d) : elementRowOf(d),
    }));
  if (source === 'links') {
    const ends = [...new Set(docs.flatMap((d) => [d.fromId as string, d.toId as string]))];
    const found = ends.length > 0 ? await base.getMany(IMPORTED_ELEMENTS, ends) : [];
    const labels = new Map(ends.map((id, i) => [id, typeof found[i]?.label === 'string' ? (found[i]!.label as string) : id]));
    const byId = new Map(items.map((item) => [item.id, item]));
    for (const d of docs) {
      const item = byId.get(d.id);
      if (!item) continue;
      item.from = { id: d.fromId as string, label: labels.get(d.fromId as string) ?? (d.fromId as string) };
      item.to = { id: d.toId as string, label: labels.get(d.toId as string) ?? (d.toId as string) };
    }
  }
  items.sort((a, b) => a.t - b.t || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return { items, truncated };
}
