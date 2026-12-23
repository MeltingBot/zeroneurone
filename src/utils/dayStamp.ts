/**
 * Calendar days of a DataLake, independent of any time zone.
 *
 * A date written without a time ("19/11/1987") is kept as the text
 * "YYYY-MM-DD" in the rows' properties, and its time field (`t`, `at`: the
 * time index, in ms) is the UTC midnight of that day, its "day stamp". A date
 * with a time stays an instant, stored exactly as the file gave it.
 *
 * What tells a day from an instant is an explicit marker written next to the
 * time field, never its value: `tDay: true` on an element, `atDay: true` on a
 * link (it marks both `at` and its copy `t`). An instant that falls on exactly
 * 00:00:00.000 UTC has no marker and is an instant. A row without a marker
 * (a DataLake imported before the markers) reads its time field as an
 * instant; importing it again gives it markers. Property texts are the
 * source text: "YYYY-MM-DD" is a day by its form.
 */

/** Marker of an element whose `t` is a calendar day. */
export const ELEMENT_DAY_FIELD = 'tDay';
/** Marker of a link whose `at` (and `t`) is a calendar day. */
export const LINK_DAY_FIELD = 'atDay';

/** Whether a stored row (element or link) carries a calendar day as its time field. */
export function isDayRow(doc: { [k: string]: unknown }): boolean {
  return doc[ELEMENT_DAY_FIELD] === true || doc[LINK_DAY_FIELD] === true;
}

/** A calendar day written alone: 1987-11-19. */
export const DAY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** The day stamp of "YYYY-MM-DD"; null when the text is no valid day. */
export function dayStampOf(key: string): number | null {
  const m = DAY_RE.exec(key);
  if (!m) return null;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const at = new Date(0);
  at.setUTCFullYear(y, mo - 1, d);
  at.setUTCHours(0, 0, 0, 0);
  return at.getUTCMonth() === mo - 1 && at.getUTCDate() === d ? at.getTime() : null;
}

/** "YYYY-MM-DD" of a day stamp. */
export function dayKeyOf(stamp: number): string {
  const d = new Date(stamp);
  return `${String(d.getUTCFullYear()).padStart(4, '0')}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
}

/** The same calendar day at local midnight (what a ZN date carrying only a day is). */
export function localMidnightOf(key: string): Date | null {
  const m = DAY_RE.exec(key);
  if (!m || dayStampOf(key) === null) return null;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  d.setFullYear(Number(m[1]));
  return d;
}

/** The date a time field stands for in the viewer's zone: a day (marked) as its day at local midnight, an instant as itself. */
export function dateOfTime(t: number, day: boolean): Date {
  return day ? (localMidnightOf(dayKeyOf(t)) ?? new Date(t)) : new Date(t);
}

/** A time field for a reader: a day (marked) as its day alone, an instant with its time, in `locale`. */
export function formatTime(t: number, day: boolean, locale?: string, opts?: Intl.DateTimeFormatOptions): string {
  if (day) return new Intl.DateTimeFormat(locale, { dateStyle: 'short', timeZone: 'UTC' }).format(new Date(t));
  return new Date(t).toLocaleString(locale, opts ?? { dateStyle: 'short', timeStyle: 'medium' });
}
