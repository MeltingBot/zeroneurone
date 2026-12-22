import { EDITED_FIELD, FACETS_DOC, IMPORTED_ELEMENTS, IMPORTED_ID_PROPERTY, IMPORTED_LINKS, IMPORTED_META, IMPORTED_TEXT, REFERENTIAL_ID_PROPERTY, type ImportedFacets } from '../db/importedData';
import { besideElements } from '../utils/graphPlacement';
import type { DataLakeTarget } from '../utils/dataLakeTarget';
import { formatTime, dateOfTime, localMidnightOf, ELEMENT_DAY_FIELD, LINK_DAY_FIELD } from '../utils/dayStamp';
import type { NeuroneDBHandle } from '../db/neuronedbStorage';
import type { Element, ElementId, GeoPoint, Link, LinkId, Position, Property } from '../types';

/**
 * A dossier's imported mass (importedData.ts) worked on from the side panel
 * (palier 2, step c), whatever it holds: phone numbers and calls, accounts and
 * transfers, profiles and messages… An imported element found by its label,
 * the elements it is linked to (its contacts) with the number of links each
 * way and their first and last date, then the element and the chosen contacts
 * copied into the working graph (promotion), laid out around a point. Each
 * copy keeps the id of its origin (IMPORTED_ID_PROPERTY), and the
 * referential's for a copy of one (REFERENTIAL_ID_PROPERTY): an element
 * already copied from the same DataLake is reused, not copied twice.
 */

type Base = Pick<NeuroneDBHandle, 'search' | 'contacts' | 'getMany' | 'histogram' | 'collections' | 'edgesAmong'>;

/**
 * Whether the mass holds links: their collection exists only once a table of
 * links, or of elements with references, was imported (a referential of
 * sites, of subscribers… has none). The engine refuses a query on a
 * collection it does not know.
 */
async function hasLinks(base: Pick<NeuroneDBHandle, 'collections'>): Promise<boolean> {
  return (await base.collections()).some((c) => c.name === IMPORTED_LINKS);
}
/** A period, in ms, both ends included; null: all time. */
export type Period = [number, number] | null;

export interface ImportedHit {
  id: string;
  label: string;
  kind: string | null;
}

/** Imported links of one direction between two elements: their number, first and last date. */
export interface LinkSide {
  count: number;
  first: Date | null;
  last: Date | null;
}

/** An element linked to the opened one: both directions together, then each. */
export interface ImportedContact extends LinkSide {
  id: string;
  label: string;
  /** Links from the opened element to this one (it is their origin: a call made, a transfer sent…). */
  out: LinkSide;
  /** Links from this one to the opened element. */
  in: LinkSide;
}

const sideOf = (s: { count: number; first: number | null; last: number | null }, dayAt: (t: number) => boolean): LinkSide => ({
  count: s.count,
  first: s.first === null ? null : dateOfTime(s.first, dayAt(s.first)),
  last: s.last === null ? null : dateOfTime(s.last, dayAt(s.last)),
});

/** Time-field values (ms) of a calendar day's UTC midnight: only these can be marked as a day, so only these are looked up. */
const DAY_MS = 86_400_000;

/**
 * Which of the dates bounding a contact's links are calendar days. The engine aggregates the links' `at`
 * (ms) without their rows; the marker (dayStamp.ts) lives on the link row, so the links of the pair at that
 * very date are read and the date is a day when all of them are marked. A date that is no whole day cannot
 * be a marked one (a day is stored as its UTC midnight): that only spares the lookup, it decides nothing.
 */
async function dayDates(base: Pick<Base, 'edgesAmong' | 'getMany'>, id: string, contacts: { id: string; first: number | null; last: number | null }[]): Promise<Map<string, boolean>> {
  const days = new Map<string, boolean>();
  const asked = new Map<string, { c: string; t: number }>();
  for (const c of contacts) {
    for (const t of [c.first, c.last]) if (t !== null && t % DAY_MS === 0) asked.set(`${c.id}|${t}`, { c: c.id, t });
  }
  const todo = [...asked.values()];
  // One at a time: the engine reads one request at a time
  for (const { c, t } of todo) {
    const ids = await base.edgesAmong(IMPORTED_LINKS, [id, c], { window: [t, t] });
    const docs = ids.length > 0 ? ((await base.getMany(IMPORTED_LINKS, ids)) as ({ [k: string]: unknown } | null)[]) : [];
    const at = docs.filter((d): d is { [k: string]: unknown } => d !== null && d.at === t);
    days.set(`${c}|${t}`, at.length > 0 && at.every((d) => d[LINK_DAY_FIELD] === true));
  }
  return days;
}

const hitOf = (d: { id: string; [k: string]: unknown }): ImportedHit => ({
  id: d.id,
  label: typeof d.label === 'string' ? d.label : d.id,
  kind: typeof d.kind === 'string' ? d.kind : null,
});

/** A text without accents nor capitals, cut into its words (letters and digits). */
function wordsOf(text: string): string[] {
  return text.normalize('NFD').replace(/\p{M}+/gu, '').toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
}

/** Text index pages read at most to fill a search filtered by facets. */
const FACET_PAGES = 25;

/**
 * Imported elements matching these words: in the label or the searchable
 * fields (the last word as a beginning). A word that is a value of a facet
 * (a field with few values not in the text index: an operator, a technology,
 * a status) filters on that field: "vendat 5g" finds the elements of Vendat
 * whose technology says 5G. Such a word keeps its meaning as text: an element
 * holding it in its label or searchable fields passes too ("orange 84100"
 * finds every site of the town of Orange, whatever its operator). A word of
 * digits stays a word of the text (an identifier), and so do short common
 * words ("en", "de"). When every word is a facet's, the words are searched as
 * text.
 */
export async function searchImported(base: Base, text: string, limit = 30): Promise<ImportedHit[]> {
  return (await searchImportedWithFilters(base, text, limit)).hits;
}

/** A word taken as a filter: the facet fields where it is a value. */
export interface FacetFilter {
  word: string;
  fields: string[];
}

