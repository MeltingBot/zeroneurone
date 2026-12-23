import { useEffect, useCallback, useState, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { FileText, Plus, Loader2, Upload, Link2, Link2Off, Globe, Trash2 } from 'lucide-react';
import { useDossierStore, useReportStore, useHistoryStore } from '../../stores';
import { usePlugins } from '../../plugins/usePlugins';
import { ReportSectionEditor } from '../report/ReportSectionEditor';
import { ConfirmDeleteModal } from '../modals/ConfirmDeleteModal';
import type { ReportSection } from '../../types';
import { Input, IconButton } from '../common';
import { exportInteractiveReport } from '../../services/exportInteractiveReportService';
import { emitExport } from '../../plugins/pluginEventBus';
import { stripReportRefs } from '../../utils/reportRefs';
import { downloadBlob } from '../../utils/download';
import { useShallow } from 'zustand/react/shallow';

export function ReportPanel() {
  const { t } = useTranslation(['panels', 'modals', 'common']);
  const { currentDossier, elements, links, assets } = useDossierStore(useShallow((s) => ({ currentDossier: s.currentDossier, elements: s.elements, links: s.links, assets: s.assets })));
  const {
    currentReport,
    isLoading,
    activeSectionId,
    loadReport,
    createReport,
    updateReportTitle,
    deleteReport,
    addSection,
    updateSection,
    removeSection,
    reorderSections,
    setActiveSection,
  } = useReportStore(
    useShallow((s) => ({
      currentReport: s.currentReport,
      isLoading: s.isLoading,
      activeSectionId: s.activeSectionId,
      loadReport: s.loadReport,
      createReport: s.createReport,
      updateReportTitle: s.updateReportTitle,
      deleteReport: s.deleteReport,
      addSection: s.addSection,
      updateSection: s.updateSection,
      removeSection: s.removeSection,
      reorderSections: s.reorderSections,
      setActiveSection: s.setActiveSection,
    })),
  );

  // Drag and drop state
  const [draggingSectionId, setDraggingSectionId] = useState<string | null>(null);
  const [dragOverSectionId, setDragOverSectionId] = useState<string | null>(null);
  const dragCounter = useRef(0);

  const reportToolbarPlugins = usePlugins('report:toolbar');

  // Deletions waiting for their confirmation
  const [sectionToDelete, setSectionToDelete] = useState<ReportSection | null>(null);
  const [confirmReportDelete, setConfirmReportDelete] = useState(false);

  // Export options
  const [exportWithLinks, setExportWithLinks] = useState(true);

  // Load or create report when dossier changes
  useEffect(() => {
    if (!currentDossier) return;

    loadReport(currentDossier.id);
  }, [currentDossier, loadReport]);

  // Drag and drop handlers
  const handleDragStart = useCallback((sectionId: string) => {
    setDraggingSectionId(sectionId);
  }, []);

  const handleDragEnter = useCallback((sectionId: string) => {
    dragCounter.current++;
    if (sectionId !== draggingSectionId) {
      setDragOverSectionId(sectionId);
    }
  }, [draggingSectionId]);

  const handleDragLeave = useCallback(() => {
    dragCounter.current--;
    if (dragCounter.current === 0) {
      setDragOverSectionId(null);
    }
  }, []);

  const handleDrop = useCallback(
    (targetSectionId: string) => {
      if (!draggingSectionId || !currentReport || draggingSectionId === targetSectionId) {
        setDraggingSectionId(null);
        setDragOverSectionId(null);
        dragCounter.current = 0;
        return;
      }

      // Reorder: move draggingSectionId to the position of targetSectionId
      const currentOrder = currentReport.sections.map((s) => s.id);
      const fromIndex = currentOrder.indexOf(draggingSectionId);
      const toIndex = currentOrder.indexOf(targetSectionId);

      if (fromIndex !== -1 && toIndex !== -1) {
        currentOrder.splice(fromIndex, 1);
        currentOrder.splice(toIndex, 0, draggingSectionId);
        reorderSections(currentOrder);
      }

      setDraggingSectionId(null);
      setDragOverSectionId(null);
      dragCounter.current = 0;
    },
    [draggingSectionId, currentReport, reorderSections]
  );

  const handleDragEnd = useCallback(() => {
    setDraggingSectionId(null);
    setDragOverSectionId(null);
    dragCounter.current = 0;
  }, []);

  // Handle creating report if none exists
  const handleCreateReport = useCallback(async () => {
    if (!currentDossier) return;
    await createReport(currentDossier.id, t('report.defaultTitle'));
  }, [currentDossier, createReport, t]);

  const handleAddSection = useCallback(async () => {
    await addSection(t('report.defaultSectionTitle'));
  }, [addSection, t]);

  const handleConfirmSectionDelete = useCallback(async () => {
    if (!sectionToDelete) return;
    useHistoryStore.getState().pushAction({
      type: 'delete-section',
      undo: { snapshot: { ...sectionToDelete } },
      redo: { snapshot: sectionToDelete.id },
    });
    await removeSection(sectionToDelete.id);
  }, [sectionToDelete, removeSection]);

  const handleTitleChange = useCallback(
    (e: React.ChangeEvent<HTMLInputElement>) => {
      updateReportTitle(e.target.value);
    },
    [updateReportTitle]
  );

  const handleExportMarkdown = useCallback(
    (keepLinks: boolean) => {
      if (!currentReport) return;

      // Build markdown content
      let markdown = `# ${currentReport.title}\n\n`;

      for (const section of currentReport.sections) {
        markdown += `## ${section.title}\n\n`;

        let content = section.content;
        if (!keepLinks) {
          // Replace [[Label|uuid]] with just Label
          content = stripReportRefs(content);
        }

        markdown += content + '\n\n';
      }

      // Create and download file
      const blob = new Blob([markdown], { type: 'text/markdown;charset=utf-8' });
      downloadBlob(blob, `${currentReport.title || 'report'}.md`);
      emitExport('report-md', undefined, currentReport.dossierId);
    },
    [currentReport]
  );

  // Export report as interactive HTML
  const handleExportHTML = useCallback(async () => {
    if (!currentReport || !currentDossier) return;

    try {
      const blob = await exportInteractiveReport(
        currentDossier,
        currentReport,
        elements,
        links,
        assets
      );

      downloadBlob(blob, `${currentReport.title || 'report'}.html`);
      emitExport('report-html', undefined, currentDossier.id);
    } catch (err) {
      console.error('Failed to export interactive report:', err);
    }
  }, [currentReport, currentDossier, elements, links, assets]);

  if (!currentDossier) {
    return (
      <div className="flex-1 flex items-center justify-center p-4">
        <p className="text-sm text-text-secondary">{t('report.noDossier')}</p>
      </div>
    );
  }

  if (isLoading) {
    return (
      <div className="flex-1 flex items-center justify-center p-4">
        <Loader2 size={20} className="animate-spin text-text-tertiary" />
      </div>
    );
  }

  // No report yet - show create button
  if (!currentReport) {
    return (
      <div className="flex-1 flex flex-col items-center justify-center p-4 gap-3">
        <FileText size={32} className="text-text-tertiary" />
        <p className="text-sm text-text-secondary text-center">{t('report.noReport')}</p>
        <button
          onClick={handleCreateReport}
          className="flex items-center gap-1.5 px-3 py-1.5 text-sm font-medium text-white bg-accent rounded hover:bg-accent/90 transition-colors"
        >
          <Plus size={14} />
          {t('report.createReport')}
        </button>
      </div>
    );
  }

  return (
    <div className="flex-1 flex flex-col overflow-hidden">
      {/* Export toolbar */}
      <div className="px-3 py-1.5 border-b border-border-default flex items-center justify-end gap-1.5">
        <span className="text-xs text-text-tertiary mr-auto">{t('report.export')}</span>
        <IconButton
          onClick={() => setExportWithLinks(!exportWithLinks)}
          title={exportWithLinks ? t('report.exportWithLinks') : t('report.exportWithoutLinks')}
          className={exportWithLinks ? 'text-accent' : 'text-text-tertiary'}
        >
          {exportWithLinks ? <Link2 size={14} /> : <Link2Off size={14} />}
        </IconButton>
        <IconButton
          onClick={() => handleExportMarkdown(exportWithLinks)}
          title={t('report.exportMd')}
          className="text-text-secondary hover:text-accent"
        >
          <Upload size={14} />
        </IconButton>
        <IconButton
          onClick={handleExportHTML}
          title={t('report.exportHtml')}
          className="text-text-secondary hover:text-accent"
        >
          <Globe size={14} />
        </IconButton>
        {reportToolbarPlugins.map((PluginComponent, i) => (
          <PluginComponent key={`rtp-${i}`} dossierId={currentDossier.id} />
        ))}
      </div>

      {/* Report title */}
      <div className="px-3 py-2 border-b border-border-default flex items-center gap-1">
        <Input
          value={currentReport.title}
          onChange={handleTitleChange}
          placeholder={t('report.titlePlaceholder')}
          className="font-medium flex-1"
        />
        <IconButton
          onClick={() => setConfirmReportDelete(true)}
          title={t('report.deleteReport')}
          className="text-text-tertiary hover:text-error"
          data-testid="report-delete"
        >
          <Trash2 size={14} />
        </IconButton>
      </div>

      {/* Sections list */}
      <div className="flex-1 overflow-y-auto">
        {currentReport.sections.length === 0 ? (
          <div className="p-4 text-center">
            <p className="text-sm text-text-tertiary mb-3">{t('report.noSections')}</p>
          </div>
        ) : (
          <div className="divide-y divide-border-default">
            {currentReport.sections.map((section) => (
              <ReportSectionEditor
                key={section.id}
                section={section}
                isActive={activeSectionId === section.id}
                onActivate={() => setActiveSection(section.id)}
                onUpdate={(changes) => updateSection(section.id, changes)}
                onDelete={() => setSectionToDelete(section)}
                isDragging={draggingSectionId === section.id}
                isDragOver={dragOverSectionId === section.id}
                onDragStart={() => handleDragStart(section.id)}
                onDragEnter={() => handleDragEnter(section.id)}
                onDragLeave={handleDragLeave}
                onDrop={() => handleDrop(section.id)}
                onDragEnd={handleDragEnd}
              />
            ))}
          </div>
        )}
      </div>

      {/* Add section button */}
      <div className="px-3 py-2 border-t border-border-default">
        <button
          onClick={handleAddSection}
          className="w-full flex items-center justify-center gap-1.5 px-3 py-2 text-sm text-text-secondary border border-dashed border-border-default rounded hover:border-accent hover:text-accent transition-colors"
        >
          <Plus size={14} />
          {t('report.addSection')}
        </button>
      </div>

      <ConfirmDeleteModal
        isOpen={sectionToDelete !== null}
        onClose={() => setSectionToDelete(null)}
        onConfirm={handleConfirmSectionDelete}
        title={t('report.deleteSection')}
        message={t('report.deleteSectionConfirm', { title: sectionToDelete?.title || t('report.defaultSectionTitle') })}
      />
      <ConfirmDeleteModal
        isOpen={confirmReportDelete}
        onClose={() => setConfirmReportDelete(false)}
        onConfirm={deleteReport}
        title={t('report.deleteReport')}
        message={t('report.deleteReportConfirm', { title: currentReport.title || t('report.defaultTitle') })}
        secondaryAction={{ label: t('common:actions.export'), title: t('report.exportMd'), onClick: () => handleExportMarkdown(exportWithLinks), testId: 'report-delete-export' }}
      />
    </div>
  );
}
