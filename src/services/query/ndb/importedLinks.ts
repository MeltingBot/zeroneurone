import { dateOfTime, LINK_DAY_FIELD } from '../../../utils/dayStamp';
import { GEO_INDEX, IMPORTED_ELEMENTS, IMPORTED_LINKS, LINK_GEO_INDEX, TIME_INDEX } from '../../../db/importedData';
import type { NeuroneDBHandle } from '../../../db/neuronedbStorage';
import type { Element, Link, Property } from '../../../types';
import { evaluateQuery, haversineKm, insideRing, parseInsideValue, parseNearValue } from '../evaluator';
import type { QueryCondition, QueryNode } from '../types';
import { queryElementOf } from './imported';
import { searchPage } from '../../importedPromotion';
import { timeExtent } from '../../dataLakeTime';

/**
 * A ZNQuery on the DataLake's imported links (`type = link`): the links are
 * read from an index, then the other conditions checked on them as ZN reads
 * a link (queryLinkOf, ZN's own evaluator: label, date, from.*, to.*,
 * properties…).
 *
 * The links read: those dated over the query's period (its `date` bounds,
 * the time index), or those NEAR a place or INSIDE a zone: a link with a place of its own
 * (contract 3, its `geo`) when it is within the radius; a link without one
 * when a position of one of its ends (an element whose `of` is that end: a
 * GPS fix of the device) is within the radius, at most the margin of time
 * (NEAR's, MARGIN_MIN by default) before or after the link. With none of
 * these, the latest links it keeps, read back from the last date on the
 * time index, SCAN_MATCHES at most (the answer then partial). At most
 * LINKS_LIMIT links read.
 */

type Base = Pick<NeuroneDBHandle, 'inBox' | 'getMany' | 'collections' | 'neighbors' | 'edgesAmong' | 'scan' | 'search' | 'gridCount'>;
type Doc = { id: string; [k: string]: unknown };
type Span = [number, number];

/** Margin of time of NEAR on a link, in minutes, when the query gives none. */
export const MARGIN_MIN = 10;
/** Links (and positions) read at most for one query. */
export const LINKS_LIMIT = 50_000;
/** A query with neither a place, an end nor a period: the links read page by page until this many are found (the answer then partial). */
export const SCAN_MATCHES = 5000;
const SCAN_PAGE = 2000;
const MIN_DATE = -8.64e15;
const MAX_DATE = 8.64e15;

/** Where the links are looked for: a circle (NEAR) or a zone (INSIDE, vertices [lat, lng]), with the margin of time. */
type Near =
  | { kind: 'near'; lat: number; lng: number; radiusKm: number; marginMs: number }
  | { kind: 'inside'; ring: [number, number][]; marginMs: number };

export interface LinkPlan {
  span: Span | null;
  near: Near | null;
  /** Labels of an end the links must have (`from.label` / `to.label` = …): their links read from them */
  ends: string[] | null;
  /** The conditions left, checked on the links read (null: none) */
  rest: QueryNode | null;
}

const isTypeLink = (n: QueryNode): boolean =>
  n.type === 'condition' && n.field.toLowerCase() === 'type' && n.operator === 'eq' && String(n.value).toLowerCase() === 'link';

/** Whether the query asks for links: `type = link`, alone or in a top-level AND. */
export function isLinkQuery(ast: QueryNode): boolean {
  return isTypeLink(ast) || (ast.type === 'and' && ast.children.some(isTypeLink));
}

/** A date of a condition, in ms: a Date, a number, an ISO text (a day alone: its start); null otherwise. */
function msOf(v: unknown): number | null {
  if (v instanceof Date) return v.getTime();
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string' && v.trim() !== '') {
    const t = Date.parse(v);
    return Number.isFinite(t) ? t : null;
  }
  return null;
}

const DAY = 86_400_000;

/**
 * `label` read as the link's label or its type (a writer may give both: a
 * message named by its text, of type « message »): either answers, and a
 * negative operator wants neither. Through ANDs, ORs and NOTs.
 */
