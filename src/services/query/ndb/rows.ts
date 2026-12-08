import type { QueryCondition, QueryNode } from '../types';
import { GRADING_SUFFIXES, REGEX_LITERAL } from '../types';
import { evaluateQuery, matchesPattern, parseNearValue, toNumber, toString } from '../evaluator';
import type { Element, Evaluation, Link } from '../../../types';
import { EVALUATION_GRIDS } from '../../../utils/evaluation';
import { NEVER, type EngineCast, type EnginePick, type EngineQuery, type StagedQuery, type TranslatedStaged } from './translate';

/**
 * A ZNQuery (its AST) as a NeuroneDB query on the rows themselves, as the base
 * stores them (db/rowFormat.ts), with no prepared copy: each ZN field becomes
 * a value expression of the engine (a path, fallback paths, a pick among
 * objects), and each comparison the conversion that gives what ZN's evaluator
 * compares in memory (text in lower case, loose number, a date: an instant
 * for the fields ZN holds as Dates, a civil date for property values, a
 * calendar day).
 *
 * A field of one kind of item only (has_geo, event.*, directed, type…) gives,
 * for the other kind, the answer ZN's evaluator gives on such an item:
 * computed by the evaluator itself, on a blank element or link. WITHIN, a
 * link's ends and in_group are staged (resolveStaged). The grading (ZN 2.98)
 * is translated too: the formatted code `evaluation` ("B2") by the codes of its
 * two axes, the grading of a property (`<key>.confidence`…, a property of that
 * very key first) and of an event; the formatted code of a property or an event
 * gives a superset (its two axes are not read from the same grading). Left to
 * ZN: NOT = on an event field or on such a formatted code, `event.geo` but with
 * NEAR.
 */

type Leaf = Extract<EngineQuery, { path: string }>;

/** A date's local calendar day, as a day number (the engine's `day` conversion gives the same). */
export function localDay(d: Date): number {
  return Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / 86_400_000;
}

/** The local midnight of a date's calendar day (`days` later), in ms. */
export function startOfLocalDay(d: Date, days = 0): number {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + days).getTime();
}

/** Where a field's values are in a row, and how ZN reads its dates. */
export interface Source {
  path: string;
  fallback?: string[];
  pick?: EnginePick;
  /** 'instant': ZN holds a Date (stored as ISO text); 'civil': a property value (Date marked `$date`, or text). */
  date: 'instant' | 'civil';
  /** ZN's EXISTS on this field: 'truthyList' (a list: one true value), or 'present' (event fields). */
  exists: 'present' | 'truthyList';
  /** ZN turns the values into text before comparing them (country: String(value)). */
  text?: boolean;
  /** For date comparisons: where ZN's own reading is (property values: `asDate`, then the value). */
  datePick?: EnginePick;
}

const ALL: TranslatedStaged = { expr: 'all', exact: false };

/**
 * Where NEAR reads an element's points (its geo, or a zone's center) and its
 * events' points: the very expressions the storage indexes (neuronedbStorage,
 * GEO_INDEXES), so that the engine serves NEAR by its index.
 */
export const GEO_NEAR = { path: 'geo', fallback: ['geo.center'] } as const;
export const EVENT_GEO_NEAR = { path: 'events', pick: { take: ['geo.center', 'geo'] } } as const;
const EVERY: EngineQuery = { not: NEVER };

/** Reserved fields of ZN's resolveField (a property of the same name is never reached). */
const RESERVED = new Set([
  '_id', 'label', 'notes', 'confidence', 'evaluation', 'evaluation.source', 'evaluation.info', 'evaluation.scale', 'source',
  'created', 'updated', 'type', 'tag', 'date', 'date.start', 'date.end', 'has_geo', 'geo.lat', 'geo.lng', 'group', 'in_group',
  'directed', 'from.label', 'from.tag', 'to.label', 'to.tag', 'country',
]);

/** Fields only elements have (a link answers as ZN does on a blank link). */
const ELEMENT_ONLY = new Set(['has_geo', 'geo.lat', 'geo.lng', 'group', 'in_group']);
/** Fields only links have. */
const LINK_ONLY = new Set(['directed', 'from.label', 'from.tag', 'to.label', 'to.tag']);
/** Fields read on an end of the link (staged); `from.x` otherwise names a property. */
const END_FIELDS = new Set(['from.label', 'from.tag', 'to.label', 'to.tag']);

