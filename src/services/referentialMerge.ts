import { FACETS_DOC, IMPORTED_ELEMENTS, IMPORTED_LINKS, IMPORTED_META, IMPORTED_TEXT, type ImportedFacets } from '../db/importedData';
import { computeStatsIn } from './dataLakeStats';
import { setReferentialCounts, withReferentialBase } from '../db/storageSelect';
import { dossierMassChanged } from '../hooks/useDossierMass';
import { lakeKey } from '../utils/dataLakeTarget';
import { countRows, elementRowOf, linkRowOf } from './dataLakeReads';
import { presentIn, writeRows, type LakeLinkRow, type RowsBase, type WriteRowsResult } from './dataLakeWrite';
import { saveFacets } from './massImport';

/**
 * A referential merged into another (docs/datalake-commun-v1.md §6): the rows and links of `source`
 * written into `target`. A row matching one there (MergeKey: same id, same label and tag, or same value
 * of a property) completes it, with only the fields and properties it lacks added (writeRows, onExisting
 * 'completeProperties'); the links of the source follow it, and one joining the same rows with the same
 * type and date completes the link there.
 * The source is left as it is: the dossiers attached to it keep their copies of its rows.
 */

/** Rows read from the source at once. */
const PAGE = 2000;

type Doc = Record<string, unknown> & { id: string };
type ScanBase = { scan(collection: string, opts: { limit: number; after: string | null }): Promise<{ docs: unknown[]; next: string | null }> };

async function* pages<T>(base: ScanBase, collection: string, rowOf: (d: Doc) => T): AsyncGenerator<T[]> {
  let after: string | null = null;
  do {
    const page: { docs: unknown[]; next: string | null } = await base.scan(collection, { limit: PAGE, after });
    if (page.docs.length > 0) yield (page.docs as Doc[]).map(rowOf);
    after = page.next;
  } while (after !== null);
}

/** The `properties.*` paths of a collection's text index. */
async function searchedPaths(base: RowsBase, collection: string): Promise<string[]> {
  const info = (await base.collections()).find((c) => c.name === collection);
  const spec = info?.indexes.find((x) => x.kind === 'text' && x.name === IMPORTED_TEXT) as { paths: string[] } | undefined;
  return (spec?.paths ?? []).filter((p) => /^properties\.[^.]+$/.test(p));
}

async function facetsOf(base: RowsBase): Promise<Record<string, string[]>> {
  if (!(await base.collections()).some((c) => c.name === IMPORTED_META)) return {};
  const [doc] = await base.getMany(IMPORTED_META, [FACETS_DOC]);
  return ((doc as unknown as ImportedFacets | null)?.fields ?? {}) as Record<string, string[]>;
}

/**
 * How a row of the source is told to be a row of the target: by its id; by its label and tag; or by a
 * property's value. Matched only when one row of the target has that value: a value several rows of the
 * target share matches none (the row is copied, counted as ambiguous).
 */
export type MergeKey = { by: 'id' } | { by: 'label' } | { by: 'property'; name: string };

/** Values looked up in the target at once. */
const LOOKUP_VALUES = 1000;

type Scalar = string | number | boolean;

/** The value the row is matched on, as compared (null: none, the row is matched with nothing). */
function keyOf(d: Record<string, unknown>, key: Exclude<MergeKey, { by: 'id' }>): { raw: Scalar; norm: string } | null {
  const raw = key.by === 'label' ? d.label : (d.properties as Record<string, unknown> | undefined)?.[key.name];
  if (typeof raw !== 'string' && typeof raw !== 'number' && typeof raw !== 'boolean') return null;
  const value = String(raw).trim();
  if (value === '') return null;
  // Label and tag together: two rows of the same label and another tag are two
  const kind = key.by === 'label' && typeof d.kind === 'string' ? d.kind : '';
  return { raw, norm: key.by === 'label' ? `${kind}\u0000${value}` : value };
}

/** The same value typed otherwise (a number read as text by one import, as a number by another). */
function variants(raw: Scalar): Scalar[] {
  if (typeof raw === 'number') return [raw, String(raw)];
  if (typeof raw === 'string') {
    const t = raw.trim();
    const n = Number(t);
    return t !== '' && Number.isFinite(n) ? [raw, t, n] : t !== raw ? [raw, t] : [raw];
  }
  return [raw];
}

