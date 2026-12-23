import { IMPORTED_META, TAG_RENAMES_DOC } from '../db/importedData';
import type { NeuroneDBHandle } from '../db/neuronedbStorage';

/**
 * Tags renamed in a DataLake, as a rule: an old name to the name it took
 * (TAG_RENAMES_DOC). The rows there when renamed are corrected
 * (renameLakeTag); a row a writer gives later under the old name (an import,
 * a re-analysis, another device) takes the new one (writeRows), and a read
 * by the old name (a plugin looking for its own tag) reads the new one.
 */

export type TagRenames = Readonly<Record<string, string>>;

type Base = Pick<NeuroneDBHandle, 'getMany' | 'collections'>;

/** The DataLake's renames ({} for none, or without its meta collection). */
export async function readTagRenames(base: Base): Promise<TagRenames> {
  if (!(await base.collections()).some((c) => c.name === IMPORTED_META)) return {};
  const [doc] = (await base.getMany(IMPORTED_META, [TAG_RENAMES_DOC])) as ({ map?: unknown } | null)[];
  const map = doc?.map;
  if (!map || typeof map !== 'object' || Array.isArray(map)) return {};
  return Object.fromEntries(Object.entries(map).filter((e): e is [string, string] => typeof e[1] === 'string' && e[1] !== '' && e[0] !== e[1]));
}

/** The renames written (none: the document removed). */
export async function writeTagRenames(base: Pick<NeuroneDBHandle, 'collections' | 'ensureCollection' | 'putMany' | 'deleteMany'>, map: TagRenames): Promise<void> {
  const has = (await base.collections()).some((c) => c.name === IMPORTED_META);
  if (Object.keys(map).length === 0) {
    if (has) await base.deleteMany(IMPORTED_META, [TAG_RENAMES_DOC]);
    return;
  }
  if (!has) await base.ensureCollection(IMPORTED_META);
  await base.putMany(IMPORTED_META, [{ id: TAG_RENAMES_DOC, map: { ...map } }]);
}

/** The name a tag goes by now (itself when not renamed). */
export function renamedTag(map: TagRenames, tag: string): string {
  return map[tag] ?? tag;
}

/**
 * The renames once `from` is renamed `to`: the names that led to `from` lead
 * to `to`, and a rename of `to` itself is dropped (renamed back: no loop).
 * Each old name maps straight to its last name.
 */
export function withRename(map: TagRenames, from: string, to: string): TagRenames {
  const next: Record<string, string> = {};
  for (const [k, v] of Object.entries(map)) {
    if (k === to) continue;
    next[k] = v === from ? to : v;
  }
  if (from !== to) next[from] = to;
  for (const [k, v] of Object.entries(next)) if (k === v) delete next[k];
  return next;
}
