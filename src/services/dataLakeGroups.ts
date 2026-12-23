import { IMPORTED_ELEMENTS, IMPORTED_LINKS } from '../db/importedData';
import type { NeuroneDBHandle } from '../db/neuronedbStorage';
import { OWN_GROUP_FIELDS, propertyField, type GroupField } from './dataLakeGroupBy';
import { withIdSet } from './dataLakeIdSet';
import { elementQueryExpr, type NotAnswered } from './dataLakeQuery';
import { needKey } from './query/ndb/imported';
import { buildQueryIndexes, idsByIndexes, presentIndexes } from './query/ndb/importedRun';
import { isLinkQuery } from './query/ndb/importedLinks';
import { parseQuery } from './query/parser';

/**
 * Rows of a DataLake counted per value (contract 11), through its indexes, the rows never read: its
 * elements per value of a field (those a ZNQuery text finds, or all), and its links per end (the elements
 * with the most links, or the fewest). The index counted is built first when the DataLake lacks it, as a
 * query builds its own (none dropped).
 */

type Base = NeuroneDBHandle;
type Value = string | number | boolean | null;

/** Groups asked for, by default and at most */
export const GROUPS_DEFAULT = 20;
export const GROUPS_MAX = 1000;
/** Groups read to tell how many share the first one's count (ties), whatever the groups asked for */
const TIES_READ = 10_000;
/** The same for elements, whose groups are read back (one element each) */
const ELEMENT_TIES_READ = 1000;

export type DataLakeGroupsResult =
  | {
      status: 'done';
      groups: Array<{ value: Value; count: number }>;
      /** Distinct values counted; `total`: rows counted, all groups (a list counts once per value) */
      distinct: number;
      total: number;
      /** Groups with the first group's count (ties), among the first TIES_READ; `tiesMore`: maybe more past them */
      tied: number;
      tiesMore: boolean;
    }
  /** Too many distinct values to count (an identifier) */
  | { status: 'tooMany'; distinct: number }
  /** A link query where elements are grouped */
  | { status: 'links' }
  | NotAnswered;

export type DataLakeEndsResult =
  | {
      status: 'done';
      /** The elements at that end, with their label (null: a row the DataLake no longer holds) */
      groups: Array<{ id: string; label: string | null; count: number }>;
      distinct: number;
      total: number;
      tied: number;
      tiesMore: boolean;
    }
  | { status: 'tooMany'; distinct: number };

/** The query's equality on text (as the query panel's groups): case aside, values as text */
const AS_QUERY = { fold: 'case' as const, cast: ['text' as const] };

function limitOf(limit: number | undefined): number {
  if (limit === undefined) return GROUPS_DEFAULT;
  if (!Number.isFinite(limit) || limit < 1) throw new RangeError('api.datalake: a limit of 1 or more is expected');
  return Math.min(GROUPS_MAX, Math.floor(limit));
}

function orderOf(order: unknown): 'desc' | 'asc' {
  if (order === undefined || order === 'desc') return 'desc';
  if (order === 'asc') return 'asc';
  throw new TypeError("api.datalake: order is 'desc' or 'asc'");
}

/** The field as the query names it (tag, label, source, or a property, its case aside) */
export function groupFieldOf(name: string, byCase: Map<string, string[]>): GroupField {
  const own = OWN_GROUP_FIELDS.find((f) => f.query === name.toLowerCase());
  if (own) return own;
  return propertyField(byCase.get(name.toLowerCase())?.[0] ?? name);
}

/**
 * The first `limit` groups of those read (`all`, `distinct` in all), how many share the first one's count
 * among them, and whether more may past them (all read were tied, and some were not read)
 */
function shaped<G extends { count: number }>(all: G[], limit: number, distinct: number): { groups: G[]; tied: number; tiesMore: boolean } {
  const first = all[0]?.count;
  const tied = first === undefined ? 0 : all.filter((g) => g.count === first).length;
  return { groups: all.slice(0, limit), tied, tiesMore: tied === all.length && all.length < distinct };
}

/** A field index of the links (ids, types: compared as written), built when absent */
async function ensureLinkIndex(base: Base, path: string): Promise<void> {
  const info = (await base.collections()).find((c) => c.name === IMPORTED_LINKS);
  if (!info) return;
  const want = needKey({ kind: 'field', path });
  if (!info.indexes.some((x) => needKey(x as Parameters<typeof needKey>[0]) === want)) await base.ensureIndex(IMPORTED_LINKS, path, { fold: false });
}

/**
 * The elements per value of `field` (those `query` finds, or all of them), the most frequent first
 * (`order: 'asc'`: the fewest), `limit` groups.
 */
