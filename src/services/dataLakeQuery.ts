import { IMPORTED_ELEMENTS } from '../db/importedData';
import type { NeuroneDBHandle } from '../db/neuronedbStorage';
import type { QueryNode } from './query/types';
import { missingIndexes, needKey, translateImported, type IndexNeed, type RefusedReason, type ScanReason } from './query/ndb/imported';
import { isLinkQuery, planLinkQuery, runLinkQuery } from './query/ndb/importedLinks';
import {
  buildQueryIndexes, graphName, graphNodesOf, hasInside, idsByIndexes, idsPageByIndexes, NotServed, presentIndexes, refusedVias, replaceGraphNodes,
  resolveGraphNodes, resolveInsides, startsOf, WithinTooLarge,
} from './query/ndb/importedRun';
import { elementRowOf, linkRowOf } from './dataLakeReads';
import type { LakeElementRow, LakeLinkRow } from './dataLakeWrite';

/**
 * A ZNQuery run on the DataLake for the plugin API (api.datalake.query,
 * contract 6): the same queries as the query panel aimed at the DataLake
 * (elements, links with `type = "link"`, WITHIN, PATH, SHARES CONTACT,
 * INSIDE), answered through the indexes the DataLake already has only. A
 * read: no index is built and the mass is never read in full; a query
 * the indexes do not serve says why, for the analyst to run it from the
 * query panel (which builds them, or reads the mass). With `build`
 * (contract 9), the indexes it lacks are built first, as the query panel
 * builds them (each reads the DataLake once; none dropped: the query
 * panel's next build drops the oldest); the mass is never read in full.
 */

type Doc = { id: string; [k: string]: unknown };
type QueryBase = NeuroneDBHandle;

/** Rows of one page at most. */
export const QUERY_LIMIT = 1000;

export type DataLakeQueryRefusal = { field: string; reason: RefusedReason };

export type DataLakeQueryResult =
  /** Elements found: a page of rows, every one counted, `next` the cursor of the next page (back as `after`) */
  | { status: 'done'; kind: 'elements'; rows: LakeElementRow[]; total: number; next: string | null }
  /** Links found (a link query), by date: a page, every one counted; `partial`: with neither place, end nor period, the latest only */
  | { status: 'done'; kind: 'links'; rows: LakeLinkRow[]; total: number; partial: boolean; next: string | null }
  /** Not a ZNQuery text */
  | { status: 'invalid'; message: string; position?: number }
  /**
   * Conditions without meaning on the DataLake (`refused`); a graph predicate
   * reaching too many elements (`reached`); a link query reading more links
   * than it may (`linksOver`: narrow its period or place)
   */
  | { status: 'refused'; refused: DataLakeQueryRefusal[]; reached?: { what: string; reached: number; max: number; unit: 'reached' | 'pairs' | 'starts' }; linksOver?: true }
  /** Indexes the DataLake lacks for it: built from the query panel */
  | { status: 'needsIndex'; missing: Array<{ kind: IndexNeed['kind']; path: string }> }
  /** Conditions only a reading of the whole mass answers (the query panel's scan) */
  | { status: 'scanOnly'; fields: Array<{ field: string; reason: ScanReason }> }
  /** No index can serve it: only the query panel's scan */
  | { status: 'noIndex' };

/** The answer of a dossier without a DataLake. */
export const QUERY_NOTHING: DataLakeQueryResult = { status: 'done', kind: 'elements', rows: [], total: 0, next: null };

/** `limit` rows at most, QUERY_LIMIT at most; 100 by default. */
function limitOf(limit: number | undefined): number {
  if (limit === undefined) return 100;
  if (!Number.isFinite(limit) || limit < 0) throw new RangeError('api.datalake: query needs a limit of 0 or more');
  return Math.min(QUERY_LIMIT, Math.floor(limit));
}

const needOf = (n: IndexNeed): { kind: IndexNeed['kind']; path: string } => ({ kind: n.kind, path: n.path });

/**
 * Runs `ast` on the DataLake of `base`. `byCase`: its property keys by
 * their lower case (massQuery.ts, keysByCase), to read a key written in
 * another case. `after`: the cursor of a page, as a previous answer gave it.
 */
