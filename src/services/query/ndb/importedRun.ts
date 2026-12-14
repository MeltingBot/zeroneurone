import { CANVAS_INDEX, FACETS_DOC, IMPORTED_ELEMENTS, IMPORTED_LINKS, IMPORTED_META, IMPORTED_TEXT, type ImportedFacets } from '../../../db/importedData';
import type { NeuroneDBHandle } from '../../../db/neuronedbStorage';
import type { HopDirection, QueryCondition, QueryNode, QueryPath, QueryShares, QueryWithin, ShareMatch } from '../types';
import { PATH_DEFAULT_HOPS, keepMatch } from '../types';
import { matchesNothing } from './translate';
import { ALL_IMPORTED, matchingDirectly, needKey, translateImported, type ExactIdsCondition, type ImportedDoc, type IndexNeed } from './imported';
import type { EngineQuery } from './translate';
import { parseInsideValue, PATH_PAIRS_LIMIT } from '../evaluator';
import { zoneCount, zonePage, type Ring, type ZoneCursor } from '../../dataLakeZone';
import { noteRefusedRead } from '../../../db/refusedReads';

/**
 * A ZNQuery run on the imported mass (imported.ts): through the engine's
 * indexes when they serve it, otherwise by a bounded scan read by ZN's own
 * evaluator, step by step (never the whole mass at once without being asked).
 */

export type MassQueryBase = Pick<
  NeuroneDBHandle,
  'query' | 'scan' | 'collections' | 'getMany' | 'inBox' | 'ensureIndex' | 'ensureNgramIndex' | 'ensureWordIndex' | 'ensureGeoIndex'
>;

/** Ids kept at most from an answer of the indexes (beyond, only counted). */
export const KEPT_IDS = 200_000;
/** Imported elements read at most per step of a scan. */
export const SCAN_STEP = 50_000;
/** Documents per page of the scan. */
const SCAN_PAGE = 5_000;
/** Documents read for the keys of the mass: its first ones, and some across its canvas. */
const SAMPLE_FIRST = 500;
/**
 * Elements read across the canvas: each one a block of its own read (a second or more on millions of rows),
 * so a few only when the imports recorded the keys (the sample then gives values to suggest, not the keys).
 */
export const SAMPLE_SPREAD = 1_000;
export const SAMPLE_SPREAD_RECORDED = 100;
const WHOLE = { minX: -1e12, minY: -1e12, maxX: 1e12, maxY: 1e12 };

/**
 * Property keys of the mass, and a sample of it: its first elements and some
 * across its canvas, the facets' fields and those of the text index. A key no
 * element of the sample holds may still exist: a query on it is read by the
 * scan (imported.ts, unknownKey).
 */
export async function massKeys(base: Pick<NeuroneDBHandle, 'scan' | 'inBox' | 'getMany' | 'collections'>): Promise<{ keys: string[]; sample: ImportedDoc[] }> {
  // A first block refused (CORRUPT): the sample is the rest, the query itself says whether it can be read;
  // the refusal told all the same (the DataLake offers its recovery)
  const first = await base.scan(IMPORTED_ELEMENTS, { limit: SAMPLE_FIRST }).catch((err: unknown) => {
    if ((err as { code?: unknown } | null)?.code !== 'CORRUPT') throw err;
    noteRefusedRead(base);
    return { docs: [] as ImportedDoc[] };
  });
  const recorded = await recordedKeys(base);
  const spread = await base.inBox(IMPORTED_ELEMENTS, CANVAS_INDEX, WHOLE, { limit: recorded.length > 0 ? SAMPLE_SPREAD_RECORDED : SAMPLE_SPREAD }).catch(() => ({ docs: [] as ImportedDoc[] }));
  const byId = new Map<string, ImportedDoc>();
  for (const d of [...first.docs, ...spread.docs] as ImportedDoc[]) byId.set(d.id, d);
  const keys = new Set<string>();
  for (const d of byId.values()) {
    const p = d.properties;
    if (p && typeof p === 'object' && !Array.isArray(p)) for (const k of Object.keys(p)) keys.add(k);
  }
  for (const k of recorded) keys.add(k);
  return { keys: [...keys], sample: [...byId.values()] };
}

