import * as Y from 'yjs';
import { EncryptedIndexeddbPersistence } from '../../services/encryption/encryptedIndexeddbPersistence';
import { storage } from '../storage';
import { generateUUID } from '../../utils';
import type { Report, ReportSection, DossierId, UUID, ReportSectionId } from '../../types';
import { getYMaps } from '../../types/yjs';
import { yMapToReport } from '../../services/yjs/reportMapper';
import { ydocDatabaseName } from '../../services/yjs/ydocName';

// Helper to rehydrate dates from IndexedDB
function rehydrateReport(report: Report): Report {
  return {
    ...report,
    createdAt: new Date(report.createdAt),
    updatedAt: new Date(report.updatedAt),
  };
}

function createDefaultSection(title: string, order: number): ReportSection {
  return {
    id: generateUUID() as ReportSectionId,
    title,
    order,
    content: '',
    elementIds: [],
    graphSnapshot: null,
  };
}

const store = (dossierId: DossierId) => storage().dossier(dossierId).reports;

/** Writes the fields of a report, its update date with them. */
const patch = (dossierId: DossierId, id: UUID, changes: Partial<Report>) =>
  store(dossierId).patch([{ id, changes: { ...changes, updatedAt: new Date() } }]);

export const reportRepository = {
  async getByDossier(dossierId: DossierId): Promise<Report | null> {
    const reports = await store(dossierId).all();
    return reports.length > 0 ? rehydrateReport(reports[0]) : null;
  },

  async getById(dossierId: DossierId, id: UUID): Promise<Report | null> {
    const report = await store(dossierId).get(id);
    return report ? rehydrateReport(report) : null;
  },

  async create(dossierId: DossierId, title: string): Promise<Report> {
    const report: Report = {
      id: generateUUID(),
      dossierId,
      title,
      sections: [],
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    await store(dossierId).insert([report]);
    return report;
  },

  async update(dossierId: DossierId, id: UUID, changes: Partial<Omit<Report, 'id' | 'dossierId' | 'createdAt'>>): Promise<void> {
    await patch(dossierId, id, changes);
  },

  async delete(dossierId: DossierId, id: UUID): Promise<void> {
    await store(dossierId).delete([id]);
  },

  async addSection(dossierId: DossierId, reportId: UUID, title: string): Promise<ReportSection> {
    const report = await store(dossierId).get(reportId);
    if (!report) throw new Error('Report not found');

    const section = createDefaultSection(title, report.sections.length);
    const updatedSections = [...report.sections, section];

    await patch(dossierId, reportId, { sections: updatedSections });

    return section;
  },

  async updateSection(
    dossierId: DossierId,
    reportId: UUID,
    sectionId: ReportSectionId,
    changes: Partial<Omit<ReportSection, 'id'>>
  ): Promise<void> {
    const report = await store(dossierId).get(reportId);
    if (!report) return;

    const updatedSections = report.sections.map((s) =>
      s.id === sectionId ? { ...s, ...changes } : s
    );

    await patch(dossierId, reportId, { sections: updatedSections });
  },

  async removeSection(dossierId: DossierId, reportId: UUID, sectionId: ReportSectionId): Promise<void> {
    const report = await store(dossierId).get(reportId);
    if (!report) return;

    const updatedSections = report.sections
      .filter((s) => s.id !== sectionId)
      .map((s, i) => ({ ...s, order: i }));

    await patch(dossierId, reportId, { sections: updatedSections });
  },

  async reorderSections(dossierId: DossierId, reportId: UUID, sectionIds: ReportSectionId[]): Promise<void> {
    const report = await store(dossierId).get(reportId);
    if (!report) return;

    const sectionMap = new Map(report.sections.map((s) => [s.id, s]));
    const updatedSections = sectionIds
      .map((id, i) => {
        const section = sectionMap.get(id);
        return section ? { ...section, order: i } : null;
      })
      .filter((s): s is ReportSection => s !== null);

    await patch(dossierId, reportId, { sections: updatedSections });
  },

  /**
   * Get report by dossier, checking both Dexie and Y.Doc storage.
   * This is useful for export from home page where Y.Doc may not be loaded.
   * If found in Y.Doc but not in Dexie, it will be persisted to Dexie.
   */
  async getByDossierWithYDoc(dossierId: DossierId): Promise<Report | null> {
    // First try Dexie
    const dexieReport = await this.getByDossier(dossierId);
    if (dexieReport) {
      return dexieReport;
    }

    // Try to load from Y.Doc via y-indexeddb
    const dbName = ydocDatabaseName(dossierId);
    let ydoc: Y.Doc | null = null;
    let provider: EncryptedIndexeddbPersistence | null = null;

    try {
      ydoc = new Y.Doc();
      provider = new EncryptedIndexeddbPersistence(dbName, ydoc);

      // Wait for data to sync from IndexedDB
      await provider.whenSynced;

      const { reports: reportsMap } = getYMaps(ydoc);

      let foundReport: Report | null = null;
      for (const [, ymap] of reportsMap.entries()) {
        const invId = ymap.get('dossierId');
        if (invId === dossierId) {
          foundReport = yMapToReport(ymap);
          break;
        }
      }

      if (foundReport && foundReport.sections.length > 0) {
        // Persist to Dexie for future use
        await store(dossierId).insert([foundReport]);
        return rehydrateReport(foundReport);
      }

      return null;
    } catch (error) {
      console.error('[reportRepository] Error loading from Y.Doc:', error);
      return null;
    } finally {
      // Clean up
      if (provider) {
        await provider.destroy();
      }
      if (ydoc) {
        ydoc.destroy();
      }
    }
  },
};
