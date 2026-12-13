import { dateLocale } from './dates';

const unit = (language: string | undefined, u: 'second' | 'minute' | 'hour', value: number) =>
  new Intl.NumberFormat(dateLocale(language), { style: 'unit', unit: u, unitDisplay: 'short', maximumFractionDigits: 0 }).format(value);

/**
 * A remaining time, rounded for reading, in the UI language's units ("40 s", "3 min", "1 h 20 min"):
 * seconds by steps of 5 under a minute, minutes rounded up under an hour, then hours and minutes.
 */
export function formatDuration(ms: number, language: string | undefined): string {
  const seconds = Math.max(0, ms) / 1000;
  if (seconds < 60) return unit(language, 'second', Math.max(5, Math.round(seconds / 5) * 5));
  const minutes = Math.ceil(seconds / 60);
  if (minutes < 60) return unit(language, 'minute', minutes);
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest === 0 ? unit(language, 'hour', hours) : `${unit(language, 'hour', hours)} ${unit(language, 'minute', rest)}`;
}