/** searchImported, and the words it took as filters (the panel says so). */
export async function searchImportedWithFilters(base: Base, text: string, limit = 30): Promise<{ hits: ImportedHit[]; filters: FacetFilter[] }> {
  if (text.trim() === '') return { hits: [], filters: [] };
  const page = await searchPage(base, text, null, limit);
  return { hits: page.docs.slice(0, limit).map(hitOf), filters: page.filters };
}

/** A DataLake link found by the search: the link, its two ends, and a piece of the text found when it has no label. */
export interface ImportedLinkHit {
  link: ImportedLinkDoc;
  from: ImportedHit;
  to: ImportedHit;
  /** Where the words were found (a property's text around the first one), when the link has no label; null otherwise */
  excerpt: string | null;
}

/** Characters of an excerpt around the word found. */
const EXCERPT = 80;

/** The text of `value` around the first of `words` it holds (its whole text when short), or null. */
function excerptOf(value: string, words: readonly string[]): string | null {
  const folded = value.normalize('NFD').replace(/\p{M}+/gu, '').toLowerCase();
  // NFD then marks removed: one character of `folded` per character of `value`, except a few ligatures (then the start is close enough)
  let at = -1;
  for (const w of words) {
    const i = folded.indexOf(w);
    if (i !== -1 && (at === -1 || i < at)) at = i;
  }
  if (at === -1) return null;
  if (value.length <= EXCERPT) return value;
  const start = Math.max(0, Math.min(at - EXCERPT / 4, value.length - EXCERPT));
  return `${start > 0 ? '…' : ''}${value.slice(start, start + EXCERPT).trim()}${start + EXCERPT < value.length ? '…' : ''}`;
}

/** The first property text of a link holding one of `words`, cut around it. */
function linkExcerpt(link: ImportedLinkDoc, words: readonly string[]): string | null {
  for (const v of Object.values(link.properties ?? {})) {
    for (const x of Array.isArray(v) ? v : [v]) {
      if (typeof x !== 'string') continue;
      const found = excerptOf(x, words);
      if (found !== null) return found;
    }
  }
  return null;
}

/**
 * The DataLake links whose text index holds these words (the last one as a
 * beginning): their label and the properties writers made searchable (none
 * until one did), most relevant first, `limit` at most, with their ends'
 * labels. Empty when the links have no text index.
 */
export async function searchImportedLinks(base: Pick<NeuroneDBHandle, 'search' | 'getMany' | 'collections'>, text: string, limit = 30): Promise<ImportedLinkHit[]> {
  if (text.trim() === '') return [];
  const info = (await base.collections()).find((c) => c.name === IMPORTED_LINKS);
  if (!info?.indexes.some((x) => x.kind === 'text' && x.name === IMPORTED_TEXT)) return [];
  const { docs } = await base.search(IMPORTED_LINKS, IMPORTED_TEXT, text, { limit, rank: true });
  const links = (docs as Record<string, unknown>[]).map(linkDocOf);
  const ends = [...new Set(links.flatMap((l) => [l.fromId, l.toId]))];
  const found = ends.length > 0 ? await base.getMany(IMPORTED_ELEMENTS, ends) : [];
  const hits = new Map(ends.map((id, i) => [id, found[i] ? hitOf(found[i] as Doc) : { id, label: id, kind: null }]));
  const words = wordsOf(text);
  return links.map((link) => ({
    link,
    from: hits.get(link.fromId)!,
    to: hits.get(link.toId)!,
    excerpt: link.label === null ? linkExcerpt(link, words) : null,
  }));
}

/** Links read as documents, as hits with their ends' labels (a link query's answer). */
export async function linkHitsOf(base: Pick<NeuroneDBHandle, 'getMany'>, docs: readonly Record<string, unknown>[]): Promise<ImportedLinkHit[]> {
  const links = docs.map(linkDocOf);
  const ends = [...new Set(links.flatMap((l) => [l.fromId, l.toId]))];
  const found: (Doc | null)[] = [];
  for (let i = 0; i < ends.length; i += 1000) found.push(...((await base.getMany(IMPORTED_ELEMENTS, ends.slice(i, i + 1000))) as (Doc | null)[]));
  const hits = new Map(ends.map((id, i) => [id, found[i] ? hitOf(found[i]!) : { id, label: id, kind: null }]));
  return links.map((link) => ({ link, from: hits.get(link.fromId)!, to: hits.get(link.toId)!, excerpt: null }));
}

/** Words never taken as a facet's: too common to say a value. */
const NOT_FACETS = new Set(['a', 'au', 'aux', 'de', 'des', 'du', 'd', 'en', 'et', 'l', 'la', 'le', 'les', 'ou', 'sur', 'par', 'pour', 'the', 'of', 'in', 'on', 'and', 'or', 'to', 'at', 'by', 'for', 'hors']);

type Doc = { id: string; [k: string]: unknown };

/**
 * One page of the search of searchImported, from `after` (null: the first):
 * the documents, most relevant first (the engine's BM25: short labels and
 * rare completed words first), the cursor of the page after (null at the
 * end), and the words taken as filters. Filtered by facets, a page holds at least `limit`
 * documents when there are, maybe a few more (whole pages of the text index
 * are read), or fewer at the end.
 */