const plain = (path: string, date: Source['date'] = 'civil', fallback?: string[]): Source => ({ path, ...(fallback ? { fallback } : {}), date, exists: 'truthyList' });

function sourceOf(field: string): Source | null {
  switch (field) {
    case '_id':
      return plain('id');
    case 'label':
    case 'notes':
    case 'confidence':
    case 'source':
    case 'evaluation.source':
    case 'evaluation.info':
    case 'evaluation.scale':
      return plain(field);
    case 'created':
      return plain('createdAt', 'instant');
    case 'updated':
      return plain('updatedAt', 'instant');
    case 'tag':
      return plain('tags');
    case 'date':
      return plain('date', 'instant', ['dateRange.start']);
    case 'date.start':
      return plain('dateRange.start', 'instant');
    case 'date.end':
      return plain('dateRange.end', 'instant');
    case 'geo.lat':
      return plain('geo.lat', 'civil', ['geo.center.lat']);
    case 'geo.lng':
      return plain('geo.lng', 'civil', ['geo.center.lng']);
    case 'group':
      return plain('isGroup');
    case 'directed':
      return plain('directed');
    case 'country':
      return {
        path: 'properties',
        // ZN compares String(value): a Date there carries that text (rowFormat, asText)
        pick: { field: 'type', equals: 'country', take: ['asText', 'value'], truthy: true },
        datePick: { field: 'type', equals: 'country', take: ['asDate', 'asText', 'value'], truthy: true },
        date: 'civil',
        exists: 'truthyList',
        text: true,
      };
  }
  if (field.startsWith('event.')) {
    const sub = field.slice('event.'.length);
    const take = (t: string | string[], date: Source['date'] = 'civil'): Source => ({ path: 'events', pick: { take: t }, date, exists: 'present' });
    switch (sub) {
      case 'date':
        return take('date', 'instant');
      case 'date.end':
        return take('dateEnd', 'instant');
      case 'label':
      case 'description':
      case 'source':
        return take(sub);
      case 'geo.lat':
        return take(['geo.lat', 'geo.center.lat']);
      case 'geo.lng':
        return take(['geo.lng', 'geo.center.lng']);
      case 'geo':
      // The formatted grading of an event: formattedAmong, from condition()
      case 'evaluation':
        return null;
      // The event's own grading, before an event property of that name
      case 'evaluation.source':
      case 'evaluation.info':
      case 'confidence':
        return take(sub);
      default: {
        const prop = (take: string | string[]): EnginePick => ({ take: 'properties', then: { field: 'key', equals: sub, fold: 'case', take, first: true } });
        return { path: 'events', pick: prop('value'), datePick: prop(['asDate', 'value']), date: 'civil', exists: 'present' };
      }
    }
  }
  if (RESERVED.has(field)) return null;
  // Free property: every value of the key (any case), its Date values marked in the row
  return {
    path: 'properties',
    pick: { field: 'key', equals: field, fold: 'case', take: 'value' },
    datePick: { field: 'key', equals: field, fold: 'case', take: ['asDate', 'value'] },
    date: 'civil',
    exists: 'truthyList',
  };
}

const at = (src: Source, extra: Omit<Leaf, 'path'>, dates = false): Leaf => ({
  path: src.path,
  ...(src.fallback ? { fallback: src.fallback } : {}),
  ...((dates && src.datePick) || src.pick ? { pick: (dates && src.datePick) || src.pick } : {}),
  ...extra,
});

