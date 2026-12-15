// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import * as Y from 'yjs';

/**
 * A group made right after its child was created takes it in: the store has
 * not caught up with the Y.Doc yet, the child is found in the Y.Doc.
 */

const ydoc = new Y.Doc();

vi.mock('../services/syncService', async () => (await import('../test/storeMocks')).syncServiceMock(() => ydoc));

vi.mock('../services/fileService', async () => (await import('../test/storeMocks')).fileServiceMock());

vi.mock('../plugins/pluginEventBus', async () => (await import('../test/storeMocks')).pluginEventBusMock());

let dossierStore: typeof import('./dossierStore');
const state = () => dossierStore.useDossierStore.getState();

beforeEach(async () => {
  dossierStore ??= await import('./dossierStore');
  dossierStore.useDossierStore.setState({
    currentDossier: { id: 'd1', name: 'Case', description: '', settings: { existingTags: [], suggestedProperties: [] }, createdAt: new Date(), updatedAt: new Date() } as never,
    elements: [],
    links: [],
    comments: [],
    assets: [],
    isReadOnly: false,
  });
});

describe('creating a group', () => {
  it('takes in a child the store does not list yet', async () => {
    const a = await state().createElement('A', { x: 120, y: 80 });
    dossierStore.useDossierStore.setState({ elements: [] });

    const group = await state().createGroup('Groupe', { x: 100, y: 50 }, { width: 200, height: 200 }, [a.id]);

    const ymap = ydoc.getMap('elements').get(a.id) as Y.Map<unknown>;
    expect(ymap.get('parentGroupId')).toBe(group.id);
    expect([ymap.get('positionX'), ymap.get('positionY')]).toEqual([20, 30]);
  });
});
