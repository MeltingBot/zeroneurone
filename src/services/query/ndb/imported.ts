import { dateOfTime, ELEMENT_DAY_FIELD } from '../../../utils/dayStamp';
import type { QueryCondition, QueryNode } from '../types';
import { evaluateQuery, parseNearValue } from '../evaluator';
import type { Element, Property } from '../../../types';
import { IMPORTED_ID_PROPERTY, REFERENTIAL_ID_PROPERTY } from '../../../db/importedData';
import { matchesNothing, NEVER, simplify, type EngineCast, type EngineQuery } from './translate';
import { onSource, type Source } from './rows';

/**
 * A ZNQuery (its AST) on a dossier's imported mass (db/importedData.ts): the
 * NeuroneDB query on the imported elements as stored, `{ id, label, kind?,
 * source?, notes?, t?, geo?: { lat, lng }, properties?: { key: value } }`.
 *
 * Its meaning is ZN's: an imported element answers as the working graph
 * element it reads as (queryElementOf: its kind as its tag, `t` as its date,
 * each property a property, a repeated one a list of values). Fields of the
 * working graph the mass does not have (confidence, events, groups…) and
 * those of links are refused, never answered by a constant; WITHIN too (the
 * imported links are not followed). A query of `type = "link"` reads the
 * imported links instead (importedLinks.ts). A property key is looked for, whatever
 * its case, among the keys known of the mass (a sample): a key it does not
 * know, a key holding a dot (not a path of the engine), a text compared with
 * a date: ZN's own evaluator reads the mass instead, by a bounded scan
 * (scanOnly).
 *
 * Index needs: each condition the engine can serve through an index, the
 * index it needs (indexNeeds, of the very shape of the condition, which is
 * what the engine matches); whether the whole query is then served by the
 * indexes, with nothing left to read in full (servedByIndexes).
 */

type Leaf = Extract<EngineQuery, { path: string }>;

const EVERY: EngineQuery = { not: NEVER };
/** Every imported element, through its ids (the engine answers it without reading the documents). */
export const ALL_IMPORTED: EngineQuery = { path: 'id', op: 'exists' };

/** `via`: a graph predicate's VIA on something else than link dates, which the mass cannot walk by. */
export type RefusedReason = 'absent' | 'links' | 'within' | 'via';
export type ScanReason = 'unknownKey' | 'dottedKey' | 'dateText';

export interface ImportedTranslation {
  /** The query for the engine: meaningful only with no `refused` nor `scanOnly`. */
  expr: EngineQuery;
  /** Conditions with no meaning on the mass: the query is not run. */
  refused: { field: string; reason: RefusedReason }[];
  /** Conditions the engine cannot read: ZN's evaluator reads the mass instead (bounded scan). */
  scanOnly: { field: string; reason: ScanReason }[];
}

/** Fields of the working graph the imported elements do not have. */
const ABSENT = new Set([
  'confidence', 'evaluation', 'evaluation.source', 'evaluation.info', 'evaluation.scale', 'created', 'updated',
  'date.start', 'date.end', 'group', 'in_group', 'country',
]);
/** Fields of links. */
const LINK_FIELDS = new Set(['directed', 'from.label', 'from.tag', 'to.label', 'to.tag']);
/** Reserved fields of ZN's resolveField that the mass has (a property of the same name is never reached). */
const OWN = new Set(['_id', 'label', 'notes', 'source', 'tag', 'type', 'date', 'has_geo', 'geo.lat', 'geo.lng']);

/** Fields of the working graph a query on the mass may use: the reserved ones it has. */
export const IMPORTED_FIELDS: ReadonlySet<string> = OWN;

const text = (path: string, date: Source['date'] = 'civil'): Source => ({ path, date, exists: 'truthyList' });

/** Imported fields that ZN reads as '' when absent (an element's notes, its source). */
const EMPTY_WHEN_ABSENT = new Set(['notes', 'source']);