/** The engine's form of a ZN condition on a row source (see ZN's matchValue). */
export function onSource(c: QueryCondition, src: Source): EngineQuery {
  const q = c.value;
  const numberCast: EngineCast = src.date === 'instant' ? 'instant' : 'number';
  // Values made text first when ZN does (country)
  const cast = (...casts: EngineCast[]): EngineCast[] => (src.text && casts[0] !== 'text' ? ['text', ...casts] : casts);
  switch (c.operator) {
    case 'exists':
      return at(src, { op: 'exists', exists: src.exists });
    case 'not_exists':
      return { not: at(src, { op: 'exists', exists: src.exists }) };
    case 'eq':
    case 'neq':
      if (q instanceof Date) {
        // The calendar day: a date from its local midnight to the next one (a summer time change included)
        const day = at(src, { op: 'between', cast: cast(src.date), value: [startOfLocalDay(q), startOfLocalDay(q, 1)] }, true);
        return c.operator === 'eq' ? day : { not: day };
      }
      if (typeof q === 'number') return at(src, { op: c.operator, cast: cast(numberCast), value: q });
      if (typeof q === 'boolean') return at(src, { op: c.operator, ...(src.text ? { cast: 'text' as const } : {}), value: q });
      if (typeof q === 'string') return at(src, { op: c.operator, cast: 'text', fold: 'case', value: q });
      return c.operator === 'eq' ? NEVER : EVERY;
    case 'gt':
    case 'gte':
    case 'lt':
    case 'lte': {
      if (q instanceof Date) return at(src, { op: c.operator, cast: cast(src.date), value: q.getTime() }, true);
      const n = toNumber(q);
      return n === null || !Number.isFinite(n) ? NEVER : at(src, { op: c.operator, cast: cast(numberCast), value: n });
    }
    case 'contains':
    case 'starts':
    case 'ends':
      return at(src, { op: c.operator, cast: 'text', fold: 'case', value: toString(q) });
    case 'in':
      return Array.isArray(q) && q.length > 0 ? at(src, { op: 'in', cast: 'text', fold: 'case', value: q.map((v) => String(v)) }) : NEVER;
    case 'like':
      return at(src, { op: 'fuzzy', cast: 'text', value: toString(q) });
    case 'matches': {
      // /pattern/ or /pattern/i, or a bare pattern, as on the graph
      let pattern = toString(q);
      let flags = '';
      const literal = REGEX_LITERAL.exec(pattern);
      if (literal) {
        pattern = literal[1]!;
        flags = literal[2]!;
      }
      // ZN: an invalid expression matches nothing, as on the graph; so does one NeuroneDB refuses (back
      // references, lookaround), instead of failing the whole query
      if (matchesPattern(pattern, flags) === null) return NEVER;
      return at(src, { op: 'regex', cast: 'text', value: pattern, ...(flags ? { flags } : {}) });
    }
    default:
      return NEVER;
  }
}

// ---------- Grading (ZN 2.98): the formatted code, and the grading of a property ----------

type Axis = 'source' | 'info';
type Code = string | null;

/** The codes an axis may hold, in either grid (rows hold them sanitized: one of these), and null: not graded on it. */
const AXIS_CODES: Record<Axis, Code[]> = {
  source: [...new Set(Object.values(EVALUATION_GRIDS).flatMap((g) => g.sources)), null],
  info: [...new Set(Object.values(EVALUATION_GRIDS).flatMap((g) => g.infos)), null],
};

const anyOfQ = (parts: EngineQuery[]): EngineQuery => (parts.length === 0 ? NEVER : parts.length === 1 ? parts[0]! : { or: parts });
const allOfQ = (parts: EngineQuery[]): EngineQuery => (parts.length === 0 ? EVERY : parts.length === 1 ? parts[0]! : { and: parts });

/**
 * The gradings (source, info) whose formatted code ("B2", "B-", "-2") meets ZN's condition, each asked
 * of ZN's evaluator; `none`: whether the condition holds with no grading (a null field).
 */
function codesMeeting(c: QueryCondition): { pairs: Array<[Code, Code]>; none: boolean } {
  const onCode = (evaluation: Evaluation | null) =>
    evaluateQuery({ ...c, field: 'evaluation' }, [{ ...blankElement(), evaluation } as Element], []).elementIds.size > 0;
  const pairs: Array<[Code, Code]> = [];
  for (const source of AXIS_CODES.source) {
    for (const info of AXIS_CODES.info) {
      if ((source !== null || info !== null) && onCode({ scale: 'admiralty', source, info })) pairs.push([source, info]);
    }
  }
  return { pairs, none: onCode(null) };
}

/**
 * The formatted code as a condition on its two axes, `axis(name, code)` testing one of them (code null:
 * that axis not graded; `null` when that cannot be told, the test then left out: a superset). Grouped by
 * source, the infos of each in one IN.
 */
