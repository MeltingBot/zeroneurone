// ZNQuery Evaluator — AST × (Element | Link)[] → QueryResult
// Runs entirely in-memory on Zustand data. No IndexedDB calls.

import type { Element, Link } from '../../types';
import { pointInPolygon } from '../../utils/geo';
import { formatEvaluation } from '../../utils/evaluation';
import { fuzzyMatch } from '../../utils/fuzzyMatch';
import { parsePropertyDate } from '../../utils/dates';
import { compileLinearRegex, type LinearRegex } from 'neuronedb';

/**
 * MATCHES patterns, compiled once: the engine of NeuroneDB's queries (linear time, so a pattern cannot
 * freeze the page; the same answers on the graph as on the DataLake). null: invalid or refused (back
 * references, lookaround), which matches nothing.
 */
const patterns = new Map<string, LinearRegex | null>();
export function matchesPattern(pattern: string, flags = ''): LinearRegex | null {
  const key = `${flags}/${pattern}`;
  let re = patterns.get(key);
  if (re === undefined) {
    try {
      re = compileLinearRegex(pattern, flags);
    } catch {
      re = null;
    }
    if (patterns.size >= 256) patterns.clear();
    patterns.set(key, re);
  }
  return re;
}
import type { QueryNode, QueryCondition, QueryWithin, QueryPath, QueryShares, QueryOperator, QueryValue, QueryResult, HopDirection, ShareMatch } from './types';
import { PATH_DEFAULT_HOPS, keepMatch, GRADING_SUFFIXES, REGEX_LITERAL } from './types';

// ── Evaluation context ──
// WITHIN is a global graph predicate: unlike per-item conditions, it needs the
// full anchor set + adjacency. Its reachable element set is precomputed once
// (see computeWithinSets) and looked up per item during evaluation.
interface EvalContext {
  withinSets: Map<QueryWithin, Set<string>>;
  /** PATH and SHARES CONTACT: the elements and links they find. */
  foundSets: Map<QueryPath | QueryShares, { elements: Set<string>; links: Set<string> }>;
  /** A graph predicate refused for its size (PATH's pairs): it then finds nothing. */
  refused?: { what: string; reached: number; max: number };
  /** SHARES CONTACT's matches, by element found */
  matches?: Map<string, ShareMatch[]>;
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
export function resolveField(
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

export function toNumber(v: unknown): number | null {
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
export function toDate(v: unknown): Date | null {
  return parsePropertyDate(v);
}

export function toString(v: unknown): string {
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
    // /pattern/ or /pattern/i, or a bare pattern
    let pattern = toString(queryValue);
    let flags = '';
    const literal = REGEX_LITERAL.exec(pattern);
    if (literal) {
      pattern = literal[1]!;
      flags = literal[2]!;
    }
    // Invalid or refused pattern → no match
    return matchesPattern(pattern, flags)?.test(fStr) ?? false;
  }

  return false;
}

// ── Haversine distance (km) ──

const EARTH_RADIUS_KM = 6371;

export function haversineKm(lat1: number, lng1: number, lat2: number, lng2: number): number {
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
export function extractGeoPoint(item: DataItem): { lat: number; lng: number } | null {
  if (isLink(item) || !item.geo) return null;
  if (item.geo.type === 'point') return { lat: item.geo.lat, lng: item.geo.lng };
  return { lat: item.geo.center.lat, lng: item.geo.center.lng };
}

/**
 * Parse NEAR value string "lat,lng,radiusKm".
 */
/** "lat,lng,radiusKm[,marginMin]": the margin (minutes) only serves DataLake links (near a position of their device). */
export function parseNearValue(value: string): { lat: number; lng: number; radiusKm: number; marginMin?: number } | null {
  const parts = value.split(',');
  if (parts.length !== 3 && parts.length !== 4) return null;
  const lat = parseFloat(parts[0]);
  const lng = parseFloat(parts[1]);
  const radiusKm = parseFloat(parts[2]);
  if (isNaN(lat) || isNaN(lng) || isNaN(radiusKm)) return null;
  if (parts.length === 4) {
    const marginMin = parseFloat(parts[3]);
    if (isNaN(marginMin) || marginMin < 0) return null;
    return { lat, lng, radiusKm, marginMin };
  }
  return { lat, lng, radiusKm };
}

/** "lat lng;lat lng;…[|marginMin]": a zone's vertices ([lat, lng]) and the margin of a DataLake link (minutes). */
export function parseInsideValue(value: string): { ring: [number, number][]; marginMin?: number } | null {
  const [vertices, margin] = value.split('|');
  const ring: [number, number][] = [];
  for (const v of (vertices ?? '').split(';')) {
    const [lat, lng] = v.trim().split(/\s+/).map(Number);
    if (lat === undefined || lng === undefined || !Number.isFinite(lat) || !Number.isFinite(lng)) return null;
    ring.push([lat, lng]);
  }
  if (ring.length < 3) return null;
  if (margin === undefined) return { ring };
  const marginMin = parseFloat(margin);
  return Number.isFinite(marginMin) && marginMin >= 0 ? { ring, marginMin } : null;
}

/** Whether a point lies in a zone of [lat, lng] vertices. */
export function insideRing(ring: readonly [number, number][], lat: number, lng: number): boolean {
  return pointInPolygon(ring.map(([a, b]) => [b, a] as [number, number]), [lng, lat]);
}

// ── Event field resolution ──

/**
 * Check if a field targets element events (event.date, event.label, etc.)
 */
export function isEventField(field: string): boolean {
  return field.toLowerCase().startsWith('event.');
}

/**
 * Resolve an event sub-field from an ElementEvent.
 */
export function resolveEventSubField(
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
      case 'path':
      case 'shares':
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
  // ── INSIDE operator: in a zone ──
  if (cond.operator === 'inside' && typeof cond.value === 'string') {
    const zone = parseInsideValue(cond.value);
    if (!zone) return false;
    if (cond.field.toLowerCase() === 'event.geo') {
      if (isLink(item)) return false;
      return (item.events ?? []).some((ev) => {
        if (!ev.geo) return false;
        const lat = ev.geo.type === 'point' ? ev.geo.lat : ev.geo.center?.lat;
        const lng = ev.geo.type === 'point' ? ev.geo.lng : ev.geo.center?.lng;
        return lat != null && lng != null && insideRing(zone.ring, lat, lng);
      });
    }
    const point = extractGeoPoint(item);
    return !!point && insideRing(zone.ring, point.lat, point.lng);
  }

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
        // A link is within range when both of its endpoints are (and it is one VIA follows)
        return reachable.has(item.fromId) && reachable.has(item.toId) && (node.via === undefined || evaluateNode(node.via, item, elements, ctx));
      }
      return reachable.has(item.id);
    }

    case 'path':
    case 'shares': {
      const found = ctx.foundSets.get(node);
      if (!found) return false;
      return isLink(item) ? found.links.has(item.id) : found.elements.has(item.id);
    }
  }
}