export async function searchPage(base: Pick<NeuroneDBHandle, 'search' | 'getMany' | 'collections'>, text: string, after: string | null, limit: number): Promise<{ docs: Doc[]; next: string | null; filters: FacetFilter[]; partial?: true }> {
  const [meta] = await base.getMany(IMPORTED_META, [FACETS_DOC]).catch(() => [null]);
  const fields = (meta as unknown as ImportedFacets | null)?.fields ?? {};
  // Facet words, and for each the fields where it is a word of a value
  const where = new Map<string, Set<string>>();
  for (const [field, values] of Object.entries(fields)) {
    for (const v of values) for (const w of wordsOf(v)) {
      if (/^\d+$/.test(w) || NOT_FACETS.has(w)) continue;
      let set = where.get(w);
      if (!set) where.set(w, (set = new Set()));
      set.add(field);
    }
  }
  const raw = text.trim().split(/\s+/);
  const isFacet = (r: string) => { const ws = wordsOf(r); return ws.length === 1 && where.has(ws[0]!); };
  const facetWords = [...new Set(raw.filter(isFacet).map((r) => wordsOf(r)[0]!))];
  const rest = raw.filter((r) => !isFacet(r));
  if (facetWords.length === 0 || rest.length === 0) return { ...(await base.search(IMPORTED_ELEMENTS, IMPORTED_TEXT, text, { limit, after, rank: true })), filters: [] };
  // The fields of the text index: a facet word found there keeps its meaning as text
  const info = (await base.collections()).find((c) => c.name === IMPORTED_ELEMENTS);
  const spec = info?.indexes.find((x) => x.kind === 'text' && x.name === IMPORTED_TEXT) as { paths: string[] } | undefined;
  const paths = (spec?.paths ?? ['label']).map((p) => p.split('.'));
  const textWords = (d: Doc) => {
    const out = new Set<string>();
    for (const path of paths) {
      let v: unknown = d;
      for (const k of path) v = v && typeof v === 'object' ? (v as Record<string, unknown>)[k] : undefined;
      for (const x of Array.isArray(v) ? v : [v]) if (typeof x === 'string') for (const w of wordsOf(x)) out.add(w);
    }
    return out;
  };
  const passes = (d: Doc) => {
    const props = (d.properties ?? {}) as Record<string, unknown>;
    let words: Set<string> | null = null;
    return facetWords.every((w) => [...where.get(w)!].some((field) => {
      const v = props[field];
      return v !== undefined && v !== null && wordsOf(Array.isArray(v) ? v.join(' ') : String(v)).includes(w);
    }) || (words ??= textWords(d)).has(w));
  };
  const docs: Doc[] = [];
  let cursor = after;
  let partial = false;
  for (let page = 0; page < FACET_PAGES && docs.length < limit; page++) {
    const r: { docs: Doc[]; next: string | null; partial?: true } = await base.search(IMPORTED_ELEMENTS, IMPORTED_TEXT, rest.join(' '), { limit: Math.max(limit, 200), after: cursor, rank: true });
    for (const d of r.docs) if (passes(d)) docs.push(d);
    if (r.partial === true) partial = true;
    if ((cursor = r.next) === null) break;
  }
  return { docs, next: cursor, filters: facetWords.map((w) => ({ word: w, fields: [...where.get(w)!].sort() })), ...(partial ? { partial: true as const } : {}) };
}

/**
 * An element linked to much the same elements as another one, whatever the
 * links are (a company sharing directors with another; in call records, a
 * new number taking over an old one's contacts).
 */
export interface ImportedNear extends ImportedHit {
  /** Linked elements in common */
  common: number;
}

/**
 * The elements nearest to an imported element by the elements they are
 * linked to (the engine's similarNodes: linked elements in common, each
 * weighted by its rarity; one linked to more than 1 000 does not count),
 * over `period`, `k` at most.
 */
export async function importedNear(base: Pick<NeuroneDBHandle, 'similarNodes' | 'getMany' | 'collections'>, id: string, period: Period = null, k = 10): Promise<ImportedNear[]> {
  if (!(await hasLinks(base))) return [];
  const near = await base.similarNodes(IMPORTED_LINKS, id, { k, ...(period ? { window: period } : {}) });
  if (near.length === 0) return [];
  const docs = await base.getMany(IMPORTED_ELEMENTS, near.map((x) => x.id));
  return near.map((x, i) => {
    const d = docs[i] as { id: string; [k: string]: unknown } | null;
    return { ...(d ? hitOf(d) : { id: x.id, label: x.id, kind: null }), common: x.common };
  });
}

/** The elements linked to an imported element (links of `period` only), most links first; `total`: how many there are. */
export async function importedContacts(base: Base, id: string, limit = 200, period: Period = null): Promise<{ contacts: ImportedContact[]; total: number }> {
  if (!(await hasLinks(base))) return { contacts: [], total: 0 };
  const { contacts, total } = await base.contacts(IMPORTED_LINKS, id, { limit, ...(period ? { window: period } : {}) });
  const docs = await base.getMany(IMPORTED_ELEMENTS, contacts.map((c) => c.id));
  // The ends of each side, whole sides together: out and in bound the same dates as the contact does
  const days = await dayDates(base, id, contacts.flatMap((c) => [c, c.out, c.in].map((s) => ({ id: c.id, first: s.first, last: s.last }))));
  return {
    total,
    contacts: contacts.map((c, i) => {
      const dayAt = (t: number) => days.get(`${c.id}|${t}`) === true;
      return {
        id: c.id,
        label: docs[i] ? hitOf(docs[i]!).label : c.id,
        ...sideOf(c, dayAt),
        out: sideOf(c.out, dayAt),
        in: sideOf(c.in, dayAt),
      };
    }),
  };
}

/** What an imported element carries besides its label: its properties as imported, its place on the map. */
export interface ImportedDetails {
  properties: Record<string, unknown> | null;
  geo: { lat: number; lng: number } | null;
  /** Metadata, as the element will carry them once added to the graph */
  source: string | null;
  notes: string | null;
  /** Its tag (the imported kind), null for none: the tag of its copy in the graph */
  kind: string | null;
  /** Its date (ms), null for none */
  t: number | null;
  /** `t` is a calendar day (its UTC midnight), not an instant */
  tDay: boolean;
  /** Its fields corrected by hand (dataLakeEdit.ts): their value of origin and date of correction, by field */
  edited: Record<string, { before: unknown; absent?: true; at: number }>;
}