function onCodes(pairs: Array<[Code, Code]>, axis: (name: Axis, code: Code) => Leaf | EngineQuery | null): EngineQuery {
  const bySource = new Map<Code, Code[]>();
  for (const [s, i] of pairs) bySource.set(s, [...(bySource.get(s) ?? []), i]);
  const parts: EngineQuery[] = [];
  for (const [s, infos] of bySource) {
    const tests: EngineQuery[] = [];
    const onSource = axis('source', s);
    if (onSource) tests.push(onSource);
    const ungraded = infos.includes(null) ? axis('info', null) : NEVER;
    // Every info met (or an ungraded one that cannot be told): no test on the info
    if (infos.length < AXIS_CODES.info.length && ungraded !== null) {
      const named = infos.filter((i): i is string => i !== null);
      const onInfo: EngineQuery[] = [ungraded];
      if (named.length > 0) onInfo.push({ ...(axis('info', named[0]!) as Leaf), ...(named.length > 1 ? { op: 'in' as const, value: named } : {}) });
      tests.push(anyOfQ(onInfo.filter((q) => q !== NEVER)));
    }
    parts.push(allOfQ(tests));
  }
  return anyOfQ(parts);
}

/**
 * An axis of the gradings at `where(take)` (`take`: `evaluation.source`, `evaluation.info`): one code of
 * it; null: none present (`exactNull`; otherwise null, not told).
 */
function gradingAxis(where: (take: string) => { path: string; pick?: EnginePick }, exactNull: boolean) {
  return (name: Axis, code: Code): Leaf | EngineQuery | null => {
    const leaf = where(`evaluation.${name}`);
    if (code !== null) return { ...leaf, op: 'eq', value: code };
    return exactNull ? { not: { ...leaf, op: 'exists', exists: 'present' } } : null;
  };
}

/** Whether any of these gradings is there: one of its axes present. */
function graded(axis: (name: Axis, code: Code) => EngineQuery | null): EngineQuery {
  return { not: allOfQ([axis('source', null)!, axis('info', null)!]) };
}

/** The element's or link's own formatted code (`evaluation`): one grading, exact. */
function ownEvaluation(c: QueryCondition): TranslatedStaged {
  const axis = gradingAxis((take) => ({ path: take }), true);
  const { pairs, none } = codesMeeting(c);
  const met = onCodes(pairs, axis);
  return { expr: none ? anyOfQ([met, allOfQ([axis('source', null)!, axis('info', null)!])]) : met, exact: true };
}

/**
 * A formatted code among several gradings (`event.evaluation`, `<key>.evaluation`), ZN's ANY semantics:
 * EXISTS and NOT EXISTS exact; another condition a superset (a code met by the axes of two gradings), or
 * null when ZN's answer holds with no grading (NOT =), left to ZN.
 */
function formattedAmong(c: QueryCondition, path: string, pick: (take: string) => EnginePick): { expr: EngineQuery; exact: boolean } | null {
  const where = (take: string) => ({ path, pick: pick(take) });
  const exactAxis = gradingAxis(where, true);
  if (c.operator === 'exists') return { expr: graded(exactAxis), exact: true };
  if (c.operator === 'not_exists') return { expr: { not: graded(exactAxis) }, exact: true };
  const { pairs, none } = codesMeeting(c);
  if (none) return null;
  return { expr: onCodes(pairs, gradingAxis(where, false)), exact: false };
}

/** The split of a field into a property key and a grading suffix (`Phone.evaluation.source`), as ZN reads it. */
function gradingSplit(field: string): { key: string; suffix: (typeof GRADING_SUFFIXES)[number] } | null {
  for (let at = field.indexOf('.'); at > 0; at = field.indexOf('.', at + 1)) {
    const suffix = field.slice(at + 1);
    if ((GRADING_SUFFIXES as readonly string[]).includes(suffix)) return { key: field.slice(0, at), suffix: suffix as (typeof GRADING_SUFFIXES)[number] };
  }
  return null;
}

/**
 * `<key>.<suffix>`: the values of a property of that very key when the item has one (ZN reads it first),
 * otherwise the grading of the properties `<key>` (none: a null field).
 */
