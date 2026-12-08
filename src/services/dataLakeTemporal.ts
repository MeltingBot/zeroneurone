import { create } from 'zustand';
import { IMPORTED_ELEMENTS, IMPORTED_LINKS, TIME_INDEX } from '../db/importedData';
import type { NeuroneDBHandle } from '../db/neuronedbStorage';
import { useTabStore } from '../stores/tabStore';
import { datedSources, timeExtent, timeHistogram, type Span } from './dataLakeTime';
import { leftLake } from '../utils/dataLakeTarget';

/**
 * The temporal navigator of the DataLake's canvas and map: the same bar as
 * the graph's (TemporalNavigatorBar), over steps of the DataLake's own dates.
 * The navigator steps over a list of dates: the DataLake may hold hundreds
 * of thousands, so its steps are slices of its dated span, read by counts on
 * the time index: the span cut in SPLIT, then the non-empty slices wider
 * than MIN_STEP cut again, the fullest first, up to MAX_STEPS slices (a date
 * far from the others, as 1970, leaves an empty stretch, not wide steps).
 * An instant is one slice. The elements active over the window: those dated in it,
 * and both ends of the links dated in it, read from the time index once
 * counted, ACTIVE_LIMIT at most (past it, the period is to be narrowed).
 * State apart from the graph's temporal mode, shared by the canvas and the
 * map; gone when the DataLake is left.
 */

/** Slices a span or a slice is cut in at once. */
export const SPLIT = 100;
/** Steps of the navigator at most. */
export const MAX_STEPS = 2000;
/** A slice is not cut below this width (ms): an hour. */
export const MIN_STEP = 3_600_000;
/** Dated items (elements and links) read at most for a window. */
export const ACTIVE_LIMIT = 20_000;

export interface Steps {
  /** Start of each non-empty slice, in order (ms) */
  dates: number[];
  /** End of each, excluded (ms) */
  ends: number[];
}

/** Counts of a span cut in `buckets` equal slices (all sources summed). */
export type CountSlices = (span: Span, buckets: number) => Promise<Uint32Array>;

/**
 * The steps of a span (see the top of this file): cut in SPLIT, then the
 * fullest non-empty slice wider than MIN_STEP cut again, while there are
 * fewer than MAX_STEPS.
 */
export async function refineSteps(span: Span, count: CountSlices, opts: { split?: number; max?: number; min?: number } = {}): Promise<Steps> {
  const split = opts.split ?? SPLIT;
  const max = opts.max ?? MAX_STEPS;
  const min = opts.min ?? MIN_STEP;
  type Slice = { from: number; to: number; n: number };
  const cut = async ([from, to]: Span): Promise<Slice[]> => {
    const counts = await count([from, to], split);
    const w = (to - from) / split;
    const out: Slice[] = [];
    for (let i = 0; i < split; i++) {
      if ((counts[i] ?? 0) === 0) continue;
      const a = Math.floor(from + i * w);
      const b = i === split - 1 ? to : Math.floor(from + (i + 1) * w);
      if (b > a) out.push({ from: a, to: b, n: counts[i]! });
    }
    return out;
  };
  let slices = await cut(span);
  for (;;) {
    let best = -1;
    for (let i = 0; i < slices.length; i++) {
      const s = slices[i]!;
      if (s.to - s.from > min && (best < 0 || s.n > slices[best]!.n)) best = i;
    }
    if (best < 0) break;
    const parts = await cut([slices[best]!.from, slices[best]!.to]);
    if (slices.length - 1 + parts.length > max) break;
    slices = [...slices.slice(0, best), ...parts, ...slices.slice(best + 1)];
  }
  return { dates: slices.map((s) => s.from), ends: slices.map((s) => s.to) };
}

/** The window of the navigator: from its start to the end of the step of its end (its start in instant mode), both included. */
export function stepWindow(steps: Steps, start: number, periodEnd: number | null): Span {
  const last = Math.max(start, periodEnd ?? start);
  const i = steps.dates.indexOf(last);
  const end = i >= 0 ? steps.ends[i]! : last + 1;
  return [Math.min(start, periodEnd ?? start), end - 1];
}

