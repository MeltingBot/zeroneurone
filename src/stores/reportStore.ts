import { create } from 'zustand';
import * as Y from 'yjs';
import type { Report, ReportSection, DossierId, ReportSectionId } from '../types';
import { storage } from '../db/storage';
import { reportRepository } from '../db/repositories/reportRepository';
import { syncService } from '../services/syncService';
import { getYMaps } from '../types/yjs';
import {
  reportToYMap,
  yMapToReport,
  updateReportYMap,
  addSectionToYMap,
  updateSectionInYMap,
  removeSectionFromYMap,
  reorderSectionsInYMap,
} from '../services/yjs/reportMapper';
import { assertDossierWritable } from '../utils/dossierLock';
import { emit as emitPluginEvent } from '../plugins/pluginEventBus';

interface ReportState {
  // Current report for the active dossier
  currentReport: Report | null;

  // Which section is being actively edited
  activeSectionId: ReportSectionId | null;

  // Track unsaved changes

  // Loading state
  isLoading: boolean;

  // Actions - Report lifecycle
  loadReport: (dossierId: DossierId) => Promise<void>;
  createReport: (dossierId: DossierId, title: string) => Promise<Report>;
  updateReportTitle: (title: string) => Promise<void>;

  // Actions - Sections
  addSection: (title?: string) => Promise<ReportSection | null>;
  updateSection: (sectionId: ReportSectionId, changes: Partial<Omit<ReportSection, 'id'>>) => Promise<void>;
  removeSection: (sectionId: ReportSectionId) => Promise<void>;
  restoreSection: (section: ReportSection) => Promise<void>;
  reorderSections: (sectionIds: ReportSectionId[]) => Promise<void>;

  // Actions - UI state
  setActiveSection: (sectionId: ReportSectionId | null) => void;

  // Internal: sync from Y.Doc
  _syncFromYDoc: () => void;

  // Internal: setup Y.Doc observer
  _setupObserver: () => (() => void) | null;
}

let ydocObserverCleanup: (() => void) | null = null;

/**
 * report:updated events. Section text is saved every few hundred ms while
 * typing: edits of one section are merged into one event, sent after a few
 * seconds without typing (or when the report is closed). Other actions are
 * sent at once.
 */
const REPORT_TRACE_DELAY_MS = 5000;
const pendingReportTraces = new Map<string, { timer: ReturnType<typeof setTimeout>; send: () => void }>();

function traceReport(dossierId: string, action: string, sectionId?: string): void {
  const send = () => emitPluginEvent('report:updated', dossierId, undefined, sectionId ? { action, sectionId } : { action });
  if (action !== 'section-updated' || !sectionId) {
    send();
    return;
  }
  const key = `${dossierId}:${sectionId}`;
  const pending = pendingReportTraces.get(key);
  if (pending) clearTimeout(pending.timer);
  const timer = setTimeout(() => {
    pendingReportTraces.delete(key);
    send();
  }, REPORT_TRACE_DELAY_MS);
  pendingReportTraces.set(key, { timer, send });
}

/** Send the merged section edits now */
export function flushReportTraces(): void {
  for (const [key, { timer, send }] of pendingReportTraces) {
    clearTimeout(timer);
    pendingReportTraces.delete(key);
    send();
  }
}