function labelOrType(n: QueryNode): QueryNode {
  switch (n.type) {
    case 'and':
    case 'or':
      return { ...n, children: n.children.map(labelOrType) };
    case 'not':
      return { ...n, child: labelOrType(n.child) };
    case 'condition': {
      if (n.field.toLowerCase() !== 'label') return n;
      const asType: QueryCondition = { ...n, field: 'tag' };
      return n.operator === 'neq' || n.operator === 'not_exists' ? { type: 'and', children: [n, asType] } : { type: 'or', children: [n, asType] };
    }
    default:
      return n;
  }
}

/**
 * What a link query reads (see the top of this file); null when it reads
 * nothing it may: neither a period nor a NEAR at top level, or a NEAR whose
 * value is not a place.
 */
export function planLinkQuery(ast: QueryNode): LinkPlan | null {
  // A date written between quotes ("2024-03-13") read as the date it is, not as a text compared with a date
  const asDate = (c: QueryNode): QueryNode =>
    c.type === 'condition' && c.field.toLowerCase() === 'date' && typeof c.value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(c.value)
      ? { ...c, value: new Date(`${c.value}T00:00:00`) }
      : c;
  const children = (ast.type === 'and' ? ast.children : [ast]).map(asDate).map(labelOrType);
  let lo = MIN_DATE;
  let hi = MAX_DATE;
  let dated = false;
  let near: Near | null = null;
  const rest: QueryNode[] = [];
  for (const c of children) {
    if (isTypeLink(c)) continue;
    if (c.type === 'condition' && c.operator === 'near' && c.field.toLowerCase() !== 'event.geo') {
      const n = typeof c.value === 'string' ? parseNearValue(c.value) : null;
      if (!n || near) return null;
      near = { kind: 'near', lat: n.lat, lng: n.lng, radiusKm: n.radiusKm, marginMs: (n.marginMin ?? MARGIN_MIN) * 60_000 };
      continue;
    }
    if (c.type === 'condition' && c.operator === 'inside' && c.field.toLowerCase() !== 'event.geo') {
      const z = typeof c.value === 'string' ? parseInsideValue(c.value) : null;
      if (!z || near) return null;
      near = { kind: 'inside', ring: z.ring, marginMs: (z.marginMin ?? MARGIN_MIN) * 60_000 };
      continue;
    }
    if (c.type === 'condition' && c.field.toLowerCase() === 'date') {
      const t = msOf((c as QueryCondition).value);
      if (t !== null) {
        // The bounds read; the condition itself is checked after, as ZN reads it (a day included whole)
        if (c.operator === 'gt' || c.operator === 'gte') lo = Math.max(lo, t - DAY);
        else if (c.operator === 'lt' || c.operator === 'lte') hi = Math.min(hi, t + DAY);
        else if (c.operator === 'eq') {
          lo = Math.max(lo, t - DAY);
          hi = Math.min(hi, t + DAY);
        }
        dated = dated || c.operator !== 'neq';
      }
    }
    rest.push(c);
  }
  const span: Span | null = dated && (lo > MIN_DATE || hi < MAX_DATE) ? [lo, hi] : null;
  // An end named (Who): its links read from it; the condition kept in `rest`, checked after
  let ends: string[] | null = null;
  for (const c of rest) {
    const labels = endLabels(c);
    if (labels) {
      ends = labels;
      break;
    }
  }
  return { span, near, ends, rest: rest.length === 0 ? null : rest.length === 1 ? rest[0]! : { type: 'and', children: rest } };
}

/** The label an end must have, from `from.label = X`, `to.label = X`, or an OR of them; null otherwise. */
function endLabels(n: QueryNode): string[] | null {
  const one = (c: QueryNode): string | null =>
    c.type === 'condition' && c.operator === 'eq' && typeof c.value === 'string' && (c.field.toLowerCase() === 'from.label' || c.field.toLowerCase() === 'to.label') ? c.value : null;
  const single = one(n);
  if (single !== null) return [single];
  if (n.type !== 'or') return null;
  const all = n.children.map(one);
  return all.every((x): x is string => x !== null) ? [...new Set(all)] : null;
}

