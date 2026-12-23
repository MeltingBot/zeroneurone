import { IMPORTED_ELEMENTS, IMPORTED_LINKS, IMPORTED_META, SCOPE_FIELD, SHARED_FIELD, LINKS_LAYOUT_COLLECTION } from '../db/importedData';
import type { NeuroneDBHandle } from '../db/neuronedbStorage';

/**
 * Empties a dossier's DataLake: its imported elements, links and what goes
 * with them (facets, indexes built for queries), files included, without
 * reading them (the engine drops the collections). Irreversible. The working
 * graph is untouched: elements copied from the DataLake stay as they are.
 */
export async function emptyDataLake(base: Pick<NeuroneDBHandle, 'dropCollection'>): Promise<void> {
  for (const collection of [IMPORTED_LINKS, IMPORTED_ELEMENTS, IMPORTED_META, LINKS_LAYOUT_COLLECTION]) await base.dropCollection(collection);
}

/** Ids deleted at once. */
const DELETE_BATCH = 10_000;

/**
 * Deletes these elements from the DataLake, with the imported links that
 * touch them (read once over the links, a link to an element kept is
 * deleted too: it would name an element the DataLake lacks). By batches;
 * `onProgress(done, total)` after each. Irreversible; the working graph is
 * untouched. Returns the elements and links deleted.
 */
export async function deleteFromDataLake(
  base: Pick<NeuroneDBHandle, 'collections' | 'query' | 'deleteMany'>,
  ids: readonly string[],
  onProgress: (done: number, total: number) => void = () => {},
): Promise<{ elements: number; links: number }> {
  const gone = [...new Set(ids)];
  let links: string[] = [];
  if (gone.length > 0 && (await base.collections()).some((c) => c.name === IMPORTED_LINKS)) {
    for (let i = 0; i < gone.length; i += DELETE_BATCH) {
      const chunk = gone.slice(i, i + DELETE_BATCH);
      const touching = { or: [{ path: 'fromId', op: 'in' as const, value: chunk }, { path: 'toId', op: 'in' as const, value: chunk }] };
      for (let after: string | null = null; ; ) {
        const page: { ids: string[]; next: string | null } = await base.query(IMPORTED_LINKS, touching as never, { limit: 100_000, after });
        links.push(...page.ids);
        if ((after = page.next) === null) break;
      }
    }
    links = [...new Set(links)];
  }
  const total = gone.length + links.length;
  let done = 0;
  for (let i = 0; i < links.length; i += DELETE_BATCH) {
    const chunk = links.slice(i, i + DELETE_BATCH);
    await base.deleteMany(IMPORTED_LINKS, chunk);
    onProgress((done += chunk.length), total);
  }
  for (let i = 0; i < gone.length; i += DELETE_BATCH) {
    const chunk = gone.slice(i, i + DELETE_BATCH);
    await base.deleteMany(IMPORTED_ELEMENTS, chunk);
    onProgress((done += chunk.length), total);
  }
  return { elements: gone.length, links: links.length };
}

type ScopeBase = Pick<NeuroneDBHandle, 'collections' | 'query' | 'deleteMany' | 'neighbors'>;

/**
 * Whether `collection` exists with a field index on `path`. Without it no
 * row can hold the field: writeRows declares the index before its first row,
 * and a DataLake archive carries its indexes. Checked first, so that a
 * DataLake only ZN wrote is not read whole for nothing.
 */
async function indexed(base: Pick<NeuroneDBHandle, 'collections'>, collection: string, path: string): Promise<boolean> {
  const info = (await base.collections()).find((c) => c.name === collection);
  return info?.indexes.some((x) => x.kind === 'field' && x.path === path && x.expr === undefined) ?? false;
}

/** Every id of `collection` matching `expr`, read by pages before anything is deleted. */
async function allIds(base: Pick<NeuroneDBHandle, 'query'>, collection: string, expr: unknown): Promise<string[]> {
  const ids: string[] = [];
  for (let after: string | null = null; ; ) {
    const page: { ids: string[]; next: string | null } = await base.query(collection, expr, { limit: 100_000, after });
    ids.push(...page.ids);
    if ((after = page.next) === null) return ids;
  }
}

/**
 * Deletes the rows of a scope (SCOPE_FIELD), except the ids of `keep` (the
 * rows a write just made again: replaceScope): its links first, then its
 * elements with every link that still touches them, whatever its scope (a
 * link never names an element the DataLake lacks). Shared elements have no
 * scope: untouched. By batches of DELETE_BATCH; `onProgress(done, total)`
 * after each. Returns the elements and links deleted.
 */
export async function deleteByScope(
  base: ScopeBase,
  scope: string,
  opts: { keep?: { has(id: string): boolean }; onProgress?: (done: number, total: number) => void } = {},
): Promise<{ elements: number; links: number }> {
  const keep = opts.keep ?? { has: () => false };
  const onProgress = opts.onProgress ?? (() => {});
  const where = { path: SCOPE_FIELD, op: 'eq' as const, value: scope };
  const links = (await indexed(base, IMPORTED_LINKS, SCOPE_FIELD))
    ? (await allIds(base, IMPORTED_LINKS, where)).filter((id) => !keep.has(id))
    : [];
  const elements = (await indexed(base, IMPORTED_ELEMENTS, SCOPE_FIELD))
    ? (await allIds(base, IMPORTED_ELEMENTS, where)).filter((id) => !keep.has(id))
    : [];
  const total = links.length + elements.length;
  let done = 0;
  for (let i = 0; i < links.length; i += DELETE_BATCH) {
    const chunk = links.slice(i, i + DELETE_BATCH);
    await base.deleteMany(IMPORTED_LINKS, chunk);
    onProgress((done += chunk.length), total);
  }
  const gone = elements.length > 0
    ? await deleteFromDataLake(base, elements, (d) => onProgress(links.length + Math.min(d, elements.length), total))
    : { elements: 0, links: 0 };
  return { elements: gone.elements, links: links.length + gone.links };
}

/**
 * Deletes the shared elements (SHARED_FIELD) no link touches any more, in
 * either direction: an identity no writer links to now. One adjacency read
 * per shared element (not measured beyond the tests). Returns how many went.
 */
export async function pruneOrphans(
  base: ScopeBase,
  onProgress: (done: number, total: number) => void = () => {},
): Promise<number> {
  if (!(await indexed(base, IMPORTED_ELEMENTS, SHARED_FIELD))) return 0;
  const shared = await allIds(base, IMPORTED_ELEMENTS, { path: SHARED_FIELD, op: 'eq', value: true });
  const withLinks = (await base.collections()).some((c) => c.name === IMPORTED_LINKS);
  const orphans: string[] = [];
  for (const id of shared) {
    if (!withLinks || (await base.neighbors(IMPORTED_LINKS, id, { depth: 1, limit: 1 })).length === 0) orphans.push(id);
  }
  for (let i = 0; i < orphans.length; i += DELETE_BATCH) {
    await base.deleteMany(IMPORTED_ELEMENTS, orphans.slice(i, i + DELETE_BATCH));
    onProgress(Math.min(i + DELETE_BATCH, orphans.length), orphans.length);
  }
  return orphans.length;
}
