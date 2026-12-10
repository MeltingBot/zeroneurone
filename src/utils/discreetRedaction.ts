import type { Dossier } from '../types';

/** The mark a dossier carries to be masked while the discreet mode is on. */
type Maskable = Pick<Dossier, 'hiddenInDiscreet'>;

/** A dossier is masked only in discreet mode: outside it, hidden dossiers show as any other. */
export function isRedacted(dossier: Maskable, discreet: boolean): boolean {
  return discreet && dossier.hiddenInDiscreet === true;
}

type Listed = Pick<Dossier, 'name' | 'description' | 'tags' | 'hiddenInDiscreet' | 'isFavorite' | 'createdAt' | 'updatedAt'>;

/**
 * Search and tag filter over the home list. In discreet mode a masked dossier never matches a query or a tag
 * (typing would reveal it): it is left out of a filtered result, and kept, masked, in the unfiltered list.
 */
export function filterDossiers<T extends Listed>(list: readonly T[], discreet: boolean, query: string, tags: readonly string[]): T[] {
  const q = query.trim().toLowerCase();
  return list.filter((d) => {
    const filtering = q !== '' || tags.length > 0;
    if (filtering && isRedacted(d, discreet)) return false;
    if (q && !(d.name.toLowerCase().includes(q) || d.description?.toLowerCase().includes(q))) return false;
    if (tags.length > 0 && !tags.some((tag) => d.tags?.includes(tag))) return false;
    return true;
  });
}

export type DossierSort = 'updated' | 'created' | 'name';

/** A favourite as the list shows it: in discreet mode a masked dossier shows no star, and is not grouped with them. */
export function isListedFavorite(dossier: Maskable & { isFavorite?: boolean }, discreet: boolean): boolean {
  return dossier.isFavorite === true && !isRedacted(dossier, discreet);
}

/**
 * Favourites first, then the chosen order. In discreet mode the order by name puts the masked dossiers after
 * the others (by last change): their place in the alphabet would otherwise tell something of their names.
 */
export function sortDossiers<T extends Listed>(list: readonly T[], discreet: boolean, mode: DossierSort): T[] {
  const time = (d: T, key: 'createdAt' | 'updatedAt') => new Date(d[key]).getTime();
  return [...list].sort((a, b) => {
    const fa = isListedFavorite(a, discreet);
    const fb = isListedFavorite(b, discreet);
    if (fa !== fb) return fa ? -1 : 1;
    if (mode === 'name') {
      const ra = isRedacted(a, discreet);
      const rb = isRedacted(b, discreet);
      if (ra !== rb) return ra ? 1 : -1;
      if (!ra) return a.name.localeCompare(b.name);
      return time(b, 'updatedAt') - time(a, 'updatedAt');
    }
    return mode === 'created' ? time(b, 'createdAt') - time(a, 'createdAt') : time(b, 'updatedAt') - time(a, 'updatedAt');
  });
}

/** The tags the filter may list: in discreet mode, those of the masked dossiers only are left out. */
export function visibleTags(list: readonly Pick<Dossier, 'tags' | 'hiddenInDiscreet'>[], discreet: boolean): string[] {
  const out = new Set<string>();
  for (const d of list) {
    if (isRedacted(d, discreet)) continue;
    for (const tag of d.tags ?? []) out.add(tag);
  }
  return [...out].sort((a, b) => a.localeCompare(b));
}
