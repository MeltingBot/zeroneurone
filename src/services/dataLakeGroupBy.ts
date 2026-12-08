import { withLakeBase } from '../db/storageSelect';
import { IMPORTED_ELEMENTS } from '../db/importedData';
import { withIdSet } from './dataLakeIdSet';
import { buildQueryIndexes, presentIndexes } from './query/ndb/importedRun';
import { needKey } from './query/ndb/imported';
import { useMassQuery } from './massQuery';

/**
 * The elements a query found on the DataLake, grouped by the values of a
 * field (a GROUP BY … COUNT): how many carry each value, the most frequent
 * first, counted by the base through the field's index without reading the
 * elements (NeuroneDB countBy), on the ids found only. The index counted is
 * the one a query's equality on text uses (case aside, a number as its
 * text): a group holds what `field = "value"` finds, « Lyon » with « LYON »,
 * 30007 with « 30007 », so that a value clicked finds its count. Built first
 * when the mass has none, as a query builds its own, and kept among the
 * query indexes.
 */

/** A field to group by: as the query names it, and where its values are on an imported element */
export interface GroupField {
  /** Name in the query language (tag, label, source, or a property) */
  query: string;
  path: string;
}

/** The fields of an imported element itself, before its properties */
export const OWN_GROUP_FIELDS: readonly GroupField[] = [
  { query: 'tag', path: 'kind' },
  { query: 'label', path: 'label' },
  { query: 'source', path: 'source' },
];

/** A property as a field to group by */
export const propertyField = (key: string): GroupField => ({ query: key, path: `properties.${key}` });

/** Groups shown at most */
export const GROUPS_SHOWN = 50;

export interface GroupCounts {
  groups: { value: string | number | boolean | null; count: number }[];
  distinct: number;
  /** Values counted, every group together (an element with a list counts once per value) */
  total: number;
  /** Too many distinct values to group (an identifier) */
  tooMany: boolean;
}

/** The index of a query's equality on text (imported.ts, indexNeeds): case aside, values as text */
const AS_QUERY = { fold: 'case' as const, cast: ['text' as const] };

/**
 * The elements found by the query (`ids`, kept in the base once under `key`)
 * grouped by `field`; `onIndexing`: the field's index is being built first.
 * null when the dossier has no base.
 */
export async function groupFound(dossierId: string, key: string, ids: string[], field: GroupField, onIndexing: () => void = () => {}): Promise<GroupCounts | null> {
  return withLakeBase(dossierId, async (base) => {
    const need = { kind: 'field' as const, path: field.path, ...AS_QUERY };
    if (!(await presentIndexes(base)).has(needKey(need))) {
      onIndexing();
      // Kept as a query's index: those of the query shown are not dropped for it
      await buildQueryIndexes(base, [need], new Set([...useMassQuery.getState().queryNeeds, needKey(need)]));
    }
    const r = await withIdSet(base, key, ids, (set) => base.countBy(IMPORTED_ELEMENTS, field.path, { ...AS_QUERY, limit: GROUPS_SHOWN, idSet: set }));
    return { groups: r.groups, distinct: r.distinct, total: r.total, tooMany: r.tooMany };
  });
}