function propertyGrading(c: QueryCondition, field: string, split: NonNullable<ReturnType<typeof gradingSplit>>): TranslatedStaged {
  const own = sourceOf(field)!;
  const hasOwn: EngineQuery = { path: 'properties', pick: { field: 'key', equals: field, fold: 'case', take: 'key' }, op: 'exists', exists: 'present' };
  const pick = (take: string): EnginePick => ({ field: 'key', equals: split.key, fold: 'case', take });
  let grading: { expr: EngineQuery; exact: boolean } | null;
  if (split.suffix === 'evaluation') grading = formattedAmong(c, 'properties', pick);
  else {
    const take = split.suffix;
    const src: Source = { path: 'properties', pick: pick(take), date: 'civil', exists: 'present' };
    if (take === 'confidence' && (c.operator === 'exists' || c.operator === 'not_exists')) {
      // ZN: several confidences are a list, present when one is not 0; one alone, present even at 0.
      // A confidence there / none but 0: a superset each way
      const some = at(src, { op: 'exists', exists: 'present' });
      const truthy: EngineQuery = { path: 'properties', pick: { ...pick(take), truthy: true }, op: 'exists', exists: 'present' };
      grading = { expr: c.operator === 'exists' ? some : { not: truthy }, exact: false };
    } else grading = { expr: onSource(c, src), exact: true };
  }
  if (grading === null) return ALL;
  return {
    expr: { or: [{ and: [hasOwn, onSource(c, own)] }, { and: [{ not: hasOwn }, grading.expr] }] },
    exact: grading.exact,
  };
}

// ---------- ZN's answer on a blank item (fields of the other kind of item, has_geo) ----------

const BLANK = {
  dossierId: '', label: '', notes: '', tags: [], properties: [], confidence: null, source: '', date: null, dateRange: null,
  createdAt: new Date(0), updatedAt: new Date(0),
};
const blankElement = (geo: unknown = null) =>
  ({ ...BLANK, id: '\u0000e', position: { x: 0, y: 0 }, geo, events: [], isGroup: false, parentGroupId: null, childIds: [], assetIds: [] }) as unknown as Element;
const blankLink = () => ({ ...BLANK, id: '\u0000l', fromId: '\u0000a', toId: '\u0000b', directed: false, direction: 'none' }) as unknown as Link;

/** ZN's answer for this condition on a blank element and on a blank link. */
function onBlank(c: QueryCondition, item: 'element' | 'link', geo: unknown = null): boolean {
  const r = item === 'element' ? evaluateQuery(c, [blankElement(geo)], []) : evaluateQuery(c, [], [blankLink()]);
  return item === 'element' ? r.elementIds.size > 0 : r.linkIds.size > 0;
}

const constant = (b: boolean): EngineQuery => (b ? EVERY : NEVER);

/** A condition on an element: its translation; on a link: ZN's answer on a blank link (and the other way round). */
const perKind = (elements: StagedQuery, links: StagedQuery): StagedQuery => ({ per: { elements, links } });

