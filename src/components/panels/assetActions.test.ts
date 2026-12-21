// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import * as Y from 'yjs';
import type { Asset } from '../../types';

const ydoc = new Y.Doc();
vi.mock('../../services/syncService', async () => (await import('../../test/storeMocks')).syncServiceMock(() => ydoc, { getState: () => ({ mode: 'local' }) }));
vi.mock('../../services/fileService', async () => (await import('../../test/storeMocks')).fileServiceMock());
vi.mock('../../plugins/pluginEventBus', async () => ({
  ...(await import('../../test/storeMocks')).pluginEventBusMock(),
  asUndo: <T,>(run: () => Promise<T>) => run(),
}));
vi.mock('../../services/metadataService', () => ({ metadataService: { extractMetadata: vi.fn().mockResolvedValue(null) } }));

const PHOTO: Asset = {
  id: 'a-photo', dossierId: 'd1', filename: 'photo-plaque.jpg', mimeType: 'image/jpeg', size: 10,
  hash: 'h-photo', opfsPath: 'x', thumbnailDataUrl: null, extractedText: null, createdAt: new Date(0),
};

let stores: typeof import('../../stores');
let actions: typeof import('./assetActions');
let files: typeof import('../../services/fileService');
const dossier = () => stores.useDossierStore.getState();

beforeEach(async () => {
  stores ??= await import('../../stores');
  actions ??= await import('./assetActions');
  files ??= await import('../../services/fileService');
  stores.useDossierStore.setState({
    currentDossier: { id: 'd1', name: 'Case', description: '', settings: { existingTags: [], suggestedProperties: [] }, createdAt: new Date(), updatedAt: new Date() } as never,
    elements: [], links: [], comments: [], assets: [PHOTO], isReadOnly: false,
  });
  stores.useHistoryStore.setState({ past: [], future: [] });
});

describe('extractFileToElement', () => {
  it('moves the file into a linked element that keeps the source, and one undo puts it back', async () => {
    const mail = await dossier().createElement('Mail du 3 mars', { x: 10, y: 20 }, { assetIds: ['a-photo'], source: '[Scellé 4](https://exemple.test/s4)' });
    // Created elements reach the state through the Y.Doc observer, not wired here
    stores.useDossierStore.setState({ elements: [mail] });

    const extracted = await actions.extractFileToElement(mail, PHOTO);

    const byId = () => new Map(dossier().elements.map((el) => [el.id, el]));
    const yElement = (id: string) => ydoc.getMap('elements').get(id) as Y.Map<unknown> | undefined;
    expect(extracted.label).toBe('photo-plaque');
    expect(extracted.position).toEqual({ x: 210, y: 20 });
    expect(extracted.assetIds).toEqual(['a-photo']);
    expect(yElement(extracted.id)!.get('assetIds')).toEqual(['a-photo']);
    expect(yElement(extracted.id)!.get('source')).toBe('[Scellé 4](https://exemple.test/s4)');
    expect(byId().get(mail.id)!.assetIds).toEqual([]);
    expect(yElement(mail.id)!.get('assetIds')).toEqual([]);
    const yLinks = [...ydoc.getMap('links').values()] as Y.Map<unknown>[];
    expect(yLinks.map((l) => [l.get('fromId'), l.get('toId')])).toEqual([[mail.id, extracted.id]]);

    stores.useDossierStore.setState({ elements: [...dossier().elements, extracted] });
    await stores.useHistoryStore.getState().undo();
    expect(byId().get(mail.id)!.assetIds).toEqual(['a-photo']);
    expect(yElement(mail.id)!.get('assetIds')).toEqual(['a-photo']);
    expect(yElement(extracted.id)).toBeUndefined();
    expect(dossier().assets.map((a) => a.id)).toEqual(['a-photo']);
    expect(files.fileService.deleteAsset).not.toHaveBeenCalled();

    await stores.useHistoryStore.getState().redo();
    expect(yElement(extracted.id)!.get('assetIds')).toEqual(['a-photo']);
    expect(yElement(mail.id)!.get('assetIds')).toEqual([]);
  });
});

describe('attachFile', () => {
  it('adds an undo step only when the owner did not hold the file yet', async () => {
    const mail = await dossier().createElement('Mail', { x: 0, y: 0 });
    stores.useDossierStore.setState({ elements: [mail] });
    vi.mocked(files.fileService.saveAsset).mockResolvedValue(PHOTO);
    const file = new File([new Uint8Array([1, 2, 3])], 'photo-plaque.jpg', { type: 'image/jpeg' });

    await actions.attachFile({ kind: 'element', id: mail.id }, file);
    expect(dossier().elements.find((el) => el.id === mail.id)!.assetIds).toEqual(['a-photo']);
    expect(stores.useHistoryStore.getState().past.map((a) => a.type)).toEqual(['add-asset']);

    // Same content again: already there, nothing to undo
    await actions.attachFile({ kind: 'element', id: mail.id }, file);
    expect(dossier().elements.find((el) => el.id === mail.id)!.assetIds).toEqual(['a-photo']);
    expect(stores.useHistoryStore.getState().past.map((a) => a.type)).toEqual(['add-asset']);
  });
});