export const useReportStore = create<ReportState>((set, get) => ({
  currentReport: null,
  activeSectionId: null,
  isLoading: false,

  loadReport: async (dossierId) => {
    set({ isLoading: true });
    try {
      // First, check what we have in local database
      const localReport = await reportRepository.getByDossier(dossierId);

      // Then, try to load from Y.Doc if available
      const ydoc = syncService.getYDocFor(dossierId);
      if (ydoc) {
        const { reports: reportsMap } = getYMaps(ydoc);

        let ydocReport: Report | null = null;
        for (const [, ymap] of reportsMap.entries()) {
          const invId = ymap.get('dossierId');
          if (invId === dossierId) {
            ydocReport = yMapToReport(ymap, ydoc);
            break;
          }
        }

        if (ydocReport) {
          // If report exists in Y.Doc but NOT in local DB, persist it
          if (!localReport) {
            // Create report in local DB with same ID
            const reportToSave: Report = {
              id: ydocReport.id,
              dossierId,
              title: ydocReport.title,
              sections: ydocReport.sections,
              createdAt: ydocReport.createdAt,
              updatedAt: ydocReport.updatedAt,
            };
            await storage().dossier(dossierId).reports.insert([reportToSave]);
          }

          set({ currentReport: ydocReport, activeSectionId: null });

          // Setup observer if not already
          if (ydocObserverCleanup) {
            ydocObserverCleanup();
          }
          ydocObserverCleanup = get()._setupObserver();
          return;
        }
      }

      // Use local database report
      set({ currentReport: localReport, activeSectionId: null });

      // If we have a report and Y.Doc, sync it to Y.Doc
      if (localReport && ydoc) {
        const { reports: reportsMap } = getYMaps(ydoc);
        if (!reportsMap.has(localReport.id)) {
          ydoc.transact(() => {
            const ymap = reportToYMap(localReport);
            reportsMap.set(localReport.id, ymap);
          });
        }
      }

      // Setup observer if Y.Doc is available
      if (ydoc) {
        if (ydocObserverCleanup) {
          ydocObserverCleanup();
        }
        ydocObserverCleanup = get()._setupObserver();
      }
    } finally {
      set({ isLoading: false });
    }
  },

  createReport: async (dossierId, title) => {
    set({ isLoading: true });
    try {
      // Create in local database first
      const report = await reportRepository.create(dossierId, title);

      // Sync to Y.Doc if available
      const ydoc = syncService.getYDocFor(dossierId);
      if (ydoc) {
        const { reports: reportsMap } = getYMaps(ydoc);
        ydoc.transact(() => {
          const ymap = reportToYMap(report);
          reportsMap.set(report.id, ymap);
        });

        // Setup observer if not already
        if (!ydocObserverCleanup) {
          ydocObserverCleanup = get()._setupObserver();
        }
      }

      set({ currentReport: report });
      return report;
    } finally {
      set({ isLoading: false });
    }
  },

  updateReportTitle: async (title) => {
    assertDossierWritable();
    const { currentReport } = get();
    if (!currentReport) return;
    traceReport(currentReport.dossierId, 'title');

    await reportRepository.update(currentReport.dossierId, currentReport.id, { title });

    const ydoc = syncService.getYDocFor(currentReport.dossierId);
    if (ydoc) {
      const { reports: reportsMap } = getYMaps(ydoc);
      const ymap = reportsMap.get(currentReport.id) as Y.Map<unknown> | undefined;
      if (ymap) {
        updateReportYMap(ymap, { title }, ydoc);
      }
    }

    set({
      currentReport: { ...currentReport, title, updatedAt: new Date() },
    });
  },

  addSection: async (title = '') => {
    assertDossierWritable();
    const { currentReport } = get();
    if (!currentReport) return null;
    traceReport(currentReport.dossierId, 'section-added');

    const section = await reportRepository.addSection(currentReport.dossierId, currentReport.id, title);

    // Sync to Y.Doc if available
    const ydoc = syncService.getYDocFor(currentReport.dossierId);
    if (ydoc) {
      const { reports: reportsMap } = getYMaps(ydoc);
      const ymap = reportsMap.get(currentReport.id) as Y.Map<unknown> | undefined;
      if (ymap) {
        addSectionToYMap(ymap, section, ydoc);
      }
    }

    const updatedReport = {
      ...currentReport,
      sections: [...currentReport.sections, section],
      updatedAt: new Date(),
    };
    set({ currentReport: updatedReport, activeSectionId: section.id });
    return section;
  },

  updateSection: async (sectionId, changes) => {
    assertDossierWritable();
    const { currentReport } = get();
    if (!currentReport) return;
    traceReport(currentReport.dossierId, 'section-updated', sectionId);

    await reportRepository.updateSection(currentReport.dossierId, currentReport.id, sectionId, changes);

    const ydoc = syncService.getYDocFor(currentReport.dossierId);
    if (ydoc) {
      const { reports: reportsMap } = getYMaps(ydoc);
      const ymap = reportsMap.get(currentReport.id) as Y.Map<unknown> | undefined;
      if (ymap) {
        updateSectionInYMap(ymap, sectionId, changes, ydoc);
      }
    }

    const updatedSections = currentReport.sections.map((s) =>
      s.id === sectionId ? { ...s, ...changes } : s
    );
    set({
      currentReport: { ...currentReport, sections: updatedSections, updatedAt: new Date() },
    });
  },

  removeSection: async (sectionId) => {
    assertDossierWritable();
    const { currentReport, activeSectionId } = get();
    if (!currentReport) return;
    traceReport(currentReport.dossierId, 'section-removed', sectionId);

    await reportRepository.removeSection(currentReport.dossierId, currentReport.id, sectionId);

    const ydoc = syncService.getYDocFor(currentReport.dossierId);
    if (ydoc) {
      const { reports: reportsMap } = getYMaps(ydoc);
      const ymap = reportsMap.get(currentReport.id) as Y.Map<unknown> | undefined;
      if (ymap) {
        removeSectionFromYMap(ymap, sectionId, ydoc);
      }
    }

    const updatedSections = currentReport.sections
      .filter((s) => s.id !== sectionId)
      .map((s, i) => ({ ...s, order: i }));

    set({
      currentReport: { ...currentReport, sections: updatedSections, updatedAt: new Date() },
      activeSectionId: activeSectionId === sectionId ? null : activeSectionId,
    });
  },

  restoreSection: async (section: ReportSection) => {
    assertDossierWritable();
    const { currentReport } = get();
    if (!currentReport) return;
    traceReport(currentReport.dossierId, 'section-restored', section.id);

    // Re-insert at correct position and reorder
    const updatedSections = [...currentReport.sections, section]
      .sort((a, b) => a.order - b.order)
      .map((s, i) => ({ ...s, order: i }));

    // Persist to local database
    await reportRepository.update(currentReport.dossierId, currentReport.id, { sections: updatedSections });

    // Sync to Y.Doc if available
    const ydoc = syncService.getYDocFor(currentReport.dossierId);
    if (ydoc) {
      const { reports: reportsMap } = getYMaps(ydoc);
      const ymap = reportsMap.get(currentReport.id) as Y.Map<unknown> | undefined;
      if (ymap) {
        addSectionToYMap(ymap, section, ydoc);
      }
    }

    set({
      currentReport: { ...currentReport, sections: updatedSections, updatedAt: new Date() },
      activeSectionId: section.id,
    });
  },

  reorderSections: async (sectionIds) => {
    assertDossierWritable();
    const { currentReport } = get();
    if (!currentReport) return;
    traceReport(currentReport.dossierId, 'sections-reordered');

    await reportRepository.reorderSections(currentReport.dossierId, currentReport.id, sectionIds);

    const ydoc = syncService.getYDocFor(currentReport.dossierId);
    if (ydoc) {
      const { reports: reportsMap } = getYMaps(ydoc);
      const ymap = reportsMap.get(currentReport.id) as Y.Map<unknown> | undefined;
      if (ymap) {
        reorderSectionsInYMap(ymap, sectionIds, ydoc);
      }
    }

    const sectionMap = new Map(currentReport.sections.map((s) => [s.id, s]));
    const updatedSections = sectionIds
      .map((id, i) => {
        const section = sectionMap.get(id);
        return section ? { ...section, order: i } : null;
      })
      .filter((s): s is ReportSection => s !== null);

    set({
      currentReport: { ...currentReport, sections: updatedSections, updatedAt: new Date() },
    });
  },

  setActiveSection: (sectionId) => {
    set({ activeSectionId: sectionId });
  },

  // ============================================================================
  // INTERNAL: Y.DOC SYNC
  // ============================================================================

  _syncFromYDoc: () => {
    const { currentReport } = get();
    const ydoc = currentReport ? syncService.getYDocFor(currentReport.dossierId) : null;
    if (!ydoc || !currentReport) {
      return;
    }

    const { reports: reportsMap } = getYMaps(ydoc);
    const ymap = reportsMap.get(currentReport.id) as Y.Map<unknown> | undefined;

    if (!ymap) {
      return;
    }

    try {
      const reportFromYDoc = yMapToReport(ymap, ydoc);

      // Only update if there are actual changes
      const currentJson = JSON.stringify({
        title: currentReport.title,
        sections: currentReport.sections,
      });
      const newJson = JSON.stringify({
        title: reportFromYDoc.title,
        sections: reportFromYDoc.sections,
      });

      if (currentJson !== newJson) {
        const updatedReport = {
          ...currentReport,
          title: reportFromYDoc.title,
          sections: reportFromYDoc.sections,
          updatedAt: reportFromYDoc.updatedAt,
        };
        set({ currentReport: updatedReport });

        // Also persist to local database for export consistency
        storage().dossier(currentReport.dossierId).reports.patch([{ id: currentReport.id, changes: {
          title: updatedReport.title,
          sections: updatedReport.sections,
          updatedAt: updatedReport.updatedAt,
        } }]).catch((err) => {
          console.error('[reportStore] Error persisting Y.Doc sync to DB:', err);
        });
      }
    } catch (error) {
      console.error('[reportStore] Error syncing from Y.Doc:', error);
    }
  },

  _setupObserver: () => {
    const ydoc = syncService.getYDoc();
    if (!ydoc) {
      return null;
    }

    const { reports: reportsMap } = getYMaps(ydoc);

    // Sync via microtask to batch rapid Y.js changes without losing updates
    let syncPending = false;
    const scheduleSync = () => {
      if (syncPending) return;
      syncPending = true;
      queueMicrotask(() => {
        syncPending = false;
        get()._syncFromYDoc();
      });
    };

    const reportsObserver = () => {
      scheduleSync();
    };

    reportsMap.observeDeep(reportsObserver);

    return () => {
      reportsMap.unobserveDeep(reportsObserver);
    };
  },
}));
