import { create } from 'zustand';
import type { BaseHandle } from './neuronedbPool';

/**
 * What the base of each referential is doing for this tab: the reads and writes running through
 * withReferentialBase, and among them the indexes being built (named by their field or tag). Read by the
 * DataLake page to show that it is working.
 */

interface Activity {
  /** Calls running, per referential */
  running: Record<string, number>;
  /** Indexes being built, per referential: their names, one entry per build */
  indexing: Record<string, string[]>;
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

const indexingOf = (id: string, name: string, on: boolean) =>
  useLakeActivity.setState((s) => {
    const list = [...(s.indexing[id] ?? [])];
    if (on) list.push(name);
    else list.splice(list.indexOf(name), 1);
    const indexing = { ...s.indexing };
    if (list.length > 0) indexing[id] = list;
    else delete indexing[id];
    return { indexing };
  });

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
          const name = indexLabel(prop, args);
          indexingOf(id, name, true);
          try {
            return await (value as (...a: unknown[]) => Promise<unknown>).apply(target, args);
          } finally {
            indexingOf(id, name, false);
          }
        };
      },
    });
    byId.set(id, view);
  }
  return view;
}
