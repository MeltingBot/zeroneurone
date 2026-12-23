import { IMPORTED_ELEMENTS, IMPORTED_TEXT } from '../db/importedData';
import { readStatsDoc, writeStatsChecked, writeStatsDoc, type LakeStats, type StatsProperty, type StatsTag } from '../db/lakeStatsDoc';
import type { NeuroneDBHandle } from '../db/neuronedbStorage';

/**
 * The statistics of a referential's rows (tags, and per property the rows filled and the distinct values),
 * counted over the WHOLE DataLake while it is imported (an accumulator fed row by row) or, for the paths
 * that do not see the rows go by, by one paged scan of it (scanStats): the same accumulator either way.
 * Kept in the referential's base (lakeStatsDoc.ts); the page reads them in one small read. A later write
 * to the rows marks them stale (staleOnWrite); a recompute (recomputeReferentialStats, referentialBrowse.ts) clears the mark.
 */

/** Distinct values tracked per property: past it, tracking stops and the count is a minimum (`capped`). */
export const DISTINCT_CAP = 10_000;
/** Distinct values tracked in all at once (memory: about 150 B each); a property that would pass it stops tracking, as at its own cap. */
const TRACK_BUDGET = 1_000_000;
/** Properties tracked at most (the first met). */
const FIELDS_CAP = 500;
/** Distinct tags counted at most; the elements of the others are counted together. */
const TAGS_CAP = 5_000;
/** Tags kept in the statistics, the largest first (the rest is counted). */
export const TAGS_KEPT = 100;
/** Documents of a page of the scan. */
const SCAN_PAGE = 5_000;
/** A longer text is tracked by its hash, to keep the memory of a property bounded. */
const KEY_MAX = 64;

type Doc = Record<string, unknown> & { id?: string };

/** The text of a value for the distinct count: a number and its text are one value; empty text and null, none. */
function textOf(v: unknown): string {
  if (v === null || v === undefined) return '';
  if (typeof v === 'string') return v;
  if (typeof v === 'object') return JSON.stringify(v);
  return String(v);
}

/** FNV-1a over 2 × 32 bits: the key of a long text (a collision needs 2^32 values). */
function keyOf(s: string): string {
  if (s.length <= KEY_MAX) return s;
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ c, 0x811c9dc5) >>> 0;
  }
  return `\u0000${s.length}:${h1.toString(36)}${h2.toString(36)}`;
}

interface Field {
  filled: number;
  /** null once past a cap */
  seen: Set<string> | null;
  /** The distinct values counted when tracking stopped */
  stopped: number;
}

/** Counts rows one by one; memory bounded by the caps, whatever the number of rows. */
export class StatsAccumulator {
  total = 0;
  private untagged = 0;
  private readonly tags = new Map<string, number>();
  private overflow = 0;
  private readonly fields = new Map<string, Field>();
  private fieldsCapped = false;
  /** Values held in the sets of all the properties */
  private tracked = 0;

  add(doc: Doc): void {
    this.total++;
    const kind = doc.kind;
    if (typeof kind === 'string' && kind !== '') {
      const n = this.tags.get(kind);
      if (n !== undefined) this.tags.set(kind, n + 1);
      else if (this.tags.size < TAGS_CAP) this.tags.set(kind, 1);
      else this.overflow++;
    } else this.untagged++;
    const props = doc.properties;
    if (!props || typeof props !== 'object' || Array.isArray(props)) return;
    for (const k in props as Record<string, unknown>) {
      const v = (props as Record<string, unknown>)[k];
      if (v === null || v === undefined) continue;
      let f = this.fields.get(k);
      if (!f) {
        if (this.fields.size >= FIELDS_CAP) {
          this.fieldsCapped = true;
          continue;
        }
        f = { filled: 0, seen: new Set(), stopped: 0 };
        this.fields.set(k, f);
      }
      if (Array.isArray(v)) {
        let any = false;
        for (const item of v) {
          const s = textOf(item);
          if (s === '') continue;
          any = true;
          this.track(f, s);
        }
        if (any) f.filled++;
      } else {
        const s = textOf(v);
        if (s === '') continue;
        f.filled++;
        this.track(f, s);
      }
    }
  }

  private track(f: Field, s: string): void {
    if (f.seen === null) return;
    const key = keyOf(s);
    if (f.seen.has(key)) return;
    if (f.seen.size >= DISTINCT_CAP || this.tracked >= TRACK_BUDGET) {
      f.stopped = f.seen.size;
      this.tracked -= f.seen.size;
      f.seen = null;
    } else {
      f.seen.add(key);
      this.tracked++;
    }
  }

