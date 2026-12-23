/**
 * The engine's side of a ZNQuery: NeuroneDB's composed query, the staged
 * nodes the translation (rows.ts) leaves for the runner (WITHIN, a link's
 * ends, in_group, a condition per kind of item), and their resolution into a
 * plain engine query once the elements they need are known.
 */

/** NeuroneDB's composed query (structurally its `QueryExpr`). */
export type EngineQuery =
  | { and: EngineQuery[] }
  | { or: EngineQuery[] }
  | { not: EngineQuery }
  | {
      path: string;
      op: 'eq' | 'neq' | 'in' | 'gt' | 'gte' | 'lt' | 'lte' | 'between' | 'exists' | 'contains' | 'starts' | 'ends' | 'regex' | 'fuzzy' | 'near';
      value?: string | number | boolean | null | (string | number | boolean | null)[];
      fold?: 'case' | 'all';
      flags?: string;
      /** Value expression of the engine (planner/values.ts): fallback paths, a pick among objects, conversions. */
      fallback?: string[];
      pick?: EnginePick;
      cast?: EngineCast | EngineCast[];
      exists?: 'present' | 'truthyList';
    };

export type EngineCast = 'text' | 'number' | 'instant' | 'civil' | 'day';
export interface EnginePick {
  field?: string;
  equals?: string;
  fold?: 'case';
  take: string | string[];
  first?: boolean;
  truthy?: boolean;
  then?: EnginePick;
}

/**
 * A query with WITHIN still to resolve (translateQuery with `within: true`):
 * the engine has no "reachable from" condition, so the runner first finds the
 * anchors (`target`, over the elements; 'all': every element), walks `hops`
 * links from them (reach), then puts the ids reached in place (resolveWithin).
 */
export type StagedQuery =
  | { and: StagedQuery[] }
  | { or: StagedQuery[] }
  | { not: StagedQuery }
  | { within: { hops: number; target: StagedQuery | 'all' } }
  /** A link whose `side` end is an element meeting `cond`; an element: `absent` (ZN reads a null field). */
  | { ends: { side: 'from' | 'to'; cond: StagedQuery; absent: boolean } }
  /** An element held, at any depth, by a group meeting `cond`; a link: never. */
  | { inGroup: { cond: StagedQuery } }
  /** A condition whose translation depends on the collection (a field of one kind of item only). */
  | { per: { elements: StagedQuery; links: StagedQuery } }
  | Extract<EngineQuery, { path: string }>;

/** `expr`: the query, staged nodes kept for the runner, or 'all' (no constraint); `exact`: the engine's answer is ZN's, with nothing left to check. */
export interface TranslatedStaged {
  expr: StagedQuery | 'all';
  exact: boolean;
}

/** A condition no item meets (a field no row has: the rows lose any `_q` of earlier versions). */
export const NEVER: EngineQuery = { path: '_q.never', op: 'exists' };

/** Ids at most per condition on another field than the id (the engine's limit for IN). */
const IN_CHUNK = 10_000;

/** Any of these ids at `path` (IN, cut into the engine's sizes). */
export function anyOf(path: string, ids: readonly string[]): EngineQuery {
  if (ids.length === 0) return NEVER;
  const parts: EngineQuery[] = [];
  for (let i = 0; i < ids.length; i += IN_CHUNK) parts.push({ path, op: 'in', value: ids.slice(i, i + IN_CHUNK) });
  return parts.length === 1 ? parts[0]! : { or: parts };
}

/** What the runner gives to resolve a staged query (each answered by the engine). */
export interface StageLookups {
  /** Elements meeting a condition ('all': every element). */
  anchors: (cond: EngineQuery | 'all') => Promise<string[]>;
  /** Ids reached from these in `hops` links, both ways, these included. */
  reach: (ids: string[], hops: number) => Promise<string[]>;
  /** Elements whose parentGroupId is one of these. */
  children: (ids: string[]) => Promise<string[]>;
  /** Links whose both ends are among these elements (loops included). */
  among: (ids: string[]) => Promise<string[]>;
}