/**
 * Property keys of the mass from what its imports recorded, without reading an element: the facets'
 * fields and the text index's paths. Empty for a mass that recorded neither (massKeys then samples it).
 */
export async function recordedKeys(base: Pick<NeuroneDBHandle, 'getMany' | 'collections'>): Promise<string[]> {
  const keys = new Set<string>();
  const [meta] = await base.getMany(IMPORTED_META, [FACETS_DOC]).catch(() => [null]);
  for (const k of Object.keys((meta as unknown as ImportedFacets | null)?.fields ?? {})) keys.add(k);
  const info = (await base.collections()).find((c) => c.name === IMPORTED_ELEMENTS);
  const textSpec = info?.indexes.find((x) => x.kind === 'text' && x.name === IMPORTED_TEXT) as { paths: string[] } | undefined;
  for (const p of textSpec?.paths ?? []) if (p.startsWith('properties.')) keys.add(p.slice('properties.'.length));
  return [...keys];
}

/** The indexes of the imported elements, in needKey's form. */
export async function presentIndexes(base: Pick<NeuroneDBHandle, 'collections'>): Promise<Set<string>> {
  const info = (await base.collections()).find((c) => c.name === IMPORTED_ELEMENTS);
  // An index to make again (a text index written before 3.0) counts as missing: built again before the query
  const outdated = new Set(info?.outdated ?? []);
  return new Set((info?.indexes ?? []).filter((_, i) => !outdated.has(i)).map((x) => needKey(x as Parameters<typeof needKey>[0])));
}

/** Builds an index over the whole mass (the engine reads every imported element once). */
export async function buildIndex(base: MassQueryBase, need: IndexNeed): Promise<void> {
  const cast = 'cast' in need && need.cast ? { cast: need.cast } : {};
  switch (need.kind) {
    case 'field':
      return base.ensureIndex(IMPORTED_ELEMENTS, need.path, { ...(need.fold ? { fold: need.fold } : {}), ...cast });
    case 'ngram':
      return base.ensureNgramIndex(IMPORTED_ELEMENTS, need.path, { fold: true, ...cast });
    case 'words':
      return base.ensureWordIndex(IMPORTED_ELEMENTS, need.path, cast);
    case 'geo':
      return base.ensureGeoIndex(IMPORTED_ELEMENTS, need.path);
  }
}

/** Raised when the engine would read the whole mass for a query it was to serve by its indexes. */
export class NotServed extends Error {}

/**
 * The ids the engine finds through its indexes, in the order of the ids: the
 * first `keep` kept, every one counted. NotServed when the indexes do not
 * serve it (nothing is read in full).
 */
export async function idsByIndexes(base: Pick<NeuroneDBHandle, 'query'>, expr: EngineQuery, keep = KEPT_IDS): Promise<{ ids: string[]; total: number }> {
  if (matchesNothing(expr)) return { ids: [], total: 0 };
  const ids: string[] = [];
  let total = 0;
  for (let after: string | null = null; ; ) {
    const page: { ids: string[]; next: string | null; unplanned?: true } = await base.query(IMPORTED_ELEMENTS, expr === ALL_IMPORTED ? ALL_IMPORTED : expr, { limit: 100_000, after, indexOnly: true });
    if (page.unplanned) throw new NotServed();
    total += page.ids.length;
    for (const id of page.ids) if (ids.length < keep) ids.push(id);
    if ((after = page.next) === null) return { ids, total };
  }
}

/**
 * One page of the ids the engine finds through its indexes: `limit` at most
 * from the cursor `after` (null: the first), in the order of the ids, and
 * `next`, the cursor of the next page. NotServed as idsByIndexes.
 */
export async function idsPageByIndexes(base: Pick<NeuroneDBHandle, 'query'>, expr: EngineQuery, after: string | null, limit: number): Promise<{ ids: string[]; next: string | null }> {
  if (matchesNothing(expr) || limit <= 0) return { ids: [], next: null };
  const page: { ids: string[]; next: string | null; unplanned?: true } = await base.query(IMPORTED_ELEMENTS, expr === ALL_IMPORTED ? ALL_IMPORTED : expr, { limit, after, indexOnly: true });
  if (page.unplanned) throw new NotServed();
  return { ids: page.ids, next: page.next };
}

