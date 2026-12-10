import i18next from 'i18next';
import type { Property } from '../types';

/**
 * A calendar date written as the interface language shows it (15/01/1982 in French, 01/15/1982 in
 * English US): the order of its parts is the one cellFormat displays, taken from Intl.
 */
export type DateOrder = 'dmy' | 'mdy' | 'ymd';

const orders = new Map<string, DateOrder>();

/** The order of the day, month and year of a language's numeric date. */
export function dateOrderOf(lang: string): DateOrder {
  let order = orders.get(lang);
  if (order === undefined) {
    let parts: Intl.DateTimeFormatPart[];
    try {
      parts = new Intl.DateTimeFormat(lang, { year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date(2001, 10, 22));
    } catch {
      parts = new Intl.DateTimeFormat('en', { year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date(2001, 10, 22));
    }
    const seen = parts.filter((p) => p.type === 'day' || p.type === 'month' || p.type === 'year').map((p) => p.type[0]).join('');
    order = seen === 'dmy' || seen === 'mdy' || seen === 'ymd' ? seen : 'mdy';
    orders.set(lang, order);
  }
  return order;
}

/** The interface language (English before the translations are started). */
export function uiLanguage(): string {
  return i18next.language || 'en';
}

/** A date written in the language's order: `15/01/1982`, `15.1.1982`, `15-01-1982` (one separator, twice). */
const LOCAL_DATE = {
  dmy: /(\d{1,2})([/.-])(\d{1,2})\2(\d{4})(?![\d./-])/y,
  mdy: /(\d{1,2})([/.-])(\d{1,2})\2(\d{4})(?![\d./-])/y,
  ymd: /(\d{4})([/.-])(\d{1,2})\2(\d{1,2})(?![\d./-])/y,
} as const;

export interface LocalDateMatch {
  /** Characters read */
  length: number;
  /** The day as YYYY-MM-DD, null when the shape is a date's but the day does not exist (32/13/1982) */
  iso: string | null;
}

/** The date written in a language's order at `at` of `text`, if there is one. */
export function matchLocalDate(text: string, at: number, order: DateOrder): LocalDateMatch | null {
  const re = LOCAL_DATE[order];
  re.lastIndex = at;
  const m = re.exec(text);
  if (!m) return null;
  const a = Number(m[1]);
  const b = Number(m[3]);
  const c = Number(m[4]);
  const [y, mo, d] = order === 'dmy' ? [c, b, a] : order === 'mdy' ? [c, a, b] : [a, b, c];
  const probe = new Date(y, mo - 1, d);
  const valid = y >= 100 && probe.getFullYear() === y && probe.getMonth() === mo - 1 && probe.getDate() === d;
  const iso = valid ? `${String(y).padStart(4, '0')}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}` : null;
  return { length: m[0].length, iso };
}

/** A whole text that is a valid date in the language's order, as the day at local midnight; null otherwise. */
export function parseLocalDate(text: string, lang: string = uiLanguage()): Date | null {
  const s = text.trim();
  const m = matchLocalDate(s, 0, dateOrderOf(lang));
  if (!m || m.iso === null || m.length !== s.length) return null;
  return new Date(m.iso + 'T00:00:00');
}

/** A day as the language writes it (the table's format). */
export function formatLocalDate(d: Date, lang: string = uiLanguage()): string {
  try {
    return new Intl.DateTimeFormat(lang, { year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
  } catch {
    return new Intl.DateTimeFormat('en', { year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
  }
}

const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;
const ISO_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?$/;

function isDateValue(v: unknown): boolean {
  if (v instanceof Date) return true;
  return typeof v === 'string' && (ISO_DAY.test(v) || ISO_INSTANT.test(v));
}

/**
 * The properties (lower-cased keys) that hold dates: typed `date` / `datetime`, or whose values are mostly
 * ISO days or instants (what an import stores). Empty values are not counted.
 */
export function datePropertyKeys(items: Iterable<{ properties?: readonly Pick<Property, 'key' | 'value' | 'type'>[] }>): Set<string> {
  const counts = new Map<string, { dates: number; total: number }>();
  for (const item of items) {
    for (const p of item.properties ?? []) {
      const values = Array.isArray(p.value) ? (p.value as unknown[]) : [p.value];
      for (const v of values) {
        if (v === null || v === undefined || v === '') continue;
        const c = counts.get(p.key.toLowerCase()) ?? { dates: 0, total: 0 };
        c.total++;
        if (p.type === 'date' || p.type === 'datetime' || isDateValue(v)) c.dates++;
        counts.set(p.key.toLowerCase(), c);
      }
    }
  }
  const keys = new Set<string>();
  for (const [k, c] of counts) if (c.dates * 2 > c.total) keys.add(k);
  return keys;
}
