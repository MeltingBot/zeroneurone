// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import * as Y from 'yjs';

/** Different changes for many items: in the app state and the Y.Doc in one go, items gone skipped */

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

describe('updateEach', () => {
  it('writes each item its own changes, in the state and the Y.Doc, and skips items gone', async () => {
    const a = await state().createElement('Marc', { x: 0, y: 0 });
    const b = await state().createElement('Marc B', { x: 100, y: 0 }, { notes: 'voir Marc' });
    const link = await state().createLink(a.id, b.id, { label: 'Marc' });
    dossierStore.useDossierStore.setState({ elements: [a, b], links: [link] });

    const written = await state().updateEach(
      [{ id: a.id, changes: { label: 'Paul' } }, { id: b.id, changes: { notes: 'voir Paul' } }, { id: 'gone', changes: { label: 'x' } }],
      [{ id: link.id, changes: { label: 'Paul' } }],
    );

    expect(written).toEqual({ elementIds: [a.id, b.id], linkIds: [link.id] });
    const byId = new Map(state().elements.map((el) => [el.id, el]));
    expect(byId.get(a.id)!.label).toBe('Paul');
    expect(byId.get(b.id)!.label).toBe('Marc B');
    expect(byId.get(b.id)!.notes).toBe('voir Paul');
    expect(state().links[0].label).toBe('Paul');
    const elements = ydoc.getMap('elements');
    expect((elements.get(a.id) as Y.Map<unknown>).get('label')).toBe('Paul');
    expect((ydoc.getMap('links').get(link.id) as Y.Map<unknown>).get('label')).toBe('Paul');
  });
});
