// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { describe, it, expect, vi } from 'vitest';
import * as Y from 'yjs';

const ydoc = new Y.Doc();
vi.mock('../services/syncService', async () => (await import('../test/storeMocks')).syncServiceMock(() => ydoc));
vi.mock('../services/fileService', async () => (await import('../test/storeMocks')).fileServiceMock());
vi.mock('./pluginEventBus', async (importOriginal) => ({ ...(await importOriginal<object>()), ...(await import('../test/storeMocks')).pluginEventBusMock() }));

const DOSSIER = { id: 'd1', name: 'Case', description: '', settings: { existingTags: [], suggestedProperties: [] }, createdAt: new Date(), updatedAt: new Date() };

describe('api.history.recordCreation', () => {
  it('makes what a plugin created one undoable step', async () => {
    const { useDossierStore } = await import('../stores/dossierStore');
    const { useHistoryStore } = await import('../stores/historyStore');
    const { pluginAPI } = await import('./pluginAPI');
    useDossierStore.setState({ currentDossier: DOSSIER as never, elements: [], links: [], comments: [], assets: [], isReadOnly: false });
    const store = useDossierStore.getState();
    const phone = await store.createElement('Téléphone', { x: 0, y: 0 });
    const media = await store.createElement('IMG_0001.JPG', { x: 50, y: 0 });
    const link = await store.createLink(phone.id, media.id, { label: 'contient' });
    // The store's lists follow the Y.Doc through the sync service, absent here
    useDossierStore.setState({ elements: [phone, media], links: [link] });
    const { getYMaps } = await import('../types/yjs');
    const inDoc = () => ({
      elements: [...getYMaps(ydoc).elements.keys()].sort(),
      links: [...getYMaps(ydoc).links.keys()],
    });
    const before = useHistoryStore.getState().past.length;

    pluginAPI.history.recordCreation([media.id], [link.id]);
    expect(useHistoryStore.getState().past.length).toBe(before + 1);

    await useHistoryStore.getState().undo();
    expect(inDoc()).toEqual({ elements: [phone.id], links: [] });

    await useHistoryStore.getState().redo();
    expect(inDoc()).toEqual({ elements: [phone.id, media.id].sort(), links: [link.id] });
  });

  it('records nothing for ids not found', async () => {
    const { useHistoryStore } = await import('../stores/historyStore');
    const { pluginAPI } = await import('./pluginAPI');
    const before = useHistoryStore.getState().past.length;
    pluginAPI.history.recordCreation(['missing'], ['missing-link']);
    expect(useHistoryStore.getState().past.length).toBe(before);
  });
});

describe('api.history.recordUpdate', () => {
  it('makes a change a plugin wrote one undoable step', async () => {
    const { useDossierStore } = await import('../stores/dossierStore');
    const { useHistoryStore } = await import('../stores/historyStore');
    const { pluginAPI } = await import('./pluginAPI');
    useDossierStore.setState({ currentDossier: DOSSIER as never, elements: [], links: [], comments: [], assets: [], isReadOnly: false });
    const store = useDossierStore.getState();
    const phone = await store.createElement('Téléphone', { x: 0, y: 0 });
    useDossierStore.setState({ elements: [phone] });
    const { getYMaps } = await import('../types/yjs');
    const label = () => (getYMaps(ydoc).elements.get(phone.id) as Y.Map<unknown>).get('label');

    await store.updateElement(phone.id, { label: 'Téléphone B' });
    pluginAPI.history.recordUpdate(phone.id, { label: 'Téléphone' }, { label: 'Téléphone B' });

    await useHistoryStore.getState().undo();
    expect(label()).toBe('Téléphone');
    await useHistoryStore.getState().redo();
    expect(label()).toBe('Téléphone B');
  });

  it('records nothing for an unknown element', async () => {
    const { useHistoryStore } = await import('../stores/historyStore');
    const { pluginAPI } = await import('./pluginAPI');
    const before = useHistoryStore.getState().past.length;
    pluginAPI.history.recordUpdate('missing', { label: 'a' }, { label: 'b' });
    expect(useHistoryStore.getState().past.length).toBe(before);
  });
});
