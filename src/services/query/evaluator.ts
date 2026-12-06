// ZNQuery Evaluator — AST × (Element | Link)[] → QueryResult
// Runs entirely in-memory on Zustand data. No IndexedDB calls.

import type { Element, Link } from '../../types';
import { formatEvaluation } from '../../utils/evaluation';
import { fuzzyMatch } from '../../utils/fuzzyMatch';
import { parsePropertyDate } from '../../utils/dates';
import { GRADING_SUFFIXES } from './types';
import type { QueryNode, QueryCondition, QueryWithin, QueryOperator, QueryValue, QueryResult } from './types';
import { queryRegex } from './regexes';

// ── Evaluation context ──
// WITHIN is a global graph predicate: unlike per-item conditions, it needs the
// full anchor set + adjacency. Its reachable element set is precomputed once
// (see computeWithinSets) and looked up per item during evaluation.
interface EvalContext {
  withinSets: Map<QueryWithin, Set<string>>;
}

// ── Field resolution ──

type DataItem = Element | Link;

function isLink(item: DataItem): item is Link {
  return 'fromId' in item;
}

/**
 * Names of the groups holding an element: its group, then the groups around
 * that one. Empty when the element is in no group.
 */
export function groupLabels(element: Element, elements: Map<string, Element>): string[] {
  const labels: string[] = [];
  const seen = new Set<string>();
  let parentId = element.parentGroupId;
  while (parentId && !seen.has(parentId)) {
    seen.add(parentId);
    const parent = elements.get(parentId);
    if (!parent) break;
    labels.push(parent.label);
    parentId = parent.parentGroupId;
  }
  return labels;
}

/**
 * Resolve a field value from an Element or Link.
 * Reserved fields map to system attributes; everything else is a free property lookup.
 */
function resolveField(
  item: DataItem,
  field: string,
  elements: Map<string, Element>,
): unknown {
  const lower = field.toLowerCase();

  // ── Reserved fields ──
  switch (lower) {
    case '_id':
      return item.id;
    case 'label':
      return item.label;
    case 'notes':
      return item.notes;
    case 'confidence':
      return item.confidence;
    case 'evaluation':
      return formatEvaluation(item.evaluation) || null;
    case 'evaluation.source':
      return item.evaluation?.source ?? null;
    case 'evaluation.info':
      return item.evaluation?.info ?? null;
    case 'evaluation.scale':
      return item.evaluation?.scale ?? null;
    case 'source':
      return item.source;
    case 'created':
      return item.createdAt;
    case 'updated':
      return item.updatedAt;
    case 'type':
      return isLink(item) ? 'link' : 'element';
    case 'tag': {
      // Special: tag field returns the tags array for multi-value matching
      return item.tags;
    }
    case 'date': {
      if (!isLink(item) && item.date) return item.date;
      if (!isLink(item) && item.dateRange?.start) return item.dateRange.start;
      if (isLink(item) && item.date) return item.date;
      if (isLink(item) && item.dateRange?.start) return item.dateRange.start;
      return null;
    }
    case 'date.start': {
      if (!isLink(item)) return item.dateRange?.start ?? null;
      return item.dateRange?.start ?? null;
    }
    case 'date.end': {
      if (!isLink(item)) return item.dateRange?.end ?? null;
      return item.dateRange?.end ?? null;
    }
    case 'has_geo':
      return isLink(item) ? false : item.geo != null;
    case 'geo.lat': {
      if (isLink(item) || !item.geo) return null;
      return item.geo.type === 'point' ? item.geo.lat : item.geo.center.lat;
    }
    case 'geo.lng': {
      if (isLink(item) || !item.geo) return null;
      return item.geo.type === 'point' ? item.geo.lng : item.geo.center.lng;
    }
    case 'group':
      return isLink(item) ? false : item.isGroup;
    case 'in_group':
      return isLink(item) ? null : groupLabels(item, elements);
    case 'directed':
      return isLink(item) ? item.directed : null;

    // Link endpoint fields
    case 'from.label': {
      if (!isLink(item)) return null;
      return elements.get(item.fromId)?.label ?? null;
    }
    case 'from.tag': {
      if (!isLink(item)) return null;
      return elements.get(item.fromId)?.tags ?? null;
    }
    case 'to.label': {
      if (!isLink(item)) return null;
      return elements.get(item.toId)?.label ?? null;
    }
    case 'to.tag': {
      if (!isLink(item)) return null;
      return elements.get(item.toId)?.tags ?? null;
    }
    case 'country': {
      // Multi-value: all properties of type 'country'
      const countries = item.properties
        .filter(p => p.type === 'country' && p.value)
        .map(p => String(p.value));
      return countries;
    }
  }

  // ── Free property lookup (case-insensitive) ──
  // A key may come back several times (a merge keeps every value): all of
  // them are read, and a condition matches when one of them does
  const props = item.properties.filter(p => p.key.toLowerCase() === lower);
  if (props.length === 1) return props[0].value;
  if (props.length > 1) return props.flatMap(p => (Array.isArray(p.value) ? p.value : [p.value]));
  // No property of that exact key: `<Key>.evaluation`, `<Key>.confidence`...
  // read the grading of the property `<Key>`. Exact key first, so a real
  // property named "Phone.evaluation" is never shadowed
  const dot = lower.indexOf('.');
  for (let at = dot; at > 0; at = lower.indexOf('.', at + 1)) {
    const suffix = lower.slice(at + 1);
    if (!(GRADING_SUFFIXES as readonly string[]).includes(suffix)) continue;
    const base = lower.slice(0, at);
    const graded = item.properties.filter(p => p.key.toLowerCase() === base);
    if (graded.length === 0) continue;
    const values = graded
      .map(p => gradingValue(p, suffix))
      .filter(v => v !== undefined && v !== null);
    if (values.length === 0) return null; // Property exists, ungraded
    return values.length === 1 ? values[0] : values;
  }
  return undefined; // Property does not exist
}