export async function groupElements(
  base: Base,
  byCase: Map<string, string[]>,
  o: { field: string; query?: string; order?: 'desc' | 'asc'; limit?: number },
): Promise<DataLakeGroupsResult> {
  if (typeof o.field !== 'string' || o.field.trim() === '') throw new TypeError('api.datalake: groupBy needs a field');
  const limit = limitOf(o.limit);
  const order = orderOf(o.order);
  const field = groupFieldOf(o.field.trim(), byCase);
  let ids: string[] | null = null;
  const text = typeof o.query === 'string' ? o.query.trim() : '';
  if (text !== '') {
    const { ast, error } = parseQuery(text);
    if (error || !ast) return { status: 'invalid', message: error?.message ?? 'Empty query', ...(error?.position !== undefined ? { position: error.position } : {}) };
    if (isLinkQuery(ast)) return { status: 'links' };
    const served = await elementQueryExpr(base, ast, byCase, true);
    if (!('expr' in served)) return served;
    ids = (await idsByIndexes(base, served.expr, Infinity)).ids;
  }
  if ((await base.collections()).every((c) => c.name !== IMPORTED_ELEMENTS)) return { status: 'done', groups: [], distinct: 0, total: 0, tied: 0, tiesMore: false };
  const need = { kind: 'field' as const, path: field.path, ...AS_QUERY };
  // Kept as a query's index, none dropped (those of the analyst's queries stay)
  if (!(await presentIndexes(base)).has(needKey(need))) await buildQueryIndexes(base, [need], new Set(), undefined, Date.now(), false);
  // A folded index reads one element back per group: fewer groups read to tell the ties
  const read = Math.max(limit, ELEMENT_TIES_READ);
  const count = (idSet?: string) => base.countBy(IMPORTED_ELEMENTS, field.path, { ...AS_QUERY, limit: read, order, ...(idSet ? { idSet } : {}) });
  const r = ids === null ? await count() : ids.length === 0 ? null : await withIdSet(base, `g|${text}|${ids.length}`, ids, count);
  if (r === null) return { status: 'done', groups: [], distinct: 0, total: 0, tied: 0, tiesMore: false };
  if (r.tooMany) return { status: 'tooMany', distinct: r.distinct };
  return { status: 'done', ...shaped(r.groups as Array<{ value: Value; count: number }>, limit, r.distinct), distinct: r.distinct, total: r.total };
}

/**
 * The links per element at their end `end` (`from` or `to`; of type `type` only, written exactly, when
 * given), the elements with the most links first (`order: 'asc'`: the fewest), `limit` groups. An element
 * with no link at that end is in no group.
 */
export async function groupLinkEnds(base: Base, o: { end: 'from' | 'to'; type?: string; order?: 'desc' | 'asc'; limit?: number }): Promise<DataLakeEndsResult> {
  if (o.end !== 'from' && o.end !== 'to') throw new TypeError("api.datalake: linkEnds needs end 'from' or 'to'");
  if (o.type !== undefined && typeof o.type !== 'string') throw new TypeError('api.datalake: linkEnds type is a text');
  const limit = limitOf(o.limit);
  const order = orderOf(o.order);
  const empty: DataLakeEndsResult = { status: 'done', groups: [], distinct: 0, total: 0, tied: 0, tiesMore: false };
  if ((await base.collections()).every((c) => c.name !== IMPORTED_LINKS)) return empty;
  const path = o.end === 'from' ? 'fromId' : 'toId';
  await ensureLinkIndex(base, path);
  const count = (idSet?: string) => base.countBy(IMPORTED_LINKS, path, { fold: false, limit: TIES_READ, order, ...(idSet ? { idSet } : {}) });
  let r;
  const type = o.type?.trim();
  if (type) {
    await ensureLinkIndex(base, 'type');
    const ids: string[] = [];
    let after: string | null = null;
    do {
      const page = await base.findIds(IMPORTED_LINKS, { where: { type }, limit: 100_000, after });
      ids.push(...page.ids);
      after = page.next;
    } while (after !== null);
    if (ids.length === 0) return empty;
    r = await withIdSet(base, `e|${type}|${ids.length}`, ids, count);
  } else {
    r = await count();
  }
  if (r.tooMany) return { status: 'tooMany', distinct: r.distinct };
  const s = shaped(r.groups.map((g) => ({ id: String(g.value), count: g.count })), limit, r.distinct);
  const docs = (await base.getMany(IMPORTED_ELEMENTS, s.groups.map((g) => g.id))) as Array<{ label?: unknown } | null>;
  return {
    status: 'done',
    groups: s.groups.map((g, i) => ({ ...g, label: typeof docs[i]?.label === 'string' ? (docs[i]!.label as string) : null })),
    distinct: r.distinct,
    total: r.total,
    tied: s.tied,
    tiesMore: s.tiesMore,
  };
}