// ---------- ZN's reading of an imported element ----------

/** An imported element as stored (importedData.ts), or a document read from the mass. */
export type ImportedDoc = { id: string; [k: string]: unknown };

/**
 * The working graph element an imported one reads as, for ZN's evaluator:
 * label, notes and source, its kind as its only tag, `t` as its date, its
 * point, each property with its value (a repeated property: the list of its
 * values). Nothing else: no confidence, no event, no group.
 */
export function queryElementOf(doc: ImportedDoc): Element {
  const g = doc.geo as { lat?: unknown; lng?: unknown } | undefined;
  const props = doc.properties;
  const properties: Property[] = [];
  if (props && typeof props === 'object' && !Array.isArray(props)) {
    for (const [key, value] of Object.entries(props as Record<string, unknown>)) {
      if (key === IMPORTED_ID_PROPERTY || key === REFERENTIAL_ID_PROPERTY || value === undefined) continue;
      properties.push({ key, value: value as Property['value'] });
    }
  }
  return {
    id: doc.id,
    dossierId: '',
    label: typeof doc.label === 'string' ? doc.label : '',
    notes: typeof doc.notes === 'string' ? doc.notes : '',
    tags: typeof doc.kind === 'string' && doc.kind !== '' ? [doc.kind] : [],
    properties,
    confidence: null,
    source: typeof doc.source === 'string' ? doc.source : '',
    date: typeof doc.t === 'number' && Number.isFinite(doc.t) ? dateOfTime(doc.t, doc[ELEMENT_DAY_FIELD] === true) : null,
    dateRange: null,
    position: { x: 0, y: 0 },
    isPositionLocked: false,
    geo: g && typeof g.lat === 'number' && typeof g.lng === 'number' ? { type: 'point', lat: g.lat, lng: g.lng } : null,
    events: [],
    visual: { color: '', borderColor: '', shape: 'rectangle', size: 'medium', icon: null, image: null },
    assetIds: [],
    parentGroupId: null,
    isGroup: false,
    isAnnotation: false,
    childIds: [],
    createdAt: new Date(0),
    updatedAt: new Date(0),
  } as unknown as Element;
}

/** Ids of the documents a query matches, by ZN's evaluator on the elements they read as. */
export function matchingDirectly(ast: QueryNode, docs: readonly ImportedDoc[]): string[] {
  const r = evaluateQuery(ast, docs.map(queryElementOf), []);
  return docs.filter((d) => r.elementIds.has(d.id)).map((d) => d.id);
}

/** ZN's answer for a condition on an imported element holding nothing but this (no notes, no source…). */
function onBlank(c: QueryCondition, extra: Partial<ImportedDoc> = {}): boolean {
  return matchingDirectly(c, [{ id: '\u0000', label: '', ...extra }]).length > 0;
}

const constant = (b: boolean): EngineQuery => (b ? EVERY : NEVER);
const anyOf = (parts: EngineQuery[]): EngineQuery => (parts.length === 1 ? parts[0]! : { or: parts });

// ---------- translation ----------

interface Ctx {
  /** Known property keys, by their lower case form. */
  keys: Map<string, string[]>;
  refused: ImportedTranslation['refused'];
  scanOnly: ImportedTranslation['scanOnly'];
}

/** Where a field's values are on an imported element; null once refused or left to the scan. */
function sourcesOf(field: string, original: string, ctx: Ctx): Source[] | null {
  switch (field) {
    case '_id':
      return [text('id')];
    case 'label':
    case 'notes':
    case 'source':
      return [text(field)];
    case 'tag':
      return [text('kind')];
    case 'date':
      return [text('t', 'instant')];
    case 'geo.lat':
    case 'geo.lng':
      return [text(field)];
  }
  if (field.startsWith('event.') || ABSENT.has(field)) {
    ctx.refused.push({ field: original, reason: 'absent' });
    return null;
  }
  if (LINK_FIELDS.has(field)) {
    ctx.refused.push({ field: original, reason: 'links' });
    return null;
  }
  const keys = ctx.keys.get(field);
  if (keys === undefined) {
    ctx.scanOnly.push({ field: original, reason: 'unknownKey' });
    return null;
  }
  if (keys.some((k) => k.includes('.') || k === '')) {
    ctx.scanOnly.push({ field: original, reason: 'dottedKey' });
    return null;
  }
  return keys.map((k) => text(`properties.${k}`));
}

