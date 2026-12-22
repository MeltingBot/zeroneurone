// @vitest-environment jsdom
import { describe, it, expect, vi } from 'vitest';
import 'fake-indexeddb/auto';
import * as Y from 'yjs';

/** A file ZN cannot draw and without thumbnail gets one once a plugin lends its decoder */

const ydoc = new Y.Doc();

vi.mock('../services/syncService', async () => (await import('../test/storeMocks')).syncServiceMock(() => ydoc));

const makeMissingThumbnail = vi.fn(async () => 'data:image/jpeg;base64,AAAA');
vi.mock('../services/fileService', async () => {
  const mock = (await import('../test/storeMocks')).fileServiceMock();
  return { fileService: { ...mock.fileService, makeMissingThumbnail } };
});

vi.mock('../plugins/pluginEventBus', async () => (await import('../test/storeMocks')).pluginEventBusMock());

describe('missing thumbnails', () => {
  it('are made through a lent decoder, once, for the files it reads', async () => {
    const { useDossierStore } = await import('./dossierStore');
    const { registerImageDecoder, clearImageDecoders } = await import('../plugins/imageDecoders');
    clearImageDecoders();
    const asset = (id: string, filename: string, mimeType: string, thumbnailDataUrl: string | null) =>
      ({ id, dossierId: 'd1', filename, mimeType, size: 1, hash: id, opfsPath: '', thumbnailDataUrl, extractedText: null, createdAt: new Date() });
    useDossierStore.setState({
      assets: [
        asset('a1', 'IMG_0001.HEIC', 'image/heic', null),
        asset('a2', 'IMG_0002.HEIC', 'image/heic', 'data:image/jpeg;base64,BBBB'),
        asset('a3', 'note.txt', 'text/plain', null),
      ] as never,
    });
    expect(makeMissingThumbnail).not.toHaveBeenCalled();

    registerImageDecoder({
      accepts: ({ filename }) => /\.heic$/i.test(filename),
      decode: async () => new Blob(['jpeg'], { type: 'image/jpeg' }),
    });
    await vi.waitFor(() => expect(useDossierStore.getState().assets[0]!.thumbnailDataUrl).toBe('data:image/jpeg;base64,AAAA'));
    expect(makeMissingThumbnail).toHaveBeenCalledTimes(1);
    expect(useDossierStore.getState().assets[2]!.thumbnailDataUrl).toBeNull();

    // Another change of the files: the one already made is not made again
    useDossierStore.setState((s) => ({ assets: [...s.assets] }));
    await new Promise((r) => setTimeout(r, 0));
    expect(makeMissingThumbnail).toHaveBeenCalledTimes(1);
  });
});
