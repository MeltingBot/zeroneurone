import { useDossierStore, useTagSetStore } from '../stores';
import { dossierTagColor } from '../utils/tagColor';

/** A tag's colour as the open dossier shows it: the dossier's, else its family's */
export function useTagColor(tag: string | null | undefined): string | null {
  const own = useDossierStore((s) => (tag ? dossierTagColor(s.currentDossier?.settings, tag) : null));
  const family = useTagSetStore((s) => (tag ? s.getByName(tag)?.defaultVisual.color ?? null : null));
  return own ?? family;
}

/** The same, read once (drawing code outside React) */
export function tagColorNow(tag: string | null | undefined): string | null {
  if (!tag) return null;
  return dossierTagColor(useDossierStore.getState().currentDossier?.settings, tag)
    ?? useTagSetStore.getState().getByName(tag)?.defaultVisual.color ?? null;
}

/** Changes whenever a tag colour changes, family or dossier: for views that redraw on it */
export function useTagColorsKey(): string {
  const families = useTagSetStore((s) => [...s.tagSets.values()].map((x) => `${x.name}\u0000${x.defaultVisual.color ?? ''}`).sort().join('\u0001'));
  const own = useDossierStore((s) => JSON.stringify(s.currentDossier?.settings.tagColors ?? {}));
  return `${families}\u0002${own}`;
}
