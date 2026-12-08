import { describe, expect, it } from 'vitest';
import { guessEndHolders } from './endHolders';

describe('guessEndHolders', () => {
  it('a field that follows the town goes on the town; one that follows neither end stays on the link', () => {
    // 40 towns of 5 councillors each; a surname shared across towns
    const rows = Array.from({ length: 200 }, (_, i) => {
      const town = Math.floor(i / 5);
      return { nom: ['MARTIN', 'BERNARD', 'DURAND', `NOM${i}`][i % 4], commune: `Ville ${town}`, code: String(10_000 + town), dep: `Dép ${town % 7}`, prenom: `Prénom ${i % 13}`, fonction: i % 5 === 0 ? 'Maire' : 'Conseiller' };
    });
    expect(guessEndHolders(rows, ['nom', 'commune', 'code', 'dep', 'prenom', 'fonction'], 'nom', 'commune')).toEqual({ code: 'to', dep: 'to' });
  });

  it('too few repeated ends to say: nothing proposed', () => {
    const rows = Array.from({ length: 30 }, (_, i) => ({ a: `a${i}`, b: `b${i}`, c: `c${i}` }));
    expect(guessEndHolders(rows, ['a', 'b', 'c'], 'a', 'b')).toEqual({});
  });
});
