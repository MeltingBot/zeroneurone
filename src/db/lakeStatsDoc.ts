import { IMPORTED_ELEMENTS, IMPORTED_META, STATS_DOC } from './importedData';
import type { NeuroneDBHandle } from './neuronedbStorage';

/**
 * The statistics of a referential's rows, kept in its own base (IMPORTED_META, STATS_DOC) so that they are
 * encrypted with it: tag and property names are data. Computed at import (dataLakeStats.ts); any later
 * write to the elements marks them stale (staleOnWrite), never leaving them silently wrong.
 */

export interface StatsTag {
  tag: string;
  count: number;
}

export interface StatsProperty {
  field: string;
  /** Rows holding a non-empty value (a list counts its row once) */
  filled: number;
  /** Distinct non-empty values (the items of a list each); with `capped`, tracking stopped there */
  distinct: number;
  capped?: true;
}

export interface LakeStats {
  id: typeof STATS_DOC;
  /** When they were computed, in ms; absent on a document that only marks staleness (never computed) */
  at?: number;
  total?: number;
  /** The largest first (the most frequent kept) */
  tags?: StatsTag[];
  /** Tags left out, and their elements (`moreCapped`: more tags exist than counted) */
  more?: number;
  moreCount?: number;
  moreCapped?: true;
  /** Elements with no tag */
  untagged?: number;
  properties?: StatsProperty[];
  /** More properties than tracked: the first ones met only are in `properties` */
  fieldsCapped?: true;
  /** Properties the text search reads */
  searched?: string[];
  searchesLabel?: boolean;
  /** The rows changed since: shown, but to be recomputed */
  stale?: true;
  /** Counts the marks of staleness: a computation that saw it move knows the rows changed under it */
  staleRev?: number;
}

type MetaBase = Pick<NeuroneDBHandle, 'ensureCollection' | 'getMany' | 'putMany'>;

/** The stored document, null when none. */
export async function readStatsDoc(base: Pick<NeuroneDBHandle, 'getMany' | 'collections'>): Promise<LakeStats | null> {
  if (!(await base.collections()).some((c) => c.name === IMPORTED_META)) return null;
  const [doc] = await base.getMany(IMPORTED_META, [STATS_DOC]);
  return (doc as unknown as LakeStats | null) ?? null;
}

/** A first count of marks, random so that two bases rarely share one: a scan that moved from one base to another (a replace) sees it. */
const firstRev = () => 1 + Math.floor(Math.random() * 2 ** 30);

/**
 * Marks the statistics stale (a new document when none: the page computes it). `bump`: also moves the count
 * of marks, as a write that has landed does, so a scan that overlapped it stores its figures stale; without
 * it a mark already there is left as it is (the write about to start only needs the flag).
 */
export async function markStatsStale(base: MetaBase & Pick<NeuroneDBHandle, 'collections'>, bump = true): Promise<void> {
  const had = await readStatsDoc(base);
  if (!bump && had?.stale) return;
  await base.ensureCollection(IMPORTED_META);
  await base.putMany(IMPORTED_META, [{ ...(had ?? { id: STATS_DOC }), stale: true, staleRev: had ? (had.staleRev ?? 0) + 1 : firstRev() } as never]);
}

/** Writes statistics (fresh unless `stale`), keeping the count of staleness marks. */
export async function writeStatsDoc(base: MetaBase & Pick<NeuroneDBHandle, 'collections'>, data: Omit<LakeStats, 'id' | 'stale' | 'staleRev'>, stale = false): Promise<void> {
  const had = await readStatsDoc(base);
  await base.ensureCollection(IMPORTED_META);
  await base.putMany(IMPORTED_META, [{ ...data, id: STATS_DOC, ...(stale ? { stale: true as const } : {}), staleRev: had?.staleRev ?? firstRev() } as never]);
}

/**
 * Writes statistics computed from rows read while the count of marks was `startRev`: fresh when it still is,
 * stale when a write marked them since. The write itself is conditional on the document read (a mark landing
 * in between makes it CONFLICT, then written stale). Returns the document written.
 */
export async function writeStatsChecked(base: MetaBase & Pick<NeuroneDBHandle, 'collections' | 'writeMany'>, data: Omit<LakeStats, 'id' | 'stale' | 'staleRev'>, startRev: number): Promise<LakeStats> {
  await base.ensureCollection(IMPORTED_META);
  for (;;) {
    const had = await readStatsDoc(base);
    const rev = had?.staleRev ?? 0;
    const doc: LakeStats = { ...data, id: STATS_DOC, ...(rev !== startRev ? { stale: true as const } : {}), staleRev: had ? rev : firstRev() };
    try {
      await base.writeMany([{ collection: IMPORTED_META, put: [doc as never], expect: [{ id: STATS_DOC, doc: (had ?? null) as never }] }]);
      return doc;
    } catch (err) {
      // A mark landed since the read: read again, it is stale now
      if ((err as { code?: unknown } | null)?.code !== 'CONFLICT') throw err;
    }
  }
}

/** Writes of a handle that change the rows of the elements. */
const WRITES = new Set(['putMany', 'deleteMany', 'dropCollection', 'bulkLoad']);

/** Each lent handle has one stand-in (what a cache keyed by the handle, as the id sets', must find again), and each stand-in its handle. */
const standIns = new WeakMap<object, object>();
const handles = new WeakMap<object, object>();

/** The handle behind a stand-in of staleOnWrite (itself when it is none): for a writer that writes the statistics itself. */
export function unmarked<T extends object>(base: T): T {
  return (handles.get(base) as T | undefined) ?? base;
}

/**
 * The base as `base`, but each write to the elements through it (put, delete, drop, bulk load, or a
 * writeMany holding such an operation) marks the statistics stale first: a writer needs no care for them, and a
 * write cut short leaves them stale. Whoever recomputes them writes them fresh afterwards. One stand-in per handle.
 */
export function staleOnWrite<T extends NeuroneDBHandle>(base: T): T {
  const known = standIns.get(base);
  if (known) return known as T;
  const before = () => markStatsStale(base, false);
  const after = () => markStatsStale(base);
  const proxy = new Proxy(base, {
    get(target, prop, receiver) {
      const value = Reflect.get(target, prop, receiver) as unknown;
      if (typeof value !== 'function') return value;
      const fn = (value as (...a: unknown[]) => unknown).bind(target);
      if (prop === 'writeMany') {
        return async (ops: { collection: string }[], ...rest: unknown[]) => {
          if (!ops.some((o) => o.collection === IMPORTED_ELEMENTS)) return fn(ops, ...rest);
          await before();
          try {
            return await fn(ops, ...rest);
          } finally {
            await after();
          }
        };
      }
      if (typeof prop === 'string' && WRITES.has(prop)) {
        return async (collection: string, ...rest: unknown[]) => {
          if (collection !== IMPORTED_ELEMENTS) return fn(collection, ...rest);
          await before();
          if (prop !== 'bulkLoad') {
            try {
              return await fn(collection, ...rest);
            } finally {
              await after();
            }
          }
          // The rows of a bulk load land at its commit (or never, at its abort)
          const load = (await fn(collection, ...rest)) as { add: (...a: unknown[]) => Promise<void>; commit: (...a: unknown[]) => Promise<unknown>; abort: () => Promise<void> };
          return {
            add: (...a: unknown[]) => load.add(...a),
            commit: async (...a: unknown[]) => {
              try {
                return await load.commit(...a);
              } finally {
                await after();
              }
            },
            abort: () => load.abort(),
          };
        };
      }
      return fn;
    },
  });
  standIns.set(base, proxy);
  handles.set(proxy, base);
  return proxy;
}
