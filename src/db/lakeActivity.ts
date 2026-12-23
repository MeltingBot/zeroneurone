import { create } from 'zustand';
import { noteBaseView } from './refusedReads';
import type { BaseHandle } from './neuronedbPool';
import type { IndexProgress } from './neuronedbStorage';

/**
 * What the base of each referential is doing for this tab: the reads and writes running through
 * withReferentialBase, and among them the indexes being built (named by their field or tag) with how many
 * documents they have read. Read by the DataLake page to show that it is working.
 */

/** An index being built. `total` is 0 until the engine reports (it may be waiting for another build). */
export interface IndexBuild {
  key: number;
  name: string;
  /** Documents read, out of `total` */
  done: number;
  total: number;
  /** When the engine started reading (first report), else when the build was requested */
  startedAt: number;
}

interface Activity {
  /** Calls running, per referential */
  running: Record<string, number>;
  /** Indexes being built, per referential, one entry per build */
  indexing: Record<string, IndexBuild[]>;
}

export const useLakeActivity = create<Activity>(() => ({ running: {}, indexing: {} }));

const bump = (id: string, by: number) =>
  useLakeActivity.setState((s) => {
    const n = (s.running[id] ?? 0) + by;
    const running = { ...s.running };
    if (n > 0) running[id] = n;
    else delete running[id];
    return { running };
  });

let nextBuild = 1;

const setBuilds = (id: string, change: (list: IndexBuild[]) => IndexBuild[]) =>
  useLakeActivity.setState((s) => {
    const list = change(s.indexing[id] ?? []);
    const indexing = { ...s.indexing };
    if (list.length > 0) indexing[id] = list;
    else delete indexing[id];
    return { indexing };
  });

const progressOf = (id: string, key: number, done: number, total: number) =>
  setBuilds(id, (list) => list.map((b) => (b.key !== key ? b : { ...b, done, total, startedAt: b.total === 0 ? Date.now() : b.startedAt })));

/** Shown once an estimate has this much to go on: a build must have run this long, and read this much. */
const ESTIMATE_AFTER_MS = 3000;
const ESTIMATE_AFTER_FRACTION = 0.02;

/** Progress of the builds of a referential, 0 to 1 (documents read over documents to read), null before any report. */
export function buildFraction(builds: readonly IndexBuild[]): number | null {
  const total = builds.reduce((n, b) => n + b.total, 0);
  if (total === 0) return null;
  return Math.min(1, builds.reduce((n, b) => n + b.done, 0) / total);
}

/**
 * Time left for the builds that reported, in ms: what each has to read over the rate it has shown so far.
 * null while it is not worth showing: before 3 s of work and 2 % read, or when a build reported but has read nothing yet.
 */
export function buildRemainingMs(builds: readonly IndexBuild[], now: number): number | null {
  const started = builds.filter((b) => b.total > 0);
  const fraction = buildFraction(started);
  if (fraction === null || fraction < ESTIMATE_AFTER_FRACTION) return null;
  if (started.some((b) => b.done <= 0 || now - b.startedAt < ESTIMATE_AFTER_MS)) return null;
  return started.reduce((ms, b) => ms + ((b.total - b.done) * (now - b.startedAt)) / b.done, 0);
}

/** Where the options (last argument) of an index declaration sit among its arguments. */
const optionsAt = (method: string) => (method === 'ensureTextIndex' ? 3 : 2);

/** `fn` counted as running on the referential `id` while it runs. */
export async function tracked<T>(id: string, fn: () => Promise<T>): Promise<T> {
  bump(id, 1);
  try {
    return await fn();
  } finally {
    bump(id, -1);
  }
}

const PROPERTY = 'properties.';

/** The name an index declaration shows: the tag of a tag index, else the field, without `properties.`. */
export function indexLabel(method: string, args: readonly unknown[]): string {
  const where = method === 'ensurePointIndex' ? (args[2] as { where?: { equals?: unknown } } | undefined)?.where?.equals : undefined;
  const raw = typeof where === 'string' ? where : typeof args[1] === 'string' ? args[1] : method;
  return raw.startsWith(PROPERTY) ? raw.slice(PROPERTY.length) : raw;
}

/** One view per base handle: the same object for every call, as the caches keyed by the base expect. */
const views = new WeakMap<BaseHandle, Map<string, BaseHandle>>();

/** The base of the referential `id`, its index declarations (ensure…Index) recorded while they run. */
export function watchedBase(id: string, base: BaseHandle): BaseHandle {
  let byId = views.get(base);
  if (!byId) views.set(base, (byId = new Map()));
  let view = byId.get(id);
  if (!view) {
    view = new Proxy(base, {
      get(target, prop) {
        const value = Reflect.get(target, prop, target) as unknown;
        if (typeof value !== 'function') return value;
        if (typeof prop !== 'string' || !/^ensure\w*Index$/.test(prop)) return (value as (...a: unknown[]) => unknown).bind(target);
        return async (...args: unknown[]) => {
          const key = nextBuild++;
          setBuilds(id, (list) => [...list, { key, name: indexLabel(prop, args), done: 0, total: 0, startedAt: Date.now() }]);
          // The engine reports to us and to the caller's own onProgress, if it gave one
          const at = optionsAt(prop);
          const own = (args[at] as { onProgress?: IndexProgress } | undefined)?.onProgress;
          args[at] = {
            ...(args[at] as object | undefined),
            onProgress: (p: { done: number; total: number }) => {
              progressOf(id, key, p.done, p.total);
              own?.(p as never);
            },
          };
          try {
            return await (value as (...a: unknown[]) => Promise<unknown>).apply(target, args);
          } finally {
            setBuilds(id, (list) => list.filter((b) => b.key !== key));
          }
        };
      },
    });
    // A refusal noted on the view reaches the pool with the base it compares (neuronedbPool, withBase)
    noteBaseView(view, base);
    byId.set(id, view);
  }
  return view;
}
