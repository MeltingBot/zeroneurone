import { CANVAS_INDEX, FACETS_DOC, GEO_FIELDS, GEO_INDEX, IMPORTED_META, TIME_FIELDS, TIME_INDEX, IMPORTED_EDGES, type ImportedFacets, IMPORTED_ELEMENTS, IMPORTED_LINKS, IMPORTED_TEXT, type ImportedElement, type ImportedLink, REV_FIELD } from '../db/importedData';
import { computeStatsIn, saveStats, StatsAccumulator } from './dataLakeStats';
import { parseLatLngPair } from '../utils/geo';
import type { FinishStep, NeuroneDBHandle } from '../db/neuronedbStorage';
import { ensurePersistence, requestPersistence } from '../utils/persistentStorage';
import { keepCorrections, type Doc } from './dataLakeEdit';
import { dayKeyOf, ELEMENT_DAY_FIELD, LINK_DAY_FIELD } from '../utils/dayStamp';
import {
  applyTemplate,
  coerceForTarget,
  coordsToDegrees,
  lakeDate,
  lakeDateText,
  lakeDateTime,
  endIdentityFields,
  endIdentityKey,
  flattenRecord,
  idKey,
  isBlank,
  isReferenceName,
  lastSegment,
  linkDates,
  valueToString,
  type CoordCrs,
  type FieldMapping,
  type LinkMapping,
  type MappingTarget,
} from '../utils/jsonMapping';

/**
 * Mass import of a mapped JSON or spreadsheet (JsonMappingImportModal): the
 * records of the checked tables written straight into the dossier's imported
 * mass (importedData.ts), in batches, outside the Y.Doc and the working graph.
 * No ZN Element is built: each record becomes an ImportedElement (a table of
 * elements) or an ImportedLink (a table of links), with its mapped fields as
 * plain properties. The canvas shows the mass by query (massView.ts).
 *
 * Ids:
 * - an element of a table with an id field: `<table>#<id>` (idKey of the
 *   value), so that two tables numbered from 1 do not collide, and a second
 *   import of the same table finds its elements again instead of doubling
 *   them; a record repeating an id already taken gets a new id (nothing lost);
 * - a link end named by value: the value itself (trimmed), shared by every
 *   table and every import (a number calls in one file, is called in another);
 * - otherwise, a UUID.
 * An element already in the mass is kept as it is, unless the import replaces
 * them (`replace`): it is then rewritten from the record, in its place.
 *
 * Coordinates (latitude and longitude fields, or one "lat, lng" field) give
 * the element its place on the map (`geo`, point index GEO_INDEX), not a
 * property. The fields that tell records apart are searchable
 * (searchableFields), with the label.
 *
 * Not handled in mass (the form says so and turns them off): records as
 * events, sub-arrays, pivots, attachments, polygons, folding into another
 * table, attaching to the dossier's elements, fields put on a link end.
 */

/** Records to create above which the form offers the mass import. */
export const MASS_SUGGEST = 20_000;
/**
 * Records to create above which the canvas import is refused, the mass being
 * the only choice: a dossier of 100 000 elements opens (measured); placing as
 * many at once from the form: not measured. About 5.8 KB of Y.Doc per element
 * (measured) puts 800 000 of them in the gigabytes.
 */
export const CANVAS_LIMIT = 100_000;
/** Records converted and written per batch; the tab gets the hand back in between. */
export const MASS_BATCH = 10_000;
/** Grid spacing of the imported elements, in canvas units (as the development loader). */
export const MASS_SPACING = 120;
/** Rows of grid left empty between what is already on the canvas and the new block. */
const GAP_ROWS = 4;

/** Records read to tell whether a field tells records apart (spread over the table). */
const SEARCH_SAMPLE = 5000;
/** Values not worth searching: dates, coordinates in degrees, lists of numbers. */
const NOT_SEARCHED = /^\s*(?:\d{1,4}[-/.]\d{1,2}[-/.]\d{1,4}\b|[-+]?\d{1,3}(?:[.,]\d+)?\s*°|[-+]?\d+(?:\s*[,;]\s*[-+]?\d+)+\s*$)/;
/** Values a field may take at most to be a facet (filtered by a word of a search). */
export const FACET_MAX = 64;
/** Mapping targets whose values may make a facet. */
const FACET_TARGETS: ReadonlySet<MappingTarget> = new Set(['property', 'country']);
/** Mapping targets that make the element's place on the map. */
const GEO_TARGETS: ReadonlySet<MappingTarget> = new Set(['lat', 'lng', 'latlng']);

/** Mapping targets carried in mass as properties. */
const PROPERTY_TARGETS: ReadonlySet<MappingTarget> = new Set(['property', 'number', 'date', 'country', 'link', 'notes', 'source', 'lat', 'lng', 'latlng']);
/** Mapping targets a mass import does not carry (the form lists the fields concerned). */
export const MASS_UNSUPPORTED_TARGETS: readonly MappingTarget[] = ['asset', 'polygon'];

/** One checked table, as the form hands it over (its filters and cap applied). */
export interface MassTable {
  /** Table key (sourceKey). */
  key: string;
  /**
   * Records to import, as read from the payload (flattened here, batch by
   * batch). With `rows`, a sample only: what the fields are told from.
   */
  records: readonly Record<string, unknown>[];
  /** How many records `rows` gives (with `rows` only). */
  count?: number;
  /**
   * The records read again from their file, batch by batch, never held all
   * at once; a new reading at each call (a table with references is read
   * twice). Without it, `records` are all of them.
   */
  rows?: (signal?: AbortSignal) => AsyncIterable<readonly Record<string, unknown>[]>;
  mapping: Record<string, FieldMapping>;
  labelTemplate: string;
  /** Tag chosen: the `kind` of the elements (of the link ends for a table of links). */
  kind?: string;
  /** Records are links between two elements. */
  links?: LinkMapping;
}

export interface MassCounts {
  /** Elements written (of the element tables and link ends). */
  elements: number;
  links: number;
  /** Elements already in the mass, kept as they were. */
  existing: number;
  /** Elements already in the mass that a link end of this import tagged (they had none) */
  retagged: number;
  /** Elements already in the mass, rewritten from the record (`replace`). */
  replaced: number;
  /** Link ends naming an id no table has: an element named after the value instead. */
  unmatchedEnds: number;
  /** Rows of a link table missing one end: no link. */
  skippedLinks: number;
  /** References of an element table to an id found nowhere: no link (as the canvas import). */
  refsNotFound: number;
  /** Values of a date column that are no date: kept as text. */
  unreadDates: number;
  /** Elements placed on the map (coordinates read). */
  geo: number;
  /** Rows giving a link end, already made by this import, other values than its first row: the first kept. */
  endConflicts: number;
  /** Pivot values naming several elements of the mass (label or property): none of them chosen. */
  pivotAmbiguous: number;
  /** Pivot values matched on a property that no element of the mass has: no link. */
  pivotNotFound: number;
  /** Link end values naming elements of several element tables imported before: none chosen, an element named after the value. */
  endAmbiguous: number;
}

export interface MassOptions {
  /** Top left of the grid where the new elements go. */
  origin: { x: number; y: number };
  /** Columns of the grid. */
  cols: number;
  /** The import's source, on what has none of its own. */
  source?: string;
  /** Label of an element whose template gives nothing and that has no id. */
  noLabel: string;
  /** Keys of the tables imported together (references into others stay properties). */
  included: ReadonlySet<string>;
  /** Stops a reading from a file between two of its batches. */
  signal?: AbortSignal;
  /** An element already in the mass is rewritten from the record (kept as it is otherwise). */
  replace?: boolean;
  /**
   * Prefixes (tablePrefix) of the element tables imported before: a link end
   * named by a value no element is, and with no identifying field, is the
   * element of one of them whose id is that value (its one match).
   */
  endPrefixes?: readonly string[];
  newId?: () => string;
  /**
   * Zone (IANA) the hours of the file's dates are written in, for those with a time and no zone of
   * their own; absent = the system one. A date without a time is a calendar day, whatever the zone.
   */
  timeZone?: string;
}

/** Ids among these that are already in the mass. */
export type Present = (ids: string[]) => Promise<Set<string>>;
/** These elements of the mass as they are (their place on the canvas, their corrections), those found. */
export type RowsOf = (ids: string[]) => Promise<Map<string, ImportedElement & Record<string, unknown>>>;
/** The elements of the mass whose value at `path` (the label, or a property) is one of `values`, per value. */
export type ByValue = (path: string, values: string[]) => Promise<Map<string, { id: string; kind?: string }[]>>;

/** Path a pivot's values are matched on: a property, or the label. */
export const pivotPath = (m: FieldMapping) => (m.pivotMatch?.trim() ? `properties.${m.pivotMatch.trim()}` : 'label');

export interface MassBatch {
  /** Records of the tables this batch comes from (for the progress). */
  records: number;
  elements: ImportedElement[];
  links: ImportedLink[];
  /** Link ends already in the mass before this import, and the tag of their side: given it when they have none (writeMass) */
  retag?: { id: string; kind: string }[];
}

