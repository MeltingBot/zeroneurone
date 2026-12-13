import { withLakeBase } from '../db/storageSelect';
import { REFERENTIALS_CHANGED } from '../hooks/useReferentials';
import { dataLakeTags } from './dataLakeTagDensity';
import { massKeys, recordedKeys } from './query/ndb/importedRun';

/**
 * What the DataLake's views ask of it before showing anything: its tags and its property keys. One read
 * per DataLake (a promise kept, shared by whoever asks while it runs), forgotten when the mass changes
 * (forgetLakeFields, called from massQueryChanged) or the referentials do. The tags and keys its imports
 * recorded are read first; a sample of its elements only when it recorded none (or on request: lakeSample).
 */

type Sample = Awaited<ReturnType<typeof massKeys>>;

const tags = new Map<string, Promise<string[]>>();
const keys = new Map<string, Promise<string[]>>();
const samples = new Map<string, Promise<Sample>>();

function shared<T>(cache: Map<string, Promise<T>>, key: string, read: () => Promise<T>): Promise<T> {
  let pending = cache.get(key);
  if (pending === undefined) {
    pending = read();
    // A failed read is not kept: the next ask reads again
    pending.catch(() => {
      if (cache.get(key) === pending) cache.delete(key);
    });
    cache.set(key, pending);
  }
  return pending;
}

/** The sample of a DataLake (massKeys): its first elements, some across its canvas, and the keys recorded. */
export function lakeSample(key: string): Promise<Sample> {
  return shared(samples, key, async () => (await withLakeBase(key, (base) => massKeys(base))) ?? { keys: [], sample: [] });
}

/** The tags of a DataLake (dataLakeTags), read once. */
export function lakeTags(key: string): Promise<string[]> {
  return shared(tags, key, async () => (await withLakeBase(key, (base) => dataLakeTags(base))) ?? []);
}

/** The property keys of a DataLake for its query fields: those recorded, else those of its sample. */
export function lakeKeys(key: string): Promise<string[]> {
  return shared(keys, key, async () => {
    const recorded = (await withLakeBase(key, (base) => recordedKeys(base))) ?? [];
    return recorded.length > 0 ? recorded : (await lakeSample(key)).keys;
  });
}

/** What was read of a DataLake (all of them without `key`) is forgotten. */
export function forgetLakeFields(key?: string): void {
  for (const cache of [tags, keys, samples] as Map<string, unknown>[]) {
    if (key === undefined) cache.clear();
    else cache.delete(key);
  }
}

if (typeof window !== 'undefined') window.addEventListener(REFERENTIALS_CHANGED, () => forgetLakeFields());
