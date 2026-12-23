import { describe, expect, it } from 'vitest';
import type { Dossier } from '../types';
import { filterDossiers, isRedacted, isListedFavorite, sortDossiers, visibleTags } from './discreetRedaction';

const mk = (name: string, over: Partial<Dossier> = {}): Dossier => ({
  name, description: '', tags: [], createdAt: new Date(2026, 0, 1), updatedAt: new Date(2026, 0, 1), ...over,
} as Dossier);

const open1 = mk('Alpha', { tags: ['public'], updatedAt: new Date(2026, 1, 1) });
const secret = mk('Zeta secret', { tags: ['client-x', 'public'], description: 'confidentiel', hiddenInDiscreet: true, updatedAt: new Date(2026, 2, 1) });
const secret2 = mk('Beta secret', { tags: ['client-y'], hiddenInDiscreet: true, updatedAt: new Date(2026, 0, 5) });
const all = [open1, secret, secret2];

describe('isRedacted', () => {
  it('masks a hidden dossier in discreet mode only', () => {
    expect(isRedacted(secret, true)).toBe(true);
    expect(isRedacted(secret, false)).toBe(false);
    expect(isRedacted(open1, true)).toBe(false);
  });
});

describe('filterDossiers', () => {
  it('keeps everything, hidden ones included, without a filter', () => {
    expect(filterDossiers(all, true, '', [])).toHaveLength(3);
  });
  it('never matches a hidden dossier by name, description or tag in discreet mode', () => {
    expect(filterDossiers(all, true, 'zeta', [])).toEqual([]);
    expect(filterDossiers(all, true, 'confidentiel', [])).toEqual([]);
    expect(filterDossiers(all, true, '', ['client-x'])).toEqual([]);
    expect(filterDossiers(all, true, '', ['public'])).toEqual([open1]);
  });
  it('matches them normally outside discreet mode', () => {
    expect(filterDossiers(all, false, 'zeta', [])).toEqual([secret]);
    expect(filterDossiers(all, false, '', ['client-y'])).toEqual([secret2]);
  });
});

describe('sortDossiers', () => {
  it('puts masked dossiers after the others when sorting by name in discreet mode, by last change', () => {
    expect(sortDossiers(all, true, 'name')).toEqual([open1, secret, secret2]);
    expect(sortDossiers(all, false, 'name')).toEqual([open1, secret2, secret]);
  });
  it('sorts by update, favourites first', () => {
    const fav = mk('Fav', { isFavorite: true });
    expect(sortDossiers([...all, fav], true, 'updated')).toEqual([fav, secret, open1, secret2]);
  });
  it('does not put a masked favourite ahead in discreet mode', () => {
    const hiddenFav = mk('Hidden fav', { isFavorite: true, hiddenInDiscreet: true });
    expect(sortDossiers([open1, hiddenFav], true, 'updated')[0]).toBe(open1);
    expect(sortDossiers([open1, hiddenFav], false, 'updated')[0]).toBe(hiddenFav);
    expect(isListedFavorite(hiddenFav, true)).toBe(false);
    expect(isListedFavorite(hiddenFav, false)).toBe(true);
  });
});

describe('visibleTags', () => {
  it('leaves out the tags only the hidden dossiers carry in discreet mode', () => {
    expect(visibleTags(all, true)).toEqual(['public']);
    expect(visibleTags(all, false)).toEqual(['client-x', 'client-y', 'public']);
  });
});
