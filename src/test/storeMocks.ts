/**
 * The services the dossier store reaches beyond the page, as the store tests
 * replace them: no relay, no OPFS, no plugin. Each test mocks the module with
 * a factory importing these, so the mock still runs when vitest hoists it:
 *
 *   vi.mock('../services/syncService', async () => (await import('../test/storeMocks')).syncServiceMock(() => ydoc));
 */
import { vi } from 'vitest';
import type * as Y from 'yjs';

/** syncService alone and offline; the store writes into the Y.Doc `ydoc` gives (read at each call: a test may replace it) */
export function syncServiceMock(ydoc: () => Y.Doc | null, overrides: Record<string, unknown> = {}) {
  return {
    syncService: {
      // Files document of a shared dossier (filesSync.ts), absent here
      getFilesDoc: () => null,
      onFilesChange: () => () => {},
      setMessageHandler: () => {},
      getYDoc: () => ydoc(),
      // The store only writes into the shown dossier's Y.Doc (getYDocFor)
      getYDocFor: (id: string | null | undefined) => (id ? ydoc() : null),
      isConnected: () => false,
      getProvider: () => null,
      broadcastAsset: vi.fn(),
      setAtRestDek: vi.fn(),
      onStateChange: vi.fn(),
      onAwarenessChange: vi.fn(),
      getAwareness: () => null,
      ...overrides,
    },
  };
}

/** fileService with no file stored */
export function fileServiceMock() {
  return {
    fileService: {
      getAssetsByDossier: vi.fn().mockResolvedValue([]),
      saveAsset: vi.fn(),
      deleteAsset: vi.fn().mockResolvedValue(undefined),
      getFileBlob: vi.fn().mockResolvedValue(null),
    },
  };
}

/** The plugin event bus, silent */
export function pluginEventBusMock() {
  return { emit: vi.fn(), setCurrentDossierIdGetter: vi.fn() };
}