export async function queryLake(base: QueryBase, ast: QueryNode, byCase: Map<string, string[]>, o: { limit?: number; after?: string | null; build?: boolean } = {}): Promise<DataLakeQueryResult> {
  const limit = limitOf(o.limit);
  const after = o.after ?? null;
  if (isLinkQuery(ast)) {
    // A graph predicate in a link query: not resolved on that path (a plain WITHIN as before), as the query panel
    const graph = graphNodesOf(ast).filter((n) => n.type !== 'within' || n.direction !== undefined || n.minHops !== undefined || n.via !== undefined);
    if (graph.length > 0) return { status: 'refused', refused: graph.map((n) => ({ field: graphName(n), reason: 'absent' as const })) };
    const plan = planLinkQuery(ast);
    if (!plan) return { status: 'refused', refused: [{ field: 'type = "link"', reason: 'links' }] };
    const found = await runLinkQuery(base, plan);
    if (found.over) return { status: 'refused', refused: [], linksOver: true };
    const start = after === null ? 0 : Number(after);
    if (!Number.isInteger(start) || start < 0) throw new RangeError('api.datalake: not a cursor of this query');
    const page = found.docs.slice(start, start + limit) as Doc[];
    const end = start + page.length;
    return { status: 'done', kind: 'links', rows: page.map(linkRowOf), total: found.docs.length, partial: found.partial, next: end < found.docs.length ? String(end) : null };
  }

  const served = await elementQueryExpr(base, ast, byCase, o.build === true);
  if (!('expr' in served)) return served;
  const { expr } = served;
  const { total } = await idsByIndexes(base, expr, 0);
  const page = await idsPageByIndexes(base, expr, after, limit);
  const docs = (await base.getMany(IMPORTED_ELEMENTS, page.ids)) as (Doc | null)[];
  return { status: 'done', kind: 'elements', rows: docs.filter((d): d is Doc => d !== null).map(elementRowOf), total, next: page.next };
}

/** Why an element query is not answered: a query result other than done */
export type NotAnswered = Exclude<DataLakeQueryResult, { status: 'done' }>;

/**
 * The engine expression answering the element query `ast` through the DataLake's indexes (its INSIDE
 * zones and graph predicates resolved first), the indexes it lacks built when `build` (contract 9); else
 * why it is not answered. Not for a link query.
 */
export async function elementQueryExpr(base: QueryBase, ast: QueryNode, byCase: Map<string, string[]>, build: boolean): Promise<{ expr: ReturnType<typeof translateImported>['expr'] } | NotAnswered> {
  let q = ast;
  const graph = () => graphNodesOf(q);
  try {
    // Each INSIDE: the ids of the elements in its zone, read first
    if (hasInside(q)) q = await resolveInsides(base, q);
    const nodes = graph();
    // The graph predicates' starting sub-queries, and the rest of the query (a predicate in it standing for ids)
    const targets = nodes.flatMap(startsOf).map((x) => translateImported(replaceGraphNodes(x), byCase));
    const outer = translateImported(replaceGraphNodes(q), byCase);
    const refused: DataLakeQueryRefusal[] = [...targets.flatMap((t) => t.refused), ...outer.refused];
    // A start only a scan reads: the predicate would start from the whole mass read
    for (const t of targets) for (const x of t.scanOnly) refused.push({ field: x.field, reason: 'within' });
    // VIA on the mass: link dates only (docs/znquery-graphe-v1.md §5)
    for (const n of refusedVias(q)) refused.push({ field: graphName(n), reason: 'via' });
    if (refused.length > 0) return { status: 'refused', refused };

    const present = await presentIndexes(base);
    const needs = new Map<string, IndexNeed>();
    for (const t of targets) {
      const m = missingIndexes(t.expr, present);
      if (m === null) return { status: 'refused', refused: nodes.map((n) => ({ field: graphName(n), reason: 'within' as const })) };
      for (const n of m) needs.set(needKey(n), n);
    }
    const outerMissing = outer.scanOnly.length > 0 ? [] : missingIndexes(outer.expr, present);
    for (const n of outerMissing ?? []) needs.set(needKey(n), n);
    if (needs.size > 0) {
      // Built only when asked (contract 9), as the query panel builds them: then the query again
      if (!build) return { status: 'needsIndex', missing: [...needs.values()].map(needOf) };
      // None dropped: those of the analyst's queries in the panel stay (the panel's next build drops the oldest)
      await buildQueryIndexes(base, [...needs.values()], new Set(), undefined, Date.now(), false);
      return elementQueryExpr(base, ast, byCase, false);
    }

    let expr = outer.expr;
    if (nodes.length > 0) expr = translateImported(await resolveGraphNodes(base, q, byCase), byCase).expr;
    if (outer.scanOnly.length > 0) return { status: 'scanOnly', fields: outer.scanOnly.map((x) => ({ field: x.field, reason: x.reason })) };
    if (outerMissing === null) return { status: 'noIndex' };

    return { expr };
  } catch (err) {
    if (err instanceof NotServed) {
      const nodes = graph();
      return nodes.length > 0 ? { status: 'refused', refused: nodes.map((n) => ({ field: graphName(n), reason: 'within' as const })) } : { status: 'noIndex' };
    }
    if (err instanceof WithinTooLarge) return { status: 'refused', refused: [], reached: { what: err.what, reached: err.reached, max: err.max, unit: err.unit } };
    throw err;
  }
}
