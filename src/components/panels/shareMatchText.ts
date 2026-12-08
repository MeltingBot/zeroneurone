import type { TFunction } from 'i18next';
import type { ShareMatch } from '../../services/query/types';

/** A gap in time, in units every language reads: minutes, then hours. */
export function gapText(ms: number): string {
  const min = Math.round(Math.abs(ms) / 60_000);
  if (min < 120) return `${min} min`;
  const h = Math.floor(min / 60);
  const rest = min % 60;
  return rest === 0 ? `${h} h` : `${h} h ${String(rest).padStart(2, '0')}`;
}

/**
 * Why an element was found by SHARES CONTACT: each of its matches, the
 * contact in common, the two dates and their gap (« via X : A 12/03 18:00,
 * B 12/03 18:20, écart 20 min »). `labelOf`: an id's label, the id itself
 * while unknown.
 */
export function shareMatchText(matches: readonly ShareMatch[], label: string, labelOf: (id: string) => string, t: TFunction, lang: string): string {
  const when = (ms: number) => new Date(ms).toLocaleString(lang, { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
  return matches
    .map((m) => t('query.sharesMatch', { contact: labelOf(m.contact), anchor: labelOf(m.anchor), anchorAt: when(m.anchorAt), label, at: when(m.at), gap: gapText(m.at - m.anchorAt) }))
    .join(' ; ');
}
