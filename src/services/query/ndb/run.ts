import type { NeuroneDBHandle } from '../../../db/neuronedbStorage';
import type { QueryNode } from '../types';
import { anyOf, matchesNothing, NEVER, resolveStaged, simplify, type EngineQuery, type StageLookups } from './translate';
import { translateRows } from './rows';

/**
 * A ZNQuery run by a dossier's NeuroneDB base, on its rows (rows.ts): the
 * ids of the elements and links it returns. `exact`: they are ZN's answer;
 * otherwise a superset of it, or null for "every item" (nothing the engine
 * could narrow), which ZN's evaluator must then narrow.
 */
export interface EngineAnswer {
  elementIds: Set<string> | null;
  linkIds: Set<string> | null;
  exact: boolean;
  /** Asked for indexes only, the engine would have read a whole collection: no id given. */
  unplanned?: true;
}

type Base = Pick<NeuroneDBHandle, 'query' | 'reach' | 'edgesAmong'>;

/** Every element (a WITHIN whose target the engine cannot narrow). */
const EVERY: EngineQuery = { not: NEVER };

/** Raised when the engine would read a whole collection and the caller asked for indexes only. */
class Unplanned extends Error {}

async function allIds(base: Pick<NeuroneDBHandle, 'query'>, collection: string, query: EngineQuery, indexOnly: boolean): Promise<Set<string>> {
  const out = new Set<string>();
  const expr = simplify(query);
  if (matchesNothing(expr)) return out;
  for (let after: string | null = null; ; ) {
    const page: { ids: string[]; next: string | null; unplanned?: true } = await base.query(collection, expr, { limit: 100_000, after, ...(indexOnly ? { indexOnly } : {}) });
    if (page.unplanned) throw new Unplanned();
    for (const id of page.ids) out.add(id);
    if ((after = page.next) === null) return out;
  }
}

/**
 * `indexOnly`: the engine answers only through its indexes; a query it would
 * answer by reading a whole collection gives `unplanned` (no id), for ZN to
 * answer in memory instead.
 */
export async function runOnNeuroneDB(base: Base, ast: QueryNode, opts: { indexOnly?: boolean } = {}): Promise<EngineAnswer> {
  try {
    return await run(base, ast, opts.indexOnly === true);
  } catch (err) {
    if (err instanceof Unplanned) return { elementIds: null, linkIds: null, exact: false, unplanned: true };
    throw err;
  }
}

async function run(base: Base, ast: QueryNode, indexOnly: boolean): Promise<EngineAnswer> {
  const t = translateRows(ast);
  if (t.expr === 'all') return { elementIds: null, linkIds: null, exact: false };
  // Staged parts (WITHIN, a link's ends, in_group): elements first, each condition once
  const anchorsOf = new Map<string, string[]>();
  const lookup: StageLookups = {
    anchors: async (cond) => {
      const key = JSON.stringify(cond);
      let ids = anchorsOf.get(key);
      if (ids === undefined) anchorsOf.set(key, (ids = [...(await allIds(base, 'elements', cond === 'all' ? EVERY : cond, indexOnly))]));
      return ids;
    },
    reach: (ids, hops) => (ids.length === 0 ? Promise.resolve([]) : base.reach('links', ids, { depth: hops })),
    children: async (ids) => (ids.length === 0 ? [] : [...(await allIds(base, 'elements', anyOf('parentGroupId', ids), indexOnly))]),
    among: (ids) => (ids.length === 0 ? Promise.resolve([]) : base.edgesAmong('links', ids)),
  };
  // One after the other: the engine reads one request at a time
  const elementIds = await allIds(base, 'elements', await resolveStaged(t.expr, 'elements', lookup), indexOnly);
  const linkIds = await allIds(base, 'links', await resolveStaged(t.expr, 'links', lookup), indexOnly);
  return { elementIds, linkIds, exact: t.exact };
}

/** What differs between ZN's answer and the engine's: missing ids, and extra ones for an exact answer. */
export function compareAnswers(zn: { elementIds: Set<string>; linkIds: Set<string> }, engine: EngineAnswer): { missing: string[]; extra: string[] } {
  const missing: string[] = [];
  const extra: string[] = [];
  for (const [mine, theirs] of [[zn.elementIds, engine.elementIds], [zn.linkIds, engine.linkIds]] as const) {
    if (theirs === null) continue;
    for (const id of mine) if (!theirs.has(id)) missing.push(id);
    if (engine.exact) for (const id of theirs) if (!mine.has(id)) extra.push(id);
  }
  return { missing, extra };
}