/**
 * Grading field of a property or an event, same semantics as the element
 * fields: `evaluation` is the code ("B2"), null when missing.
 */
function gradingValue(
  g: { confidence?: number; evaluation?: import('../../types').Evaluation },
  name: string,
): unknown {
  switch (name) {
    case 'evaluation': return formatEvaluation(g.evaluation) || null;
    case 'evaluation.source': return g.evaluation?.source ?? null;
    case 'evaluation.info': return g.evaluation?.info ?? null;
    case 'confidence': return g.confidence ?? null;
    default: return undefined;
  }
}

// ── Comparison helpers ──

function toNumber(v: unknown): number | null {
  if (typeof v === 'number') return v;
  if (v instanceof Date) return v.getTime();
  if (typeof v === 'string') {
    const n = parseFloat(v);
    if (!isNaN(n)) return n;
    const d = new Date(v);
    if (!isNaN(d.getTime())) return d.getTime();
  }
  return null;
}

// A bare `YYYY-MM-DD` is a calendar day at local midnight, like the date
// literals of the parser; `new Date()` would read it as UTC midnight, the
// previous day west of UTC
function toDate(v: unknown): Date | null {
  return parsePropertyDate(v);
}

function toString(v: unknown): string {
  if (v == null) return '';
  if (v instanceof Date) return v.toISOString();
  return String(v);
}

// ── Condition evaluation ──

/**
 * Evaluate a single value against a condition operator + query value.
 * Returns true if the value matches.
 */