// ── Graph predicates precomputation (WITHIN, PATH, SHARES CONTACT) ──

/** The links of each element, to walk the graph (docs/znquery-graphe-v1.md). */
type Incidence = Map<string, Link[]>;

function buildIncidence(links: Link[]): Incidence {
  const inc: Incidence = new Map();
  const add = (id: string, link: Link) => {
    let list = inc.get(id);
    if (!list) inc.set(id, (list = []));
    list.push(link);
  };
  for (const link of links) {
    add(link.fromId, link);
    if (link.toId !== link.fromId) add(link.toId, link);
  }
  return inc;
}

/**
 * Whether a link may be walked from `u` to its other end: `forward` from
 * fromId to toId, `backward` from toId to fromId, `both` and `none` (no
 * direction contradicts none) both ways. A link of before `direction` reads
 * its `directed` flag.
 */
function walks(link: Link, u: string): boolean {
  const direction = link.direction ?? (link.directed ? 'forward' : 'none');
  if (direction === 'both' || direction === 'none') return true;
  return direction === 'forward' ? link.fromId === u : link.toId === u;
}

/** The other end of a link from `u` (a loop: u itself). */
const otherEnd = (link: Link, u: string) => (link.fromId === u ? link.toId : link.fromId);

/**
 * Steps from `u` a graph predicate takes: the links VIA keeps, walked along
 * their direction (`from`), against it (`to`), or both ways (none given).
 */