/** State shared by the conversion passes of one import. */
export interface MassContext {
  opts: MassOptions;
  counts: MassCounts;
  /** Elements placed so far (the grid cursor). */
  placed: number;
  /** Island of each link end made by this import, and the members of each island (placeNear). */
  islandOf: Map<string, number>;
  islands: number[];
  /** Where the islands start: under the grid, once the first island is made. */
  islandOrigin: { x: number; y: number } | null;
  /** An island whose centre waits for the other end of the row (placeNear). */
  centreKept: number | null;
  /** Rows of the grid of the import's elements, all tables together: the islands go under (writeMass). */
  gridRows: number;
  /** Element of each pivot value met (pivot tag, value) → id, and the links from records to them, written with the links. */
  pivotOf: Map<string, string>;
  pivotLinks: ImportedLink[];
  /** Box of the elements placed, null while none is. */
  box: { minX: number; minY: number; maxX: number; maxY: number } | null;
  /** Element ids known to be in the mass: written by this import or found there. */
  known: Set<string>;
  /** Of those, the ones found there (in the mass before this import). */
  found: Set<string>;
  /** Link ends found there already asked to take a tag (once each). */
  retagAsked: Set<string>;
  /** Ids named by a link end and found nowhere (counted once each). */
  unmatched: Set<string>;
  /** Link end values naming elements of several earlier tables (counted once each). */
  ambiguous: Set<string>;
  /** Links made from references, written once each (a bulk load refuses an id twice). */
  refLinks: Set<string>;
  newId: () => string;
  /** Values seen per candidate facet (property name), null past FACET_MAX */
  facets: Map<string, Set<string> | null>;
  /** Link ends made by this import with fields of their own: a print of those fields (FNV-1a), to count the rows that differ */
  endPrints: Map<string, number>;
}

export function massContext(opts: MassOptions): MassContext {
  return {
    opts,
    counts: { elements: 0, links: 0, existing: 0, retagged: 0, replaced: 0, unmatchedEnds: 0, skippedLinks: 0, refsNotFound: 0, unreadDates: 0, geo: 0, endConflicts: 0, pivotAmbiguous: 0, pivotNotFound: 0, endAmbiguous: 0 },
    placed: 0,
    islandOf: new Map(),
    islands: [],
    islandOrigin: null,
    centreKept: null,
    gridRows: 0,
    pivotOf: new Map(),
    pivotLinks: [],
    box: null,
    known: new Set(),
    found: new Set(),
    retagAsked: new Set(),
    unmatched: new Set(),
    ambiguous: new Set(),
    refLinks: new Set(),
    facets: new Map(),
    endPrints: new Map(),
    newId: opts.newId ?? (() => crypto.randomUUID()),
  };
}

/** Prefix of the ids of a table's elements: its path, or `root`. */
export function tablePrefix(key: string): string {
  const path = key.slice(key.indexOf(':') + 1);
  return `${path || 'root'}#`;
}

/** Position of the n-th element of the grid. */
export function gridPosition(origin: { x: number; y: number }, cols: number, n: number): { x: number; y: number } {
  return { x: origin.x + (n % cols) * MASS_SPACING, y: origin.y + Math.floor(n / cols) * MASS_SPACING };
}

/** Columns of a near square grid for about `n` elements. */
export function gridCols(n: number): number {
  return Math.max(1, Math.ceil(Math.sqrt(n)));
}


/**
 * Where a new block goes: under everything already on the canvas (the mass
 * and the working graph), left aligned with it; at the origin when the canvas
 * is empty.
 */
export function blockOrigin(...boxes: ({ minX: number; maxY: number } | null)[]): { x: number; y: number } {
  const present = boxes.filter((b): b is { minX: number; maxY: number } => b !== null);
  if (present.length === 0) return { x: 0, y: 0 };
  return {
    x: Math.min(...present.map((b) => b.minX)),
    y: Math.max(...present.map((b) => b.maxY)) + GAP_ROWS * MASS_SPACING,
  };
}

/** The viewport that shows `rect` on a screen of `width` × `height` pixels (React Flow: screen = canvas × zoom + x). */
export function viewportFor(rect: { minX: number; minY: number; maxX: number; maxY: number }, width: number, height: number, minZoom = 0.005): { x: number; y: number; zoom: number } {
  const w = rect.maxX - rect.minX + 2 * MASS_SPACING;
  const h = rect.maxY - rect.minY + 2 * MASS_SPACING;
  // Within the canvas's own zoom limits (`minZoom` to 4), never closer than 1
  const zoom = Math.max(minZoom, Math.min(1, width / w, height / h));
  const cx = (rect.minX + rect.maxX) / 2;
  const cy = (rect.minY + rect.maxY) / 2;
  return { x: width / 2 - cx * zoom, y: height / 2 - cy * zoom, zoom };
}

interface Rule {
  key: string;
  propKey: string;
  target: MappingTarget;
  /** Kept as written (a number searched as an identifier: a support number, a postcode…). */
  asText?: boolean;
}

/**
 * What a field is carried as in mass: its target, or a property for an id
 * named like a reference (isReferenceName: it stays on the element and in the
 * search; any other id is only the element's id).
 */
function carriedTarget(key: string, m: FieldMapping): MappingTarget {
  return m.target === 'id' && isReferenceName(key) ? 'property' : m.target;
}

/** Fields carried as properties, from a table's mapping. */
function propertyRules(mapping: Record<string, FieldMapping>, skip: ReadonlySet<string>, asText: ReadonlySet<string> = new Set()): Rule[] {
  const rules: Rule[] = [];
  for (const [key, m] of Object.entries(mapping)) {
    if (!m?.enabled || skip.has(key)) continue;
    const target = carriedTarget(key, m);
    if (!PROPERTY_TARGETS.has(target)) continue;
    rules.push({ key, propKey: m.propKey.trim() || lastSegment(key), target, ...(asText.has(key) ? { asText: true } : {}) });
  }
  return rules;
}

/** Fields of a table's mapping that give the place on the map, and the system of the lat/lng ones. */
function geoFieldsOf(mapping: Record<string, FieldMapping>): GeoFields {
  const out: GeoFields = {};
  for (const [key, m] of Object.entries(mapping)) {
    if (!m?.enabled || !GEO_TARGETS.has(m.target)) continue;
    const t = m.target as 'lat' | 'lng' | 'latlng';
    if (out[t] === undefined) out[t] = key;
    if ((t === 'lat' || t === 'lng') && m.crs && !out.crs) out.crs = m.crs;
  }
  return out;
}

interface GeoFields { lat?: string; lng?: string; latlng?: string; crs?: CoordCrs }

/** An element's place on the map from its record, as the canvas import reads it; undefined when none. */
export function geoOf(flat: Record<string, unknown>, f: GeoFields): { lat: number; lng: number } | undefined {
  if (f.latlng && !isBlank(flat[f.latlng])) {
    const p = parseLatLngPair(valueToString(flat[f.latlng]));
    if (p) return p;
  }
  if (f.lat && f.lng) {
    const lat = coerceForTarget(flat[f.lat], 'lat');
    const lng = coerceForTarget(flat[f.lng], 'lng');
    if (typeof lat === 'number' && typeof lng === 'number') return coordsToDegrees(lat, lng, f.crs) ?? undefined;
  }
  return undefined;
}

/** A field searchable in the mass: its key in the record and its property. */
export interface SearchableField {
  key: string;
  propKey: string;
}

/**
 * Fields searched with the label: text and integers (identifiers) that tell
 * records apart, read on a sample spread over the table; of a table of links,
 * the fields it puts on its ends (on the elements it makes, a town's code),
 * not those of the links. A field shared by many records (an operator, a status, a technology)
 * is left out: in every record, it would weigh on the index without finding
 * anyone. Left out too: decimals, values that read as dates or coordinates
 * (mapped as plain text: "2023-02-02", "46°10'39''N"), lists of numbers
 * ("0,120,240"), and a property name holding a dot (a path in the engine).
 */
export function searchableFields(table: Pick<MassTable, 'records' | 'mapping' | 'links'>, included: ReadonlySet<string> = new Set()): SearchableField[] {
  const mapping = effectiveMapping(table as MassTable, included);
  const step = Math.max(1, Math.floor(table.records.length / SEARCH_SAMPLE));
  const sample: Record<string, unknown>[] = [];
  for (let i = 0; i < table.records.length && sample.length < SEARCH_SAMPLE; i += step) sample.push(flattenRecord(table.records[i]!));
  const out: SearchableField[] = [];
  for (const [key, m] of Object.entries(mapping)) {
    const target = m ? carriedTarget(key, m) : undefined;
    if (!m?.enabled || (target !== 'property' && target !== 'number')) continue;
    if (table.links && (m.holder ?? 'link') === 'link') continue;
    const propKey = m.propKey.trim() || lastSegment(key);
    if (propKey.includes('.')) continue;
    const values = sample.map((r) => r[key]).filter((v) => !isBlank(v)).map((v) => valueToString(v).trim());
    if (values.length === 0) continue;
    if (m.target === 'number' && !values.every((v) => /^[-+]?\d+$/.test(v))) continue;
    const most = (re: RegExp) => values.filter((v) => re.test(v)).length * 5 >= values.length * 4;
    if (most(NOT_SEARCHED)) continue;
    const distinct = new Set(values).size;
    if (distinct * 50 >= values.length && distinct >= Math.min(50, Math.ceil(values.length / 2))) out.push({ key, propKey });
  }
  return out;
}

/**
 * The field that dates an element table's records on the timeline: the first
 * field mapped as a date (in the mapping's order) whose values differ, read
 * on a sample spread over the table (an export date, the same on every row,
 * dates nothing). Undefined when none.
 */
