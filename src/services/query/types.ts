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
 * Matches elements within `hops` links of any element matching the `target`
 * sub-query (graph reachability, undirected). A link matches when both of its
 * endpoints are in range. `hops: 0` matches exactly the target set.
 */
export interface QueryWithin {
  type: 'within';
  hops: number;
  target: QueryNode;
}

// ── Condition node ──

export interface QueryCondition {
  type: 'condition';
  field: string;
  operator: QueryOperator;
  value: QueryValue | null; // null for EXISTS / NOT EXISTS
}

export type QueryNode = QueryAnd | QueryOr | QueryNot | QueryWithin | QueryCondition;

// ── Operators ──

export type QueryOperator =
  | 'eq' | 'neq'
  | 'gt' | 'lt' | 'gte' | 'lte'
  | 'contains' | 'starts' | 'ends'
  | 'like'
  | 'matches'
  | 'exists' | 'not_exists'
  | 'in'
  | 'near';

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