function makeSteps(
  inc: Incidence,
  direction: HopDirection | undefined,
  via: QueryNode | undefined,
  elements: Map<string, Element>,
  ctx: EvalContext,
): (u: string) => { v: string; link: Link }[] {
  const viaOk = new Map<string, boolean>();
  const keeps = (link: Link) => {
    if (via === undefined) return true;
    let ok = viaOk.get(link.id);
    if (ok === undefined) viaOk.set(link.id, (ok = evaluateNode(via, link, elements, ctx)));
    return ok;
  };
  return (u) => {
    const out: { v: string; link: Link }[] = [];
    for (const link of inc.get(u) ?? []) {
      const v = otherEnd(link, u);
      if (v === u || !keeps(link)) continue;
      // `to`: the walk goes back against the links, so the link must lead from v to u
      if (direction === 'from' && !walks(link, u)) continue;
      if (direction === 'to' && !walks(link, v)) continue;
      out.push({ v, link });
    }
    return out;
  };
}

/** Shortest distances (in links) from the anchors, up to `hops` (`until`: no further once they are all reached), and each element's first predecessor. */
function bfs(anchors: Iterable<string>, steps: (u: string) => { v: string; link: Link }[], hops: number, until?: ReadonlySet<string>) {
  const dist = new Map<string, number>();
  const parent = new Map<string, string>();
  let frontier: string[] = [];
  for (const a of anchors) {
    if (!dist.has(a)) {
      dist.set(a, 0);
      frontier.push(a);
    }
  }
  for (let level = 1; level <= hops && frontier.length > 0; level++) {
    const next: string[] = [];
    for (const u of frontier) {
      for (const { v } of steps(u)) {
        if (dist.has(v)) continue;
        dist.set(v, level);
        parent.set(v, u);
        next.push(v);
      }
    }
    frontier = next;
    if (until && [...until].every((b) => dist.has(b))) break;
  }
  return { dist, parent };
}

/** WITHIN: the elements whose shortest distance to the target is in [minHops, hops]. */
function withinSet(node: QueryWithin, anchors: Set<string>, inc: Incidence, elements: Map<string, Element>, ctx: EvalContext): Set<string> {
  const { dist } = bfs(anchors, makeSteps(inc, node.direction, node.via, elements, ctx), node.hops);
  const min = node.minHops ?? 0;
  const out = new Set<string>();
  for (const [id, d] of dist) if (d >= min) out.add(id);
  return out;
}

/** PATH's pairs (a, b) at most, here as on the DataLake; beyond, it finds nothing and says so (QueryResult.refused). */
export const PATH_PAIRS_LIMIT = 1_000;

/**
 * PATH: every shortest path of each pair (a, b), their elements and links:
 * one walk from a (until every b is reached), then back from each b through
 * the elements one link nearer to a, whatever the links' order.
 */
function pathSets(node: QueryPath, from: Set<string>, to: Set<string>, inc: Incidence, elements: Map<string, Element>, ctx: EvalContext) {
  const forward = makeSteps(inc, node.directed ? 'from' : undefined, node.via, elements, ctx);
  const backward = makeSteps(inc, node.directed ? 'to' : undefined, node.via, elements, ctx);
  const found = { elements: new Set<string>(), links: new Set<string>() };
  const pairs = [...from].reduce((n, a) => n + [...to].filter((b) => b !== a).length, 0);
  if (pairs > PATH_PAIRS_LIMIT) {
    ctx.refused ??= { what: 'PATH', reached: pairs, max: PATH_PAIRS_LIMIT };
    return found;
  }
  const hops = node.maxHops ?? PATH_DEFAULT_HOPS;
  for (const a of from) {
    const targets = new Set([...to].filter((b) => b !== a));
    const { dist: da } = bfs([a], forward, hops, targets);
    // Back from each b reached through the predecessors one link nearer to a: the shortest paths only
    const seen = new Set<string>();
    const stack = [...targets].filter((b) => da.has(b));
    while (stack.length > 0) {
      const v = stack.pop()!;
      if (seen.has(v)) continue;
      seen.add(v);
      found.elements.add(v);
      const x = da.get(v)!;
      for (const { v: u, link } of backward(v)) {
        if (da.get(u) !== x - 1) continue;
        found.links.add(link.id);
        stack.push(u);
      }
    }
  }
  return found;
}