function matchValue(
  fieldValue: unknown,
  operator: QueryOperator,
  queryValue: QueryValue | null,
): boolean {
  // EXISTS / NOT EXISTS
  if (operator === 'exists') {
    if (fieldValue === undefined || fieldValue === null) return false;
    if (typeof fieldValue === 'string' && fieldValue === '') return false;
    if (Array.isArray(fieldValue) && fieldValue.length === 0) return false;
    return true;
  }
  if (operator === 'not_exists') {
    if (fieldValue === undefined || fieldValue === null) return true;
    if (typeof fieldValue === 'string' && fieldValue === '') return true;
    if (Array.isArray(fieldValue) && fieldValue.length === 0) return true;
    return false;
  }

  // Null field value → no match (except for neq)
  if (fieldValue === undefined || fieldValue === null) {
    return operator === 'neq';
  }

  // EQ / NEQ
  if (operator === 'eq' || operator === 'neq') {
    let match = false;

    if (queryValue instanceof Date) {
      const fDate = toDate(fieldValue);
      if (fDate) {
        // Compare dates by date-only (ignore time for date comparisons)
        match = fDate.toDateString() === queryValue.toDateString();
      }
    } else if (typeof queryValue === 'number') {
      const fNum = toNumber(fieldValue);
      match = fNum !== null && fNum === queryValue;
    } else if (typeof queryValue === 'boolean') {
      match = fieldValue === queryValue;
    } else if (typeof queryValue === 'string') {
      // Case-insensitive string comparison
      match = toString(fieldValue).toLowerCase() === queryValue.toLowerCase();
    }

    return operator === 'eq' ? match : !match;
  }

  // GT / LT / GTE / LTE — numeric/date comparison
  if (operator === 'gt' || operator === 'lt' || operator === 'gte' || operator === 'lte') {
    let fNum: number | null = null;
    let qNum: number | null = null;

    if (queryValue instanceof Date) {
      fNum = toDate(fieldValue)?.getTime() ?? null;
      qNum = queryValue.getTime();
    } else {
      fNum = toNumber(fieldValue);
      qNum = toNumber(queryValue);
    }

    if (fNum === null || qNum === null) return false;

    switch (operator) {
      case 'gt': return fNum > qNum;
      case 'lt': return fNum < qNum;
      case 'gte': return fNum >= qNum;
      case 'lte': return fNum <= qNum;
    }
  }

  // CONTAINS / STARTS / ENDS — string operations (case-insensitive)
  if (operator === 'contains' || operator === 'starts' || operator === 'ends') {
    const fStr = toString(fieldValue).toLowerCase();
    const qStr = toString(queryValue).toLowerCase();

    switch (operator) {
      case 'contains': return fStr.includes(qStr);
      case 'starts': return fStr.startsWith(qStr);
      case 'ends': return fStr.endsWith(qStr);
    }
  }

  // LIKE — approximate text match (case, accents and small typos ignored)
  if (operator === 'like') {
    return fuzzyMatch(toString(fieldValue), toString(queryValue));
  }

  // IN — set membership (case-insensitive string match)
  if (operator === 'in' && Array.isArray(queryValue)) {
    const fStr = toString(fieldValue).toLowerCase();
    return queryValue.some(v => String(v).toLowerCase() === fStr);
  }

  // MATCHES — regex
  if (operator === 'matches') {
    const fStr = toString(fieldValue);
    // Invalid regex → no match
    const re = queryRegex(toString(queryValue));
    return re ? re.test(fStr) : false;
  }

  return false;
}

// ── Haversine distance (km) ──

const EARTH_RADIUS_KM = 6371;