export function timeFieldOf(table: Pick<MassTable, 'records' | 'mapping' | 'links'>, included: ReadonlySet<string> = new Set()): string | undefined {
  if (table.links) return undefined;
  const mapping = effectiveMapping(table as MassTable, included);
  const step = Math.max(1, Math.floor(table.records.length / SEARCH_SAMPLE));
  const sample: Record<string, unknown>[] = [];
  for (let i = 0; i < table.records.length && sample.length < SEARCH_SAMPLE; i += step) sample.push(flattenRecord(table.records[i]!));
  for (const [key, m] of Object.entries(mapping)) {
    if (!m?.enabled || m.target !== 'date') continue;
    const times = new Set<number>();
    for (const r of sample) {
      const d = isBlank(r[key]) ? null : coerceForTarget(r[key], 'date');
      if (d instanceof Date && Number.isFinite(d.getTime())) times.add(d.getTime());
      if (times.size > 1) return key;
    }
  }
  return undefined;
}

/** Paths of the text index: the label, then the searchable properties (sorted: the same set, the same index). */
export function textPaths(propKeys: Iterable<string>): string[] {
  return ['label', ...[...new Set(propKeys)].sort().map((k) => `properties.${k}`)];
}

/** A property set twice (two fields, one name): both values kept. */
function put(props: Record<string, unknown>, key: string, value: unknown): void {
  if (!(key in props)) props[key] = value;
  else {
    const cur = props[key];
    props[key] = Array.isArray(cur) ? [...cur, value] : [cur, value];
  }
}

/**
 * Properties of a flattened record, with the conversions of the canvas
 * import: dates in ISO 8601 (an unreadable one kept as written, counted),
 * numbers as numbers (or their text), the rest as text. Undefined when none.
 */
export function massProperties(flat: Record<string, unknown>, rules: readonly Rule[], ctx: Pick<MassContext, 'counts' | 'opts'>): Record<string, unknown> | undefined {
  const props: Record<string, unknown> = {};
  for (const r of rules) {
    const raw = flat[r.key];
    // Empty values never make a property (on the canvas neither, whatever "ignore empty values")
    if (isBlank(raw)) continue;
    switch (r.target) {
      case 'source': case 'notes': break; // metadata (massMeta), not properties
      case 'pivot': break; // an element of its own, linked (elementBatches)
      case 'date': {
        const d = lakeDate(raw, ctx.opts.timeZone);
        if (d) put(props, r.propKey, lakeDateText(d));
        else {
          put(props, r.propKey, valueToString(raw));
          ctx.counts.unreadDates++;
        }
        break;
      }
      case 'number': case 'lat': case 'lng': {
        if (r.asText) {
          put(props, r.propKey, valueToString(raw).trim());
          break;
        }
        const n = coerceForTarget(raw, r.target);
        // A value that is no number stays as its text
        put(props, r.propKey, typeof n === 'number' && Number.isFinite(n) ? n : valueToString(raw));
        break;
      }
      case 'country': put(props, r.propKey, coerceForTarget(raw, 'country')); break;
      default: put(props, r.propKey, valueToString(raw));
    }
  }
  return Object.keys(props).length > 0 ? props : undefined;
}

/**
 * Source and notes of a record, as the canvas import makes them: the fields
 * mapped as source joined by « | » (else the import's source), the fields
 * mapped as notes, each named when there are several.
 */
export function massMeta(flat: Record<string, unknown>, rules: readonly Rule[], ctx: Pick<MassContext, 'opts'>): { source?: string; notes?: string } {
  const sources: string[] = [];
  const notes: { key: string; text: string }[] = [];
  const notesFields = rules.filter((r) => r.target === 'notes').length;
  for (const r of rules) {
    if ((r.target !== 'source' && r.target !== 'notes') || isBlank(flat[r.key])) continue;
    const text = valueToString(flat[r.key]).trim();
    if (r.target === 'source') sources.push(text);
    else notes.push({ key: r.propKey, text });
  }
  const source = sources.length > 0 ? sources.join(' | ') : ctx.opts.source?.trim() || undefined;
  const note = notes.map((p) => (notesFields > 1 ? `**${p.key}** : ${p.text}` : p.text)).join('\n\n') || undefined;
  return { ...(source ? { source } : {}), ...(note ? { notes: note } : {}) };
}

/** Column of a DataLake Parquet export telling that the row's date is a calendar day (its UTC midnight), not an instant. */
const DATE_ONLY_COLUMN = 'date_only';

/**
 * A row flagged `date_only` (true) has a calendar day for its date: the
 * UTC date of the timestamp the export wrote, put back as the text
 * "YYYY-MM-DD" a date written without a time is read as. Other rows, and a
 * value that is no timestamp, are left as they are (an instant stays one).
 */
function dayOfFlag(flat: Record<string, unknown>, field: string | undefined): void {
  if (field === undefined || flat[DATE_ONLY_COLUMN] !== true) return;
  const v = flat[field];
  const ms = v instanceof Date ? v.getTime() : typeof v === 'string' && ISO_INSTANT_RE.test(v.trim()) ? Date.parse(v) : typeof v === 'number' ? v : NaN;
  if (Number.isFinite(ms)) flat[field] = dayKeyOf(ms);
}
const ISO_INSTANT_RE = /^\d{4}-\d{2}-\d{2}T/;

/** Field mapped as the record's id, if any. */
function idFieldOf(mapping: Record<string, FieldMapping>): string | undefined {
  return Object.entries(mapping).find(([, m]) => m?.enabled && m.target === 'id')?.[0];
}

/** Table a reference field points into, when that table is imported too. */
function refTableOf(m: FieldMapping | undefined, own: string, included: ReadonlySet<string>): string | undefined {
  if (!m?.enabled || m.target !== 'ref') return undefined;
  const target = m.refSource || own;
  return included.has(target) ? target : undefined;
}

/** A table's mapping, a reference into a table not imported kept as a property (as the canvas import). */
function effectiveMapping(table: MassTable, included: ReadonlySet<string>): Record<string, FieldMapping> {
  return Object.fromEntries(Object.entries(table.mapping).map(([k, m]) => (
    m?.target === 'ref' && m.refSource && !included.has(m.refSource)
      ? [k, { ...m, target: 'property' as const, propKey: m.propKey.trim() || lastSegment(k), refSource: undefined }]
      : [k, m]
  )));
}

/** Side of the cell of an island: room for about 150 members around its first. */
const ISLAND_CELL = 16 * MASS_SPACING;

function grow(ctx: MassContext, p: { x: number; y: number }): { x: number; y: number } {
  const b = ctx.box;
  if (b === null) {
    ctx.box = { minX: p.x, minY: p.y, maxX: p.x, maxY: p.y };
    return p;
  }
  b.minX = Math.min(b.minX, p.x);
  b.minY = Math.min(b.minY, p.y);
  b.maxX = Math.max(b.maxX, p.x);
  b.maxY = Math.max(b.maxY, p.y);
  return p;
}

function place(ctx: MassContext): { x: number; y: number } {
  return grow(ctx, gridPosition(ctx.opts.origin, ctx.opts.cols, ctx.placed++));
}

/**
 * Place of a link end made by this import, `id`: in the island of `near` (the
 * other end of its row) when this import placed it in one, on a spiral around
 * its first member; else the first member of a new island. Islands go on a
 * grid of cells under the grid of the other elements: what is linked is seen
 * together.
 */
function placeNear(ctx: MassContext, id: string, near: string, centreForNear = false): { x: number; y: number } {
  if (ctx.islandOrigin === null) {
    ctx.islandOrigin = { x: ctx.opts.origin.x, y: ctx.opts.origin.y + Math.max(ctx.gridRows, Math.ceil(ctx.placed / ctx.opts.cols)) * MASS_SPACING + ISLAND_CELL / 2 };
  }
  let k = ctx.islandOf.get(near);
  let m: number;
  if (k === undefined) {
    // A new island; with `centreForNear`, its centre is kept for `near`, made right after
    k = ctx.islands.push(0) - 1;
    if (centreForNear) ctx.islands[k] = 1;
  }
  ctx.islandOf.set(id, k);
  if (ctx.centreKept === k) {
    m = 0;
    ctx.centreKept = null;
  } else {
    m = ctx.islands[k]!++;
    if (centreForNear && m === 1) ctx.centreKept = k;
  }
  const cols = Math.max(1, Math.ceil(ctx.opts.cols / 4));
  const cx = ctx.islandOrigin.x + (k % cols) * ISLAND_CELL;
  const cy = ctx.islandOrigin.y + Math.floor(k / cols) * ISLAND_CELL;
  if (m === 0) return grow(ctx, { x: cx, y: cy });
  // Sunflower spiral: about one member per MASS_SPACING²
  const r = MASS_SPACING * (0.6 + 0.6 * Math.sqrt(m));
  const a = m * 2.399963229728653;
  return grow(ctx, { x: Math.round(cx + r * Math.cos(a)), y: Math.round(cy + r * Math.sin(a)) });
}

/** How many records a table imports. */
export const recordCountOf = (t: Pick<MassTable, 'records' | 'count' | 'rows'>): number => (t.rows ? t.count ?? 0 : t.records.length);

/** The records of a table, MASS_BATCH at most at a time: read again from its file, or cut from `records`. */
async function* batchesOf(table: MassTable, signal?: AbortSignal): AsyncGenerator<readonly Record<string, unknown>[]> {
  if (!table.rows) {
    for (let start = 0; start < table.records.length; start += MASS_BATCH) yield table.records.slice(start, start + MASS_BATCH);
    return;
  }
  let held: Record<string, unknown>[] = [];
  for await (const rows of table.rows(signal)) {
    for (const r of rows) {
      held.push(r);
      if (held.length === MASS_BATCH) {
        yield held;
        held = [];
      }
    }
  }
  if (held.length > 0) yield held;
}