/** A condition, as a positive one (NEQ and NOT EXISTS: the negation of = and EXISTS, as ZN reads them). */
/**
 * A condition on the ids themselves, known exactly (a WITHIN resolved on the
 * mass): given to the engine as they are, served without index. ZN's
 * evaluator reads it as `_id IN [...]`, with the same answer.
 */
export interface ExactIdsCondition extends QueryCondition {
  field: '_id';
  operator: 'in';
  value: string[];
  exactIds: true;
}

const isExactIds = (c: QueryCondition): c is ExactIdsCondition => (c as Partial<ExactIdsCondition>).exactIds === true;

function condition(c: QueryCondition, ctx: Ctx): EngineQuery {
  if (isExactIds(c)) return c.value.length === 0 ? NEVER : { path: 'id', op: 'in', value: [...c.value] };
  const field = c.field.toLowerCase();
  // INSIDE: resolved into the ids of the zone before (resolveInsides); one left is not served
  if (c.operator === 'inside') {
    ctx.refused.push({ field: c.field, reason: 'within' });
    return NEVER;
  }
  if (c.operator === 'near') {
    const near = typeof c.value === 'string' ? parseNearValue(c.value) : null;
    // event.geo: the imported elements have no events; any other field: the element's point
    if (!near || field === 'event.geo') return NEVER;
    return { path: 'geo', op: 'near', value: [near.lat, near.lng, near.radiusKm] };
  }
  if (c.operator === 'neq') return { not: condition({ ...c, operator: 'eq' }, ctx) };
  if (c.operator === 'not_exists') return { not: condition({ ...c, operator: 'exists' }, ctx) };
  // type: every imported element is an element
  if (field === 'type') return constant(onBlank(c));
  if (field === 'has_geo') {
    const hasGeo: EngineQuery = { path: 'geo.lat', op: 'exists', exists: 'present' };
    const yes = onBlank(c, { geo: { lat: 0, lng: 0 } });
    const no = onBlank(c);
    return yes === no ? constant(yes) : yes ? hasGeo : { not: hasGeo };
  }
  // A date compared as a text: ZN compares its ISO form, which `t` (ms) does not hold
  if (field === 'date' && (typeof c.value === 'string' || Array.isArray(c.value)) && c.operator !== 'gt' && c.operator !== 'gte' && c.operator !== 'lt' && c.operator !== 'lte') {
    ctx.scanOnly.push({ field: c.field, reason: 'dateText' });
    return NEVER;
  }
  const sources = sourcesOf(field, c.field, ctx);
  if (sources === null) return NEVER;
  const expr = anyOf(sources.map((s) => onSource(c, s)));
  // Notes and source absent are '' for ZN: what ZN answers on '' holds for the elements without them
  if (EMPTY_WHEN_ABSENT.has(field) && onBlank(c)) return { or: [expr, { not: { path: field, op: 'exists', exists: 'present' } }] };
  return expr;
}

function node(n: QueryNode, ctx: Ctx): EngineQuery {
  switch (n.type) {
    case 'condition':
      return condition(n, ctx);
    case 'and':
      return { and: n.children.map((c) => node(c, ctx)) };
    case 'or':
      return { or: n.children.map((c) => node(c, ctx)) };
    case 'not':
      return { not: node(n.child, ctx) };
    case 'within':
    case 'path':
    case 'shares':
      ctx.refused.push({ field: n.type === 'within' ? 'WITHIN' : n.type === 'path' ? 'PATH' : 'SHARES CONTACT', reason: 'within' });
      return NEVER;
  }
}

