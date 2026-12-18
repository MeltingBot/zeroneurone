// @vitest-environment jsdom
import { describe, it, expect, beforeEach } from 'vitest';
import { applyFirstTagVisual, useDossierStore } from './dossierStore';
import { useTagSetStore } from './tagSetStore';

const family = { id: 'f', name: 'Suspect', description: '', isBuiltIn: false, suggestedProperties: [],
  defaultVisual: { color: '#000000', shape: 'square', icon: 'user' }, createdAt: new Date(), updatedAt: new Date() };

describe('first tag of an element: the dossier colour wins', () => {
  beforeEach(() => {
    useTagSetStore.setState({ tagSets: new Map([['f', family]]) } as never);
  });

  it('takes the family look, with the colour the dossier gives the tag', () => {
    useDossierStore.setState({ currentDossier: { id: 'd', settings: { tagColors: { suspect: '#ef4444' } } } } as never);
    const out = applyFirstTagVisual({ tags: ['Suspect'] }, []);
    expect(out.visual).toMatchObject({ color: '#ef4444', shape: 'square', icon: 'user' });
  });

  it('takes the family colour without a dossier colour, and a dossier colour without a family', () => {
    useDossierStore.setState({ currentDossier: { id: 'd', settings: {} } } as never);
    expect(applyFirstTagVisual({ tags: ['Suspect'] }, []).visual).toMatchObject({ color: '#000000' });
    useDossierStore.setState({ currentDossier: { id: 'd', settings: { tagColors: { Véhicule: '#2563eb' } } } } as never);
    expect(applyFirstTagVisual({ tags: ['Véhicule'] }, []).visual).toEqual({ color: '#2563eb' });
  });
});
