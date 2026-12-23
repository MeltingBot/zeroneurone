import { GEO_FIELDS, IMPORTED_ELEMENTS, IMPORTED_META, ISLANDS_LAYOUT_COLLECTION, LINKS_LAYOUT_COLLECTION, LINKS_LAYOUT_FIELDS } from '../db/importedData';
import { readStatsDoc } from '../db/lakeStatsDoc';
import { TAGS_DOC } from './massImport';
import type { CollectionInfo, NeuroneDBHandle } from '../db/neuronedbStorage';
import { massKeys } from './query/ndb/importedRun';

/**
 * The colour of the tags in the DataLake's density cells (a far view): for
 * each coloured tag present, an index of the positions of its elements alone
 * (a point index filtered on `kind`, NeuroneDB format 10), counted per cell;
 * a cell takes the colour of the tag that holds at least half of it, grey
 * otherwise. One set of indexes per space: the canvas grid (positions), the
 * coordinates (geographic layout and map) and the links layout.
 */

export type TagSpace = 'canvas' | 'geo' | 'links' | 'islands';
export interface TagIndex {
  tag: string;
  /** Its colour (TagSet), null for none: an index kept for the tag filter alone */
  color: string | null;
  /** The point index of its elements in this space */
  name: string;
  /** The space it indexes (a layout shown reads only those of its own space) */
  space: TagSpace;
}

/** The tag space of a layout of the DataLake's canvas (the grid: positions; the geographic one: coordinates). */
export const tagSpaceOf = (layout: string): TagSpace => (layout === 'geo' ? 'geo' : layout === 'links' || layout === 'islands' ? layout : 'canvas');

/** A tag index not declared (dropped since it was listed): the list is to be made again, not the read failed for good. */
export const isMissingTagIndex = (err: unknown): boolean => (err as { code?: unknown } | null)?.code === 'INVALID' && /tag-[a-z]+:.*index non déclaré/.test(String((err as { message?: unknown }).message));

/** Coloured tags indexed at most per space (each index is read again on every view of the density). */
export const TAG_INDEX_MAX = 8;

const PREFIX: Record<TagSpace, string> = { canvas: 'tag-canvas:', geo: 'tag-geo:', links: 'tag-links:', islands: 'tag-islands:' };
const FIELDS: Record<TagSpace, { x: string; y: string }> = {
  canvas: { x: 'position.x', y: 'position.y' },
  geo: GEO_FIELDS,
  links: LINKS_LAYOUT_FIELDS,
  islands: LINKS_LAYOUT_FIELDS,
};
/** The collection a space's tag indexes are on: the links layout's places carry their element's tag. */
const COLLECTION: Record<TagSpace, string> = { canvas: IMPORTED_ELEMENTS, geo: IMPORTED_ELEMENTS, links: LINKS_LAYOUT_COLLECTION, islands: ISLANDS_LAYOUT_COLLECTION };
const nameOf = (space: TagSpace, tag: string) => (PREFIX[space] + tag).slice(0, 128);

/**
 * The tags of the DataLake: the union of the list its imports and corrections recorded (TAGS_DOC) and
 * the tags of its statistics (computed over the whole DataLake), both read without a scan. Either can
 * be partial (a list older than some elements, a tag set by a correction in a base written before the
 * list followed them); only a DataLake with neither is read through a sample of its elements.
 */
export async function dataLakeTags(base: Pick<NeuroneDBHandle, 'scan' | 'inBox' | 'getMany' | 'collections' | 'count'>): Promise<string[]> {
  const tags = new Set<string>();
  const [doc] = await base.getMany(IMPORTED_META, [TAGS_DOC]).catch(() => [null]);
  const list = (doc as { list?: unknown } | null)?.list;
  if (Array.isArray(list)) for (const t of list) if (typeof t === 'string' && t !== '') tags.add(t);
  const stats = await readStatsDoc(base).catch(() => null);
  for (const t of stats?.tags ?? []) if (typeof t?.tag === 'string' && t.tag !== '') tags.add(t.tag);
  if (tags.size > 0) return withRows(base, [...tags]);
  const { sample } = await massKeys(base);
  for (const d of sample) if (typeof d.kind === 'string' && d.kind !== '') tags.add(d.kind);
  return [...tags];
}