const pathOf = (key: Exclude<MergeKey, { by: 'id' }>) => (key.by === 'label' ? 'label' : `properties.${key.name}`);

/** A field index on the key's path in the target, unless one is there (with whatever options): the lookups read it. */
async function ensureKeyIndex(base: RowsBase, key: Exclude<MergeKey, { by: 'id' }>): Promise<void> {
  if (!(await base.collections()).some((c) => c.name === IMPORTED_ELEMENTS)) return;
  const path = pathOf(key);
  const info = (await base.collections()).find((c) => c.name === IMPORTED_ELEMENTS);
  if (info?.indexes.some((x) => x.kind === 'field' && x.path === path && x.expr === undefined)) return;
  await base.ensureIndex(IMPORTED_ELEMENTS, path, { fold: false });
}

/** For each row of the source, the row of the target it matches: its id, 'ambiguous', or null. */
async function lookUpKeys(target: RowsBase, docs: Doc[], key: Exclude<MergeKey, { by: 'id' }>): Promise<Map<string, string | 'ambiguous' | null>> {
  const keys = docs.map((d) => keyOf(d, key));
  const values = [...new Set(keys.flatMap((k) => (k ? variants(k.raw) : [])))];
  const hits = new Map<string, Set<string>>();
  for (let i = 0; i < values.length; i += LOOKUP_VALUES) {
    const ids: string[] = [];
    for (let after: string | null = null; ; ) {
      const r: { ids: string[]; next: string | null } = await target.query(IMPORTED_ELEMENTS, { path: pathOf(key), op: 'in', value: values.slice(i, i + LOOKUP_VALUES) }, { limit: 100_000, after });
      ids.push(...r.ids);
      if ((after = r.next) === null) break;
    }
    for (let j = 0; j < ids.length; j += LOOKUP_VALUES) {
      for (const doc of (await target.getMany(IMPORTED_ELEMENTS, ids.slice(j, j + LOOKUP_VALUES))) as (Doc | null)[]) {
        const k = doc ? keyOf(doc, key) : null;
        if (!doc || !k) continue;
        let set = hits.get(k.norm);
        if (!set) hits.set(k.norm, (set = new Set()));
        set.add(doc.id);
      }
    }
  }
  const out = new Map<string, string | 'ambiguous' | null>();
  docs.forEach((d, i) => {
    const set = keys[i] ? hits.get(keys[i]!.norm) : undefined;
    out.set(d.id, !set || set.size === 0 ? null : set.size === 1 ? [...set][0]! : 'ambiguous');
  });
  return out;
}

/**
 * Where each element row of the source goes in the target: the row it matches there (its id), its own id,
 * or a new one (its id taken there by another row, by a key other than the id). `matched`: it matches a
 * row of the target; `ambiguous`: its value is shared by several rows of the target (copied apart).
 */
async function elementTargets(target: RowsBase, docs: Doc[], key: MergeKey): Promise<Array<{ id: string; matched: boolean; ambiguous: boolean }>> {
  if (key.by === 'id') {
    const there = await presentIn(target, IMPORTED_ELEMENTS, docs.map((d) => d.id));
    return docs.map((d) => ({ id: d.id, matched: there.has(d.id), ambiguous: false }));
  }
  const match = await lookUpKeys(target, docs, key);
  const unmatched = docs.filter((d) => { const m = match.get(d.id); return m === null || m === 'ambiguous'; }).map((d) => d.id);
  const taken = await presentIn(target, IMPORTED_ELEMENTS, unmatched);
  return docs.map((d) => {
    const m = match.get(d.id) ?? null;
    if (m !== null && m !== 'ambiguous') return { id: m, matched: true, ambiguous: false };
    return { id: taken.has(d.id) ? crypto.randomUUID() : d.id, matched: false, ambiguous: m === 'ambiguous' };
  });
}

/** What a link is told by: its ends, its type (its label without one) and its date. */
const linkKey = (l: { fromId?: unknown; toId?: unknown; type?: unknown; label?: unknown; at?: unknown }) =>
  [String(l.fromId), String(l.toId), typeof l.type === 'string' && l.type !== '' ? l.type : typeof l.label === 'string' ? l.label : '', typeof l.at === 'number' ? String(l.at) : ''].join('\u0000');

