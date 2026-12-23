// Import messages before i18next is initialised: the French text, a plural key taking the form of its count
import { describe, it, expect } from 'vitest';
import { importMessage } from './importMessages';

describe('importMessage', () => {
  it('gives the French text, the plural form of the count', () => {
    expect(importMessage('archive.dataLakePresent')).toBe('Ce dossier a déjà un DataLake');
    expect(importMessage('archive.referentialsMissing', { count: 1, names: 'Sociétés' })).toMatch(/^DataLake partagé absent de ce navigateur : Sociétés\./);
    expect(importMessage('archive.referentialsMissing', { count: 2, names: 'A, B' })).toMatch(/^DataLakes partagés absents de ce navigateur : A, B\./);
    expect(importMessage('archive.nothing')).toBe('archive.nothing');
  });
});