/** A link's time for SHARES CONTACT: its date, else the start of its period; null when undated. */
function linkTime(link: Link): number | null {
  const at = link.date ?? link.dateRange?.start ?? null;
  if (at === null || at === undefined) return null;
  const t = new Date(at as Date | string).getTime();
  return Number.isFinite(t) ? t : null;
}

/** SHARES CONTACT: the elements B with a contact x in common with an anchor A, and the links of these matches. */
function sharesSets(node: QueryShares, anchors: Set<string>, inc: Incidence, matches: Map<string, ShareMatch[]>) {
  const found = { elements: new Set<string>(), links: new Set<string>() };
  // A link from an end: `from` it leaves that end, `to` it reaches it
  const fits = (link: Link, end: string) => {
    const other = otherEnd(link, end);
    if (other === end) return false;
    return node.direction === 'from' ? walks(link, end) : node.direction === 'to' ? walks(link, other) : true;
  };
  for (const a of anchors) {
    // The contacts x of A, with the dated links A–x
    const byContact = new Map<string, { t: number; link: Link }[]>();
    for (const link of inc.get(a) ?? []) {
      const t = linkTime(link);
      if (t === null || !fits(link, a)) continue;
      const x = otherEnd(link, a);
      let list = byContact.get(x);
      if (!list) byContact.set(x, (list = []));
      list.push({ t, link });
    }
    for (const [x, mine] of byContact) {
      mine.sort((p, q) => p.t - q.t);
      for (const other of inc.get(x) ?? []) {
        const b = otherEnd(other, x);
        if (b === a || b === x || !fits(other, b)) continue;
        const t = linkTime(other);
        if (t === null) continue;
        // The links of A to x within the margin of this one (dates sorted: from the first one late enough)
        let lo = 0;
        let hi = mine.length;
        while (lo < hi) {
          const mid = (lo + hi) >> 1;
          if (mine[mid]!.t < t - node.marginMs) lo = mid + 1;
          else hi = mid;
        }
        let closest: number | null = null;
        for (let k = lo; k < mine.length && mine[k]!.t <= t + node.marginMs; k++) {
          found.links.add(mine[k]!.link.id);
          if (closest === null || Math.abs(mine[k]!.t - t) < Math.abs(closest - t)) closest = mine[k]!.t;
        }
        if (closest !== null) {
          found.elements.add(b);
          found.links.add(other.id);
          keepMatch(matches, b, { contact: x, anchor: a, anchorAt: closest, at: t });
        }
      }
    }
  }
  return found;
}

/**
 * Precompute what every graph predicate of the AST finds. Processed
 * post-order, so that a predicate nested in another's sub-query already has
 * its set when the outer one's anchors are evaluated.
 */
function computeGraphSets(
  ast: QueryNode,
  elements: Element[],
  inc: Incidence,
  elMap: Map<string, Element>,
  ctx: EvalContext,
): void {
  const anchorsOf = (q: QueryNode) => {
    const out = new Set<string>();
    for (const el of elements) if (evaluateNode(q, el, elMap, ctx)) out.add(el.id);
    return out;
  };
  const visit = (node: QueryNode | undefined): void => {
    if (node === undefined) return;
    switch (node.type) {
      case 'and':
      case 'or':
        node.children.forEach(visit);
        break;
      case 'not':
        visit(node.child);
        break;
      case 'within':
        visit(node.target);
        visit(node.via);
        ctx.withinSets.set(node, withinSet(node, anchorsOf(node.target), inc, elMap, ctx));
        break;
      case 'path':
        visit(node.from);
        visit(node.to);
        visit(node.via);
        ctx.foundSets.set(node, pathSets(node, anchorsOf(node.from), anchorsOf(node.to), inc, elMap, ctx));
        break;
      case 'shares':
        visit(node.target);
        ctx.foundSets.set(node, sharesSets(node, anchorsOf(node.target), inc, (ctx.matches ??= new Map())));
        break;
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

  // Precompute what the graph predicates (WITHIN, PATH, SHARES CONTACT) find
  const ctx: EvalContext = { withinSets: new Map(), foundSets: new Map() };
  computeGraphSets(ast, elements, buildIncidence(links), elMap, ctx);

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
    ...(ctx.refused ? { refused: ctx.refused } : {}),
    // Why the elements found were found, for them only
    ...(ctx.matches ? { matches: new Map([...ctx.matches].filter(([id]) => matchingElements.has(id))) } : {}),
  };
}