/**
 * One step of a scan of the mass from `after` (null: its start): at most
 * `budget` imported elements read, in the order of their ids, each answered
 * by ZN's evaluator. `next`: where the next step starts, null at the end.
 */
export async function scanStep(base: Pick<NeuroneDBHandle, 'scan'>, ast: QueryNode, after: string | null, budget = SCAN_STEP): Promise<{ ids: string[]; read: number; next: string | null }> {
  const ids: string[] = [];
  let read = 0;
  let from = after;
  while (read < budget) {
    const page = await base.scan(IMPORTED_ELEMENTS, { limit: Math.min(SCAN_PAGE, budget - read), after: from });
    read += page.docs.length;
    ids.push(...matchingDirectly(ast, page.docs as ImportedDoc[]));
    if (page.next === null) return { ids, read, next: null };
    from = page.next;
  }
  return { ids, read, next: from };
}

// ---------- Graph predicates on the mass: WITHIN, PATH, SHARES CONTACT ----------

/** A graph predicate (docs/znquery-graphe-v1.md): resolved into the ids it finds before the query runs. */
export type GraphNode = QueryWithin | QueryPath | QueryShares;

/** Its name in a message. */
export const graphName = (n: GraphNode): string => (n.type === 'within' ? 'WITHIN' : n.type === 'path' ? 'PATH' : 'SHARES CONTACT');

/** The sub-queries giving a graph predicate's starting elements (found through the indexes). */
export function startsOf(n: GraphNode): QueryNode[] {
  return n.type === 'path' ? [n.from, n.to] : [n.target];
}

/** The graph predicates of a query, the innermost first (one in another's sub-query before it). */
export function graphNodesOf(ast: QueryNode): GraphNode[] {
  const out: GraphNode[] = [];
  const visit = (n: QueryNode): void => {
    switch (n.type) {
      case 'and':
      case 'or':
        n.children.forEach(visit);
        break;
      case 'not':
        visit(n.child);
        break;
      case 'within':
      case 'path':
      case 'shares':
        startsOf(n).forEach(visit);
        out.push(n);
        break;
      case 'condition':
        break;
    }
  };
  visit(ast);
  return out;
}

/** An element among these ids: what a graph predicate is once resolved (ZN's evaluator reads it the same way). */
const idsIn = (ids: readonly string[]): QueryNode => ({ type: 'condition', field: '_id', operator: 'in', value: [...ids], exactIds: true }) as ExactIdsCondition;

/**
 * The query with each graph predicate replaced: by the ids it finds
 * (`found`), or, for one not resolved yet, by a stand-in on ids (what the
 * indexes then need is that of the rest of the query).
 */
export function replaceGraphNodes(ast: QueryNode, found: ReadonlyMap<GraphNode, readonly string[]> = new Map()): QueryNode {
  switch (ast.type) {
    case 'and':
    case 'or':
      return { ...ast, children: ast.children.map((c) => replaceGraphNodes(c, found)) };
    case 'not':
      return { ...ast, child: replaceGraphNodes(ast.child, found) };
    case 'within':
    case 'path':
    case 'shares':
      return idsIn(found.get(ast) ?? [GRAPH_STAND_IN]);
    case 'condition':
      return ast;
  }
}

/** The id standing for a graph predicate not resolved yet (no element has it). */
const GRAPH_STAND_IN = '\u0000graph';

type Window = [number, number];

/** The furthest date JavaScript has, in ms. */
const MAX_DATE_MS = 8.64e15;

/**
 * VIA on the mass, as the time window of the links followed (the engine knows
 * only an edge's date in its walks): bounds on `date` (>=, >, <=, <, = a day)
 * joined by AND, read as ZN's evaluator compares them, so never the links
 * without date. Null for any other condition (refused); the whole time,
 * undated links included, without VIA.
 */