/** An imported link as ZN reads a link of the graph: its label (or type) as label, its date, its properties. */
export function queryLinkOf(doc: Doc): Link {
  const props = doc.properties;
  const properties: Property[] = [];
  if (props && typeof props === 'object' && !Array.isArray(props)) {
    for (const [key, value] of Object.entries(props as Record<string, unknown>)) if (value !== undefined) properties.push({ key, value: value as Property['value'] });
  }
  const label = typeof doc.label === 'string' && doc.label !== '' ? doc.label : typeof doc.type === 'string' ? doc.type : '';
  return {
    id: doc.id,
    dossierId: '',
    fromId: String(doc.fromId),
    toId: String(doc.toId),
    sourceHandle: null,
    targetHandle: null,
    label,
    notes: typeof doc.notes === 'string' ? doc.notes : '',
    tags: typeof doc.type === 'string' && doc.type !== '' ? [doc.type] : [],
    properties,
    directed: true,
    direction: 'forward',
    confidence: null,
    source: typeof doc.source === 'string' ? doc.source : '',
    date: typeof doc.at === 'number' ? dateOfTime(doc.at, doc[LINK_DAY_FIELD] === true) : null,
    dateRange: null,
    visual: { color: '', style: 'solid', thickness: 1 },
    curveOffset: { x: 0, y: 0 },
    createdAt: new Date(0),
    updatedAt: new Date(0),
  } as unknown as Link;
}

/** The box of degrees around a circle (a bit wider) or a zone, for a point index. */
function boxAround(n: Near): { minX: number; minY: number; maxX: number; maxY: number } {
  if (n.kind === 'inside') {
    const lats = n.ring.map(([lat]) => lat);
    const lngs = n.ring.map(([, lng]) => lng);
    return { minX: Math.min(...lngs), minY: Math.min(...lats), maxX: Math.max(...lngs), maxY: Math.max(...lats) };
  }
  const dLat = (n.radiusKm / 111.32) * 1.01;
  const dLng = dLat / Math.max(0.01, Math.cos((n.lat * Math.PI) / 180));
  return { minX: n.lng - dLng, minY: n.lat - dLat, maxX: n.lng + dLng, maxY: n.lat + dLat };
}

const within = (n: Near, g: unknown): boolean => {
  const p = g as { lat?: unknown; lng?: unknown } | undefined;
  if (!p || typeof p.lat !== 'number' || typeof p.lng !== 'number') return false;
  return n.kind === 'inside' ? insideRing(n.ring, p.lat, p.lng) : haversineKm(n.lat, n.lng, p.lat, p.lng) <= n.radiusKm;
};

const square = ([a, b]: Span) => ({ minX: a, minY: a, maxX: b, maxY: b });

