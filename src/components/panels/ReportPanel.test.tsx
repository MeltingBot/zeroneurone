// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { Dossier, Report, ReportSectionId } from '../../types';

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (k: string) => k, i18n: { language: 'fr' } }) }));
vi.mock('../../plugins/pluginEventBus', async () => ({ ...(await import('../../test/storeMocks')).pluginEventBusMock(), emitExport: () => {} }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const report: Report = {
  id: 'r1', dossierId: 'd1', title: 'Rapport',
  sections: [{ id: 's1' as ReportSectionId, title: 'Faits', order: 0, content: 'Texte', elementIds: [], graphSnapshot: null }],
  createdAt: new Date(0), updatedAt: new Date(0),
};

describe('ReportPanel deletions', () => {
  let root: Root | null = null;
  const removeSection = vi.fn(async () => {});
  const deleteReport = vi.fn(async () => {});

  beforeEach(async () => {
    removeSection.mockClear();
    deleteReport.mockClear();
    const { useDossierStore, useReportStore } = await import('../../stores');
    useDossierStore.setState({ currentDossier: { id: 'd1', name: 'Dossier' } as Dossier });
    useReportStore.setState({ currentReport: report, isLoading: false, loadReport: async () => {}, removeSection, deleteReport });
  });

  afterEach(() => {
    act(() => root?.unmount());
    root = null;
    document.body.innerHTML = '';
  });

  async function renderPanel() {
    const { ReportPanel } = await import('./ReportPanel');
    const el = document.createElement('div');
    document.body.appendChild(el);
    root = createRoot(el);
    await act(async () => root!.render(<ReportPanel />));
  }

  const confirm = () => document.querySelector<HTMLButtonElement>('[data-testid="confirm-delete"]');

  it('asks before deleting a section', async () => {
    await renderPanel();
    await act(async () => document.querySelector<HTMLButtonElement>('button[title="report.deleteSection"]')!.click());
    expect(removeSection).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain('report.deleteSectionConfirm');
    await act(async () => confirm()!.click());
    expect(removeSection).toHaveBeenCalledWith('s1');
    expect(confirm()).toBeNull();
  });

  it('asks before deleting the whole report', async () => {
    await renderPanel();
    await act(async () => document.querySelector<HTMLButtonElement>('[data-testid="report-delete"]')!.click());
    expect(deleteReport).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain('report.deleteReportConfirm');
    await act(async () => confirm()!.click());
    expect(deleteReport).toHaveBeenCalledOnce();
  });

  it('offers a Markdown export of the report before deleting it', async () => {
    const download = vi.spyOn(await import('../../utils/download'), 'downloadBlob').mockImplementation(() => {});
    await renderPanel();
    await act(async () => document.querySelector<HTMLButtonElement>('[data-testid="report-delete"]')!.click());
    await act(async () => document.querySelector<HTMLButtonElement>('[data-testid="report-delete-export"]')!.click());
    expect(download).toHaveBeenCalledWith(expect.any(Blob), 'Rapport.md');
    expect(await (download.mock.calls[0][0] as Blob).text()).toContain('## Faits');
    // Still open: the deletion is still to confirm
    expect(deleteReport).not.toHaveBeenCalled();
    expect(confirm()).not.toBeNull();
    download.mockRestore();
  });
});
