import type { Element, Link, Property } from '../types';
import { parsePropertyDate } from '../utils/dates';

/**
 * Elements and links as a NeuroneDB base stores them: JSON, with the Date
 * values of properties (the element's and its events') written
 * `{ "$date": ISO }`. ZN holds those as Dates (the Y.Doc tags them the same
 * way); plain JSON would turn them into text indistinguishable from a text
 * value, and the engine's query conversions read `{ $date }` as a date. The
 * other dates (date, dateRange, createdAt…) are known by their field: ISO text,
 * rehydrated by the repositories.
 *
 * A text value that ZN reads as a date otherwise than the engine's standard
 * civil reading (a zoned time at exactly 00:00 UTC, which ZN takes as that
 * calendar day) also carries ZN's reading, `asDate: { $date }`: the
 * interpretation stays ZN's, the engine only compares.
 *
 * A country property compares its values as `String(value)` in ZN: a Date
 * there (an odd value, but possible) also carries that text, `asText`.
 */

type Json = Record<string, unknown>;

const DATE_ONLY = /^(\d{4})-(\d{2})-(\d{2})$/;
const WALL_CLOCK = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?/;
const ZONE_SUFFIX = /(?:Z|[+-]\d{2}:?\d{2})$/i;

/** The engine's standard civil reading of a text (planner/values.ts, `civil`), in ms; null when not a date. */
function standardCivil(text: string): number | null {
  const s = text.trim();
  if (s === '') return null;
  const m = WALL_CLOCK.exec(s);
  let d: Date;
  if (m && !ZONE_SUFFIX.test(s)) d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]), Number(m[6] ?? 0));
  else {
    const day = DATE_ONLY.exec(s);
    d = day ? new Date(Number(day[1]), Number(day[2]) - 1, Number(day[3])) : new Date(s);
  }
  return Number.isNaN(d.getTime()) ? null : d.getTime();
}

/** ZN's reading of a text as a date, beside it when it differs from the standard civil reading. */
function withReading<T extends Json>(p: T, text: string): T {
  const zn = parsePropertyDate(text);
  return zn !== null && zn.getTime() !== standardCivil(text) ? { ...p, asDate: { $date: zn.toISOString() } } : p;
}

const markProps = (props: unknown): unknown =>
  Array.isArray(props)
    ? props.map((p: Property) => {
        if (!p) return p;
        if (p.value instanceof Date) {
          const marked = { ...p, value: { $date: p.value.toISOString() } } as Json;
          if (p.type !== 'country') return marked;
          const text = String(p.value);
          return withReading({ ...marked, asText: text }, text);
        }
        if (typeof p.value === 'string') return withReading(p as unknown as Json, p.value);
        return p;
      })
    : props;

const reviveProps = (props: unknown): unknown =>
  Array.isArray(props)
    ? props.map((p: Json) => {
        if (!p || typeof p !== 'object') return p;
        const { asDate: _reading, asText: _text, ...rest } = p;
        void _reading;
        void _text;
        const v = rest.value as { $date?: unknown } | null | undefined;
        return v && typeof v === 'object' && typeof v.$date === 'string' ? { ...rest, value: new Date(v.$date) } : rest;
      })
    : props;

/** A row as stored: dates of property values marked, then JSON (Date → ISO text, undefined dropped). */
export function toStoredRow(row: unknown): Json {
  const r = row as Partial<Element & Link> & Json;
  const marked: Json = { ...r };
  if ('properties' in r) marked.properties = markProps(r.properties);
  if (Array.isArray(r.events)) marked.events = r.events.map((ev) => (ev && 'properties' in ev ? { ...ev, properties: markProps(ev.properties) } : ev));
  return JSON.parse(JSON.stringify(marked)) as Json;
}

/** A stored row read back: the marked dates of property values as Dates again. */
export function fromStoredRow<T extends Json>(doc: T): T {
  const hasProps = Array.isArray(doc.properties);
  const hasEvents = Array.isArray(doc.events);
  if (!hasProps && !hasEvents) return doc;
  const out: Json = { ...doc };
  if (hasProps) out.properties = reviveProps(doc.properties);
  if (hasEvents) out.events = (doc.events as Json[]).map((ev) => (ev && Array.isArray(ev.properties) ? { ...ev, properties: reviveProps(ev.properties) } : ev));
  return out as T;
}
