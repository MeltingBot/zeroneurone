import { create } from 'zustand';
import * as Y from 'yjs';
import type { Report, ReportSection, DossierId, ReportSectionId } from '../types';
import { storage } from '../db/storage';
import { reportRepository, createDefaultSection } from '../db/repositories/reportRepository';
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
import { onPersistFailure } from '../utils/persistError';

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
  /** Delete the whole report, here and for everyone on the dossier */
  deleteReport: () => Promise<void>;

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

/**
 * Report changes show at once: the state and the Y.Doc change in the same
 * tick, then the database write is queued (it may wait behind other writes
 * of the store). A failed write is reported, as for the graph.
 */
function persistReport(report: Report, changes: Partial<Pick<Report, 'title' | 'sections' | 'updatedAt'>>, context: string): void {
  reportRepository
    .update(report.dossierId, report.id, changes)
    .catch((error) => onPersistFailure(error, `report.${context}`));
}

/** Apply a change to the report's Y.Doc map, when the dossier has one. */
function inReportYMap(report: Report, change: (ymap: Y.Map<unknown>, ydoc: Y.Doc) => void): void {
  const ydoc = syncService.getYDocFor(report.dossierId);
  if (!ydoc) return;
  const { reports: reportsMap } = getYMaps(ydoc);
  const ymap = reportsMap.get(report.id) as Y.Map<unknown> | undefined;
  if (ymap) change(ymap, ydoc);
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

    set({ currentReport: { ...currentReport, title, updatedAt: new Date() } });
    inReportYMap(currentReport, (ymap, ydoc) => updateReportYMap(ymap, { title }, ydoc));
    persistReport(currentReport, { title }, 'title');
  },

  deleteReport: async () => {
    assertDossierWritable();
    const { currentReport } = get();
    if (!currentReport) return;
    // The database first: a failed deletion leaves the report as it was
    await reportRepository.delete(currentReport.dossierId, currentReport.id);
    traceReport(currentReport.dossierId, 'report-deleted');
    // Cleared before the Y.Doc change, which the observer would read as remote
    set({ currentReport: null, activeSectionId: null });
    const ydoc = syncService.getYDocFor(currentReport.dossierId);
    if (ydoc) {
      const { reports: reportsMap } = getYMaps(ydoc);
      if (reportsMap.has(currentReport.id)) ydoc.transact(() => reportsMap.delete(currentReport.id));
    }
  },

  addSection: async (title = '') => {
    assertDossierWritable();
    const { currentReport } = get();
    if (!currentReport) return null;
    traceReport(currentReport.dossierId, 'section-added');

    const section = createDefaultSection(title, currentReport.sections.length);
    const sections = [...currentReport.sections, section];
    set({ currentReport: { ...currentReport, sections, updatedAt: new Date() }, activeSectionId: section.id });
    inReportYMap(currentReport, (ymap, ydoc) => addSectionToYMap(ymap, section, ydoc));
    persistReport(currentReport, { sections }, 'addSection');
    return section;
  },

  updateSection: async (sectionId, changes) => {
    assertDossierWritable();
    const { currentReport } = get();
    if (!currentReport) return;
    traceReport(currentReport.dossierId, 'section-updated', sectionId);

    const sections = currentReport.sections.map((s) => (s.id === sectionId ? { ...s, ...changes } : s));
    set({ currentReport: { ...currentReport, sections, updatedAt: new Date() } });
    inReportYMap(currentReport, (ymap, ydoc) => updateSectionInYMap(ymap, sectionId, changes, ydoc));
    persistReport(currentReport, { sections }, 'updateSection');
  },

  removeSection: async (sectionId) => {
    assertDossierWritable();
    const { currentReport, activeSectionId } = get();
    if (!currentReport) return;
    traceReport(currentReport.dossierId, 'section-removed', sectionId);

    const sections = currentReport.sections
      .filter((s) => s.id !== sectionId)
      .map((s, i) => ({ ...s, order: i }));
    set({
      currentReport: { ...currentReport, sections, updatedAt: new Date() },
      activeSectionId: activeSectionId === sectionId ? null : activeSectionId,
    });
    inReportYMap(currentReport, (ymap, ydoc) => removeSectionFromYMap(ymap, sectionId, ydoc));
    persistReport(currentReport, { sections }, 'removeSection');
  },

  restoreSection: async (section: ReportSection) => {
    assertDossierWritable();
    const { currentReport } = get();
    if (!currentReport) return;
    traceReport(currentReport.dossierId, 'section-restored', section.id);

    // Back at its place (the sections after it were renumbered when it was removed)
    const others = currentReport.sections.filter((s) => s.id !== section.id);
    const at = Math.max(0, Math.min(section.order, others.length));
    const sections = [...others.slice(0, at), section, ...others.slice(at)].map((s, i) => ({ ...s, order: i }));
    set({ currentReport: { ...currentReport, sections, updatedAt: new Date() }, activeSectionId: section.id });
    inReportYMap(currentReport, (ymap, ydoc) => {
      addSectionToYMap(ymap, sections[at], ydoc);
      reorderSectionsInYMap(ymap, sections.map((s) => s.id), ydoc);
    });
    persistReport(currentReport, { sections }, 'restoreSection');
  },

  reorderSections: async (sectionIds) => {
    assertDossierWritable();
    const { currentReport } = get();
    if (!currentReport) return;
    traceReport(currentReport.dossierId, 'sections-reordered');

    const byId = new Map(currentReport.sections.map((s) => [s.id, s]));
    const sections = sectionIds
      .map((id, i) => {
        const section = byId.get(id);
        return section ? { ...section, order: i } : null;
      })
      .filter((s): s is ReportSection => s !== null);
    set({ currentReport: { ...currentReport, sections, updatedAt: new Date() } });
    inReportYMap(currentReport, (ymap, ydoc) => reorderSectionsInYMap(ymap, sectionIds, ydoc));
    persistReport(currentReport, { sections }, 'reorderSections');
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

        // Also persist to local database for export consistency, after the
        // report writes already asked
        persistReport(currentReport, {
          title: updatedReport.title,
          sections: updatedReport.sections,
          updatedAt: updatedReport.updatedAt,
        }, 'syncFromYDoc');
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

    const reportsObserver = (events: Y.YEvent<Y.AbstractType<unknown>>[], transaction: Y.Transaction) => {
      // The report deleted by someone else: gone here too, its local copy
      // included (loading it again would put it back in the dossier)
      const shown = get().currentReport;
      if (shown && !transaction.local && events.some((e) => e.target === reportsMap && e.keys.get(shown.id)?.action === 'delete')) {
        set({ currentReport: null, activeSectionId: null });
        reportRepository.delete(shown.dossierId, shown.id).catch((error) => onPersistFailure(error, 'report.remoteDelete'));
        return;
      }
      scheduleSync();
    };

    reportsMap.observeDeep(reportsObserver);

    return () => {
      reportsMap.unobserveDeep(reportsObserver);
    };
  },
}));
