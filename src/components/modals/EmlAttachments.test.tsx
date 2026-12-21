// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { Asset } from '../../types';

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (k: string) => k, i18n: { language: 'fr' } }) }));
vi.mock('../../services/fileService', async () => (await import('../../test/storeMocks')).fileServiceMock());
vi.mock('../../plugins/pluginEventBus', async () => (await import('../../test/storeMocks')).pluginEventBusMock());

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const MAIL: Asset = {
  id: 'a-mail', dossierId: 'd1', filename: 'mail.eml', mimeType: 'message/rfc822', size: 100,
  hash: 'h', opfsPath: 'x', thumbnailDataUrl: null, extractedText: null, createdAt: new Date(0),
};

describe('EmlAttachments', () => {
  let root: Root | null = null;
  afterEach(() => {
    act(() => root?.unmount());
    root = null;
    document.body.innerHTML = '';
  });

  it('shows an attachment above the mail from its own bytes, not from the dossier storage', async () => {
    const { EmlAttachments } = await import('./EmlAttachments');
    const { fileService } = await import('../../services/fileService');
    const bytes = new TextEncoder().encode('numéro;nom\n0639980001;Exemple');
    const attachments = [
      { filename: 'liste.csv', mimeType: 'text/csv', size: bytes.length, bytes: () => bytes },
      { filename: 'outil.exe', mimeType: 'application/octet-stream', size: 3, bytes: () => new Uint8Array(3) },
    ];
    const onPreviewOpen = vi.fn();
    const el = document.createElement('div');
    document.body.appendChild(el);
    root = createRoot(el);
    act(() => root!.render(<EmlAttachments mail={MAIL} attachments={attachments} onPreviewOpen={onPreviewOpen} />));

    const eyes = document.querySelectorAll<HTMLButtonElement>('[data-testid="eml-attachment-preview"]');
    expect(eyes).toHaveLength(1);
    await act(async () => {
      eyes[0].click();
    });
    await vi.waitFor(() => expect(document.body.textContent).toContain('0639980001;Exemple'));
    expect(document.body.textContent).toContain('liste.csv');
    expect(onPreviewOpen).toHaveBeenLastCalledWith(true);
    expect(fileService.getAssetFile).toBeUndefined();
  });
});
