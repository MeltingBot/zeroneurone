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

const asset = (filename: string, mimeType: string, size: number): Asset => ({
  id: `a-${filename}`, dossierId: 'd1', filename, mimeType, size,
  hash: 'ab12cd34', opfsPath: '', thumbnailDataUrl: null, extractedText: null, createdAt: new Date(0),
});

describe('AssetPreviewModal information pane', () => {
  let root: Root | null = null;
  afterEach(() => {
    act(() => root?.unmount());
    root = null;
    document.body.innerHTML = '';
  });

  async function openInfo(shown: Asset, file: File) {
    const { AssetPreviewModal } = await import('./AssetPreviewModal');
    const el = document.createElement('div');
    document.body.appendChild(el);
    root = createRoot(el);
    act(() => root!.render(<AssetPreviewModal asset={shown} file={file} onClose={() => {}} />));
    await act(async () => {
      document.querySelector<HTMLButtonElement>('[data-testid="preview-info"]')!.click();
    });
    return document.querySelector('aside')!;
  }

  it('shows the file, then what a mail says of itself', async () => {
    const mail = 'From: Expéditeur Fictif <a@exemple.test>\r\nTo: b@exemple.test\r\nSubject: Rendez-vous\r\n\r\nCorps.';
    const file = new File([mail], 'rdv.eml', { type: 'message/rfc822' });
    const pane = await openInfo(asset('rdv.eml', 'message/rfc822', file.size), file);
    await vi.waitFor(() => expect(pane.textContent).toContain('EML'));
    expect(pane.textContent).toContain('detail.files.metaFile');
    expect(pane.textContent).toContain('ab12cd34');
    expect(pane.textContent).toContain('a@exemple.test');
    expect(pane.textContent).toContain('Rendez-vous');
  });

  it('shows the file alone for a video, without reading it', async () => {
    const file = new File([new Uint8Array(8)], 'film.mp4', { type: 'video/mp4' });
    const read = vi.spyOn(file, 'arrayBuffer');
    const pane = await openInfo(asset('film.mp4', 'video/mp4', 8), file);
    await vi.waitFor(() => expect(pane.querySelector('[aria-label="detail.files.noMetadata"]')).not.toBeNull());
    expect(pane.textContent).toContain('film.mp4');
    expect(read).not.toHaveBeenCalled();
  });
});