/** Of these links (ends in the target's ids), the link of the target each is: same ends, type and date; null for none. */
async function linkTargets(target: RowsBase & { edgesAmong(c: string, ids: readonly string[]): Promise<string[]> }, rows: LakeLinkRow[]): Promise<(string | null)[]> {
  const ends = [...new Set(rows.flatMap((r) => [r.fromId, r.toId]))];
  const byKey = new Map<string, string>();
  if (ends.length > 0) {
    let edges: string[] = [];
    try {
      edges = await target.edgesAmong(IMPORTED_LINKS, ends);
    } catch (err) {
      // Links without the engine's edge index: none matched
      if ((err as { code?: string })?.code !== 'INVALID') throw err;
    }
    for (let i = 0; i < edges.length; i += LOOKUP_VALUES) {
      for (const d of (await target.getMany(IMPORTED_LINKS, edges.slice(i, i + LOOKUP_VALUES))) as (Doc | null)[]) {
        if (d && !byKey.has(linkKey(d as never))) byKey.set(linkKey(d as never), d.id);
      }
    }
  }
  return rows.map((r) => byKey.get(linkKey(r)) ?? null);
}

/** Rows and links of the source matched in the target (completed by a merge), and rows whose value several rows of the target share (copied). */
export interface SharedRows {
  matched: number;
  ambiguous: number;
  links: number;
}

type TargetBase = RowsBase & { edgesAmong(c: string, ids: readonly string[]): Promise<string[]> };

const hasDocs = async (base: { stats(): unknown }, c: string) =>
  (((await base.stats()) as { collections: Record<string, { docs?: number } | undefined> }).collections[c]?.docs ?? 0) > 0;

/**
 * Elements and links of `sourceId` that match one of `targetId` (elements by `key`; links by their ends,
 * type and date): completed by a merge, not copied. An id made from a row number names unrelated rows in
 * two referentials; the analyst sees how many first. With a key other than the id, the target gets a
 * field index on its path (the lookups read it).
 */
export async function sharedRows(sourceId: string, targetId: string, key: MergeKey = { by: 'id' }, signal?: AbortSignal): Promise<SharedRows> {
  return withReferentialBase(sourceId, async (source) => {
    const out = { matched: 0, ambiguous: 0, links: 0 };
    if (!(await hasDocs(source, IMPORTED_ELEMENTS))) return out;
    return withReferentialBase(targetId, async (target) => {
      const base = target as unknown as TargetBase;
      if (!(await hasDocs(target, IMPORTED_ELEMENTS))) return out;
      if (key.by !== 'id') await ensureKeyIndex(base, key);
      const check = () => { if (signal?.aborted) throw new DOMException('Cancelled', 'AbortError'); };
      // A row of the source that matches none has no link in the target
      const to = new Map<string, string>();
      for await (const docs of pages(source, IMPORTED_ELEMENTS, (d) => d)) {
        check();
        (await elementTargets(base, docs, key)).forEach((t, i) => {
          if (t.matched) {
            out.matched++;
            to.set(docs[i]!.id, t.id);
          } else if (t.ambiguous) out.ambiguous++;
        });
      }
      if (to.size < 1 || !(await hasDocs(source, IMPORTED_LINKS)) || !(await hasDocs(target, IMPORTED_LINKS))) return out;
      for await (const docs of pages(source, IMPORTED_LINKS, (d) => d)) {
        check();
        const rows = docs.flatMap((d) => {
          const from = to.get(String(d.fromId));
          const toId = to.get(String(d.toId));
          return from !== undefined && toId !== undefined ? [{ ...linkRowOf(d), fromId: from, toId }] : [];
        });
        out.links += (await linkTargets(base, rows)).filter((x) => x !== null).length;
      }
      return out;
    });
  });
}

/** Rows of the source read for its property names. */
const KEY_SAMPLE = 500;

/** The properties of the source's rows holding a plain value, the most frequent first: what a merge may match on. */
export async function mergeKeyCandidates(sourceId: string): Promise<string[]> {
  return withReferentialBase(sourceId, async (source) => {
    if (!(await source.collections()).some((c) => c.name === IMPORTED_ELEMENTS)) return [];
    const { docs } = await source.scan(IMPORTED_ELEMENTS, { limit: KEY_SAMPLE, after: null });
    const freq = new Map<string, number>();
    for (const d of docs as Doc[]) {
      const p = d.properties && typeof d.properties === 'object' ? (d.properties as Record<string, unknown>) : {};
      for (const [k, v] of Object.entries(p)) {
        if ((typeof v === 'string' && v.trim() !== '') || typeof v === 'number' || typeof v === 'boolean') freq.set(k, (freq.get(k) ?? 0) + 1);
      }
    }
    return [...freq].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([k]) => k);
  });
}

