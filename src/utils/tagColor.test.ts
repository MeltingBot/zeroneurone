import { describe, it, expect } from 'vitest';
import { dossierTagColor, renamedDossierTagColors, tagSetsWithDossierColors, withDossierTagColor } from './tagColor';
import type { TagSet } from '../types';

const family = (name: string, color: string | null) =>
  ({ id: name, name, defaultVisual: { color, shape: null, icon: 'user' } }) as unknown as TagSet;

describe('dossier tag colours', () => {
  it('finds a tag whatever its case, and keeps it as typed', () => {
    const colors = withDossierTagColor(undefined, ' Suspect ', '#ef4444');
    expect(colors).toEqual({ Suspect: '#ef4444' });
    expect(dossierTagColor({ tagColors: colors }, 'suspect')).toBe('#ef4444');
    expect(dossierTagColor({ tagColors: colors }, 'Lieu')).toBeNull();
    expect(dossierTagColor(null, 'Suspect')).toBeNull();
  });

  it('replaces another spelling, and clears', () => {
    const colors = withDossierTagColor({ suspect: '#000000', Lieu: '#111111' }, 'Suspect', '#ef4444');
    expect(colors).toEqual({ Lieu: '#111111', Suspect: '#ef4444' });
    expect(withDossierTagColor(colors, 'SUSPECT', null)).toEqual({ Lieu: '#111111' });
  });

  it('moves the colour with a renamed tag, unless the new name has its own', () => {
    expect(renamedDossierTagColors({ Suspect: '#ef4444' }, 'Suspect', 'Témoin')).toEqual({ Suspect: '#ef4444', Témoin: '#ef4444' });
    const own = { Suspect: '#ef4444', Témoin: '#222222' };
    expect(renamedDossierTagColors(own, 'Suspect', 'Témoin')).toBe(own);
    const none = { Lieu: '#111111' };
    expect(renamedDossierTagColors(none, 'Suspect', 'Témoin')).toBe(none);
  });

  it('shows the families with the dossier colours, and the tags coloured in the dossier only', () => {
    const shown = tagSetsWithDossierColors([family('Suspect', '#000000'), family('Lieu', '#111111')], { suspect: '#ef4444', Véhicule: '#2563eb' });
    expect(shown.map((t) => [t.name, t.defaultVisual.color, t.defaultVisual.icon])).toEqual([
      ['Suspect', '#ef4444', 'user'],
      ['Lieu', '#111111', 'user'],
      ['Véhicule', '#2563eb', null],
    ]);
  });
});
