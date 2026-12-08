// @vitest-environment jsdom
// The errors of the dossier's storage as the analyst reads them (storageErrorText.ts).
import { describe, it, expect, beforeAll } from 'vitest';
import { initI18n } from '../i18n';
import { NO_BASE, storageErrorText } from './storageErrorText';

beforeAll(async () => {
  localStorage.setItem('zeroneurone-lang', 'fr');
  await initI18n();
});

const engineError = (code: string, message = 'texte du moteur') => Object.assign(new Error(message), { code });

describe('storageErrorText', () => {
  it('says each code of the engine in the analyst\'s language, with what to do', () => {
    expect(storageErrorText(engineError('BUSY'))).toBe("Ce dossier est ouvert dans un autre onglet. Fermez-le là-bas pour l'ouvrir ici.");
    expect(storageErrorText(engineError('QUOTA'))).toMatch(/^Le stockage est saturé/);
    expect(storageErrorText(engineError('CONFLICT'))).toBe("Les données ont changé pendant l'opération. Réessayez.");
    expect(storageErrorText(NO_BASE)).toBe("Ce dossier n'a pas encore de DataLake.");
  });

  it('keeps the detail of an internal error, and the message of an error without a known code', () => {
    expect(storageErrorText(engineError('INTERNAL', 'TypeError: x'))).toBe('Erreur interne du stockage : TypeError: x');
    expect(storageErrorText(new Error('autre chose'))).toBe('autre chose');
    expect(storageErrorText('brut')).toBe('brut');
  });
});
