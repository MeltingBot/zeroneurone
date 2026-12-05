// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { Dossier } from '../types';

vi.mock('../services/syncService', () => ({
  syncService: {
    getFilesDoc: () => null,
    onFilesChange: () => () => {},
    setMessageHandler: () => {},
    getYDoc: () => null,
    getYDocFor: () => null,
    isConnected: () => false,
    getProvider: () => null,
    broadcastAsset: vi.fn(),
    setAtRestDek: vi.fn(),
    onStateChange: vi.fn(),
    onAwarenessChange: vi.fn(),
    getAwareness: () => null,
  },
}));
vi.mock('../services/fileService', () => ({
  fileService: {
    getAssetsByDossier: vi.fn().mockResolvedValue([]),
    saveAsset: vi.fn(),
    deleteAsset: vi.fn().mockResolvedValue(undefined),
    getFileBlob: vi.fn().mockResolvedValue(null),
  },
}));
vi.mock('../plugins/pluginEventBus', () => ({ emit: vi.fn(), setCurrentDossierIdGetter: vi.fn() }));

const { useDossierStore } = await import('./dossierStore');
const { dossierRepository } = await import('../db/repositories/dossierRepository');

const dossier = (id: string): Dossier => ({
  id, name: id, settings: { displayedProperties: ['a'], showConfidenceIndicator: false },
} as unknown as Dossier);

/** Display settings: saved for the open dossier, shown only while it stays open */
describe('dossier display settings', () => {
  let update: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    update = vi.spyOn(dossierRepository, 'update').mockResolvedValue();
    useDossierStore.setState({ currentDossier: dossier('d1') });
  });

  it('saves a setting and shows it, keeping the other settings', async () => {
    await useDossierStore.getState().setShowTagIcons(true);
    expect(update).toHaveBeenCalledWith('d1', { settings: expect.objectContaining({ showTagIcons: true, displayedProperties: ['a'] }) });
    expect(useDossierStore.getState().currentDossier?.settings).toMatchObject({ showTagIcons: true, displayedProperties: ['a'] });
  });

  it('toggles a value and a displayed property', async () => {
    await useDossierStore.getState().toggleConfidenceIndicator();
    await useDossierStore.getState().togglePropertyDisplay('a');
    await useDossierStore.getState().togglePropertyDisplay('b');
    expect(useDossierStore.getState().currentDossier?.settings).toMatchObject({ showConfidenceIndicator: true, displayedProperties: ['b'] });
    await useDossierStore.getState().clearDisplayedProperties();
    expect(useDossierStore.getState().currentDossier?.settings.displayedProperties).toEqual([]);
  });

  it('leaves the state alone when another dossier was opened during the save', async () => {
    let finish!: () => void;
    update.mockImplementationOnce(() => new Promise<void>((resolve) => { finish = resolve; }));
    const saving = useDossierStore.getState().setLinkJumps(true);
    useDossierStore.setState({ currentDossier: dossier('d2') });
    finish();
    await saving;
    expect(useDossierStore.getState().currentDossier?.id).toBe('d2');
    expect(useDossierStore.getState().currentDossier?.settings.linkJumps).toBeUndefined();
  });
});