/** The links a plan reads, before its other conditions; `over` past LINKS_LIMIT. */
async function candidates(base: Base, plan: LinkPlan): Promise<{ docs: Map<string, Doc>; over: boolean }> {
  const docs = new Map<string, Doc>();
  const infos = await base.collections();
  // No link in the DataLake: nothing to read
  if (!infos.some((c) => c.name === IMPORTED_LINKS)) return { docs, over: false };
  const inSpan = (t: unknown) => !plan.span || (typeof t === 'number' && t >= plan.span[0] && t <= plan.span[1]);
  if (!plan.near && plan.ends) return linksOfEnds(base, plan.ends);
  if (!plan.near) {
    const r = await base.inBox(IMPORTED_LINKS, TIME_INDEX, square(plan.span!), { limit: LINKS_LIMIT });
    for (const d of r.docs) docs.set(d.id, d as Doc);
    return { docs, over: r.truncated };
  }
  const near = plan.near;
  let over = false;
  // The links with a place of their own, within the radius
  const hasLinkGeo = infos.some((c) => c.name === IMPORTED_LINKS && c.indexes.some((x) => x.kind === 'point' && (x as { name?: string }).name === LINK_GEO_INDEX));
  if (hasLinkGeo) {
    const r = await base.inBox(IMPORTED_LINKS, LINK_GEO_INDEX, boxAround(near), { limit: LINKS_LIMIT });
    over = over || r.truncated;
    for (const d of r.docs) if (within(near, d.geo) && inSpan(d.at)) docs.set(d.id, d as Doc);
  }
  // The others: the positions of a device within the radius, then the device's links within the margin
  const fixes = await base.inBox(IMPORTED_ELEMENTS, GEO_INDEX, boxAround(near), { limit: LINKS_LIMIT });
  over = over || fixes.truncated;
  const windows = new Map<string, Span[]>();
  for (const f of fixes.docs) {
    if (typeof f.of !== 'string' || typeof f.t !== 'number' || !within(near, f.geo)) continue;
    const w: Span = [f.t - near.marginMs, f.t + near.marginMs];
    if (plan.span && (w[1] < plan.span[0] || w[0] > plan.span[1])) continue;
    (windows.get(f.of) ?? windows.set(f.of, []).get(f.of)!).push(w);
  }
  let read = 0;
  for (const [device, spans] of windows) {
    // Windows of one device merged, so that a link is read once per stretch
    spans.sort((a, b) => a[0] - b[0]);
    const merged: Span[] = [];
    for (const s of spans) {
      const last = merged[merged.length - 1];
      if (last && s[0] <= last[1]) last[1] = Math.max(last[1], s[1]);
      else merged.push([s[0], s[1]]);
    }
    for (const s of merged) {
      const r = await base.inBox(IMPORTED_LINKS, TIME_INDEX, square(s), { limit: LINKS_LIMIT });
      over = over || r.truncated;
      read += r.docs.length;
      for (const d of r.docs) {
        if (d.fromId !== device && d.toId !== device) continue;
        // A link with its own place is near by it, or not at all
        if (d.geo !== undefined || !inSpan(d.at)) continue;
        docs.set(d.id, d as Doc);
      }
      if (read > LINKS_LIMIT) return { docs, over: true };
    }
  }
  return { docs, over: over || docs.size > LINKS_LIMIT };
}

/**
 * The links of the elements labelled so (an end named: Who): each element
 * found by its label (the text index, then the label exactly), its
 * neighbours, the links between it and them.
 */
async function linksOfEnds(base: Base, labels: string[]): Promise<{ docs: Map<string, Doc>; over: boolean }> {
  const docs = new Map<string, Doc>();
  const ids = new Set<string>();
  for (const label of labels) {
    for (const d of (await searchPage(base, label, null, 50)).docs) if (d.label === label) ids.add(d.id);
  }
  let read = 0;
  for (const id of ids) {
    const around = await base.neighbors(IMPORTED_LINKS, id, { depth: 1, limit: LINKS_LIMIT });
    for (let i = 0; i < around.length; i += 500) {
      const edges = await base.edgesAmong(IMPORTED_LINKS, [id, ...around.slice(i, i + 500)]);
      for (let k = 0; k < edges.length; k += 1000) {
        for (const d of await base.getMany(IMPORTED_LINKS, edges.slice(k, k + 1000))) {
          if (!d || (d.fromId !== id && d.toId !== id)) continue;
          docs.set(d.id, d as Doc);
        }
      }
      read += edges.length;
      if (read > LINKS_LIMIT) return { docs, over: true };
    }
  }
  return { docs, over: false };
}

/** The links kept by the other conditions of a plan, as ZN reads a link (its ends read). */
async function keptBy(base: Base, rest: QueryNode | null, found: Doc[]): Promise<Doc[]> {
  if (!rest || found.length === 0) return found;
  const ends = [...new Set(found.flatMap((d) => [String(d.fromId), String(d.toId)]))];
  const els: Element[] = [];
  for (let i = 0; i < ends.length; i += 1000) {
    for (const d of await base.getMany(IMPORTED_ELEMENTS, ends.slice(i, i + 1000))) if (d) els.push(queryElementOf(d as never));
  }
  const kept = evaluateQuery(rest, [], found.map(queryLinkOf), new Map(els.map((e) => [e.id, e]))).linkIds;
  return found.filter((d) => kept.has(d.id));
}