/** Of these ids, the ones not known yet that the mass holds; all of them become known. */
async function lookUp(ids: Iterable<string>, ctx: MassContext, present: Present): Promise<Set<string>> {
  const ask = [...new Set(ids)].filter((id) => !ctx.known.has(id));
  if (ask.length === 0) return new Set();
  const found = await present(ask);
  for (const id of found) {
    ctx.known.add(id);
    ctx.found.add(id);
  }
  return found;
}

/**
 * The elements the pivot fields of a batch name, and the links from each
 * record to them (kept in the context, written with the links). Matched on
 * the label (by default): the element of the mass whose id the value is (a
 * link end named by it in another import), else the one element of the
 * pivot's tag whose label it is, else a new element named after it, tagged
 * so; several of that tag and label: none chosen, a new element, counted.
 * Matched on a property (`pivotMatch`): the one element whose property has
 * that value, whatever its tag; none or several: no link, counted.
 */
async function pivotElements(
  flats: readonly Record<string, unknown>[],
  recordIds: readonly (string | null)[],
  pivots: readonly { field: string; tag: string; path: string }[],
  ctx: MassContext,
  present: Present,
  byValue: ByValue,
): Promise<ImportedElement[]> {
  const asked: { record: string; value: string; tag: string; path: string; key: string }[] = [];
  flats.forEach((flat, i) => {
    const record = recordIds[i];
    if (!record) return;
    for (const p of pivots) {
      const raw = flat[p.field];
      for (const v of Array.isArray(raw) ? raw : isBlank(raw) ? [] : [raw]) {
        const value = valueToString(v).trim();
        if (value) asked.push({ record, value, tag: p.tag, path: p.path, key: `${p.tag}\u0000${p.path}\u0000${value}` });
      }
    }
  });
  const seen = new Set<string>();
  const fresh = asked.filter((a) => !ctx.pivotOf.has(a.key) && !seen.has(a.key) && seen.add(a.key));
  // By label: the value as an element's id first (a link end of another import)
  const byLabel = fresh.filter((a) => a.path === 'label');
  const found = await lookUp(byLabel.map((a) => a.value), ctx, present);
  for (const a of byLabel) if (found.has(a.value) || ctx.known.has(a.value)) ctx.pivotOf.set(a.key, a.value);
  // Then by the value at the path, per path
  const matches = new Map<string, Map<string, { id: string; kind?: string }[]>>();
  for (const path of new Set(fresh.filter((a) => !ctx.pivotOf.has(a.key)).map((a) => a.path))) {
    const values = [...new Set(fresh.filter((a) => a.path === path && !ctx.pivotOf.has(a.key)).map((a) => a.value))];
    matches.set(path, await byValue(path, values));
  }
  const created: ImportedElement[] = [];
  for (const a of asked) {
    let id = ctx.pivotOf.get(a.key);
    if (id === undefined) {
      const all = matches.get(a.path)?.get(a.value) ?? [];
      const hits = a.path === 'label' ? all.filter((h) => h.kind === a.tag) : all;
      if (hits.length === 1) id = hits[0]!.id;
      else if (a.path !== 'label') {
        // On a property: only one element is linked
        if (hits.length > 1) ctx.counts.pivotAmbiguous++;
        else ctx.counts.pivotNotFound++;
        ctx.pivotOf.set(a.key, '');
        continue;
      } else {
        if (hits.length > 1) ctx.counts.pivotAmbiguous++;
        id = a.value;
        if (!ctx.known.has(id)) {
          ctx.known.add(id);
          const src = ctx.opts.source?.trim();
          created.push({ id, label: a.value, kind: a.tag, position: placeNear(ctx, id, a.record), ...(src ? { source: src } : {}) });
        }
      }
      ctx.pivotOf.set(a.key, id);
    }
    if (id === '' || id === a.record) continue;
    // One link per pair, the same value twice, or imported again, is one link
    const linkId = `pivot:${a.record}>${id}`;
    if (ctx.refLinks.has(linkId)) continue;
    ctx.refLinks.add(linkId);
    ctx.pivotLinks.push({ id: linkId, fromId: a.record, toId: id, type: a.tag });
  }
  ctx.counts.elements += created.length;
  return created;
}

/**
 * Elements of the element tables, batch by batch: each record an element at
 * the next grid place. `present` tells the ids already in the mass: kept, or
 * with `replace` rewritten in their place and keeping their corrections by
 * hand, the value imported becoming their value of origin (`rowsOf`,
 * keepCorrections, docs/datalake-commun-v1.md §6); records are flattened per
 * batch, never all at once.
 */
export async function* elementBatches(tables: readonly MassTable[], ctx: MassContext, present: Present, rowsOf: RowsOf = async () => new Map(), byValue: ByValue = async () => new Map()): AsyncGenerator<MassBatch> {
  for (const table of tables) {
    if (table.links) continue;
    const mapping = effectiveMapping(table, ctx.opts.included);
    const idField = idFieldOf(mapping);
    const geoFields = geoFieldsOf(mapping);
    const timeField = timeFieldOf(table, ctx.opts.included);
    // The date a `date_only` flag turns into a day: the one dating the elements, else the first mapped as a date
    const dayField = timeField ?? Object.entries(mapping).find(([, m]) => m?.enabled && m.target === 'date')?.[0];
    const searched = new Set(searchableFields(table, ctx.opts.included).map((f) => f.key));
    const rules = propertyRules(mapping, new Set(Object.values(geoFields)), searched);
    // Fields not searched whose values may be few: their values are counted (facets)
    const facetRules = rules.filter((r) => FACET_TARGETS.has(r.target) && !searched.has(r.key) && r.key !== timeField);
    const prefix = tablePrefix(table.key);
    const kind = table.kind?.trim() || undefined;
    // Pivot fields: a shared value becomes an element linked to the record (its tag: the field's name)
    const pivots = Object.entries(mapping).flatMap(([k, m]) => (m?.enabled && m.target === 'pivot' ? [{ field: k, tag: m.propKey.trim() || lastSegment(k), path: pivotPath(m) }] : []));
    for await (const batch of batchesOf(table, ctx.opts.signal)) {
      const flats = batch.map((r) => flattenRecord(r));
      // The element of each record (written, kept or rewritten), for its pivots
      const recordIds: (string | null)[] = flats.map(() => null);
      const wanted = flats.map((f) => {
        const v = idField ? idKey(f[idField]) : '';
        return v ? prefix + v : null;
      });
      const found = await lookUp(wanted.filter((id): id is string => id !== null), ctx, present);
      const kept = ctx.opts.replace && found.size > 0 ? await rowsOf([...found]) : null;
      const taken = new Set<string>();
      const elements: ImportedElement[] = [];
      let replaced = 0;
      flats.forEach((flat, i) => {
        let id = wanted[i];
        const old = id !== null && found.has(id) ? id : null;
        if (old !== null && !kept) {
          ctx.counts.existing++;
          recordIds[i] = old;
          return;
        }
        // An id already taken by this import: a record of its own all the same
        const own = id;
        if (old === null && (id === null || taken.has(id) || ctx.known.has(id))) id = ctx.newId();
        // Rewritten once: a second record of the same id is one of its own
        else if (old !== null && taken.has(old)) id = ctx.newId();
        const replacing = old !== null && id === old;
        // Kept only when it comes from the id field (a duplicate, a link's end may name it): a generated
        // id (randomUUID) is never asked for, and 27 M of them would hold about 2 GB of memory
        if (id === own) {
          taken.add(id!);
          ctx.known.add(id!);
        }
        const label = applyTemplate(table.labelTemplate, flat) || (idField ? valueToString(flat[idField]).trim() : '') || ctx.opts.noLabel;
        // A replaced element stays where it was on the canvas
        const el: ImportedElement = { id: id!, label, position: (replacing ? kept!.get(old)?.position : undefined) ?? place(ctx) };
        if (replacing) replaced++;
        const geo = geoOf(flat, geoFields);
        if (geo) {
          el.geo = geo;
          ctx.counts.geo++;
        }
        dayOfFlag(flat, dayField);
        if (timeField !== undefined && !isBlank(flat[timeField])) {
          const d = lakeDate(flat[timeField], ctx.opts.timeZone);
          if (d) {
            el.t = lakeDateTime(d);
            // A date written without a time: marked as a day beside its time field
            if ('day' in d) el[ELEMENT_DAY_FIELD] = true;
          }
        }
        if (kind) el.kind = kind;
        recordIds[i] = id!;
        Object.assign(el, massMeta(flat, rules, ctx));
        const properties = massProperties(flat, rules, ctx);
        if (properties) el.properties = properties;
        const was = replacing ? kept!.get(old) : undefined;
        for (const r of facetRules) {
          const seen = ctx.facets.get(r.propKey);
          if (seen === null || isBlank(flat[r.key])) continue;
          const values = seen ?? new Set<string>();
          values.add(valueToString(flat[r.key]).trim());
          ctx.facets.set(r.propKey, values.size > FACET_MAX ? null : values);
        }
        // Replaced: what was corrected by hand stays corrected
        elements.push(was ? (keepCorrections(was as Doc, el as unknown as Doc, el as unknown as Doc, false) as unknown as ImportedElement) : el);
      });
      ctx.counts.elements += elements.length - replaced;
      ctx.counts.replaced += replaced;
      if (pivots.length > 0) elements.push(...(await pivotElements(flats, recordIds, pivots, ctx, present, byValue)));
      yield { records: flats.length, elements, links: [] };
    }
  }
}