/** Known property keys by their lower case form (ZN reads a key whatever its case). */
export function keysByCase(keys: Iterable<string>): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const k of keys) {
    if (k === IMPORTED_ID_PROPERTY || k === REFERENTIAL_ID_PROPERTY) continue;
    const lower = k.toLowerCase();
    const list = out.get(lower);
    if (list === undefined) out.set(lower, [k]);
    else if (!list.includes(k)) list.push(k);
  }
  return out;
}

/**
 * The engine's query for a ZNQuery on the mass, `keys`: the property keys
 * known of it (by keysByCase). Constants folded: NEVER when nothing can
 * match, ALL_IMPORTED when everything does.
 */
export function translateImported(ast: QueryNode, keys: Map<string, string[]>): ImportedTranslation {
  const ctx: Ctx = { keys, refused: [], scanOnly: [] };
  const raw = simplify(node(ast, ctx));
  const expr = 'not' in raw && matchesNothing(raw.not) ? ALL_IMPORTED : raw;
  return { expr, refused: ctx.refused, scanOnly: ctx.scanOnly };
}

// ---------- indexes ----------

/** An index of the mass a condition needs: its declaration, of the condition's very shape. */
export type IndexNeed =
  | { kind: 'field'; path: string; fold?: 'case'; cast?: EngineCast[] }
  | { kind: 'ngram'; path: string; fold: true; cast?: EngineCast[] }
  | { kind: 'words'; path: string; cast?: EngineCast[] }
  | { kind: 'geo'; path: string };

const castsOf = (leaf: Leaf): EngineCast[] | undefined => (leaf.cast === undefined ? undefined : Array.isArray(leaf.cast) ? leaf.cast : [leaf.cast]);

/** The indexes that serve a condition (none for the id, EXISTS, a boolean). */
export function needsOf(leaf: Leaf): IndexNeed[] {
  if (leaf.path === 'id' || matchesNothing(leaf) || leaf.fallback !== undefined || leaf.pick !== undefined) return [];
  const cast = castsOf(leaf);
  const withCast = cast ? { cast } : {};
  switch (leaf.op) {
    case 'near':
      return [{ kind: 'geo', path: leaf.path }];
    case 'eq':
    case 'in':
    case 'gt':
    case 'gte':
    case 'lt':
    case 'lte':
    case 'between': {
      const values = Array.isArray(leaf.value) ? leaf.value : [leaf.value];
      if (values.some((v) => typeof v === 'boolean' || v === null || v === undefined)) return [];
      return [{ kind: 'field', path: leaf.path, ...(leaf.fold === 'case' ? { fold: 'case' as const } : {}), ...withCast }];
    }
    case 'contains':
    case 'starts':
    case 'ends':
    case 'regex':
      return [{ kind: 'ngram', path: leaf.path, fold: true, ...withCast }];
    case 'fuzzy':
      return [{ kind: 'ngram', path: leaf.path, fold: true, ...withCast }, { kind: 'words', path: leaf.path, ...withCast }];
    default:
      return [];
  }
}

/** A comparable form of an index declaration (the engine's own, from collections(), or a need). */
export function needKey(n: { kind: string; path?: string; fold?: unknown; cast?: unknown; expr?: { cast?: unknown; fallback?: unknown; pick?: unknown; keyed?: unknown } }): string {
  const cast = n.cast ?? n.expr?.cast;
  const fold = n.kind === 'words' || n.kind === 'geo' ? null : n.fold === true ? 'all' : n.fold === 'case' ? 'case' : null;
  const extra = n.expr && (n.expr.fallback !== undefined || n.expr.pick !== undefined || n.expr.keyed !== undefined) ? '#expr' : '';
  return `${n.kind}|${n.path ?? ''}|${fold ?? ''}|${Array.isArray(cast) ? cast.join(',') : ''}${extra}`;
}