export function viaWindow(via: QueryNode | undefined): Window | null {
  if (via === undefined) return [-Infinity, Infinity];
  const parts = via.type === 'and' ? via.children : [via];
  // Bounded by the dates JavaScript has: a link without date (the engine's UNDATED, beyond them) is
  // then never followed, as ZN's evaluator follows none under a condition on dates
  let lo = -MAX_DATE_MS;
  let hi = MAX_DATE_MS;
  for (const p of parts) {
    if (p.type !== 'condition' || p.field.toLowerCase() !== 'date') return null;
    const c = p as QueryCondition;
    const v = c.value instanceof Date ? c.value : typeof c.value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(c.value) ? new Date(`${c.value}T00:00:00`) : null;
    if (v === null || !Number.isFinite(v.getTime())) return null;
    const t = v.getTime();
    switch (c.operator) {
      case 'gte': lo = Math.max(lo, t); break;
      case 'gt': lo = Math.max(lo, t + 1); break;
      case 'lte': hi = Math.min(hi, t); break;
      case 'lt': hi = Math.min(hi, t - 1); break;
      case 'eq': {
        // The local calendar day, as the evaluator compares dates for =
        const day = new Date(v.getFullYear(), v.getMonth(), v.getDate()).getTime();
        lo = Math.max(lo, day);
        hi = Math.min(hi, new Date(v.getFullYear(), v.getMonth(), v.getDate() + 1).getTime() - 1);
        break;
      }
      default:
        return null;
    }
  }
  return [lo, hi];
}

/** The VIA conditions of a query's graph predicates that the mass cannot serve (only dates). */
export function refusedVias(ast: QueryNode): GraphNode[] {
  return graphNodesOf(ast).filter((n) => n.type !== 'shares' && viaWindow(n.via) === null);
}

/** Elements a graph predicate may reach or find at most on the mass: beyond, its ids are not passed around (not measured on a large mass). */
export const WITHIN_LIMIT = KEPT_IDS;
/** Pairs of PATH at most (their shortest paths each), as on the working graph. */
export { PATH_PAIRS_LIMIT };
/** Starting elements of SHARES CONTACT at most on the mass. */
export const SHARES_STARTS_LIMIT = 1_000;

/** Raised when a graph predicate reaches more than WITHIN_LIMIT elements, or PATH has more than PATH_PAIRS_LIMIT pairs. */
export class WithinTooLarge extends Error {
  readonly reached: number;
  readonly what: string;
  readonly max: number;
  /** What is counted: elements reached, PATH's pairs, or SHARES CONTACT's starting elements */
  readonly unit: 'reached' | 'pairs' | 'starts';
  constructor(reached: number, what = 'WITHIN', max = WITHIN_LIMIT, unit: 'reached' | 'pairs' | 'starts' = 'reached') {
    super(`${what} reaches ${reached}, ${max} at most`);
    this.reached = reached;
    this.what = what;
    this.max = max;
    this.unit = unit;
  }
}

type GraphBase = Pick<NeuroneDBHandle, 'query' | 'reach' | 'collections' | 'entriesOf'>;

/** The engine's window: the whole time as no window (its edges without date then count). */
const engineWindow = (w: Window): Window | undefined => (w[0] === -Infinity && w[1] === Infinity ? undefined : w);

/**
 * One step of a walk on the imported links: the neighbours of each of `nodes`
 * in the window, along the links (`from`), against them (`to`), or both ways.
 * Requests by batches; one over the engine's cap is split in two.
 */
async function stepOnMass(base: GraphBase, nodes: readonly string[], w: Window, direction: HopDirection | undefined, what: string): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>();
  const dir = direction === 'from' ? 'out' : direction === 'to' ? 'in' : 'both';
  const window = engineWindow(w);
  const serve = async (batch: readonly string[]): Promise<void> => {
    let r;
    try {
      r = await base.entriesOf(IMPORTED_LINKS, batch.map((id) => (window ? { id, window } : { id })), { direction: dir, limit: 1_000_000 });
    } catch (err) {
      if ((err as { code?: string }).code !== 'INVALID' || batch.length === 1) throw err;
      await serve(batch.slice(0, batch.length >> 1));
      await serve(batch.slice(batch.length >> 1));
      return;
    }
    batch.forEach((id, i) => {
      if (r.truncated[i]) throw new WithinTooLarge(r.starts[i + 1]! - r.starts[i]!, what);
      out.set(id, r.nbr.slice(r.starts[i]!, r.starts[i + 1]!));
    });
  };
  for (let i = 0; i < nodes.length; i += 1000) await serve(nodes.slice(i, i + 1000));
  return out;
}

const hasLinks = async (base: GraphBase) => (await base.collections()).some((c) => c.name === IMPORTED_LINKS);

