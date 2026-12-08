// ZNQuery AST types
// Shared between parser (text → AST), serializer (AST → text),
// visual builder (UI → AST), and evaluator (AST × data → results).

// ── Logical nodes ──

export interface QueryAnd {
  type: 'and';
  children: QueryNode[];
}

export interface QueryOr {
  type: 'or';
  children: QueryNode[];
}

export interface QueryNot {
  type: 'not';
  child: QueryNode;
}

// ── Graph predicate node ──

/**
 * Way the links are followed by a graph predicate: `from` along their direction
 * (target → … → element), `to` against it (element → … → target); absent, both
 * ways. A link of the working graph without direction (`none`) or with both
 * goes both ways (docs/znquery-graphe-v1.md).
 */
export type HopDirection = 'from' | 'to';

/**
 * Matches elements whose shortest path to an element matching the `target`
 * sub-query has between `minHops` (0 by default) and `hops` links, following
 * `direction` and only the links matching `via`. A link matches when both of
 * its endpoints are in range (and it matches `via`). `hops: 0` matches exactly
 * the target set.
 */
export interface QueryWithin {
  type: 'within';
  hops: number;
  minHops?: number;
  direction?: HopDirection;
  /** Condition on the links followed. */
  via?: QueryNode;
  target: QueryNode;
}

/**
 * Elements and links of every shortest path between each pair (a, b), a
 * matching `from` and b matching `to` (a ≠ b), at most `maxHops` links (4 by default):
 * `directed` along the links' direction, otherwise both ways; only the links
 * matching `via`.
 */
export interface QueryPath {
  type: 'path';
  directed: boolean;
  from: QueryNode;
  to: QueryNode;
  maxHops?: number;
  via?: QueryNode;
}

/** PATH's default and largest number of links. */
export const PATH_DEFAULT_HOPS = 4;
export const PATH_MAX_HOPS = 20;

/**
 * Elements B with a contact x in common with an element A matching `target`:
 * a link A–x and a link B–x dated at most `marginMs` apart (B ≠ A, B ≠ x);
 * `direction` `from`: both links leave A and B, `to`: both reach them. The
 * links of these matches are found too, not x.
 */
export interface QueryShares {
  type: 'shares';
  direction?: HopDirection;
  target: QueryNode;
  marginMs: number;
}

// ── Condition node ──

export interface QueryCondition {
  type: 'condition';
  field: string;
  operator: QueryOperator;
  value: QueryValue | null; // null for EXISTS / NOT EXISTS
}

export type QueryNode = QueryAnd | QueryOr | QueryNot | QueryWithin | QueryPath | QueryShares | QueryCondition;

// ── Operators ──

export type QueryOperator =
  | 'eq' | 'neq'
  | 'gt' | 'lt' | 'gte' | 'lte'
  | 'contains' | 'starts' | 'ends'
  | 'like'
  | 'matches'
  | 'exists' | 'not_exists'
  | 'in'
  | 'near'
  | 'inside';

// ── Values ──

export type QueryValue = string | number | boolean | Date | string[];

// ── Parse result ──

export interface ParseError {
  message: string;
  position: number;
  expected?: string;
}

export type ParseResult =
  | { ast: QueryNode; error: null }
  | { ast: null; error: ParseError };

// ── Evaluation result ──

export interface QueryResult {
  elementIds: Set<string>;
  linkIds: Set<string>;
  executionTime: number; // ms
  /** A graph predicate refused for its size (PATH: more pairs than PATH_PAIRS_LIMIT), which then found nothing. */
  refused?: { what: string; reached: number; max: number };
  /** SHARES CONTACT: why each element found was found (its closest matches), by element id. */
  matches?: Map<string, ShareMatch[]>;
}

/**
 * A match of SHARES CONTACT: the element found was linked to `contact` at
 * `at`, as `anchor` (an element of the sub-query) at `anchorAt`; times in ms.
 */
export interface ShareMatch {
  contact: string;
  anchor: string;
  anchorAt: number;
  at: number;
}

