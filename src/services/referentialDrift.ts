import { localMidnightOf } from '../utils/dayStamp';
import type { Element, Property } from '../types';
import { copyUpdate, propertyField, tracesOf, type Doc, type EditField } from './dataLakeEdit';
import { toProperties } from './importedPromotion';
import { IMPORTED_ID_PROPERTY, REFERENTIAL_ID_PROPERTY } from '../db/importedData';

/**
 * A copy of a referential's row compared with its row (docs/datalake-commun-v1.md §7), on the fields a
 * copy takes from its row (importedPromotion, dataLakeRows): label, tag, place, source, notes, and the
 * row's properties along with those a correction removed. A copy changed by hand in the graph differs
 * too; a property of the copy's own, not of its row, is not compared.
 *
 * The tag a correction replaced is the row's value of origin (its trace): after two corrections of the
 * tag, the one between is not known, and stays on a copy made between.
 */

/** A field where a copy differs from its row: the value of each (text, '' for none), and the dossier the row was corrected from. */
export interface FieldDrift {
  field: EditField;
  copy: string;
  row: string;
  dossierId?: string;
}

const text = (v: unknown): string => (typeof v === 'string' ? v : '');

/** A property's value as compared: a date as its instant. */
function valueOf(p: Pick<Property, 'value' | 'type'> | undefined): string {
  if (!p) return '';
  const v = p.value;
  if (v instanceof Date) return Number.isNaN(v.getTime()) ? '' : v.toISOString();
  // A day alone is that calendar day at local midnight (as toProperties makes it), not UTC midnight
  if (typeof v === 'string') {
    const day = localMidnightOf(v);
    if (day) return day.toISOString();
  }
  if (p.type === 'date' && typeof v === 'string') {
    const d = new Date(v);
    return Number.isNaN(d.getTime()) ? v : d.toISOString();
  }
  return v === null || v === undefined ? '' : String(v);
}

const propertiesOf = (doc: Doc): Record<string, unknown> =>
  doc.properties && typeof doc.properties === 'object' && !Array.isArray(doc.properties) ? (doc.properties as Record<string, unknown>) : {};

/** The tag a correction replaced on the row (its value of origin), if any. */
function oldKind(doc: Doc): string {
  return text(tracesOf(doc).kind?.before);
}

const geoText = (g: { lat: number; lng: number } | null): string => (g ? `${g.lat}, ${g.lng}` : '');

function rowGeo(doc: Doc): { lat: number; lng: number } | null {
  const g = doc.geo as { lat?: unknown; lng?: unknown } | undefined;
  return g && typeof g.lat === 'number' && typeof g.lng === 'number' ? { lat: g.lat, lng: g.lng } : null;
}

function copyGeo(el: Pick<Element, 'geo'>): { lat: number; lng: number } | null | 'other' {
  const g = el.geo as { type?: string; lat?: unknown; lng?: unknown } | null | undefined;
  if (!g) return null;
  return g.type === 'point' && typeof g.lat === 'number' && typeof g.lng === 'number' ? { lat: g.lat, lng: g.lng } : 'other';
}

/**
 * The fields where the copy `el` differs from its row `doc`, as a copy is made: label (an empty one is
 * the row's id), tag (the row's among the copy's tags, the one a correction replaced not among them),
 * place, source, notes, and each property of the row or removed from it by a correction.
 */
export function driftOf(el: Pick<Element, 'label' | 'tags' | 'geo' | 'source' | 'notes' | 'properties'>, doc: Doc): FieldDrift[] {
  const traces = tracesOf(doc);
  const out: FieldDrift[] = [];
  const add = (field: EditField, copy: string, row: string) => out.push({ field, copy, row, ...(traces[field]?.dossierId ? { dossierId: traces[field]!.dossierId } : {}) });

  const label = (s: string) => (s === '' ? doc.id : s);
  if (label(el.label ?? '') !== label(text(doc.label))) add('label', el.label ?? '', label(text(doc.label)));

  const kind = text(doc.kind);
  const old = oldKind(doc);
  const stale = old !== '' && old !== kind && el.tags.includes(old);
  if ((kind !== '' && !el.tags.includes(kind)) || stale) add('kind', stale ? old : '', kind);

  const g = rowGeo(doc);
  const c = copyGeo(el);
  const sameGeo = c !== 'other' && (c === null ? g === null : g !== null && c.lat === g.lat && c.lng === g.lng);
  if (!sameGeo) {
    add('geo', c === 'other' ? '…' : geoText(c), geoText(g));
  }

  for (const f of ['source', 'notes'] as const) {
    if ((el[f] ?? '') !== text(doc[f])) add(f, el[f] ?? '', text(doc[f]));
  }

  const values = propertiesOf(doc);
  const keys = new Set([
    ...Object.keys(values),
    ...Object.keys(traces).filter((f) => f.startsWith('properties.')).map((f) => f.slice('properties.'.length)),
  ]);
  for (const key of keys) {
    // A copy's origin, never taken from its row (toProperties): not compared, never touched
    if (key === IMPORTED_ID_PROPERTY || key === REFERENTIAL_ID_PROPERTY) continue;
    const [want] = toProperties({ [key]: values[key] });
    const have = el.properties.find((p) => p.key === key);
    if (valueOf(have) !== valueOf(want)) add(propertyField(key), valueOf(have), valueOf(want));
  }
  return out;
}

/** The copy `el` given its row's values on the fields where it differs: before and after; null when none. */
export function realignUpdate(el: Element, doc: Doc): { before: Partial<Element>; after: Partial<Element> } | null {
  const fields = driftOf(el, doc).map((d) => d.field);
  if (fields.length === 0) return null;
  return copyUpdate(el, { ...doc, kind: oldKind(doc) }, doc, fields);
}


/**
 * Whether a copy is checked against its row: never seen aligned (`alignedAt` 0), or its row written since
 * (`rev`, the instant of its last write); a row without `rev` (written before it existed) only in the
 * first case.
 */
export function needsCheck(alignedAt: number, rev: number | null): boolean {
  return alignedAt === 0 || (rev !== null && rev > alignedAt);
}