/**
 * Shortest distances from `ids` up to `hops`, walked level by level on the
 * mass (`from`, `to`, or both ways).
 */
async function bfsOnMass(base: GraphBase, ids: readonly string[], hops: number, w: Window, direction: HopDirection | undefined, what: string) {
  const dist = new Map<string, number>();
  let frontier = [...new Set(ids)];
  for (const id of frontier) dist.set(id, 0);
  for (let level = 1; level <= hops && frontier.length > 0; level++) {
    const steps = await stepOnMass(base, frontier, w, direction, what);
    const next: string[] = [];
    for (const u of frontier) {
      for (const v of steps.get(u) ?? []) {
        if (dist.has(v)) continue;
        dist.set(v, level);
        next.push(v);
      }
    }
    if (dist.size > WITHIN_LIMIT) throw new WithinTooLarge(dist.size, what);
    frontier = next;
  }
  return { dist };
}

/**
 * The imported elements at most `hops` links away from `ids` (them
 * included), following the imported links both ways, as ZN's WITHIN does.
 * Without imported links: `ids` themselves.
 */
export async function reachOnMass(base: Pick<NeuroneDBHandle, 'reach' | 'collections'>, ids: readonly string[], hops: number, w: Window = [-Infinity, Infinity]): Promise<string[]> {
  if (ids.length === 0) return [];
  if (hops <= 0 || !(await base.collections()).some((c) => c.name === IMPORTED_LINKS)) return [...ids];
  const window = engineWindow(w);
  return base.reach(IMPORTED_LINKS, [...ids], window ? { depth: hops, window } : { depth: hops });
}

/** WITHIN on the mass: the shortest distances to the target in [minHops, hops], along `direction`, the links in VIA's window. */
async function withinOnMass(base: GraphBase, n: QueryWithin, ids: readonly string[]): Promise<string[]> {
  const w = viaWindow(n.via)!;
  const min = n.minHops ?? 0;
  if (n.direction === undefined) {
    // Both ways: the engine's reach, and for m..n those reached in n less those reached in m - 1
    const far = await reachOnMass(base, ids, n.hops, w);
    if (far.length > WITHIN_LIMIT) throw new WithinTooLarge(far.length);
    if (min === 0) return far;
    const near = new Set(await reachOnMass(base, ids, min - 1, w));
    return far.filter((id) => !near.has(id));
  }
  if (ids.length === 0) return [];
  if (!(await hasLinks(base))) return min === 0 ? [...ids] : [];
  const { dist } = await bfsOnMass(base, ids, n.hops, w, n.direction, 'WITHIN');
  return [...dist].filter(([, d]) => d >= min).map(([id]) => id);
}

/**
 * The elements on every shortest path from a to b, at most `hops` links, on
 * the mass: two walks, from a along `forward` and from b along `backward`,
 * each level widening the smaller side, until they meet; then, from the
 * elements where the two distances add up to the shortest, back to a and on
 * to b through the elements one link nearer.
 */
async function shortestOnMass(base: GraphBase, a: string, b: string, hops: number, w: Window, forward: HopDirection | undefined, backward: HopDirection | undefined): Promise<string[]> {
  const da = new Map([[a, 0]]);
  const db = new Map([[b, 0]]);
  let fa = [a];
  let fb = [b];
  let d = Infinity;
  for (let depth = 0; depth < hops && fa.length > 0 && fb.length > 0; depth++) {
    const fromA = fa.length <= fb.length;
    const [mine, other, frontier, dir] = fromA ? [da, db, fa, forward] : [db, da, fb, backward];
    const steps = await stepOnMass(base, frontier, w, dir, 'PATH');
    const next: string[] = [];
    for (const u of frontier) {
      for (const v of steps.get(u) ?? []) {
        if (mine.has(v)) continue;
        mine.set(v, mine.get(u)! + 1);
        next.push(v);
        if (other.has(v)) d = Math.min(d, mine.get(v)! + other.get(v)!);
      }
    }
    if (da.size + db.size > WITHIN_LIMIT) throw new WithinTooLarge(da.size + db.size, 'PATH');
    if (fromA) fa = next;
    else fb = next;
    if (d !== Infinity) break;
  }
  if (d === Infinity || d > hops) return [];
  const found = new Set<string>();
  const meet = [...da.keys()].filter((v) => db.has(v) && da.get(v)! + db.get(v)! === d);
  // Back to a (predecessors along the links: `backward`), then on to b (`forward`)
  for (const [dist, dir] of [[da, backward], [db, forward]] as const) {
    let level = meet;
    const seen = new Set(level);
    while (level.length > 0) {
      for (const v of level) found.add(v);
      const steps = await stepOnMass(base, level, w, dir, 'PATH');
      const next: string[] = [];
      for (const v of level) {
        for (const u of steps.get(v) ?? []) {
          if (dist.get(u) !== dist.get(v)! - 1 || seen.has(u)) continue;
          seen.add(u);
          next.push(u);
        }
      }
      level = next;
    }
  }
  return [...found];
}