function detailsOf(doc: Record<string, unknown> | null | undefined): ImportedDetails {
  const p = doc?.properties;
  const g = doc?.geo as { lat?: unknown; lng?: unknown } | undefined;
  return {
    properties: p && typeof p === 'object' && Object.keys(p).length > 0 ? (p as Record<string, unknown>) : null,
    geo: g && typeof g.lat === 'number' && typeof g.lng === 'number' ? { lat: g.lat, lng: g.lng } : null,
    source: typeof doc?.source === 'string' && doc.source !== '' ? doc.source : null,
    notes: typeof doc?.notes === 'string' && doc.notes !== '' ? doc.notes : null,
    kind: typeof doc?.kind === 'string' && doc.kind !== '' ? doc.kind : null,
    t: typeof doc?.t === 'number' && Number.isFinite(doc.t) ? doc.t : null,
    tDay: doc?.[ELEMENT_DAY_FIELD] === true,
    edited: doc?.[EDITED_FIELD] && typeof doc[EDITED_FIELD] === 'object' ? (doc[EDITED_FIELD] as ImportedDetails['edited']) : {},
  };
}

/** The details of an imported element (both null: none, or the element is gone). */
export async function importedDetails(base: Base, id: string): Promise<ImportedDetails> {
  const [doc] = await base.getMany(IMPORTED_ELEMENTS, [id]);
  return detailsOf(doc as Record<string, unknown> | null);
}

/** An imported link as read for the panel and the copy: its type, date and fields. */
export interface ImportedLinkDoc {
  id: string;
  fromId: string;
  toId: string;
  type: string | null;
  /** The writer's short text for this link (contract 2), shown in place of its type; null for none */
  label: string | null;
  at: Date | null;
  /** The date as stored (ms: a day stamp for a day alone, marked by `atDay`, see utils/dayStamp.ts), for what reads rows back as they are */
  atRaw?: number;
  /** `atRaw` is a calendar day (its UTC midnight), not an instant */
  atDay?: true;
  /** When it ended (contract 12: a stay, a passage), after `at` */
  end?: Date;
  properties: Record<string, unknown> | null;
  source: string | null;
  notes: string | null;
  /** The writer's scope (api.datalake), null for none */
  scope: string | null;
}

export const linkDocOf = (d: Record<string, unknown>): ImportedLinkDoc => {
  const p = d.properties;
  return {
    id: String(d.id),
    fromId: String(d.fromId),
    toId: String(d.toId),
    type: typeof d.type === 'string' && d.type.trim() !== '' ? d.type : null,
    label: typeof d.label === 'string' && d.label.trim() !== '' ? d.label : null,
    at: typeof d.at === 'number' && Number.isFinite(d.at) ? dateOfTime(d.at, d[LINK_DAY_FIELD] === true) : null,
    ...(typeof d.at === 'number' && Number.isFinite(d.at) ? { atRaw: d.at, ...(d[LINK_DAY_FIELD] === true ? { atDay: true as const } : {}) } : {}),
    ...(typeof d.at === 'number' && typeof d.end === 'number' && Number.isFinite(d.end) && d.end >= d.at && d[LINK_DAY_FIELD] !== true ? { end: new Date(d.end) } : {}),
    properties: p && typeof p === 'object' && Object.keys(p).length > 0 ? (p as Record<string, unknown>) : null,
    source: typeof d.source === 'string' && d.source !== '' ? d.source : null,
    notes: typeof d.notes === 'string' && d.notes !== '' ? d.notes : null,
    scope: typeof d.scope === 'string' && d.scope !== '' ? d.scope : null,
  };
};

/**
 * The imported links between two elements (either direction), oldest first,
 * `limit` at most: read by their ids among the two (edgesAmong), then their
 * documents. Links of an element to itself are left out. `withId`: a link
 * between the two always among them (read by its id first).
 */
export async function importedLinksBetween(base: Pick<NeuroneDBHandle, 'edgesAmong' | 'getMany' | 'collections'>, a: string, b: string, limit = 50, withId: string | null = null, period: Period = null): Promise<ImportedLinkDoc[]> {
  // Over a period: its dated links alone, both bounds included
  const inPeriod = (l: ImportedLinkDoc) => period === null || (l.atRaw !== undefined && l.atRaw >= period[0] && l.atRaw <= period[1]);
  if (a === b || !(await hasLinks(base))) return [];
  const ids = await base.edgesAmong(IMPORTED_LINKS, [a, b]);
  const out: ImportedLinkDoc[] = [];
  // A link asked for (found by the search): read first, so that it is there whatever the limit
  if (withId !== null) {
    const [d] = await base.getMany(IMPORTED_LINKS, [withId]);
    const l = d ? linkDocOf(d as Record<string, unknown>) : null;
    if (l && l.fromId !== l.toId && ((l.fromId === a && l.toId === b) || (l.fromId === b && l.toId === a))) out.push(l);
  }
  for (let i = 0; i < ids.length && out.length < limit; i += 200) {
    const docs = await base.getMany(IMPORTED_LINKS, ids.slice(i, i + 200));
    for (const d of docs) {
      if (d === null) continue;
      const l = linkDocOf(d as Record<string, unknown>);
      if (l.fromId !== l.toId && out.length < limit && l.id !== withId && inPeriod(l)) out.push(l);
    }
  }
  return out.sort((x, y) => (x.at?.getTime() ?? Infinity) - (y.at?.getTime() ?? Infinity));
}

/** Links read at most per element linked, to name the types of its links (a sample past it). */
export const TYPES_PER_CONTACT = 300;
/** Links read at most in all, to name the types of the links of the elements listed. */
export const TYPES_BUDGET = 6000;

/**
 * The types of the links between `id` and each of `contacts` (in that order),
 * the most frequent first: read link by link from the base, at most
 * TYPES_PER_CONTACT per contact (the types of a sample past it) and
 * TYPES_BUDGET in all (the contacts past it get none). A link without a type
 * is named by its label. `onTypes` receives them contact by contact, as they
 * are read, with `partial` when not every link was read (a type may be
 * missing; none read at all once the budget is spent); `cancelled` stops the
 * reads.
 */