/**
 * Id of a link end named by its value and identifying fields (endIdentityKey),
 * joined by « · » rather than an invisible separator: it is shown as the
 * DataLake property of the element copied into the graph.
 */
const endKey = (value: string, flat: Record<string, unknown>, fields: readonly string[]) => endIdentityKey(value, flat, fields).replaceAll('\u001f', ' · ');

/** A link end named by value: the element of that name, created when the mass has none. */
/** Fields of a row going on a link end (properties, source, notes). */
interface EndData {
  properties?: Record<string, unknown>;
  source?: string;
  notes?: string;
}

/** FNV-1a (32 bits) of a text: a print to compare the fields of two rows, not their content. */
function fnv1a(text: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193) >>> 0;
  return h;
}

/**
 * A link end named by its value (and its identifying fields: `id` from
 * endIdentityKey), made once with the fields the row puts on it. A later row
 * giving it other values is counted, the first kept: an element is written
 * once, never read back during the import.
 */
function byValue(id: string, label: string, kind: string | undefined, ctx: MassContext, created: ImportedElement[], data: EndData | null, near: string, centreForNear = false): string {
  const has = data !== null && (data.properties !== undefined || data.source !== undefined || data.notes !== undefined);
  if (!ctx.known.has(id)) {
    ctx.known.add(id);
    const el: ImportedElement = { id, label, position: placeNear(ctx, id, near, centreForNear) };
    if (kind) el.kind = kind;
    const src = data?.source ?? ctx.opts.source?.trim();
    if (src) el.source = src;
    if (data?.notes) el.notes = data.notes;
    if (data?.properties) el.properties = data.properties;
    created.push(el);
    if (has) ctx.endPrints.set(id, fnv1a(JSON.stringify(data)));
  } else if (has) {
    const print = ctx.endPrints.get(id);
    if (print !== undefined && print !== fnv1a(JSON.stringify(data))) ctx.counts.endConflicts++;
  }
  return id;
}

/**
 * Links, batch by batch, once every element table is written: the rows of the
 * link tables, then the references of the element tables to the ids of
 * others. A link end found nowhere becomes an element named after its value,
 * written in the same batch before the links.
 */
export async function* linkBatches(tables: readonly MassTable[], ctx: MassContext, present: Present): AsyncGenerator<MassBatch> {
  const included = ctx.opts.included;
  // The links to the pivots made with the elements
  for (let i = 0; i < ctx.pivotLinks.length; i += MASS_BATCH) {
    const links = ctx.pivotLinks.slice(i, i + MASS_BATCH);
    ctx.counts.links += links.length;
    yield { records: 0, elements: [], links };
  }
  ctx.pivotLinks = [];
  for (const table of tables) {
    const lk = table.links;
    if (!lk) continue;
    const mapping = effectiveMapping(table, included);
    const own = [lk.fromField, lk.toField, lk.dateField, lk.timeField, lk.endField, lk.endTimeField].filter((k): k is string => !!k);
    // Each field on the link or on one of its ends (holder), as the canvas import
    const held = (h: 'link' | 'from' | 'to') => Object.fromEntries(Object.entries(mapping).filter(([, m]) => (m?.holder ?? 'link') === h));
    const rules = propertyRules(held('link'), new Set(own));
    const endRules = { from: propertyRules(held('from'), new Set(own)), to: propertyRules(held('to'), new Set(own)) };
    // Fields telling apart the elements an end names (homonyms)
    const idFields = { from: endIdentityFields(mapping, 'from'), to: endIdentityFields(mapping, 'to') };
    const endData = (flat: Record<string, unknown>, end: 'from' | 'to'): EndData | null => {
      const r = endRules[end];
      if (r.length === 0) return null;
      const properties = massProperties(flat, r, ctx);
      const meta = massMeta(flat, r, { opts: { ...ctx.opts, source: undefined } });
      return { ...(properties ? { properties } : {}), ...meta };
    };
    const kind = table.kind?.trim() || undefined;
    // Each end its own tag when the mapping gives one, else the table's
    const fromKind = lk.fromTag !== undefined ? lk.fromTag.trim() || undefined : kind;
    const toKind = lk.toTag !== undefined ? lk.toTag.trim() || undefined : kind;
    const fromTable = refTableOf(mapping[lk.fromField], table.key, included);
    const toTable = refTableOf(mapping[lk.toField], table.key, included);
    // An end by value may be the element of an element table imported before (its id: prefix + value)
    const prefixes = ctx.opts.endPrefixes ?? [];
    const earlier = (side: 'from' | 'to', val: string) => (prefixes.length === 0 || idFields[side].length > 0 ? [] : prefixes.map((p) => p + idKey(val)));
    for await (const batch of batchesOf(table, ctx.opts.signal)) {
      const flats = batch.map((r) => flattenRecord(r));
      // Ends by reference: the element of the other table, looked up once per batch
      const refId = (flat: Record<string, unknown>, field: string, target: string | undefined) => {
        if (!target || target === table.key) return null;
        const v = idKey(flat[field]);
        return v ? tablePrefix(target) + v : null;
      };
      const refs: string[] = [];
      const values: string[] = [];
      for (const flat of flats) {
        for (const [field, target] of [[lk.fromField, fromTable], [lk.toField, toTable]] as const) {
          const r = refId(flat, field, target);
          if (r) refs.push(r);
          const v = valueToString(flat[field]).trim();
          const side = field === lk.fromField ? 'from' : 'to';
          if (v) values.push(endKey(v, flat, idFields[side]), ...earlier(side, v));
        }
      }
      await lookUp([...refs, ...values], ctx, present);
      const elements: ImportedElement[] = [];
      const links: ImportedLink[] = [];
      const retag: { id: string; kind: string }[] = [];
      for (const flat of flats) {
        const fromVal = valueToString(flat[lk.fromField]).trim();
        const toVal = valueToString(flat[lk.toField]).trim();
        if (!fromVal || !toVal) {
          ctx.counts.skippedLinks++;
          continue;
        }
        // Each end: the element of another table it names, or one named by its value
        const endOf = (side: 'from' | 'to', field: string, target: string | undefined, val: string): { id: string; byValue: boolean } => {
          const r = refId(flat, field, target);
          if (r && ctx.known.has(r)) return { id: r, byValue: false };
          if (r && !ctx.unmatched.has(r)) {
            ctx.unmatched.add(r);
            ctx.counts.unmatchedEnds++;
          }
          const key = endKey(val, flat, idFields[side]);
          if (!ctx.known.has(key)) {
            const hits = earlier(side, val).filter((id) => ctx.known.has(id));
            if (hits.length === 1) return { id: hits[0]!, byValue: false };
            if (hits.length > 1 && !ctx.ambiguous.has(key)) {
              ctx.ambiguous.add(key);
              ctx.counts.endAmbiguous++;
            }
          }
          return { id: key, byValue: true };
        };
        const f = endOf('from', lk.fromField, fromTable, fromVal);
        const to = endOf('to', lk.toField, toTable, toVal);
        // An end made here goes in the island of the other end (placeNear)
        // Both new: the centre of their island is kept for the second end (the one rows share, a town)
        const bothNew = f.byValue && to.byValue && !ctx.known.has(f.id) && !ctx.known.has(to.id);
        const fromId = f.byValue ? byValue(f.id, fromVal, fromKind, ctx, elements, endData(flat, 'from'), to.id, bothNew) : f.id;
        const toId = to.byValue ? byValue(to.id, toVal, toKind, ctx, elements, endData(flat, 'to'), fromId) : to.id;
        // An end that was in the mass before: given the tag of its side if it has none (read and written by writeMass)
        for (const [id, k] of [[fromId, fromKind], [toId, toKind]] as const) {
          if (k && ctx.found.has(id) && !ctx.retagAsked.has(id)) {
            ctx.retagAsked.add(id);
            retag.push({ id, kind: k });
          }
        }
        const link: ImportedLink = { id: ctx.newId(), fromId, toId };
        if (!lk.timeField && !lk.endField) dayOfFlag(flat, lk.dateField);
        const { range, unread } = linkDates(flat, lk.timeZone || !ctx.opts.timeZone ? lk : { ...lk, timeZone: ctx.opts.timeZone });
        if (range?.start) {
          // A date written without a time is a calendar day (its day stamp), whatever the zone
          const day = !lk.timeField && !lk.endField ? lakeDate(flat[lk.dateField!], ctx.opts.timeZone) : null;
          const stamp = day && 'day' in day ? lakeDateTime(day) : NaN;
          if (Number.isFinite(stamp)) {
            link.at = link.t = stamp;
            link[LINK_DAY_FIELD] = true;
          } else link.at = link.t = Math.round(range.start.getTime());
        }
        const type = applyTemplate(table.labelTemplate, flat) || kind;
        if (type) link.type = type;
        Object.assign(link, massMeta(flat, rules, ctx));
        const properties = massProperties(flat, rules, ctx) ?? {};
        if (unread && lk.dateField) {
          put(properties, lastSegment(lk.dateField), valueToString(flat[lk.dateField]));
          ctx.counts.unreadDates++;
        }
        if (Object.keys(properties).length > 0) link.properties = properties;
        links.push(link);
      }
      ctx.counts.elements += elements.length;
      ctx.counts.links += links.length;
      yield { records: flats.length, elements, links, ...(retag.length > 0 ? { retag } : {}) };
    }
  }

  // References of element tables: a link from the record's element to each element it names
  // (a record repeating an id links from the first element of that id)
  for (const table of tables) {
    if (table.links) continue;
    const mapping = effectiveMapping(table, included);
    const refFields = Object.entries(mapping).flatMap(([k, m]) => {
      const target = refTableOf(m, table.key, included);
      return target ? [{ field: k, target, label: m.propKey.trim() || undefined }] : [];
    });
    if (refFields.length === 0) continue;
    const idField = idFieldOf(mapping);
    if (!idField) continue;
    const prefix = tablePrefix(table.key);
    for await (const batch of batchesOf(table, ctx.opts.signal)) {
      const flats = batch.map((r) => flattenRecord(r));
      const pairs: { from: string; to: string; label?: string }[] = [];
      for (const flat of flats) {
        const own = idKey(flat[idField]);
        if (!own) continue;
        for (const rf of refFields) {
          const raw = flat[rf.field];
          for (const v of Array.isArray(raw) ? raw : isBlank(raw) ? [] : [raw]) {
            const k = idKey(v);
            if (k) pairs.push({ from: prefix + own, to: tablePrefix(rf.target) + k, label: rf.label });
          }
        }
      }
      await lookUp(pairs.map((p) => p.to), ctx, present);
      const links: ImportedLink[] = [];
      for (const p of pairs) {
        if (p.from === p.to) continue;
        if (!ctx.known.has(p.to)) {
          ctx.counts.refsNotFound++;
          continue;
        }
        // One id per pair: the same reference twice, or imported again, is one link
        const id = `ref:${p.from}>${p.to}`;
        if (ctx.refLinks.has(id)) continue;
        ctx.refLinks.add(id);
        const link: ImportedLink = { id, fromId: p.from, toId: p.to };
        if (p.label) link.type = p.label;
        links.push(link);
      }
      ctx.counts.links += links.length;
      yield { records: flats.length, elements: [], links };
    }
  }
}