/** PATH on the mass: the elements on every shortest path of each pair (a, b), a in `from`, b in `to`, a ≠ b. */
async function pathOnMass(base: GraphBase, n: QueryPath, from: readonly string[], to: readonly string[]): Promise<string[]> {
  const pairs = from.reduce((k, a) => k + to.filter((b) => b !== a).length, 0);
  if (pairs > PATH_PAIRS_LIMIT) throw new WithinTooLarge(pairs, 'PATH', PATH_PAIRS_LIMIT, 'pairs');
  if (pairs === 0 || !(await hasLinks(base))) return [];
  const w = viaWindow(n.via)!;
  const hops = n.maxHops ?? PATH_DEFAULT_HOPS;
  const found = new Set<string>();
  for (const a of new Set(from)) {
    for (const b of new Set(to)) {
      if (b === a) continue;
      for (const id of await shortestOnMass(base, a, b, hops, w, n.directed ? 'from' : undefined, n.directed ? 'to' : undefined)) found.add(id);
    }
  }
  return [...found];
}

/**
 * SHARES CONTACT on the mass: the elements B with a contact x in common with
 * an anchor A, their links to x at most the margin apart (as the bench of
 * the E1 pattern, docs/bench/2026-11-29-motif-e1.md): A's links in one
 * request, then x's links in the windows around them.
 */
async function sharesOnMass(base: GraphBase, n: QueryShares, anchors: readonly string[], matches?: Map<string, ShareMatch[]>): Promise<string[]> {
  if (anchors.length > SHARES_STARTS_LIMIT) throw new WithinTooLarge(anchors.length, 'SHARES CONTACT', SHARES_STARTS_LIMIT, 'starts');
  if (anchors.length === 0 || !(await hasLinks(base))) return [];
  // A's side and x's side: `from` A → x and B → x; `to` x → A and x → B
  const mine = n.direction === 'from' ? 'out' : n.direction === 'to' ? 'in' : 'both';
  const theirs = n.direction === 'from' ? 'in' : n.direction === 'to' ? 'out' : 'both';
  const found = new Set<string>();
  // Each window: the contact x, the anchor, and A's times to x that make it (to name a match's closest one)
  const requests: { id: string; window: Window; anchor: string; times: number[] }[] = [];
  for (let i = 0; i < anchors.length; i += 1000) {
    const batch = anchors.slice(i, i + 1000);
    const r = await base.entriesOf(IMPORTED_LINKS, batch.map((id) => ({ id })), { direction: mine, limit: 1_000_000 });
    batch.forEach((a, k) => {
      if (r.truncated[k]) throw new WithinTooLarge(r.starts[k + 1]! - r.starts[k]!, 'SHARES CONTACT');
      const datesOf = new Map<string, number[]>();
      for (let j = r.starts[k]!; j < r.starts[k + 1]!; j++) {
        const x = r.nbr[j]!;
        const t = r.at[j];
        if (x === a || t === null || t === undefined) continue;
        let list = datesOf.get(x);
        if (!list) datesOf.set(x, (list = []));
        list.push(t); // by date already
      }
      // The windows of ± the margin around A's links to x, merged
      for (const [x, times] of datesOf) {
        let last: (typeof requests)[number] | null = null;
        for (const t of times) {
          if (last && t - n.marginMs <= last.window[1]) {
            last.window[1] = t + n.marginMs;
            last.times.push(t);
          } else requests.push((last = { id: x, window: [t - n.marginMs, t + n.marginMs], anchor: a, times: [t] }));
        }
      }
    });
  }
  const serve = async (batch: typeof requests): Promise<void> => {
    let r;
    try {
      r = await base.entriesOf(IMPORTED_LINKS, batch.map(({ id, window }) => ({ id, window })), { direction: theirs, limit: 1_000_000 });
    } catch (err) {
      if ((err as { code?: string }).code !== 'INVALID' || batch.length === 1) throw err;
      await serve(batch.slice(0, batch.length >> 1));
      await serve(batch.slice(batch.length >> 1));
      return;
    }
    batch.forEach((q, i) => {
      if (r.truncated[i]) throw new WithinTooLarge(r.starts[i + 1]! - r.starts[i]!, 'SHARES CONTACT');
      for (let k = r.starts[i]!; k < r.starts[i + 1]!; k++) {
        const b = r.nbr[k]!;
        if (b === q.anchor || b === q.id) continue;
        found.add(b);
        const t = r.at[k];
        if (!matches || t === null || t === undefined) continue;
        // A's closest time to this one (the window's times are within the margin of some of it)
        let closest = q.times[0]!;
        for (const u of q.times) if (Math.abs(u - t) < Math.abs(closest - t)) closest = u;
        if (Math.abs(closest - t) <= n.marginMs) keepMatch(matches, b, { contact: q.id, anchor: q.anchor, anchorAt: closest, at: t });
      }
    });
    if (found.size > WITHIN_LIMIT) throw new WithinTooLarge(found.size, 'SHARES CONTACT');
  };
  for (let i = 0; i < requests.length; i += 1000) await serve(requests.slice(i, i + 1000));
  return [...found];
}