export async function importedContactTypes(
  base: Pick<NeuroneDBHandle, 'edgesAmong' | 'getMany' | 'collections'>,
  id: string,
  contacts: readonly string[],
  period: Period,
  onTypes: (contactId: string, types: string[], partial: boolean) => void,
  cancelled: () => boolean = () => false,
): Promise<void> {
  if (!(await hasLinks(base))) return;
  let budget = TYPES_BUDGET;
  for (const other of contacts) {
    if (cancelled()) return;
    if (other === id) continue;
    if (budget <= 0) {
      onTypes(other, [], true);
      continue;
    }
    const found = await base.edgesAmong(IMPORTED_LINKS, [id, other], period ? { window: period } : undefined);
    const ids = found.slice(0, Math.min(TYPES_PER_CONTACT, budget));
    budget -= ids.length;
    const counts = new Map<string, number>();
    for (let i = 0; i < ids.length; i += 200) {
      for (const d of await base.getMany(IMPORTED_LINKS, ids.slice(i, i + 200))) {
        if (d === null) continue;
        const l = linkDocOf(d as Record<string, unknown>);
        if (l.fromId === l.toId) continue;
        const name = l.type ?? l.label;
        if (name) counts.set(name, (counts.get(name) ?? 0) + 1);
      }
    }
    if (cancelled()) return;
    onTypes(other, [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([name]) => name), ids.length < found.length);
  }
}

/** An instant as the mass import writes a date (Date.toISOString). */
export const ISO_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

/** Imported properties as properties of a working graph element (a repeated one joined, a date as a date). */
export function toProperties(p: Record<string, unknown> | null): Property[] {
  if (!p) return [];
  return Object.entries(p).flatMap(([key, v]): Property[] => {
    if (key === IMPORTED_ID_PROPERTY || key === REFERENTIAL_ID_PROPERTY || v === null || v === undefined) return [];
    if (typeof v === 'number' && Number.isFinite(v)) return [{ key, value: v, type: 'number' }];
    // A date of the DataLake (written as an ISO instant by the mass import): a date, as the canvas import makes it
    if (typeof v === 'string' && ISO_INSTANT.test(v)) return [{ key, value: new Date(v), type: 'date' }];
    // A day alone ("1987-11-19"): that calendar day at local midnight, whatever the zone
    if (typeof v === 'string') {
      const day = localMidnightOf(v);
      if (day) return [{ key, value: day, type: 'date' }];
    }
    const text = Array.isArray(v) ? v.map(String).join(', ') : typeof v === 'object' ? JSON.stringify(v) : String(v);
    return text === '' ? [] : [{ key, value: text, type: 'text' }];
  });
}

/** Width of a label on the canvas, roughly (px): about 7 px a character at the size the canvas draws them. */
export const labelWidth = (text: string): number => text.length * 7;

/**
 * Positions of `n` elements on a circle around `center`, wider as they are
 * more, and as their labels (`nodeLabels`) and the labels of the links from
 * the centre to them (`linkLabels`) are longer: each element gets an arc as
 * wide as its label, and the radius leaves the longest link label room
 * between the centre and the ring. Widths are estimated (labelWidth), set by eye.
 */
export function ringPositions(center: Position, n: number, labels: { nodeLabels?: readonly string[]; linkLabels?: readonly string[] } = {}): Position[] {
  const widest = (xs: readonly string[] | undefined) => (xs ?? []).reduce((m, x) => Math.max(m, labelWidth(x)), 0);
  const step = Math.max(110, Math.min(400, widest(labels.nodeLabels) + 30));
  const radius = Math.max(260, (n * step) / (2 * Math.PI), widest(labels.linkLabels) + 160);
  return Array.from({ length: n }, (_, i) => {
    const a = (2 * Math.PI * i) / Math.max(1, n) - Math.PI / 2;
    return { x: Math.round(center.x + radius * Math.cos(a)), y: Math.round(center.y + radius * Math.sin(a)) };
  });
}

const textProperty = (el: Pick<Element, 'properties'>, key: string): string | null => {
  const p = el.properties?.find((x) => x.key === key);
  return typeof p?.value === 'string' ? p.value : null;
};

/**
 * Where an element or a link of the graph was copied from: the row's id, and the referential for a copy of
 * one (null: the dossier's own DataLake); null when it is no copy.
 */
export function copyOriginOf(el: Pick<Element, 'properties'>): { id: string; referentialId: string | null } | null {
  const id = textProperty(el, IMPORTED_ID_PROPERTY);
  return id === null ? null : { id, referentialId: textProperty(el, REFERENTIAL_ID_PROPERTY) };
}

/**
 * The imported id an element (or a link) was copied from, if it was copied from the DataLake `from`: a
 * copy of the dossier's own has no REFERENTIAL_ID_PROPERTY, one of a referential has its id
 * (docs/datalake-commun-v1.md §3.3). Row ids are unique in one base only: the same id in the dossier's
 * DataLake and in a referential names two rows.
 */
export function importedIdOf(el: Pick<Element, 'properties'>, from: DataLakeTarget): string | null {
  const origin = copyOriginOf(el);
  if (origin === null) return null;
  return (from.kind === 'referential' ? origin.referentialId === from.id : origin.referentialId === null) ? origin.id : null;
}

/** The ids of the graph's elements (or links) copied from the DataLake `from`. */
export function copiedIds(items: readonly Pick<Element, 'properties'>[], from: DataLakeTarget): Set<string> {
  const out = new Set<string>();
  for (const el of items) {
    const id = importedIdOf(el, from);
    if (id !== null) out.add(id);
  }
  return out;
}

/** The properties naming a copy's origin: its row's id, and its referential for a copy of one (§3.3). */
export function originProperties(id: string, from: DataLakeTarget): Property[] {
  return from.kind === 'referential'
    ? [{ key: IMPORTED_ID_PROPERTY, value: id, type: 'text' }, { key: REFERENTIAL_ID_PROPERTY, value: from.id, type: 'text' }]
    : [{ key: IMPORTED_ID_PROPERTY, value: id, type: 'text' }];
}