/** Matches kept per element found: the closest in time. */
export const SHARE_MATCHES_KEPT = 3;

/** Keeps a match of `id` among its SHARE_MATCHES_KEPT closest (smallest gap, then earliest). */
export function keepMatch(matches: Map<string, ShareMatch[]>, id: string, m: ShareMatch): void {
  const gap = (x: ShareMatch) => Math.abs(x.at - x.anchorAt);
  let list = matches.get(id);
  if (!list) matches.set(id, (list = []));
  if (list.some((x) => x.contact === m.contact && x.anchor === m.anchor && x.at === m.at && x.anchorAt === m.anchorAt)) return;
  list.push(m);
  list.sort((p, q) => gap(p) - gap(q) || p.at - q.at || (p.contact < q.contact ? -1 : p.contact > q.contact ? 1 : 0));
  if (list.length > SHARE_MATCHES_KEPT) list.length = SHARE_MATCHES_KEPT;
}

// ── Operator keyword mapping (text ↔ AST) ──

/**
 * A regex value as stored in a condition: /pattern/, or /pattern/i to ignore
 * case. Group 1 is the pattern, group 2 the flag.
 */
export const REGEX_LITERAL = /^\/([\s\S]*)\/(i?)$/;

export const OPERATOR_KEYWORDS: Record<string, QueryOperator> = {
  '=': 'eq',
  '!=': 'neq',
  '>': 'gt',
  '<': 'lt',
  '>=': 'gte',
  '<=': 'lte',
  'CONTAINS': 'contains',
  'STARTS': 'starts',
  'ENDS': 'ends',
  'LIKE': 'like',
  'MATCHES': 'matches',
  'EXISTS': 'exists',
  'NOT EXISTS': 'not_exists',
  'IN': 'in',
  'NEAR': 'near',
  'INSIDE': 'inside',
};

export const OPERATOR_SYMBOLS: Record<QueryOperator, string> = {
  eq: '=',
  neq: '!=',
  gt: '>',
  lt: '<',
  gte: '>=',
  lte: '<=',
  contains: 'CONTAINS',
  starts: 'STARTS',
  ends: 'ENDS',
  like: 'LIKE',
  matches: 'MATCHES',
  exists: 'EXISTS',
  not_exists: 'NOT EXISTS',
  in: 'IN',
  near: 'NEAR',
  inside: 'INSIDE',
};

// ── Reserved field names (case-insensitive) ──

export const RESERVED_FIELDS = new Set([
  // Element or link id: `_id`, not `id`, so that an imported "id" property stays queryable
  '_id',
  'label', 'notes', 'tag', 'confidence', 'source',
  // Two-axis grading (Europol / Admiralty): "B2", its axes and its scale
  'evaluation', 'evaluation.source', 'evaluation.info', 'evaluation.scale',
  'date', 'date.start', 'date.end',
  'created', 'updated',
  'type', 'has_geo', 'group', 'country',
  // Names of the groups holding the element, nested groups included
  'in_group',
  // Link-specific
  'from.label', 'from.tag', 'to.label', 'to.tag', 'directed',
  // Geo fields (numeric lat/lng for bounding box queries)
  'geo.lat', 'geo.lng',
  // Element events (ANY semantics: matches if at least one event satisfies)
  'event.date', 'event.date.end', 'event.label', 'event.description',
  'event.source', 'event.geo', 'event.geo.lat', 'event.geo.lng',
  // Event grading. These win over event properties of the same name
  'event.evaluation', 'event.evaluation.source', 'event.evaluation.info', 'event.confidence',
]);

/**
 * Grading suffixes of a property, appended to its key: `Phone.evaluation`,
 * `Phone.confidence`... Same values as the element fields of the same name.
 * A property whose key is exactly `Phone.evaluation` wins over the suffix.
 */
export const GRADING_SUFFIXES = ['evaluation', 'evaluation.source', 'evaluation.info', 'confidence'] as const;