  /** The statistics so far; `searched`: what the text index reads (searchedOf). */
  result(searched: { properties: string[]; label: boolean }, at: number): Omit<LakeStats, 'id' | 'stale' | 'staleRev'> {
    const sorted: StatsTag[] = [...this.tags].map(([tag, count]) => ({ tag, count })).sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag));
    const kept = sorted.slice(0, TAGS_KEPT);
    const left = sorted.slice(TAGS_KEPT);
    const more = left.length;
    const moreCount = left.reduce((n, t) => n + t.count, 0) + this.overflow;
    const properties = new Map<string, StatsProperty>();
    for (const [field, f] of this.fields) {
      properties.set(field, { field, filled: f.filled, distinct: f.seen ? f.seen.size : f.stopped, ...(f.seen ? {} : { capped: true as const }) });
    }
    for (const field of searched.properties) if (!properties.has(field)) properties.set(field, { field, filled: 0, distinct: 0 });
    return {
      at,
      total: this.total,
      tags: kept,
      ...(more > 0 || this.overflow > 0 ? { more, moreCount } : {}),
      ...(this.overflow > 0 ? { moreCapped: true as const } : {}),
      untagged: this.untagged,
      properties: [...properties.values()].sort((a, b) => b.filled - a.filled || a.field.localeCompare(b.field)),
      ...(this.fieldsCapped ? { fieldsCapped: true as const } : {}),
      searched: searched.properties,
      searchesLabel: searched.label,
    };
  }
}

type StatsBase = Pick<NeuroneDBHandle, 'collections' | 'scan' | 'stats' | 'getMany' | 'putMany' | 'ensureCollection' | 'writeMany'>;

/** What the text index of the elements reads: its properties and whether the label. */
export async function searchedOf(base: Pick<NeuroneDBHandle, 'collections'>): Promise<{ properties: string[]; label: boolean }> {
  const info = (await base.collections()).find((c) => c.name === IMPORTED_ELEMENTS);
  const spec = info?.indexes.find((x) => x.kind === 'text' && x.name === IMPORTED_TEXT) as { paths: string[] } | undefined;
  const paths = spec?.paths ?? [];
  return { properties: paths.filter((p) => p.startsWith('properties.')).map((p) => p.slice('properties.'.length)), label: paths.includes('label') };
}

/** Writes the statistics an accumulator holds, fresh. */
export async function saveStats(base: StatsBase, acc: StatsAccumulator): Promise<void> {
  await writeStatsDoc(base, acc.result(await searchedOf(base), Date.now()));
}

const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
const cancelled = () => new DOMException('Cancelled', 'AbortError');

export interface StatsRun {
  signal?: AbortSignal;
  /** Rows read, out of those the base holds */
  onProgress?: (done: number, total: number) => void;
}

/**
 * The statistics computed by a paged scan of the whole elements, then written. `lend` gives the base for
 * each step (one page, the end): a page read through withReferentialBase leaves the base free to close
 * between two reads. If a write marked the statistics stale while the scan ran, they are written stale:
 * the figures may not describe the rows. Cancelled (AbortError): nothing written.
 */
export async function scanStats(lend: <T>(fn: (base: StatsBase) => Promise<T>) => Promise<T>, run: StatsRun = {}): Promise<LakeStats> {
  const first = await lend(async (b) => ({
    rev: (await readStatsDoc(b))?.staleRev ?? 0,
    has: (await b.collections()).some((c) => c.name === IMPORTED_ELEMENTS),
    total: (await b.stats()).collections[IMPORTED_ELEMENTS]?.docs ?? 0,
  }));
  const acc = new StatsAccumulator();
  if (first.has) {
    let after: string | null = null;
    for (;;) {
      if (run.signal?.aborted) throw cancelled();
      const page: { docs: Doc[]; next: string | null } = await lend(async (b) => (await b.scan(IMPORTED_ELEMENTS, { limit: SCAN_PAGE, after })) as { docs: Doc[]; next: string | null });
      for (const d of page.docs) acc.add(d);
      run.onProgress?.(acc.total, Math.max(first.total, acc.total));
      if ((after = page.next) === null) break;
      await tick();
    }
  }
  if (run.signal?.aborted) throw cancelled();
  return lend(async (b) => writeStatsChecked(b, acc.result(await searchedOf(b), Date.now()), first.rev));
}

/** The statistics computed inside an operation that holds the base (an archive import, a merge). */
export const computeStatsIn = (base: StatsBase, run?: StatsRun): Promise<LakeStats> => scanStats((fn) => fn(base), run);