export interface PromotionStore {
  elements: Element[];
  links: Link[];
  createElement: (label: string, position: Position, options?: Partial<Element>) => Promise<Element>;
  createLinks: (specs: { fromId: ElementId; toId: ElementId; options?: Partial<Link> }[]) => Link[];
  updateLink: (id: LinkId, changes: Partial<Link>) => Promise<void>;
}

/**
 * Links of the graph made at most in one add (each standing for the DataLake
 * links of one pair, one type, one direction), oldest first: past them, the
 * rest stays in the DataLake. Measured (e2e/datalake-links-perf), when each
 * was one DataLake link: each adds about 1 KB to the shared dossier; 10 000
 * freeze the page about 0.5 s. A link standing for many weighs more (its
 * notes: LINK_NOTE_LINES at most), not measured.
 */
export const LINK_ADD_LIMIT = 10_000;
/** Lines of a link's notes summing up the DataLake links it stands for, at most. */
export const LINK_NOTE_LINES = 200;
/**
 * Property of a graph link standing for several DataLake links: how many (a
 * fixed key, whatever the language). A later add brings the link up to date
 * only when this number changed.
 */
export const LINK_COUNT_PROPERTY = 'DataLake N';

/** What copyImportedLinks needs of the dossier's store. */
export type LinksStore = Pick<PromotionStore, 'links' | 'createLinks' | 'updateLink'>;

/**
 * The origin of a graph link standing for the DataLake links from `fromId`
 * to `toId` of one type: stable, readable, never a row's id (written in the
 * DataLake property, as a row's id on an element).
 */
export const linkGroupId = (fromId: string, toId: string, type: string | null): string => `${fromId} → ${toId} · ${type ?? ''}`;

/** The DataLake links of one pair, one direction and one type, oldest first (undated last). */
export interface LinkGroup {
  id: string;
  fromId: string;
  toId: string;
  type: string | null;
  rows: ImportedLinkDoc[];
}

const timeOf = (l: ImportedLinkDoc) => l.at?.getTime() ?? Infinity;

/**
 * The DataLake links between imported elements of `ids`, one end in
 * `touched`, grouped by direction and type (each group one link of the
 * graph), the oldest group first. A link copied on its own before (its row
 * id in `doneRows`: what was added before links were grouped) and a link of
 * an element to itself are left out.
 */
export async function readLinkGroups(
  base: Pick<NeuroneDBHandle, 'edgesAmong' | 'getMany' | 'collections'>,
  ids: ReadonlySet<string>,
  touched: ReadonlySet<string>,
  doneRows: ReadonlySet<string> = new Set(),
): Promise<LinkGroup[]> {
  if (ids.size < 2 || touched.size === 0 || !(await hasLinks(base))) return [];
  const edges = (await base.edgesAmong(IMPORTED_LINKS, [...ids])).filter((id) => !doneRows.has(id));
  const groups = new Map<string, LinkGroup>();
  for (let i = 0; i < edges.length; i += 500) {
    for (const d of await base.getMany(IMPORTED_LINKS, edges.slice(i, i + 500))) {
      if (d === null) continue;
      const l = linkDocOf(d as Record<string, unknown>);
      if (l.fromId === l.toId || !(touched.has(l.fromId) || touched.has(l.toId)) || !ids.has(l.fromId) || !ids.has(l.toId)) continue;
      const id = linkGroupId(l.fromId, l.toId, l.type);
      let g = groups.get(id);
      if (!g) groups.set(id, (g = { id, fromId: l.fromId, toId: l.toId, type: l.type, rows: [] }));
      g.rows.push(l);
    }
  }
  const out = [...groups.values()];
  for (const g of out) g.rows.sort((x, y) => timeOf(x) - timeOf(y) || (x.id < y.id ? -1 : x.id > y.id ? 1 : 0));
  return out.sort((x, y) => timeOf(x.rows[0]!) - timeOf(y.rows[0]!) || (x.id < y.id ? -1 : 1));
}

/** A group's name: its links' label when they all have the same, else their type ('' for none). */
function groupName(g: LinkGroup): string {
  const first = g.rows[0]!.label;
  if (first !== null && g.rows.every((r) => r.label === first)) return first;
  return g.type ?? first ?? '';
}

/** The label of the graph link standing for a group: its name, and the number of links when several (« message (37) »). */
export function groupLabel(g: LinkGroup): string {
  const name = groupName(g);
  return g.rows.length > 1 ? `${name} (${g.rows.length})`.trim() : name;
}