/**
 * The tags some element still holds: a tag renamed (or corrected away) stays in the list and the
 * statistics, read again here. Only with an index on the tag (a count without it reads the whole
 * DataLake): else the tags as given.
 */
async function withRows(base: Pick<NeuroneDBHandle, 'collections' | 'count'>, tags: string[]): Promise<string[]> {
  const infos = await Promise.resolve(base.collections()).catch((): CollectionInfo[] => []);
  const info = infos.find((c) => c.name === IMPORTED_ELEMENTS);
  if (!info?.indexes.some((x) => x.kind === 'field' && x.path === 'kind')) return tags;
  const out: string[] = [];
  // One at a time: the engine reads one request at a time
  for (const t of tags) if ((await base.count(IMPORTED_ELEMENTS, { where: { kind: t } }).catch(() => 1)) > 0) out.push(t);
  return out;
}

/** The last sync of each space: the next waits for it (one run's drops never follow a later run's declarations). */
const syncing = new Map<TagSpace, Promise<unknown>>();

/**
 * The tag indexes of a space made to match `wanted` (coloured tags present,
 * TAG_INDEX_MAX at most): the missing ones declared (each reads the whole
 * DataLake once), those of tags no longer wanted dropped. One run at a time
 * per space, in the order asked: a run superseded (an effect run again) still
 * drops and declares, and run after it the last one leaves its own list.
 */
export function syncTagIndexes(
  base: Pick<NeuroneDBHandle, 'collections' | 'ensurePointIndex' | 'dropIndex'>,
  space: TagSpace,
  wanted: readonly { tag: string; color: string | null }[],
): Promise<TagIndex[]> {
  const run = (syncing.get(space) ?? Promise.resolve()).catch(() => {}).then(() => syncNow(base, space, wanted));
  syncing.set(space, run);
  return run;
}

async function syncNow(
  base: Pick<NeuroneDBHandle, 'collections' | 'ensurePointIndex' | 'dropIndex'>,
  space: TagSpace,
  wanted: readonly { tag: string; color: string | null }[],
): Promise<TagIndex[]> {
  const keep = wanted.slice(0, TAG_INDEX_MAX).map((w) => ({ ...w, name: nameOf(space, w.tag), space }));
  const collection = COLLECTION[space];
  const info = (await base.collections()).find((c) => c.name === collection);
  // The links layout not computed yet: no index to make
  if (!info) return [];
  const present = (info.indexes ?? []).filter((x): x is typeof x & { name: string } => x.kind === 'point' && typeof (x as { name?: unknown }).name === 'string' && (x as { name: string }).name.startsWith(PREFIX[space]));
  for (const x of present) if (!keep.some((k) => k.name === x.name)) await base.dropIndex(collection, x.name, { kind: 'point' });
  for (const k of keep) {
    if (!present.some((x) => x.name === k.name)) await base.ensurePointIndex(collection, k.name, { ...FIELDS[space], where: { path: 'kind', equals: k.tag } });
  }
  return keep;
}

/**
 * The colour of each density cell (`total`: the cells' counts, same rect and
 * grid): the tag holding at least half of the cell, null otherwise.
 */
export async function dominantColors(
  base: Pick<NeuroneDBHandle, 'gridCount'>,
  tags: readonly TagIndex[],
  rect: { minX: number; minY: number; maxX: number; maxY: number },
  grid: { cols: number; rows: number },
  total: Uint32Array,
  collection: string = IMPORTED_ELEMENTS,
): Promise<(string | null)[]> {
  const best = new Uint32Array(total.length);
  const color: (string | null)[] = new Array(total.length).fill(null);
  for (const t of tags) {
    // An index dropped since the list was read (another window's sync): this tag colours nothing
    const read = await base.gridCount(collection, t.name, rect, grid).catch((err: unknown) => {
      if ((err as { code?: unknown } | null)?.code === 'INVALID') return null;
      throw err;
    });
    if (!read) continue;
    const { counts } = read;
    for (let i = 0; i < counts.length; i++) {
      const n = counts[i]!;
      if (n > best[i]!) {
        best[i] = n;
        color[i] = 2 * n >= total[i]! ? t.color : null;
      }
    }
  }
  return color;
}