/**
 * Writes the rows and links of the referential `sourceId` into `targetId`, the properties the source
 * searches searched in the target too. A row matching one of the target by `key` completes it (its links
 * then go to it); another keeps its id, or gets a new one when the target holds that id for another row.
 * A link joining the same rows as one of the target, of the same type and date, completes it; another
 * keeps its id, or gets a new one when the target holds that id. Cancelled by `signal` between two
 * batches (AbortError): the rows written stay. The source is not changed.
 */
export async function mergeReferential(
  sourceId: string,
  targetId: string,
  onProgress: (done: number, total: number) => void = () => {},
  signal?: AbortSignal,
  key: MergeKey = { by: 'id' },
): Promise<WriteRowsResult> {
  if (sourceId === targetId) throw new TypeError('A referential is not merged into itself');
  const result = await withReferentialBase(sourceId, async (source) => {
    const counts = await countRows(source);
    const searched = {
      elements: await searchedPaths(source as unknown as RowsBase, IMPORTED_ELEMENTS),
      links: await searchedPaths(source as unknown as RowsBase, IMPORTED_LINKS),
    };
    const facets = await facetsOf(source as unknown as RowsBase);
    const collections = new Set((await source.collections()).map((c) => c.name));
    return withReferentialBase(targetId, async (target) => {
      const base = target as unknown as TargetBase;
      try {
        // An empty target matches nothing (and is filled by a bulk load, not readable meanwhile)
        const matchElements = await hasDocs(target, IMPORTED_ELEMENTS);
        const matchLinks = await hasDocs(target, IMPORTED_LINKS);
        if (matchElements && key.by !== 'id') await ensureKeyIndex(base, key);
        // Rows of the source written under another id: matched, or their id taken in the target
        const renamed = new Map<string, string>();
        const to = (id: string) => renamed.get(id) ?? id;
        const elements = async function* () {
          for await (const docs of pages(source, IMPORTED_ELEMENTS, (d) => d)) {
            if (!matchElements) {
              yield docs.map(elementRowOf);
              continue;
            }
            const targets = await elementTargets(base, docs, key);
            yield docs.map((d, i) => {
              const id = targets[i]!.id;
              if (id !== d.id) renamed.set(d.id, id);
              return { ...elementRowOf(d), id };
            });
          }
        };
        const links = async function* () {
          for await (const docs of pages(source, IMPORTED_LINKS, (d) => d)) {
            const rows = docs.map((d) => ({ ...linkRowOf(d), fromId: to(String(d.fromId)), toId: to(String(d.toId)) }));
            if (!matchLinks) {
              yield rows;
              continue;
            }
            const same = await linkTargets(base, rows);
            // Not the same link: written under a new id when the target holds that id for another one
            const taken = await presentIn(base, IMPORTED_LINKS, rows.filter((_, i) => same[i] === null).map((r) => r.id));
            yield rows.map((r, i) => (same[i] !== null ? { ...r, id: same[i]! } : taken.has(r.id) ? { ...r, id: crypto.randomUUID() } : r));
          }
        };
        const written = await writeRows(base, {
          ...(collections.has(IMPORTED_ELEMENTS) && { elements: elements() }),
          ...(collections.has(IMPORTED_LINKS) && { links: links() }),
          counts,
        }, {
          onExisting: 'completeProperties',
          searchable: searched,
          signal,
          onProgress: (p) => onProgress(p.done, p.total),
        });
        // The source's filters in the target, but for the properties the target searches
        const text = new Set((await searchedPaths(base, IMPORTED_ELEMENTS)).map((p) => p.slice('properties.'.length)));
        await saveFacets(base, new Map(Object.entries(facets).map(([k, v]) => [k, new Set(v)])), text);
        // The target's statistics over its whole rows (the writes marked them stale): cancelled, they stay so
        await computeStatsIn(target, signal ? { signal } : {});
        return written;
      } finally {
        // Cancelled too: the rows written stay, counted
        await setReferentialCounts(targetId, await countRows(target));
        dossierMassChanged(lakeKey('', { kind: 'referential', id: targetId }));
      }
    });
  });
  return result;
}