// ---------- writing into the dossier's base ----------

export type MassBase = Pick<NeuroneDBHandle, 'ensureCollection' | 'ensurePointIndex' | 'ensureTextIndex' | 'ensureIndex' | 'dropIndex' | 'bulkLoad' | 'putMany' | 'writeMany' | 'getMany' | 'scan' | 'query' | 'gridCount' | 'stats' | 'collections'>;

/**
 * The facets of the mass after an import: those it had, with the values seen
 * now; a field past FACET_MAX values, or searched by the text index now, is
 * no facet (`searched`: property names in the text index).
 */
export async function saveFacets(base: Pick<MassBase, 'ensureCollection' | 'getMany' | 'putMany'>, seen: ReadonlyMap<string, Set<string> | null>, searched: ReadonlySet<string>): Promise<void> {
  await base.ensureCollection(IMPORTED_META);
  const [doc] = await base.getMany(IMPORTED_META, [FACETS_DOC]);
  const had = ((doc as unknown as ImportedFacets | null)?.fields ?? {}) as Record<string, string[] | null>;
  const fields: Record<string, string[]> = {};
  for (const key of new Set([...Object.keys(had), ...seen.keys()])) {
    if (searched.has(key)) continue;
    const now = seen.get(key);
    if (now === null || (seen.has(key) && now === undefined)) continue;
    const values = new Set([...(had[key] ?? []), ...(now ?? [])]);
    if (values.size > 0 && values.size <= FACET_MAX) fields[key] = [...values].sort();
  }
  await base.putMany(IMPORTED_META, [{ id: FACETS_DOC, fields } as never]);
}

/**
 * The text index of the mass over the label and `propKeys`, with those it
 * already searched: declared when new, redeclared (rebuilt over the mass
 * already there) when the import brings fields it did not search. True when
 * it was rebuilt.
 */
export async function ensureMassText(base: Pick<MassBase, 'collections' | 'ensureTextIndex' | 'dropIndex'>, propKeys: Iterable<string>, onRebuild: () => void = () => {}): Promise<boolean> {
  const info = (await base.collections()).find((c) => c.name === IMPORTED_ELEMENTS);
  const spec = info?.indexes.find((x) => x.kind === 'text' && x.name === IMPORTED_TEXT) as { paths: string[] } | undefined;
  const had = (spec?.paths ?? []).filter((p) => p.startsWith('properties.')).map((p) => p.slice('properties.'.length));
  const paths = textPaths([...had, ...propKeys]);
  if (spec && spec.paths.length === paths.length && spec.paths.every((p, i) => p === paths[i])) return false;
  if (spec) {
    onRebuild();
    await base.dropIndex(IMPORTED_ELEMENTS, IMPORTED_TEXT, { kind: 'text' });
  }
  await base.ensureTextIndex(IMPORTED_ELEMENTS, IMPORTED_TEXT, paths);
  return spec !== undefined;
}

/** Half side of the area searched for the mass already there: points beyond it are not seen. */
const EXTENT = 1e9;
/** Bands of each pass of the extent search (two passes: about 120 units precise over ±1e9). */
const BANDS = 4096;

/**
 * The mass's left edge and bottom (minX, maxY), from point counts only
 * (gridCount), never reading it: null when it is empty. Each edge found to
 * within a cell of two passes of BANDS bands, rounded outward.
 */
export async function massExtent(base: Pick<NeuroneDBHandle, 'gridCount'>): Promise<{ minX: number; maxY: number } | null> {
  const all = { minX: -EXTENT, minY: -EXTENT, maxX: EXTENT, maxY: EXTENT };
  const count = (rect: typeof all, cols: number, rows: number) => base.gridCount(IMPORTED_ELEMENTS, CANVAS_INDEX, rect, { cols, rows });
  const first = await count(all, 1, BANDS);
  if (first.total === 0) return null;
  // Bottom: the last band holding a point, then the last band within it
  const last = (counts: Uint32Array) => {
    for (let i = counts.length - 1; i >= 0; i--) if (counts[i]! > 0) return i;
    return -1;
  };
  const firstOf = (counts: Uint32Array) => counts.findIndex((n) => n > 0);
  const h1 = (all.maxY - all.minY) / BANDS;
  const yBand = { ...all, minY: all.minY + last(first.counts) * h1, maxY: all.minY + (last(first.counts) + 1) * h1 };
  const h2 = (yBand.maxY - yBand.minY) / BANDS;
  const maxY = yBand.minY + (last((await count(yBand, 1, BANDS)).counts) + 1) * h2;
  // Left edge: the first column holding a point, then the first within it
  const w1 = (all.maxX - all.minX) / BANDS;
  const c1 = firstOf((await count(all, BANDS, 1)).counts);
  const xBand = { ...all, minX: all.minX + c1 * w1, maxX: all.minX + (c1 + 1) * w1 };
  const w2 = (xBand.maxX - xBand.minX) / BANDS;
  const minX = xBand.minX + firstOf((await count(xBand, BANDS, 1)).counts) * w2;
  return { minX: Math.floor(minX), maxY: Math.ceil(maxY) };
}

/** The document of IMPORTED_META listing the tags of the DataLake's elements. */
export const TAGS_DOC = 'tags';

/** Adds tags to the DataLake's list (TAGS_DOC). */
export async function saveTags(base: Pick<MassBase, 'getMany' | 'putMany' | 'ensureCollection'>, tags: readonly string[]): Promise<void> {
  if (tags.length === 0) return;
  await base.ensureCollection(IMPORTED_META);
  const [doc] = await base.getMany(IMPORTED_META, [TAGS_DOC]).catch(() => [null]);
  const known = Array.isArray((doc as { list?: unknown } | null)?.list) ? ((doc as unknown as { list: string[] }).list) : [];
  const list = [...new Set([...known, ...tags])].sort((a, b) => a.localeCompare(b));
  if (list.length !== known.length) await base.putMany(IMPORTED_META, [{ id: TAGS_DOC, list } as never]);
}

/** The document of IMPORTED_META listing the prefixes (tablePrefix) of the element tables imported with an id. */
export const ELEMENT_TABLES_DOC = 'elementTables';

/** The prefixes of the element tables imported before (ELEMENT_TABLES_DOC). */
export async function readElementTables(base: Pick<MassBase, 'getMany'>): Promise<string[]> {
  const [doc] = await base.getMany(IMPORTED_META, [ELEMENT_TABLES_DOC]).catch(() => [null]);
  const list = (doc as { list?: unknown } | null)?.list;
  return Array.isArray(list) ? list.filter((p): p is string => typeof p === 'string') : [];
}

/** Adds prefixes to the DataLake's list of element tables (ELEMENT_TABLES_DOC). */
export async function saveElementTables(base: Pick<MassBase, 'getMany' | 'putMany' | 'ensureCollection'>, prefixes: readonly string[]): Promise<void> {
  if (prefixes.length === 0) return;
  await base.ensureCollection(IMPORTED_META);
  const known = await readElementTables(base);
  const list = [...new Set([...known, ...prefixes])].sort();
  if (list.length !== known.length) await base.putMany(IMPORTED_META, [{ id: ELEMENT_TABLES_DOC, list } as never]);
}

/** Where documents of one collection go: a bulk load when it is empty, else writes by batch. */
export interface Sink {
  /** A bulk load: what it took is not readable before `finish`. */
  bulk: boolean;
  /** `onStep`: where the engine stands when a batch completes a segment, written then */
  add(docs: object[], onStep?: (s: FinishStep) => void): Promise<void>;
  /** `onStep`: where the engine stands in a long validation (a bulk load in several batches) */
  finish(onStep?: (s: FinishStep) => void): Promise<void>;
  abort(): Promise<void>;
}