function haversineKm(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const toRad = (deg: number) => deg * Math.PI / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return EARTH_RADIUS_KM * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

/**
 * Extract lat/lng from an Element's geo field.
 * Returns null if no geo data.
 */
function extractGeoPoint(item: DataItem): { lat: number; lng: number } | null {
  if (isLink(item) || !item.geo) return null;
  if (item.geo.type === 'point') return { lat: item.geo.lat, lng: item.geo.lng };
  return { lat: item.geo.center.lat, lng: item.geo.center.lng };
}

/**
 * Parse NEAR value string "lat,lng,radiusKm".
 */
function parseNearValue(value: string): { lat: number; lng: number; radiusKm: number } | null {
  const parts = value.split(',');
  if (parts.length !== 3) return null;
  const lat = parseFloat(parts[0]);
  const lng = parseFloat(parts[1]);
  const radiusKm = parseFloat(parts[2]);
  if (isNaN(lat) || isNaN(lng) || isNaN(radiusKm)) return null;
  return { lat, lng, radiusKm };
}

// ── Event field resolution ──

/**
 * Check if a field targets element events (event.date, event.label, etc.)
 */
function isEventField(field: string): boolean {
  return field.toLowerCase().startsWith('event.');
}

/**
 * Resolve an event sub-field from an ElementEvent.
 */
function resolveEventSubField(
  event: import('../../types').ElementEvent,
  subField: string,
): unknown {
  switch (subField) {
    case 'date': return event.date;
    case 'date.end': return event.dateEnd ?? null;
    case 'label': return event.label;
    case 'description': return event.description ?? null;
    case 'source': return event.source ?? null;
    case 'geo': return event.geo != null;
    // Grading of the event itself: takes precedence over an event property
    // named "evaluation" or "confidence"
    case 'evaluation':
    case 'evaluation.source':
    case 'evaluation.info':
    case 'confidence':
      return gradingValue(event, subField);
    case 'geo.lat': {
      if (!event.geo) return null;
      return event.geo.type === 'point' ? event.geo.lat : event.geo.center?.lat ?? null;
    }
    case 'geo.lng': {
      if (!event.geo) return null;
      return event.geo.type === 'point' ? event.geo.lng : event.geo.center?.lng ?? null;
    }
    default: {
      // Free property on event
      const prop = event.properties?.find(p => p.key.toLowerCase() === subField);
      return prop ? prop.value : undefined;
    }
  }
}

/**
 * Value of a field on an item, as a query compares it: reserved field, free
 * property, or the values of the element's events for an event.* field.
 * Used to show the queried fields in the results table.
 */
export function fieldValue(item: DataItem, field: string, elements: Map<string, Element>): unknown {
  const lower = field.toLowerCase();
  if (isEventField(lower)) {
    if (isLink(item) || !item.events) return [];
    const subField = lower.slice('event.'.length);
    return item.events
      .map((ev) => resolveEventSubField(ev, subField))
      .filter((v) => v !== undefined && v !== null && v !== '');
  }
  if (lower === 'geo') {
    const point = extractGeoPoint(item);
    return point ? `${point.lat}, ${point.lng}` : null;
  }
  return resolveField(item, field, elements);
}

/**
 * Fields a query tests, in order of appearance, without duplicates (case
 * ignored). Fields inside a WITHIN target describe other elements: left out.
 */
export function queryFields(ast: QueryNode | null): string[] {
  const fields = new Map<string, string>();
  const walk = (node: QueryNode) => {
    switch (node.type) {
      case 'condition':
        if (!fields.has(node.field.toLowerCase())) fields.set(node.field.toLowerCase(), node.field);
        break;
      case 'and':
      case 'or':
        node.children.forEach(walk);
        break;
      case 'not':
        walk(node.child);
        break;
      case 'within':
        break;
    }
  };
  if (ast) walk(ast);
  return [...fields.values()];
}

/**
 * Evaluate a condition node against a data item.
 * Special handling for:
 * - tag/from.tag/to.tag: match if ANY tag matches
 * - event.*: match if ANY event satisfies the condition
 */
function evaluateCondition(
  cond: QueryCondition,
  item: DataItem,
  elements: Map<string, Element>,
): boolean {
  // ── NEAR operator: geo proximity ──
  if (cond.operator === 'near' && typeof cond.value === 'string') {
    const near = parseNearValue(cond.value);
    if (!near) return false;

    const fieldLower = cond.field.toLowerCase();

    // event.geo NEAR — match if any event is within radius
    if (fieldLower === 'event.geo') {
      if (isLink(item)) return false;
      const events = item.events;
      if (!events || events.length === 0) return false;
      return events.some(ev => {
        if (!ev.geo) return false;
        const evLat = ev.geo.type === 'point' ? ev.geo.lat : ev.geo.center?.lat;
        const evLng = ev.geo.type === 'point' ? ev.geo.lng : ev.geo.center?.lng;
        if (evLat == null || evLng == null) return false;
        return haversineKm(near.lat, near.lng, evLat, evLng) <= near.radiusKm;
      });
    }

    // geo NEAR / has_geo NEAR — element geo proximity
    const point = extractGeoPoint(item);
    if (!point) return false;
    return haversineKm(near.lat, near.lng, point.lat, point.lng) <= near.radiusKm;
  }

  // ── Event fields: ANY semantics over element.events[] ──
  if (isEventField(cond.field)) {
    // Links have no events
    if (isLink(item)) return false;
    const events = item.events;
    if (!events || events.length === 0) {
      return cond.operator === 'not_exists';
    }
    const subField = cond.field.toLowerCase().slice('event.'.length);

    // EXISTS / NOT EXISTS on event fields: does any event have this sub-field?
    if (cond.operator === 'exists') {
      return events.some(ev => {
        const v = resolveEventSubField(ev, subField);
        return v !== undefined && v !== null && v !== '';
      });
    }
    if (cond.operator === 'not_exists') {
      return events.every(ev => {
        const v = resolveEventSubField(ev, subField);
        return v === undefined || v === null || v === '';
      });
    }

    // Other operators: match if ANY event satisfies
    return events.some(ev => {
      const v = resolveEventSubField(ev, subField);
      return matchValue(v, cond.operator, cond.value);
    });
  }

  const fieldValue = resolveField(item, cond.field, elements);

  // Multi-value fields (tags): match if ANY element matches
  if (Array.isArray(fieldValue)) {
    if (cond.operator === 'exists') {
      return fieldValue.filter(v => v).length > 0;
    }
    if (cond.operator === 'not_exists') {
      return fieldValue.filter(v => v).length === 0;
    }
    // "Different from": none of the values is equal (an element holding
    // "SFR" among its values is not different from "SFR")
    if (cond.operator === 'neq') {
      return !fieldValue.some(v => matchValue(v, 'eq', cond.value));
    }
    // For other operators: match if ANY value matches
    return fieldValue.some(v => matchValue(v, cond.operator, cond.value));
  }

  return matchValue(fieldValue, cond.operator, cond.value);
}

// ── AST evaluation ──

function evaluateNode(
  node: QueryNode,
  item: DataItem,
  elements: Map<string, Element>,
  ctx: EvalContext,
): boolean {
  switch (node.type) {
    case 'condition':
      return evaluateCondition(node, item, elements);

    case 'and':
      return node.children.every(child => evaluateNode(child, item, elements, ctx));

    case 'or':
      return node.children.some(child => evaluateNode(child, item, elements, ctx));

    case 'not':
      return !evaluateNode(node.child, item, elements, ctx);

    case 'within': {
      const reachable = ctx.withinSets.get(node);
      if (!reachable) return false;
      if (isLink(item)) {
        // A link is within range when both of its endpoints are.
        return reachable.has(item.fromId) && reachable.has(item.toId);
      }
      return reachable.has(item.id);
    }
  }
}

// ── WITHIN precomputation ──

/**
 * Build an undirected adjacency map (elementId → neighbor elementIds) from links.
 */
function buildAdjacency(links: Link[]): Map<string, Set<string>> {
  const adj = new Map<string, Set<string>>();
  const add = (a: string, b: string) => {
    let set = adj.get(a);
    if (!set) { set = new Set(); adj.set(a, set); }
    set.add(b);
  };
  for (const link of links) {
    add(link.fromId, link.toId);
    add(link.toId, link.fromId);
  }
  return adj;
}

/**
 * BFS from every anchor up to `hops` levels over the adjacency map.
 * Returns the set of reachable element ids (anchors included, hop 0).
 */
function reachableWithin(anchors: Set<string>, adj: Map<string, Set<string>>, hops: number): Set<string> {
  const visited = new Set<string>(anchors);
  let frontier = [...anchors];
  for (let level = 0; level < hops && frontier.length > 0; level++) {
    const next: string[] = [];
    for (const node of frontier) {
      const neighbors = adj.get(node);
      if (!neighbors) continue;
      for (const nb of neighbors) {
        if (!visited.has(nb)) {
          visited.add(nb);
          next.push(nb);
        }
      }
    }
    frontier = next;
  }
  return visited;
}

/**
 * Precompute the reachable element set for every WITHIN node in the AST.
 * Processed post-order so a WITHIN nested inside another's target already has
 * its own set available when the outer anchor set is evaluated.
 */
function computeWithinSets(
  ast: QueryNode,
  elements: Element[],
  adj: Map<string, Set<string>>,
  elMap: Map<string, Element>,
  ctx: EvalContext,
): void {
  const visit = (node: QueryNode): void => {
    switch (node.type) {
      case 'and':
      case 'or':
        node.children.forEach(visit);
        break;
      case 'not':
        visit(node.child);
        break;
      case 'within': {
        // Compute inner WITHIN sets first (target may contain nested WITHINs).
        visit(node.target);
        const anchors = new Set<string>();
        for (const el of elements) {
          if (evaluateNode(node.target, el, elMap, ctx)) anchors.add(el.id);
        }
        ctx.withinSets.set(node, reachableWithin(anchors, adj, node.hops));
        break;
      }
      case 'condition':
        break;
    }
  };
  visit(ast);
}

// ── Public API ──

export function evaluateQuery(
  ast: QueryNode,
  elements: Element[],
  links: Link[],
  elementMap?: Map<string, Element>,
): QueryResult {
  const start = performance.now();

  const elMap = elementMap ?? new Map(elements.map(e => [e.id, e]));

  // Precompute graph-reachability sets for any WITHIN predicates.
  const ctx: EvalContext = { withinSets: new Map() };
  const adj = buildAdjacency(links);
  computeWithinSets(ast, elements, adj, elMap, ctx);

  const matchingElements = new Set<string>();
  const matchingLinks = new Set<string>();

  for (const el of elements) {
    if (evaluateNode(ast, el, elMap, ctx)) {
      matchingElements.add(el.id);
    }
  }

  for (const link of links) {
    if (evaluateNode(ast, link, elMap, ctx)) {
      matchingLinks.add(link.id);
    }
  }

  return {
    elementIds: matchingElements,
    linkIds: matchingLinks,
    executionTime: performance.now() - start,
  };
}
