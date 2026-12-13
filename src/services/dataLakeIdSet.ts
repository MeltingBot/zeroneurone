import type { NeuroneDBHandle } from '../db/neuronedbStorage';

/**
 * What the DataLake's canvas and map put forward (dataLakeOverlay.ts), kept
 * as a set of ids in the dossier's base (NeuroneDB idSet): each view then
 * reads only its own cells, or its elements one by one, through the point
 * indexes (the `idSet` option of inBox and gridCount), however many there
 * are; the ids go to the base once. One set per key of what is put forward
 * and per open base (a base reopened has none: made again); the last KEPT
 * kept (the canvas and the map share them), the older ones freed.
 */

type Base = Pick<NeuroneDBHandle, 'idSet' | 'dropIdSet'>;

/** The ids of a set, or how the base makes it otherwise (a query's answer kept by the base itself). */
export type IdSetSource = string[] | (() => Promise<string>);

/** Sets kept per base, the base's own limit being 16. */
const KEPT = 4;

const sets = new WeakMap<object, { key: string; set: Promise<string> }[]>();

export async function withIdSet<T>(base: Base, key: string, ids: IdSetSource, fn: (set: string) => Promise<T>): Promise<T> {
  let list = sets.get(base);
  if (!list) sets.set(base, (list = []));
  let entry = list.find((e) => e.key === key);
  if (!entry) {
    entry = { key, set: typeof ids === 'function' ? ids() : base.idSet(ids) };
    list.push(entry);
    while (list.length > KEPT) {
      const old = list.shift()!;
      void old.set.then((s) => base.dropIdSet(s)).catch(() => {});
    }
  }
  let set: string;
  try {
    set = await entry.set;
  } catch (err) {
    list.splice(list.indexOf(entry), 1);
    throw err;
  }
  return fn(set);
}

/** The sets made in a base are gone (a shared base whose leading tab changed): made again when asked. */
export function forgetIdSets(base: object): void {
  sets.delete(base);
}