/**
 * The query with each graph predicate resolved, the innermost first: its
 * starting elements found through the indexes (NotServed when they do not
 * serve them), the imported links walked from there, the predicate replaced
 * by the ids it finds. `matches`: SHARES CONTACT's matches, by element found.
 */
export async function resolveGraphNodes(base: GraphBase, ast: QueryNode, keys: Map<string, string[]>, matches?: Map<string, ShareMatch[]>): Promise<QueryNode> {
  const nodes = graphNodesOf(ast);
  if (nodes.length === 0) return ast;
  const found = new Map<GraphNode, string[]>();
  const startIds = async (q: QueryNode) => (await idsByIndexes(base, translateImported(replaceGraphNodes(q, found), keys).expr, Infinity)).ids;
  for (const n of nodes) {
    let ids: string[];
    if (n.type === 'within') ids = await withinOnMass(base, n, await startIds(n.target));
    else if (n.type === 'path') ids = await pathOnMass(base, n, await startIds(n.from), await startIds(n.to));
    else ids = await sharesOnMass(base, n, await startIds(n.target), matches);
    if (ids.length > WITHIN_LIMIT) throw new WithinTooLarge(ids.length, graphName(n));
    found.set(n, ids);
  }
  return replaceGraphNodes(ast, found);
}

/**
 * The query with each INSIDE on the imported elements' point replaced by the
 * ids of the elements in the zone, read exactly from the geographic index
 * (dataLakeZone.ts), through the graph predicates' sub-queries too; `event.geo` (the imported
 * elements have no events) matches nothing. More than WITHIN_LIMIT
 * elements in a zone: WithinTooLarge.
 */
export async function resolveInsides(base: Parameters<typeof zonePage>[0] & Parameters<typeof zoneCount>[0], ast: QueryNode): Promise<QueryNode> {
  const walk = async (n: QueryNode): Promise<QueryNode> => {
    switch (n.type) {
      case 'and':
      case 'or':
        return { ...n, children: await Promise.all(n.children.map(walk)) };
      case 'not':
        return { ...n, child: await walk(n.child) };
      case 'within':
      case 'shares':
        return { ...n, target: await walk(n.target) };
      case 'path':
        return { ...n, from: await walk(n.from), to: await walk(n.to) };
      case 'condition': {
        if (n.operator !== 'inside') return n;
        const zone = typeof n.value === 'string' ? parseInsideValue(n.value) : null;
        if (!zone || n.field.toLowerCase() === 'event.geo') return idsIn([]);
        const ring: Ring = zone.ring.map(([lat, lng]) => [lng, lat]);
        const count = await zoneCount(base, ring, 'geo');
        if (count > WITHIN_LIMIT) throw new WithinTooLarge(count);
        const ids: string[] = [];
        let cursor: ZoneCursor | null = null;
        do {
          const page: { docs: { id: string }[]; next: ZoneCursor | null } = await zonePage(base, ring, cursor, 10_000, 'geo');
          for (const d of page.docs) ids.push(d.id);
          cursor = page.next;
        } while (cursor !== null);
        return idsIn(ids);
      }
    }
  };
  return walk(ast);
}