type Base = Pick<NeuroneDBHandle, 'collections' | 'gridCount' | 'inBox'>;
const square = ([t0, t1]: Span) => ({ minX: t0, minY: t0, maxX: t1, maxY: t1 });
const COLLECTION = { elements: IMPORTED_ELEMENTS, links: IMPORTED_LINKS } as const;

/** The navigator's steps over the DataLake's dates; null when nothing is dated. */
export async function dataLakeSteps(base: Base): Promise<Steps | null> {
  const sources = await datedSources(base);
  let span: Span | null = null;
  for (const s of sources) {
    const e = await timeExtent(base, s);
    if (e) span = span ? [Math.min(span[0], e[0]), Math.max(span[1], e[1])] : e;
  }
  if (!span) return null;
  const whole: Span = [span[0], Math.max(span[1] + 1, span[0] + 1)];
  return refineSteps(whole, async (part, buckets) => {
    const sum = new Uint32Array(buckets);
    for (const s of sources) {
      const { counts } = await timeHistogram(base, s, part, buckets);
      for (let i = 0; i < buckets; i++) sum[i]! += counts[i] ?? 0;
    }
    return sum;
  });
}

/** The elements active over a window, and the links dated in it between them; or how many items it holds past ACTIVE_LIMIT. */
export type Active =
  | { kind: 'active'; ids: Set<string>; links: [string, string][] }
  | { kind: 'over'; total: number };

export async function dataLakeActive(base: Base, window: Span): Promise<Active> {
  const sources = await datedSources(base);
  let total = 0;
  for (const s of sources) total += (await base.gridCount(COLLECTION[s], TIME_INDEX, square(window), { cols: 1, rows: 1 })).total;
  if (total > ACTIVE_LIMIT) return { kind: 'over', total };
  const ids = new Set<string>();
  const links: [string, string][] = [];
  if (sources.includes('elements')) {
    for (const d of (await base.inBox(IMPORTED_ELEMENTS, TIME_INDEX, square(window), { limit: ACTIVE_LIMIT })).docs) ids.add(d.id);
  }
  if (sources.includes('links')) {
    for (const d of (await base.inBox(IMPORTED_LINKS, TIME_INDEX, square(window), { limit: ACTIVE_LIMIT })).docs) {
      const from = d.fromId;
      const to = d.toId;
      if (typeof from !== 'string' || typeof to !== 'string' || from === to) continue;
      ids.add(from);
      ids.add(to);
      links.push([from, to]);
    }
  }
  return { kind: 'active', ids, links };
}

interface DataLakeTemporalState {
  active: boolean;
  /** Start of the window (a step), null before one is chosen */
  date: number | null;
  /** End of the period (a step), null in instant mode */
  periodEnd: number | null;
  playing: boolean;
  /** The steps of the DataLake shown (`key`: its dossier and size), null while read or when nothing is dated */
  steps: { key: string; value: Steps | null } | null;
  /** What the window holds (`key`: the window), read by the view showing the bar */
  result: { key: string; value: Active } | null;
  set: (patch: Partial<Omit<DataLakeTemporalState, 'set'>>) => void;
}

export const useDataLakeTemporal = create<DataLakeTemporalState>((set) => ({
  active: false,
  date: null,
  periodEnd: null,
  playing: false,
  steps: null,
  result: null,
  set: (patch) => set(patch),
}));

/** The key of the window shown, '' when the navigator is off. */
export function windowKey(s: Pick<DataLakeTemporalState, 'active' | 'date' | 'periodEnd' | 'steps'>): string {
  if (!s.active || s.date === null || !s.steps?.value) return '';
  const [a, b] = stepWindow(s.steps.value, s.date, s.periodEnd);
  return `${s.steps.key}|${a}:${b}`;
}

/** What the window holds, when it is the one shown (null when off or not read yet). */
export function activeNow(s: DataLakeTemporalState): Active | null {
  const key = windowKey(s);
  return key !== '' && s.result?.key === key ? s.result.value : null;
}

// Leaving the DataLake (or the dossier, which leaves it, or for another DataLake): the navigator off
useTabStore.subscribe((state, prev) => {
  if (leftLake(prev.dataLake, state.dataLake)) useDataLakeTemporal.getState().set({ active: false, date: null, periodEnd: null, playing: false, result: null });
});