const pad = (n: number) => String(n).padStart(2, '0');
/** A date as a line of the notes: local day and minute, the same in every language. */
const stamp = (d: Date, dayOnly = false) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}${dayOnly ? '' : ` ${pad(d.getHours())}:${pad(d.getMinutes())}`}`;

/** A link's date for a list, in `locale`: a day marked as its day alone, an instant with its time; null for none. */
export function linkDateText(l: Pick<ImportedLinkDoc, 'at' | 'atRaw' | 'atDay' | 'end'>, locale?: string): string | null {
  if (!l.at) return null;
  if (l.atDay && l.atRaw !== undefined) return formatTime(l.atRaw, true, locale);
  const start = l.at.toLocaleString(locale, { dateStyle: 'short', timeStyle: 'medium' });
  if (!l.end) return start;
  // Its end: the hour alone on the same day
  const sameDay = l.end.toDateString() === l.at.toDateString();
  return `${start} → ${sameDay ? l.end.toLocaleTimeString(locale, { timeStyle: 'medium' }) : l.end.toLocaleString(locale, { dateStyle: 'short', timeStyle: 'medium' })}`;
}

/**
 * What a group's graph link carries: its label, its period (first dated
 * link to the latest end), and the DataLake id of the group. One link: its own fields,
 * source and notes too. Several: their shared source, and notes summing them
 * up, one line each (date · label or type), LINK_NOTE_LINES at most, then
 * how many more there are; their fields stay in the DataLake.
 */
export function groupLinkFields(g: LinkGroup, from: DataLakeTarget): Partial<Link> {
  const dated = g.rows.filter((r) => r.at !== null);
  // The period ends with the latest end: a link with a period (a passage on a cell) ends at its `end`, not at its start
  const end = dated.reduce<Date | null>((m, r) => { const e = r.end ?? r.at!; return m === null || e > m ? e : m; }, null);
  const range = dated.length > 0 ? { dateRange: { start: dated[0]!.at!, end: end!, precision: (dated.every((r) => r.atDay) ? 'day' : 'minute') as 'day' | 'minute' } } : { dateRange: null };
  if (g.rows.length === 1) {
    const l = g.rows[0]!;
    return {
      label: groupLabel(g),
      properties: [...originProperties(g.id, from), ...toProperties(l.properties)],
      ...range,
      source: l.source ?? '',
      notes: l.notes ?? '',
    };
  }
  const source = g.rows[0]!.source;
  const lines = g.rows.slice(0, LINK_NOTE_LINES).map((r) => [r.at ? stamp(r.at, r.atDay === true) : '—', r.label ?? r.type ?? ''].filter(Boolean).join(' · '));
  if (g.rows.length > LINK_NOTE_LINES) lines.push(`… +${g.rows.length - LINK_NOTE_LINES}`);
  return {
    label: groupLabel(g),
    properties: [...originProperties(g.id, from), { key: LINK_COUNT_PROPERTY, value: g.rows.length, type: 'number' }],
    ...range,
    source: source !== null && g.rows.every((r) => r.source === source) ? source : '',
    notes: lines.join('\n'),
  };
}

/** A graph link changed by an add: its fields before and after (for the undo history). */
export interface LinkUpdate {
  id: string;
  before: Partial<Link>;
  after: Partial<Link>;
}

/** How many DataLake links a graph link of a group stood for when last written. */
function countOf(l: Pick<Link, 'properties'>): number {
  const v = l.properties?.find((p) => p.key === LINK_COUNT_PROPERTY)?.value;
  return typeof v === 'number' ? v : 1;
}

/** Notes still as groupLinkFields wrote them: one line per DataLake link (date · label), then how many more. */
const GENERATED_LINE = /^(\d{4}-\d{2}-\d{2} \d{2}:\d{2}|—)( · .*)?$|^… \+\d+$/;
const generatedNotes = (notes: string) => notes === '' || notes.split('\n').every((line) => GENERATED_LINE.test(line));

/**
 * A link written before its period ran to the links' end (ZN 0.10.0 and
 * before: to the last link's start, a passage on a cell showing its start
 * twice): its end moved to the latest end, only while it is still that old
 * one (an analyst's own date is kept). Null when nothing is to change.
 */
function endRepair(g: LinkGroup, there: Link, from: DataLakeTarget): { before: Partial<Link>; after: Partial<Link> } | null {
  const dated = g.rows.filter((r) => r.at !== null);
  const was = there.dateRange;
  if (dated.length === 0 || !was?.start || !was.end) return null;
  const right = groupLinkFields(g, from).dateRange;
  if (!right?.end || +right.end === +was.end) return null;
  if (+was.start !== +dated[0]!.at! || +was.end !== +dated[dated.length - 1]!.at!) return null;
  return { before: { dateRange: was }, after: { dateRange: { ...was, end: right.end } } };
}

/**
 * The changes bringing up to date a graph link of a group that grew (or
 * shrank) in the DataLake since it was written, null when its number is the
 * same: its period and number always; its label and notes only while they
 * are still those ZN wrote (an analyst's own are kept); its other
 * properties and its source as they are.
 */
function groupUpdate(g: LinkGroup, there: Link, from: DataLakeTarget): { before: Partial<Link>; after: Partial<Link> } | null {
  const was = countOf(there);
  if (g.rows.length === was) return endRepair(g, there, from);
  const fields = groupLinkFields(g, from);
  const before: Partial<Link> = { dateRange: there.dateRange ?? null, properties: there.properties };
  const after: Partial<Link> = {
    dateRange: fields.dateRange ?? null,
    properties: [
      ...there.properties.filter((p) => p.key !== LINK_COUNT_PROPERTY),
      ...(g.rows.length > 1 ? [{ key: LINK_COUNT_PROPERTY, value: g.rows.length, type: 'number' as const }] : []),
    ],
  };
  const oldLabel = was > 1 ? `${groupName(g)} (${was})`.trim() : null;
  if (there.label === oldLabel || (was === 1 && there.label === groupName(g))) {
    before.label = there.label;
    after.label = fields.label;
  }
  if (g.rows.length > 1 && generatedNotes(there.notes ?? '')) {
    before.notes = there.notes ?? '';
    after.notes = fields.notes;
  }
  return { before, after };
}

/**
 * Copies into the working graph the DataLake links between two of its
 * imported elements (`copied`: imported id → graph element), one of them in
 * `touched`: one link of the graph per pair, direction and type
 * (readLinkGroups, groupLinkFields), from its origin to its target. A group
 * already in the graph (its DataLake id) is brought up to date instead when
 * the DataLake holds more or fewer of its links (groupUpdate: what the
 * analyst wrote on it is kept); a link copied on its own before is left as
 * it is and not counted again. At most `limit` new links, oldest first.
 * Returns the links created, those updated and how many groups there were
 * to copy. `from`: the DataLake read (only its copies are reused or updated).
 */
export async function copyImportedLinks(
  store: LinksStore,
  from: DataLakeTarget,
  base: Pick<NeuroneDBHandle, 'edgesAmong' | 'getMany' | 'collections'>,
  copied: ReadonlyMap<string, Pick<Element, 'id'>>,
  touched: ReadonlySet<string>,
  limit = LINK_ADD_LIMIT,
  groups?: LinkGroup[],
): Promise<{ links: Link[]; updated: LinkUpdate[]; total: number }> {
  const origins = new Map<string, Link>();
  for (const l of store.links) {
    const id = importedIdOf(l, from);
    if (id !== null) origins.set(id, l);
  }
  const all = groups ?? await readLinkGroups(base, new Set(copied.keys()), touched, new Set(origins.keys()));
  const fresh: LinkGroup[] = [];
  const updated: LinkUpdate[] = [];
  for (const g of all) {
    if (!copied.has(g.fromId) || !copied.has(g.toId)) continue;
    const there = origins.get(g.id);
    if (!there) {
      fresh.push(g);
      continue;
    }
    const change = groupUpdate(g, there, from);
    if (!change) continue;
    await store.updateLink(there.id, change.after);
    updated.push({ id: there.id, ...change });
  }
  const specs = fresh.slice(0, limit).map((g) => ({
    fromId: copied.get(g.fromId)!.id,
    toId: copied.get(g.toId)!.id,
    options: { direction: 'forward' as const, ...groupLinkFields(g, from) },
  }));
  return { links: specs.length > 0 ? store.createLinks(specs) : [], updated, total: fresh.length };
}

/**
 * Copies `origin` and `chosen` into the working graph: the origin at `center`
 * (or where it already is), each chosen element around it, on a ring wide
 * enough for their labels and those of the links to them. Then the DataLake
 * links between imported elements of the graph, one end among the origin and
 * the chosen, one link of the graph per pair, direction and type
 * (copyImportedLinks): the origin's links, and those among the chosen
 * elements (a relay shows as a triangle, not a star), whatever period the
 * panel showed. Elements already copied are reused. Returns what was created
 * and updated (for the undo history) and how many links there were to copy.
 * `from`: the DataLake read, the dossier's own or a referential (§5.5): only
 * its copies are reused, the new ones name it.
 */
export async function promoteImported(
  store: PromotionStore,
  from: DataLakeTarget,
  base: Base,
  origin: ImportedHit,
  chosen: readonly ImportedContact[],
  center: Position,
  limit = LINK_ADD_LIMIT,
): Promise<{ elements: Element[]; links: Link[]; updated: LinkUpdate[]; linksTotal: number; shown: ElementId[] }> {
  const copied = new Map<string, Element>();
  for (const el of store.elements) {
    const id = importedIdOf(el, from);
    if (id !== null) copied.set(id, el);
  }
  const doneRows = copiedIds(store.links, from);
  const touched = new Set([origin.id, ...chosen.map((c) => c.id)]);
  // The links first: their labels set the ring's width
  const groups = await readLinkGroups(base, new Set([...copied.keys(), ...touched]), touched, doneRows);
  const created: Element[] = [];
  // What the copies carry: their imported properties and place on the map
  const fresh = [origin.id, ...chosen.map((c) => c.id)].filter((id) => !copied.has(id));
  const docs = fresh.length > 0 ? await base.getMany(IMPORTED_ELEMENTS, fresh) : [];
  const details = new Map(fresh.map((id, i) => [id, detailsOf(docs[i] as Record<string, unknown> | null)]));
  const ensure = async (id: string, label: string, at: Position): Promise<Element> => {
    const found = copied.get(id);
    if (found) return found;
    const d = details.get(id);
    const geo: GeoPoint | null = d?.geo ? { type: 'point', lat: d.geo.lat, lng: d.geo.lng } : null;
    const el = await store.createElement(label, at, {
      properties: [...originProperties(id, from), ...toProperties(d?.properties ?? null)],
      ...(geo ? { geo } : {}),
      ...(d?.source ? { source: d.source } : {}),
      ...(d?.notes ? { notes: d.notes } : {}),
      // Its tag: the graph's element takes it (and its TagSet's look, as createElement gives it)
      ...(d?.kind ? { tags: [d.kind] } : {}),
    });
    copied.set(id, el);
    created.push(el);
    return el;
  };
  // Not in the graph yet: beside those of the chosen already there, else where asked
  const start = await ensure(origin.id, origin.label, copied.has(origin.id)
    ? center
    : besideElements(chosen.flatMap((c) => copied.get(c.id) ?? []), store.elements) ?? center);
  const linkLabels = groups.filter((g) => g.fromId === origin.id || g.toId === origin.id).map(groupLabel);
  const ring = ringPositions(start.position, chosen.length, { nodeLabels: [origin.label, ...chosen.map((c) => c.label)], linkLabels });
  for (const [i, c] of chosen.entries()) await ensure(c.id, c.label, ring[i]!);
  const { links, updated, total } = await copyImportedLinks(store, from, base, copied, touched, limit, groups);
  // The graph's elements of the origin and the chosen, made or already there: what the open tab is to show
  const shown = [...new Set([origin.id, ...chosen.map((c) => c.id)].flatMap((id) => copied.get(id)?.id ?? []))];
  return { elements: created, links, updated, linksTotal: total, shown };
}

/** Imported links of an element per equal slice of time, outgoing and incoming, on the same slices. */
export interface LinksHistogram {
  from: number;
  to: number;
  outgoing: Uint32Array;
  incoming: Uint32Array;
}

/**
 * The imported links of an element over time, outgoing and incoming, in
 * `buckets` equal slices of `period`, or of its first to last dated link;
 * null when it has no dated link there.
 */
export async function importedHistogram(base: Base, id: string, buckets: number, period: Period = null): Promise<LinksHistogram | null> {
  if (!(await hasLinks(base))) return null;
  let window = period;
  if (window === null) {
    const all = await base.histogram(IMPORTED_LINKS, id, { buckets: 1 });
    if (all.counts[0] === 0) return null;
    window = [all.from, all.to];
  }
  // One after the other: the engine reads one request at a time
  const outgoing = await base.histogram(IMPORTED_LINKS, id, { buckets, window, direction: 'out' });
  const incoming = await base.histogram(IMPORTED_LINKS, id, { buckets, window, direction: 'in' });
  if (outgoing.counts.every((n) => n === 0) && incoming.counts.every((n) => n === 0)) return null;
  return { from: window[0], to: window[1], outgoing: outgoing.counts, incoming: incoming.counts };
}