/** Whether a query holds an INSIDE (to resolve before it is translated). */
export function hasInside(n: QueryNode): boolean {
  switch (n.type) {
    case 'and':
    case 'or':
      return n.children.some(hasInside);
    case 'not':
      return hasInside(n.child);
    case 'within':
    case 'shares':
      return hasInside(n.target);
    case 'path':
      return hasInside(n.from) || hasInside(n.to);
    case 'condition':
      return n.operator === 'inside';
  }
}

// ---------- indexes built for queries, and their collection ----------

/** The document of IMPORTED_META recording the indexes queries built, and when each was last used. */
export const QUERY_INDEXES_DOC = 'queryIndexes';
/** Indexes built for queries kept at most: the ones used last (those of the query asked are always kept). */
export const QUERY_INDEXES_KEPT = 5;

type QueryIndexesDoc = { id: string; used: Record<string, { need: IndexNeed; at: number }> };
type MetaBase = Pick<NeuroneDBHandle, 'getMany' | 'putMany' | 'ensureCollection'>;

async function readQueryIndexes(base: MetaBase): Promise<QueryIndexesDoc> {
  const [doc] = await base.getMany(IMPORTED_META, [QUERY_INDEXES_DOC]).catch(() => [null]);
  const used = (doc as unknown as QueryIndexesDoc | null)?.used;
  return { id: QUERY_INDEXES_DOC, used: used && typeof used === 'object' ? { ...used } : {} };
}

async function writeQueryIndexes(base: MetaBase, doc: QueryIndexesDoc): Promise<void> {
  await base.ensureCollection(IMPORTED_META);
  await base.putMany(IMPORTED_META, [doc as never]);
}

/**
 * Builds the indexes a query needs (`missing`), records them as built for
 * queries, then drops the oldest ones built so, beyond QUERY_INDEXES_KEPT
 * (never those of `keep`, the query asked). An index the import declared is
 * never recorded, hence never dropped. `onBuilt` after each one. `drop`
 * false (a plugin's query): none dropped, the panel's next build drops them.
 */
export async function buildQueryIndexes(
  base: MassQueryBase & MetaBase & Pick<NeuroneDBHandle, 'dropIndex'>,
  missing: readonly IndexNeed[],
  keep: ReadonlySet<string>,
  onBuilt: (done: number) => void = () => {},
  now = Date.now(),
  drop = true,
): Promise<void> {
  const doc = await readQueryIndexes(base);
  for (const [i, need] of missing.entries()) {
    await buildIndex(base, need);
    doc.used[needKey(need)] = { need, at: now };
    await writeQueryIndexes(base, doc);
    onBuilt(i + 1);
  }
  if (!drop) return;
  const old = Object.entries(doc.used)
    .filter(([key]) => !keep.has(key))
    .sort((a, b) => b[1].at - a[1].at)
    .slice(Math.max(0, QUERY_INDEXES_KEPT - [...keep].filter((k) => k in doc.used).length));
  if (old.length === 0) return;
  for (const [key, { need }] of old) {
    const cast = 'cast' in need && need.cast ? { cast: need.cast } : {};
    await base.dropIndex(IMPORTED_ELEMENTS, need.path, { kind: need.kind, ...cast });
    delete doc.used[key];
  }
  await writeQueryIndexes(base, doc);
}

/** The indexes built for queries among `keys` (needKey): used now, so kept the longest. */
export async function noteQueryIndexesUsed(base: MetaBase, keys: ReadonlySet<string>, now = Date.now()): Promise<void> {
  const doc = await readQueryIndexes(base);
  let changed = false;
  for (const key of keys) {
    const entry = doc.used[key];
    if (entry && entry.at < now) {
      doc.used[key] = { ...entry, at: now };
      changed = true;
    }
  }
  if (changed) await writeQueryIndexes(base, doc);
}
