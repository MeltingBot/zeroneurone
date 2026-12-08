// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { describe, it, expect } from 'vitest';
import { dossierRepository } from '../db/repositories/dossierRepository';
import { syncService } from './syncService';

/**
 * Leaving a dossier by the browser's history: the dossier page closes it without waiting, and the Home
 * page closes it again while the first close still compacts. The second waits for the first.
 */
describe('syncService.close twice at once', () => {
  it('closes once, without error', async () => {
    const dossier = await dossierRepository.create('Fermeture', '');
    await syncService.openLocal(dossier.id);
    expect(syncService.getDossierId()).toBe(dossier.id);

    const first = syncService.close();
    const second = syncService.close();
    await expect(Promise.all([first, second])).resolves.toBeDefined();
    expect(syncService.getDossierId()).toBeNull();
    // Closed: a later close does nothing
    await expect(syncService.close()).resolves.toBeUndefined();
  });
});