/**
 * Resolves the staged nodes of a query, for the elements or the links, into
 * conditions on ids (ZN's evaluator's meaning):
 * - WITHIN: an element matches when it is reached, a link when both its ends are;
 * - from.* / to.*: a link whose end is an element meeting the condition; an
 *   element: the answer ZN gives on a null field;
 * - in_group: an element held, at any depth, by a group meeting the
 *   condition (its descendants, through parentGroupId); a link: never.
 * Conditions met by elements are always resolved on the elements.
 */
export async function resolveStaged(expr: StagedQuery, collection: 'elements' | 'links', lookup: StageLookups): Promise<EngineQuery> {
  const EVERY: EngineQuery = { not: NEVER };
  const onElements = async (cond: StagedQuery) => lookup.anchors(await go(cond, 'elements'));
  const go = async (e: StagedQuery, on: 'elements' | 'links'): Promise<EngineQuery> => {
    if ('and' in e) {
      const out: EngineQuery[] = [];
      for (const c of e.and) out.push(await go(c, on));
      return { and: out };
    }
    if ('or' in e) {
      const out: EngineQuery[] = [];
      for (const c of e.or) out.push(await go(c, on));
      return { or: out };
    }
    if ('not' in e) return { not: await go(e.not, on) };
    if ('per' in e) return go(on === 'elements' ? e.per.elements : e.per.links, on);
    if ('within' in e) {
      const start = e.within.target === 'all' ? await lookup.anchors('all') : await onElements(e.within.target);
      const reached = await lookup.reach(start, e.within.hops);
      if (on === 'elements') return reached.length === 0 ? NEVER : { path: 'id', op: 'in', value: reached };
      const links = await lookup.among(reached);
      return links.length === 0 ? NEVER : { path: 'id', op: 'in', value: links };
    }
    if ('ends' in e) {
      if (on === 'elements') return e.ends.absent ? EVERY : NEVER;
      return anyOf(e.ends.side === 'from' ? 'fromId' : 'toId', await onElements(e.ends.cond));
    }
    if ('inGroup' in e) {
      if (on === 'links') return NEVER;
      // Descendants of the groups meeting the condition, level by level (a cycle stops)
      const seen = new Set<string>();
      let frontier = await onElements(e.inGroup.cond);
      const held = new Set<string>();
      while (frontier.length > 0) {
        for (const id of frontier) seen.add(id);
        const next = (await lookup.children(frontier)).filter((id) => !held.has(id));
        for (const id of next) held.add(id);
        frontier = next.filter((id) => !seen.has(id));
      }
      return held.size === 0 ? NEVER : { path: 'id', op: 'in', value: [...held] };
    }
    return e;
  };
  return go(expr, collection);
}

const isNever = (e: EngineQuery) => 'path' in e && e.path === NEVER.path && e.op === 'exists';
const isEvery = (e: EngineQuery) => 'not' in e && isNever(e.not);

/**
 * The query with its constants folded ("nothing" and "everything", which the
 * resolution leaves: a condition on a link's end resolved for the elements…):
 * NEVER (nothing) or { not: NEVER } (everything) when the whole query is one
 * of them, so that the runner skips the base, or does not scan it for
 * nothing.
 */
export function simplify(e: EngineQuery): EngineQuery {
  if ('and' in e) {
    const parts = e.and.map(simplify).filter((p) => !isEvery(p));
    if (parts.some(isNever)) return NEVER;
    if (parts.length === 0) return { not: NEVER };
    return parts.length === 1 ? parts[0]! : { and: parts };
  }
  if ('or' in e) {
    const parts = e.or.map(simplify).filter((p) => !isNever(p));
    if (parts.some(isEvery)) return { not: NEVER };
    if (parts.length === 0) return NEVER;
    return parts.length === 1 ? parts[0]! : { or: parts };
  }
  if ('not' in e) {
    const child = simplify(e.not);
    if (isEvery(child)) return NEVER;
    if ('not' in child) return child.not;
    return { not: child };
  }
  return e;
}

/** Nothing can match (the runner returns no id without asking the base). */
export const matchesNothing = isNever;
