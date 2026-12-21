// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import type { Dossier } from '../../types';

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (k: string) => k, i18n: { language: 'fr' } }) }));
vi.mock('../../plugins/pluginEventBus', async () => ({ ...(await import('../../test/storeMocks')).pluginEventBusMock(), emitImported: () => {}, importFormatOf: () => 'zip' }));

// The new dossier's storage, held by the import: as in the pool, deleting the
// dossier waits until it is released
const held = vi.hoisted(() => ({ released: null as Promise<void> | null, release: () => {} }));
vi.mock('../../db/storage', () => ({
  storage: () => ({
    onInsert: () => () => {},
    hold: async () => {
      held.released = new Promise<void>((resolve) => { held.release = resolve; });
      return async () => held.release();
    },
  }),
}));
vi.mock('../../services/importService', () => ({
  isEncryptedZipFile: async () => false,
  decryptZipFile: async () => { throw new Error('unused'); },
  importService: {
    // Ends only once cancelled, as an import in progress
    importFromZip: (_f: File, _d: string, _a: unknown, _b: unknown, signal: AbortSignal) =>
      new Promise((resolve) => signal.addEventListener('abort', () =>
        resolve({ success: true, elementsImported: 1, linksImported: 0, assetsImported: 0, reportImported: false, errors: [], warnings: [] }))),
  },
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe('ImportModal cancel', () => {
  let root: Root | null = null;
  afterEach(() => {
    act(() => root?.unmount());
    root = null;
    document.body.innerHTML = '';
  });

  it('deletes the new dossier and ends, the import cancelled right after it started', async () => {
    const { useDossierStore } = await import('../../stores');
    const deleteDossier = vi.fn(async () => { await held.released; });
    useDossierStore.setState({
      dossiers: [],
      createDossier: (async () => ({ id: 'new-d', name: 'x' }) as Dossier) as never,
      deleteDossier: deleteDossier as never,
    });
    const { ImportModal } = await import('./ImportModal');
    const el = document.createElement('div');
    document.body.appendChild(el);
    root = createRoot(el);
    act(() => root!.render(<MemoryRouter><ImportModal isOpen onClose={() => {}} /></MemoryRouter>));

    const input = document.querySelector<HTMLInputElement>('[data-testid="import-file-input"]')!;
    Object.defineProperty(input, 'files', { value: [new File(['PK'], 'dossier.zip', { type: 'application/zip' })] });
    await act(async () => { input.dispatchEvent(new Event('change', { bubbles: true })); });
    await vi.waitFor(() => expect(document.querySelector('[data-testid="import-running"]')).not.toBeNull());

    const cancel = document.querySelector<HTMLButtonElement>('[data-testid="import-running"] button')!;
    await act(async () => cancel.click());
    await vi.waitFor(() => expect(document.querySelector('[data-testid="import-running"]')).toBeNull(), { timeout: 2000 });
    expect(deleteDossier).toHaveBeenCalledWith('new-d');
  });
});