/** A ZN condition, for the rows (staged where it needs other items). */
function condition(c: QueryCondition): TranslatedStaged {
  const field = c.field.toLowerCase();
  const exact = (expr: StagedQuery): TranslatedStaged => ({ expr, exact: true });
  // INSIDE: no index serves a zone here; ZN's evaluator reads each row (the graph is in memory)
  if (c.operator === 'inside') return ALL;
  if (c.operator === 'near') {
    const near = typeof c.value === 'string' ? parseNearValue(c.value) : null;
    if (!near) return exact(NEVER);
    const value = [near.lat, near.lng, near.radiusKm];
    const points: Leaf =
      field === 'event.geo'
        ? { path: EVENT_GEO_NEAR.path, pick: { take: [...EVENT_GEO_NEAR.pick.take] }, op: 'near', value }
        : { path: GEO_NEAR.path, fallback: [...GEO_NEAR.fallback], op: 'near', value };
    return exact(perKind(points, NEVER));
  }
  // type: a constant of each kind of item (after NEAR, which reads the element's point whatever the field)
  if (field === 'type') return exact(perKind(constant(onBlank(c, 'element')), constant(onBlank(c, 'link'))));
  if (field === 'evaluation') return ownEvaluation(c);
  if (field === 'event.evaluation') {
    // Elements' events (a link has none: ZN's answer on a blank link)
    const among = formattedAmong(c, 'events', (take) => ({ take }));
    return among === null ? ALL : { expr: perKind(among.expr, constant(onBlank(c, 'link'))), exact: among.exact };
  }
  // The grading of a property (`<key>.confidence`…), not a reserved field nor an event's
  if (!field.startsWith('event.') && !RESERVED.has(field)) {
    const split = gradingSplit(field);
    if (split) return propertyGrading(c, field, split);
  }
  if (field === 'has_geo') {
    // A boolean of the element: whether it has a geo; ZN's answer for each, by the evaluator
    const hasGeo: EngineQuery = { path: 'geo.lat', fallback: ['geo.center.lat'], op: 'exists', exists: 'present' };
    const yes = onBlank(c, 'element', { type: 'point', lat: 0, lng: 0 });
    const no = onBlank(c, 'element');
    const onElements = yes === no ? constant(yes) : yes ? hasGeo : { not: hasGeo };
    return exact(perKind(onElements, constant(onBlank(c, 'link'))));
  }
  // A link's ends: only the four reserved fields; another `from.…` / `to.…` is a property of the item itself (ZN)
  if (field === 'in_group' || END_FIELDS.has(field)) {
    if (field === 'in_group') {
      const positive: QueryCondition = c.operator === 'neq' ? { ...c, operator: 'eq' } : c.operator === 'not_exists' ? { ...c, operator: 'exists' } : c;
      const inner = condition({ ...positive, field: 'label' });
      if (inner.expr === 'all') return ALL;
      const held: StagedQuery = { inGroup: { cond: inner.expr } };
      return { expr: positive === c ? held : { not: held }, exact: inner.exact };
    }
    const [side, own] = field.split('.') as ['from' | 'to', string];
    const inner = condition({ ...c, field: own });
    if (inner.expr === 'all') return ALL;
    return { expr: perKind(constant(onBlank(c, 'element')), { ends: { side, cond: inner.expr, absent: false } }), exact: inner.exact };
  }
  if (field.startsWith('event.') && c.operator === 'neq') return ALL; // "one event differs": left to ZN
  const src = sourceOf(field);
  if (src === null) return ALL;
  const expr = onSource(c, src);
  if (ELEMENT_ONLY.has(field) || field.startsWith('event.')) return exact(perKind(expr, constant(onBlank(c, 'link'))));
  if (LINK_ONLY.has(field)) return exact(perKind(constant(onBlank(c, 'element')), expr));
  return exact(expr);
}

/** Translates a ZNQuery AST for the rows (see the module's comment); WITHIN, a link's ends and in_group staged. */
export function translateRows(node: QueryNode): TranslatedStaged {
  switch (node.type) {
    case 'condition':
      return condition(node);
    case 'within': {
      // A direction, a smallest distance or VIA: ZN's evaluator answers (docs/znquery-graphe-v1.md §4)
      if (node.direction !== undefined || node.minHops !== undefined || node.via !== undefined) return ALL;
      const target = translateRows(node.target);
      return { expr: { within: { hops: node.hops, target: target.expr } }, exact: target.exact };
    }
    case 'path':
    case 'shares':
      return ALL;
    case 'not': {
      const child = translateRows(node.child);
      return child.exact && child.expr !== 'all' ? { expr: { not: child.expr }, exact: true } : ALL;
    }
    case 'and': {
      const parts = node.children.map(translateRows);
      const known = parts.filter((p): p is { expr: StagedQuery; exact: boolean } => p.expr !== 'all');
      if (known.length === 0) return ALL;
      return { expr: known.length === 1 ? known[0]!.expr : { and: known.map((p) => p.expr) }, exact: parts.every((p) => p.exact) };
    }
    case 'or': {
      const parts = node.children.map(translateRows);
      if (parts.some((p) => p.expr === 'all')) return ALL;
      return { expr: { or: parts.map((p) => p.expr as StagedQuery) }, exact: parts.every((p) => p.exact) };
    }
  }
}