/** Whether a leaf has its index, among those present (by needKey), and whether its candidates are its answer. */
function leafPlan(leaf: Leaf, present: ReadonlySet<string>): { exact: boolean } | null {
  // Nothing: answered without asking the engine
  if (matchesNothing(leaf)) return { exact: true };
  // The ids themselves: given, or every one
  if (leaf.path === 'id' && ((leaf.op === 'exists' && leaf.exists === undefined) || ((leaf.op === 'eq' || leaf.op === 'in') && leaf.fold === undefined && leaf.cast === undefined))) return { exact: true };
  const needs = needsOf(leaf);
  if (needs.length === 0) return null;
  // The trigrams (and for LIKE, the words too, then better): candidates checked by the engine on the
  // values its text index keeps (an index written before 3.0 counts as missing: outdated, made again)
  if (!present.has(needKey(needs[0]!))) return null;
  if (leaf.op === 'contains' || leaf.op === 'starts' || leaf.op === 'ends' || leaf.op === 'regex' || leaf.op === 'fuzzy') {
    // Too short a text gives no trigram to narrow by; a pattern may hold no literal (the engine then reads all)
    const v = typeof leaf.value === 'string' ? leaf.value.trim() : '';
    // An empty approximate text matches nothing: the words index says so, exactly
    if (leaf.op === 'fuzzy' && v === '' && needs.every((n) => present.has(needKey(n)))) return { exact: true };
    const min = leaf.op === 'contains' || leaf.op === 'fuzzy' ? 3 : leaf.op === 'regex' ? 0 : 2;
    return v.length >= min ? { exact: true } : null;
  }
  // Field indexes folded as the condition, and points: their keys are the answer
  return { exact: true };
}

/**
 * Whether the engine serves the query through its indexes (those present),
 * as its planner does: AND by any of its parts, OR by all, NOT by an exact
 * answer (its complement); null when it would read the whole mass.
 */
export function servedByIndexes(expr: EngineQuery, present: ReadonlySet<string>): { exact: boolean } | null {
  if ('and' in expr) {
    const plans = expr.and.map((e) => servedByIndexes(e, present));
    const known = plans.filter((p): p is { exact: boolean } => p !== null);
    if (known.length === 0) return null;
    return { exact: known.length === plans.length && known.every((p) => p.exact) };
  }
  if ('or' in expr) {
    const plans = expr.or.map((e) => servedByIndexes(e, present));
    if (plans.some((p) => p === null)) return null;
    return { exact: plans.every((p) => p!.exact) };
  }
  if ('not' in expr) {
    const p = servedByIndexes(expr.not, present);
    return p !== null && p.exact ? { exact: true } : null;
  }
  return leafPlan(expr, present);
}

/** Every index the query's conditions can use, each once. */
export function indexNeeds(expr: EngineQuery): IndexNeed[] {
  const out = new Map<string, IndexNeed>();
  const walk = (e: EngineQuery) => {
    if ('and' in e) e.and.forEach(walk);
    else if ('or' in e) e.or.forEach(walk);
    else if ('not' in e) walk(e.not);
    else for (const n of needsOf(e)) out.set(needKey(n), n);
  };
  walk(expr);
  return [...out.values()];
}

/**
 * The indexes to build for the engine to serve the query (null: even with
 * every index it can use, it would read the whole mass; []: served now).
 */
export function missingIndexes(expr: EngineQuery, present: ReadonlySet<string>): IndexNeed[] | null {
  const all = indexNeeds(expr);
  const withAll = new Set([...present, ...all.map(needKey)]);
  if (servedByIndexes(expr, withAll) === null) return null;
  return all.filter((n) => !present.has(needKey(n)));
}