export async function sinkFor(base: MassBase, collection: string, edges: typeof IMPORTED_EDGES | null): Promise<Sink> {
  const stats = await base.stats();
  const docs = stats.collections[collection]?.docs ?? 0;
  const known = (await base.collections()).some((c) => c.name === collection);
  if (!known || docs === 0) {
    try {
      const load = await base.bulkLoad(collection, edges ? { edges } : undefined);
      return {
        bulk: true,
        add: (d, onStep) => load.add(d as never, onStep ? { onProgress: onStep } : undefined),
        finish: async (onStep) => void (await load.commit(onStep ? { onProgress: onStep } : undefined)),
        abort: () => load.abort(),
      };
    } catch (err) {
      // Emptied by deletions but not compacted: written by batches below
      if ((err as { code?: string })?.code !== 'INVALID') throw err;
    }
  }
  return {
    bulk: false,
    add: (d) => base.putMany(collection, d as never),
    finish: async () => {},
    abort: async () => {},
  };
}

export type MassPhase = 'index' | 'elements' | 'finishing' | 'links' | 'done';
/** What the finishing phase is doing, from the engine (FinishStep); for the links, `links` is true. */
export type MassFinishDetail = FinishStep & { links: boolean };

export interface MassResult {
  counts: MassCounts;
  /** Rectangle of the new elements on the canvas, null when none was placed. */
  rect: { minX: number; minY: number; maxX: number; maxY: number } | null;
  /** The storage filled up during the final merge of a bulk load: all rows are in, in more segments (slower reads). */
  mergeIncomplete?: true;
}

/** Raised when an import is cancelled (MassOptions' signal) while its elements are written. */
export class MassCancelled extends Error {
  constructor() {
    super('cancelled');
    this.name = 'MassCancelled';
  }
}

/** The storage used and allowed for the site, for the room check of a load; null where it is not told. */
export type StorageGauge = () => Promise<{ usage: number; quota: number } | null>;

const browserGauge: StorageGauge = async () => {
  try {
    const e = typeof navigator === 'undefined' ? undefined : await navigator.storage?.estimate?.();
    return e && typeof e.usage === 'number' && typeof e.quota === 'number' && e.quota > 0 ? { usage: e.usage, quota: e.quota } : null;
  } catch {
    return null;
  }
};

/**
 * Raised when the rows still to load into an empty DataLake, and its final merge, will not fit in the
 * storage left: the load is dropped whole (nothing written). `code`, `neededBytes` and `freeBytes` as an
 * engine's refused copy (storageErrorText says them).
 */
export class MassNoRoom extends Error {
  readonly code = 'QUOTA';
  readonly neededBytes: number;
  readonly freeBytes: number;
  constructor(neededBytes: number, freeBytes: number) {
    super(`No room: ${neededBytes} bytes needed, ${freeBytes} free`);
    this.name = 'MassNoRoom';
    this.neededBytes = neededBytes;
    this.freeBytes = freeBytes;
  }
}

/** Rows written before the room is first measured, then between two measures. */
const ROOM_FIRST = 50_000;
/** Element batches sent to the engine and not yet taken: one written while the next is made. */
const MASS_INFLIGHT = 2;
const ROOM_EVERY = 1_000_000;
/**
 * Rows the engine merges at once at the end of a bulk load (its `mergeMaxDocs`, by default): the room
 * a merge takes on top of what is written, its sources being removed only once it is published.
 */
const MERGE_ROWS = 1_000_000;

/**
 * Room check of a bulk load: the bytes a row takes, measured on what is written so far, times the
 * rows still to come, plus one merge; MassNoRoom when that passes the storage left (a tenth kept aside).
 */
function roomWatch(gauge: StorageGauge, total: number, persist: () => Promise<boolean> = ensurePersistence) {
  let start: number | null = null;
  let next = ROOM_FIRST;
  const due = (rows: number) => start !== null && rows >= next && rows < total;
  return {
    async begin(): Promise<void> {
      start = (await gauge())?.usage ?? null;
    },
    /** Whether the room is to be measured once `rows` are written. */
    due,
    /** Measured with `done` rows written and nothing on its way (bytes per row from what is on disk). */
    async check(done: number): Promise<void> {
      if (start === null || !due(done)) return;
      next = done + ROOM_EVERY;
      const now = await gauge();
      if (now === null || now.usage <= start) return;
      const perRow = (now.usage - start) / done;
      const needed = Math.ceil(perRow * (total - done + Math.min(total, MERGE_ROWS)));
      const fits = (q: { usage: number; quota: number }) => needed <= 0.9 * Math.max(0, q.quota - q.usage);
      if (fits(now)) return;
      // Short of room: the answer to the persistent storage (a larger quota) awaited only now, then measured again
      const later = (await persist()) ? await gauge() : null;
      if (later !== null && fits(later)) return;
      const last = later ?? now;
      throw new MassNoRoom(Math.ceil(perRow * (total + Math.min(total, MERGE_ROWS))), Math.max(0, last.quota - start));
    },
  };
}

/** Hands the tab back between batches, so that the page paints and answers. */
export const breathe = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

/**
 * The collection of the DataLake's elements and its indexes, declared before
 * any write: its places on the canvas, the map and the timeline (point
 * indexes; a document without the fields is in none of them), and the text
 * index over the label and `propKeys` (ensureMassText: rebuilt when they are
 * new, `onRebuild` called first). Shared by every writer of the DataLake.
 */
export async function prepareMassElements(base: MassBase, propKeys: Iterable<string>, onRebuild: () => void = () => {}): Promise<void> {
  requestPersistence();
  await base.ensureCollection(IMPORTED_ELEMENTS);
  await base.ensurePointIndex(IMPORTED_ELEMENTS, CANVAS_INDEX, { x: 'position.x', y: 'position.y' });
  await base.ensurePointIndex(IMPORTED_ELEMENTS, GEO_INDEX, GEO_FIELDS);
  await base.ensurePointIndex(IMPORTED_ELEMENTS, TIME_INDEX, TIME_FIELDS);
  await ensureMassText(base, propKeys, onRebuild);
}

/**
 * The collection of the DataLake's links (an edge collection, IMPORTED_EDGES)
 * and its time index, declared first: an empty collection is then loaded in
 * bulk with it.
 */
export async function prepareMassLinks(base: MassBase): Promise<void> {
  await base.ensureCollection(IMPORTED_LINKS, { edges: IMPORTED_EDGES });
  await base.ensurePointIndex(IMPORTED_LINKS, TIME_INDEX, TIME_FIELDS);
}

/**
 * The statistics of a referential's rows, written once they are all in: those `acc` counted when it saw
 * them all (its total is the base's), else by a scan. Cancelled during the scan: MassCancelled, the rows
 * stay and their statistics stay stale (the writes marked them). A failure of the scan alone fails no import.
 */
async function writeStats(base: MassBase, acc: StatsAccumulator | null, signal: AbortSignal | undefined, onProgress: (done: number, total: number) => void): Promise<void> {
  try {
    const docs = (await base.stats()).collections[IMPORTED_ELEMENTS]?.docs ?? 0;
    if (acc !== null && acc.total === docs) await saveStats(base, acc);
    else await computeStatsIn(base, { ...(signal ? { signal } : {}), onProgress });
  } catch (err) {
    if (signal?.aborted || (err as { name?: string })?.name === 'AbortError') throw new MassCancelled();
    console.warn('[ZN] DataLake statistics not written', err);
  }
}

/**
 * Writes the tables into the base's imported mass: the element tables (in
 * bulk into an empty collection, by batches otherwise), then the links and
 * the ends they create. The new block goes under what the canvas already
 * shows (`avoid`: the working graph's box). `onProgress` after each batch:
 * the phase and the records done out of `total`.
 */
