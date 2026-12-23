/**
 * A value of a cell for the eye. An ISO instant (1987-11-18T23:00:00.000Z) is a moment: shown in the local time,
 * the date alone when that is local midnight. An instant at exactly 00:00 UTC is an instant like any other: a
 * calendar day is told by its form alone (below), never by a time of 00:00. A date-only string (1987-11-19) is a calendar day, not a moment: shown
 * as it is, with no time zone applied. Anything else is left as it is; the raw value stays in the cell's title.
 */

const DATE_ONLY = /^(\d{4})-(\d{2})-(\d{2})$/;
const INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})$/;

const formatters = new Map<string, Intl.DateTimeFormat>();
function formatter(lang: string, zone: string | undefined, kind: 'date' | 'time' | 'parts'): Intl.DateTimeFormat {
  const key = `${lang}|${zone ?? ''}|${kind}`;
  let f = formatters.get(key);
  if (!f) {
    const options: Intl.DateTimeFormatOptions =
      kind === 'date' ? { year: 'numeric', month: '2-digit', day: '2-digit' }
      : kind === 'time' ? { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }
      : { hour: 'numeric', minute: 'numeric', second: 'numeric', hourCycle: 'h23' };
    if (zone) options.timeZone = zone;
    try {
      f = new Intl.DateTimeFormat(lang, options);
    } catch {
      f = new Intl.DateTimeFormat('en', options);
    }
    formatters.set(key, f);
  }
  return f;
}

/** `zone`: a time zone name; absent, the local one (the tests give one). */
export function formatCellValue(value: string, lang: string, zone?: string): string {
  const n = value.length;
  if (n < 10 || n > 40 || value.charCodeAt(0) < 48 || value.charCodeAt(0) > 57) return value;
  const day = DATE_ONLY.exec(value);
  if (day) {
    const [y, m, d] = [Number(day[1]), Number(day[2]), Number(day[3])];
    const at = new Date(Date.UTC(y, m - 1, d));
    if (y < 100 || at.getUTCFullYear() !== y || at.getUTCMonth() !== m - 1 || at.getUTCDate() !== d) return value;
    return formatter(lang, 'UTC', 'date').format(at);
  }
  if (!INSTANT.test(value)) return value;
  const at = new Date(value);
  if (Number.isNaN(at.getTime())) return value;
  const parts = formatter(lang, zone, 'parts').formatToParts(at);
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? 0);
  const midnight = get('hour') % 24 === 0 && get('minute') === 0 && get('second') === 0 && at.getUTCMilliseconds() === 0;
  return formatter(lang, zone, midnight ? 'date' : 'time').format(at);
}