const byDate = (a: Doc, b: Doc) => (Number(a.at ?? 0) - Number(b.at ?? 0)) || (a.id < b.id ? -1 : 1);

/** Slices a window too full to be read at once is cut in. */
const SPLIT = 16;

/**
 * A query with neither a place, an end nor a period: the latest links it
 * keeps, SCAN_MATCHES at most, read on the time index from the last date
 * back (a window holding more than SCAN_PAGE links cut in SPLIT slices, the
 * latest first), then the undated ones (read by their ids) while fewer were
 * found. `partial` when links were left unread.
 */
async function latestLinks(base: Base, rest: QueryNode | null): Promise<{ docs: Doc[]; over: boolean; partial: boolean }> {
  const found = new Map<string, Doc>();
  const infos = await base.collections();
  if (!infos.some((c) => c.name === IMPORTED_LINKS)) return { docs: [], over: false, partial: false };
  let partial = false;
  const extent = await timeExtent(base, 'links');
  if (extent) {
    const count = async (a: number, b: number) => (await base.gridCount(IMPORTED_LINKS, TIME_INDEX, square([a, b]), { cols: 1, rows: 1 })).total;
    const walk = async (a: number, b: number): Promise<void> => {
      const n = await count(a, b);
      if (n === 0) return;
      // Full: links left unread
      if (found.size >= SCAN_MATCHES) {
        partial = true;
        return;
      }
      if (n <= SCAN_PAGE || b - a < SPLIT) {
        const docs = (await base.inBox(IMPORTED_LINKS, TIME_INDEX, square([a, b]), { limit: LINKS_LIMIT })).docs as Doc[];
        for (const d of await keptBy(base, rest, docs)) found.set(d.id, d);
        return;
      }
      // The latest slice first: [a, b] cut in SPLIT, from b back
      const w = (b - a + 1) / SPLIT;
      for (let i = SPLIT - 1; i >= 0; i--) {
        const lo = Math.floor(a + i * w);
        const hi = i === SPLIT - 1 ? b : Math.floor(a + (i + 1) * w) - 1;
        if (hi >= lo) await walk(lo, hi);
      }
    };
    await walk(extent[0], extent[1]);
  }
  // The undated links, in the order of their ids, while fewer were found
  if (found.size < SCAN_MATCHES) {
    let after: string | null = null;
    do {
      const page: { docs: Doc[]; next: string | null } = (await base.scan(IMPORTED_LINKS, { limit: SCAN_PAGE, after })) as never;
      for (const d of await keptBy(base, rest, page.docs.filter((d) => typeof d.at !== 'number'))) found.set(d.id, d);
      after = page.next;
    } while (after !== null && found.size < SCAN_MATCHES);
    if (after !== null) partial = true;
  }
  // The latest SCAN_MATCHES (undated last), then by date for the list
  const all = [...found.values()].sort((x, y) => Number(y.at ?? -Infinity) - Number(x.at ?? -Infinity));
  if (all.length > SCAN_MATCHES) partial = true;
  return { docs: all.slice(0, SCAN_MATCHES).sort(byDate), over: false, partial };
}

/**
 * The links a link query finds, by date; `over`: more than could be read
 * (the query to narrow); `partial`: with neither a place, an end nor a
 * period, the latest SCAN_MATCHES only (latestLinks).
 */
export async function runLinkQuery(base: Base, plan: LinkPlan): Promise<{ docs: Doc[]; over: boolean; partial: boolean }> {
  if (!plan.near && !plan.ends && !plan.span) return latestLinks(base, plan.rest);
  const { docs, over } = await candidates(base, plan);
  if (over) return { docs: [], over: true, partial: false };
  return { docs: (await keptBy(base, plan.rest, [...docs.values()])).sort(byDate), over: false, partial: false };
}