export async function writeMass(
  base: MassBase,
  tables: readonly MassTable[],
  opts: Omit<MassOptions, 'origin' | 'cols'> & {
    avoid?: { minX: number; maxY: number } | null;
    /**
     * A referential's base: its statistics (dataLakeStats.ts) are written at the end, counted as the rows go into
     * an empty DataLake, else (or if the count does not match the base's) by a scan of the whole.
     */
    stats?: boolean;
    /** The storage used and allowed, for the room check of a bulk load (the browser's by default; tests give theirs). */
    gauge?: StorageGauge;
  },
  onProgress: (phase: MassPhase, done: number, total: number, detail?: MassFinishDetail) => void = () => {},
): Promise<MassResult> {
  // The search over the new fields too: rebuilt over the mass already there (the form shows it)
  await prepareMassElements(base, tables.flatMap((t) => searchableFields(t, opts.included).map((f) => f.propKey)), () => onProgress('index', 0, 0));
  // Every record once, and the element tables with references a second time (their links)
  const hasRefs = (t: MassTable) => !t.links && Object.values(t.mapping).some((m) => m?.enabled && m.target === 'ref');
  const total = tables.reduce((n, t) => n + recordCountOf(t) * (hasRefs(t) ? 2 : 1), 0);
  const origin = blockOrigin(await massExtent(base), opts.avoid ?? null);
  const records = tables.reduce((n, t) => n + recordCountOf(t), 0);
  // The element tables of earlier imports: a link end by value may be one of their elements
  const endPrefixes = opts.endPrefixes ?? (await readElementTables(base));
  const ctx = massContext({ ...opts, endPrefixes, origin, cols: gridCols(records) });
  ctx.gridRows = Math.ceil(records / ctx.opts.cols);
  // Pivots: elements of the mass found again by their label or a property (their indexes, declared once)
  const pivotPaths = new Set(tables.flatMap((t) => (t.links ? [] : Object.values(effectiveMapping(t, opts.included)).flatMap((m) => (m?.enabled && m.target === 'pivot' ? [pivotPath(m)] : [])))));
  for (const path of pivotPaths) await base.ensureIndex(IMPORTED_ELEMENTS, path);
  const own = tables.map((t) => tablePrefix(t.key));
  const byValue: ByValue = async (path, values) => {
    const out = new Map<string, { id: string; kind?: string }[]>();
    const wanted = new Set(values);
    // A number in the mass matches its text here (a code imported as a number)
    const asked = [...new Set(values.flatMap((v) => (/^-?\d+(\.\d+)?$/.test(v) ? [v, Number(v)] : [v])))];
    const parts = path.split('.');
    for (let i = 0; i < asked.length; i += 1000) {
      const r = await base.query(IMPORTED_ELEMENTS, { path, op: 'in', value: asked.slice(i, i + 1000) }, { limit: 100_000, indexOnly: true });
      for (let j = 0; j < r.ids.length; j += 1000) {
        for (const d of await base.getMany(IMPORTED_ELEMENTS, r.ids.slice(j, j + 1000))) {
          const e = d as unknown as (ImportedElement & Record<string, unknown>) | null;
          // The records of this import's tables are no pivot
          if (!e || own.some((p) => e.id.startsWith(p))) continue;
          let v: unknown = e;
          for (const k of parts) v = v && typeof v === 'object' ? (v as Record<string, unknown>)[k] : undefined;
          const key = valueToString(v).trim();
          if (!wanted.has(key)) continue;
          (out.get(key) ?? out.set(key, []).get(key)!).push({ id: e.id, ...(e.kind ? { kind: e.kind } : {}) });
        }
      }
    }
    return out;
  };
  const present: Present = async (ids) => {
    const found = new Set<string>();
    for (let i = 0; i < ids.length; i += 100_000) {
      const chunk = ids.slice(i, i + 100_000);
      const r = await base.query(IMPORTED_ELEMENTS, { path: 'id', op: 'in', value: chunk }, { limit: 100_000 });
      for (const id of r.ids) found.add(id);
    }
    return found;
  };
  const rowsOf: RowsOf = async (ids) => {
    const docs = await base.getMany(IMPORTED_ELEMENTS, ids);
    const out = new Map<string, ImportedElement & Record<string, unknown>>();
    docs.forEach((d, i) => {
      if (d) out.set(ids[i]!, d as unknown as ImportedElement & Record<string, unknown>);
    });
    return out;
  };
  /** Every element written takes the time of its batch (REV_FIELD): a referential's copies are checked again (§7) */
  const stamped = <T>(docs: T[]): T[] => {
    const now = Date.now();
    for (const d of docs) (d as ImportedElement)[REV_FIELD] = now;
    return docs;
  };
  let done = 0;
  onProgress('elements', 0, total);

  const elements = await sinkFor(base, IMPORTED_ELEMENTS, null);
  // The rows of an empty DataLake all go through here: counted as they go (anything else: scanned at the end)
  const acc = opts.stats && elements.bulk ? new StatsAccumulator() : null;
  // A bulk load is published only at its end: its room checked as it goes, so that a load that cannot
  // fit stops early instead of after hours. The persistent storage is asked at its start (not awaited:
  // a prompt left unanswered would hold the import); its answer is awaited only when room is short.
  const room = elements.bulk ? roomWatch(opts.gauge ?? browserGauge, records) : null;
  await room?.begin();
  // Storage full during the final merge of a bulk load: the load is published (the engine says so),
  // only partly merged; its rows are kept and the import goes on (`mergeIncomplete`)
  let mergeIncomplete = false;
  const inflight: Promise<void>[] = [];
  let chain: Promise<void> = Promise.resolve();
  let sentRows = 0;
  try {
    // Loading an empty collection: nothing to look up there (duplicates are told by `known`)
    for await (const batch of elementBatches(tables, ctx, elements.bulk ? async () => new Set() : present, rowsOf, elements.bulk ? undefined : byValue)) {
      // Sent without waiting: the next batch is made while the engine writes this one; `done` counts the
      // batches it has taken
      const records = batch.records;
      const els = batch.elements.length > 0 ? stamped(batch.elements) : null;
      // One after the other whatever the base (a base in this thread takes no two loads' batches at once);
      // after a failure, the batches behind it are not sent
      const sent = chain.then(() => (els ? elements.add(els, (step) => onProgress('elements', Math.min(done, total), total, { ...step, links: false })) : undefined));
      chain = sent;
      const taken = sent.then(() => {
        done += records;
        onProgress('elements', Math.min(done, total), total);
      });
      taken.catch(() => {}); // told when awaited below
      inflight.push(taken);
      if (acc) for (const d of batch.elements) acc.add(d as unknown as Record<string, unknown>);
      if (inflight.length >= MASS_INFLIGHT) await inflight.shift();
      await breathe();
      // Cancelled between two batches: a bulk load is dropped whole (nothing written), batches written stay
      if (opts.signal?.aborted) throw new MassCancelled();
      sentRows += records;
      if (room?.due(sentRows)) {
        // Measured with nothing on its way: a batch the engine is still writing would count bytes, not rows
        while (inflight.length > 0) await inflight.shift();
        await room.check(done);
      }
    }
    while (inflight.length > 0) await inflight.shift();
    onProgress('finishing', Math.min(done, total), total);
    try {
      await elements.finish((step) => onProgress('finishing', Math.min(done, total), total, { ...step, links: false }));
    } catch (err) {
      const e = err as { code?: string; info?: { committed?: boolean } } | null;
      if (e?.code !== 'QUOTA' || e.info?.committed !== true) throw err;
      console.warn('[ZN] DataLake loaded, its final merge stopped (storage full)', err);
      mergeIncomplete = true;
    }
  } catch (err) {
    // The batches still on their way to the engine end first (taken or failed), then the load is dropped
    await Promise.allSettled(inflight);
    await elements.abort().catch(() => {});
    // Cancelled while a file was read: the reading's own error says no more
    throw opts.signal?.aborted ? new MassCancelled() : err;
  }

  const needsLinks = ctx.pivotLinks.length > 0 || tables.some((t) => t.links || Object.values(t.mapping).some((m) => m?.enabled && m.target === 'ref'));
  if (needsLinks) {
    await prepareMassLinks(base);
    const links = await sinkFor(base, IMPORTED_LINKS, IMPORTED_EDGES);
    try {
      for await (const batch of linkBatches(tables, ctx, present)) {
        // The ends first: a link never names an element the mass lacks
        if (batch.elements.length > 0) {
          await base.putMany(IMPORTED_ELEMENTS, stamped(batch.elements) as never);
          if (acc) for (const d of batch.elements) acc.add(d as unknown as Record<string, unknown>);
        }
        // Ends that were there before, without a tag: their side's tag (a tag of their own is kept)
        if (batch.retag) {
          const docs = await base.getMany(IMPORTED_ELEMENTS, batch.retag.map((r) => r.id));
          const tagged = batch.retag.flatMap((r, i) => {
            const d = docs[i] as (ImportedElement & Record<string, unknown>) | null | undefined;
            return d && (typeof d.kind !== 'string' || d.kind.trim() === '') ? [{ ...d, kind: r.kind }] : [];
          });
          if (tagged.length > 0) {
            await base.putMany(IMPORTED_ELEMENTS, stamped(tagged) as never);
            ctx.counts.retagged += tagged.length;
          }
        }
        if (batch.links.length > 0) await links.add(batch.links);
        done += batch.records;
        onProgress('links', Math.min(done, total), total);
        await breathe();
      }
      onProgress('finishing', total, total);
      await links.finish((step) => onProgress('finishing', total, total, { ...step, links: true }));
    } catch (err) {
      await links.abort().catch(() => {});
      throw opts.signal?.aborted ? new MassCancelled() : err;
    }
  }
  // The facets: the fields with few values, not searched, and their values
  const info = (await base.collections()).find((c) => c.name === IMPORTED_ELEMENTS);
  const text = info?.indexes.find((x) => x.kind === 'text' && x.name === IMPORTED_TEXT) as { paths: string[] } | undefined;
  await saveFacets(base, ctx.facets, new Set((text?.paths ?? []).filter((p) => p.startsWith('properties.')).map((p) => p.slice('properties.'.length))));
  // The tags given at this import, added to those of the DataLake (its whole list, not a sample's): a table's, a link end's
  await saveTags(base, tables.flatMap((t) => [t.kind, t.links?.fromTag, t.links?.toTag].flatMap((k) => (k?.trim() ? [k.trim()] : []))));
  // The element tables whose elements have an id of their own, for the link ends of later imports
  await saveElementTables(base, tables.flatMap((t) => (!t.links && idFieldOf(effectiveMapping(t, opts.included)) ? [tablePrefix(t.key)] : [])));
  if (opts.stats) await writeStats(base, acc, opts.signal, (d, t) => onProgress('finishing', d, t));
  onProgress('done', total, total);
  return { counts: ctx.counts, rect: ctx.box, ...(mergeIncomplete ? { mergeIncomplete } : {}) };
}
