/**
 * Whole values written as a date or a URL, and the type a column of them
 * takes. Pure helpers shared by the imports (see services/importPropertyTypes)
 * and the JSON mapping.
 *
 * Only whole values count: a text holding a date or a URL somewhere is not
 * one, and IPs, phone numbers or version strings (`10.12.13.14`, `06.12.34.56`,
 * `1.10.25`) are no dates.
 *
 * `03/04/2024` is the 3rd of April or the 4th of March depending on the
 * file's origin: the order is decided once per column, from a value that tells
 * (`15/03/2024` day first, `12/25/2024` month first). A column whose values
 * tell both is no date column; one whose values never tell is read day first,
 * the French way, and flagged `assumedOrder` for the import to warn about it
 * (a property's type cannot be changed afterwards, so text would be for good).
 */

import { isDayOnly, parsePropertyDate } from './dates';

/** True when a string value looks like a URL. */
export function isUrl(v: unknown): boolean {
  return typeof v === 'string' && /^(https?:\/\/|www\.)\S+$/i.test(v.trim());
}

/** Between two URLs of a list: a line break or spaces, after an optional `,` or `;`; or `,`/`;` right before the next URL. */
const URL_SEPARATOR = /[,;]?\s+|[,;](?=https?:\/\/|www\.)/i;

/**
 * URLs of a value holding one or several (SocialLinks writes a carousel's
 * media `url1, url2, …`; a JSON field may hold an array of them), in order;
 * null when the value is blank or any part of it is no URL. A link property
 * keeps them one per line.
 */
export function urlsOf(v: unknown): string[] | null {
  const parts = Array.isArray(v)
    ? v.filter((x) => x != null && x !== '')
    : typeof v === 'string' ? v.trim().split(URL_SEPARATOR).filter(Boolean) : [];
  if (parts.length === 0 || !parts.every(isUrl)) return null;
  return parts.map((p) => (p as string).trim());
}

/** `2024-03-15`, `2024-03-15T10:30`, `2024-03-15 10:30:00`, `2024-03-15T09:30:00.000Z`, `…+01:00` */
const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,9})?)?(?:Z|[+-]\d{2}:?\d{2})?)?$/;
/** `15/03/2024`, `15.03.2024`, `15-03-2024`, with an optional ` 10:30[:00]`: a four-digit year */
const NUMERIC_DATE = /^(\d{1,2})([/.-])(\d{1,2})\2(\d{4})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}))?)?$/;

/** Day-month order of `NN/NN/YYYY` dates: day first (European) or month first (American). */
export type DayOrder = 'dmy' | 'mdy';

/** Type shared by every value of an imported key; `order` when it holds `NN/NN/YYYY` dates. */
export interface TextColumnType {
  type: 'date' | 'datetime' | 'link';
  order?: DayOrder;
  /** Day first by default: no value told the order */
  assumedOrder?: true;
}

/** Local date of these parts, or null when the day does not exist (31/02, 13th month, 25:00). */
function localDate(year: number, month: number, day: number, h = 0, min = 0, sec = 0): Date | null {
  if (month < 1 || month > 12 || day < 1 || h > 23 || min > 59 || sec > 59) return null;
  const date = new Date(year, month - 1, day, h, min, sec);
  return date.getMonth() === month - 1 && date.getDate() === day ? date : null;
}

/**
 * Date read from a whole value written as a date, or null. An `NN/NN/YYYY`
 * date needs its column's `order`: without one it is not read.
 */
export function dateFromText(text: string, order?: DayOrder): Date | null {
  const s = text.trim();
  const iso = ISO_DATE.exec(s);
  if (iso) {
    const [, y, mo, d, h, mi, se] = iso.map(Number);
    if (!localDate(y, mo, d, h || 0, mi || 0, se || 0)) return null;
    return parsePropertyDate(s);
  }
  const num = NUMERIC_DATE.exec(s);
  if (!num || !order) return null;
  const [a, b] = [Number(num[1]), Number(num[3])];
  const [day, month] = order === 'dmy' ? [a, b] : [b, a];
  return localDate(Number(num[4]), month, day, Number(num[5] ?? 0), Number(num[6] ?? 0), Number(num[7] ?? 0));
}

/** Whether a whole value is written `NN/NN/YYYY` (its day-month order unknown by itself). */
export function isNumericDate(text: string): boolean {
  return NUMERIC_DATE.test(text.trim());
}

/** Order an `NN/NN/YYYY` value tells (a number above 12 can only be the day); undefined when it does not. */
function orderTold(text: string): DayOrder | 'both' | undefined {
  const num = NUMERIC_DATE.exec(text.trim());
  if (!num) return undefined;
  const [a, b] = [Number(num[1]), Number(num[3])];
  if (a > 12 && b > 12) return 'both';
  if (a > 12) return 'dmy';
  if (b > 12) return 'mdy';
  return undefined;
}

/**
 * Day-month order of the `NN/NN/YYYY` values of a column: the one a value
 * tells, day first `assumed` when none tells, `conflict` when they tell both.
 * Empty when the column holds no such value.
 */
export function dayOrderOf(values: Iterable<unknown>): { order?: DayOrder; assumed?: true; conflict?: true } {
  let order: DayOrder | undefined;
  let numeric = false;
  for (const v of values) {
    if (typeof v !== 'string' || !isNumericDate(v)) continue;
    numeric = true;
    const told = orderTold(v);
    if (told === 'both' || (told && order && told !== order)) return { conflict: true };
    order = told ?? order;
  }
  if (!numeric) return {};
  return order ? { order } : { order: 'dmy', assumed: true };
}

/** Type that every non-blank value of a column shares, beyond text; null when none. */
export function textColumnType(values: Iterable<unknown>): TextColumnType | null {
  const texts: string[] = [];
  for (const v of values) {
    if (v === null || v === undefined) continue;
    if (typeof v !== 'string') return null;
    const s = v.trim();
    if (s) texts.push(s);
  }
  if (texts.length === 0) return null;
  if (texts.every((s) => urlsOf(s) !== null)) return { type: 'link' };

  const { order, assumed: assumedOrder, conflict } = dayOrderOf(texts);
  if (conflict) return null;

  let timed = false;
  for (const s of texts) {
    const date = dateFromText(s, order);
    if (!date) return null;
    if (!isDayOnly(date)) timed = true;
  }
  return {
    type: timed ? 'datetime' : 'date',
    ...(order ? { order } : {}),
    ...(assumedOrder ? { assumedOrder: true as const } : {}),
  };
}
