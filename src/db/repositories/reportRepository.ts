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

export function createDefaultSection(title: string, order: number): ReportSection {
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

type ReportChanges = Partial<Omit<Report, 'id' | 'dossierId' | 'createdAt'>>;

/** Writes the fields of a report, its update date with them (unless given). */
const patch = (dossierId: DossierId, id: UUID, changes: ReportChanges) =>
  store(dossierId).patch([{ id, changes: { updatedAt: new Date(), ...changes } }]);

/**
 * Report writes waiting for their turn. The store's writes go one at a time,
 * all dossiers together: a report write may wait behind seconds of other
 * writes. The screen does not wait for it; the changes of one report asked
 * meanwhile are merged into one write, the latest value of each field winning.
 */
interface PendingWrite {
  dossierId: DossierId;
  id: UUID;
  changes: ReportChanges;
  done: Array<(failure: { error: unknown } | null) => void>;
}
const pendingWrites = new Map<string, PendingWrite>();
let draining: Promise<void> | null = null;

async function drainWrites(): Promise<void> {
  while (pendingWrites.size > 0) {
    const [key, write] = pendingWrites.entries().next().value as [string, PendingWrite];
    pendingWrites.delete(key);
    let failure: { error: unknown } | null = null;
    try {
      await patch(write.dossierId, write.id, write.changes);
    } catch (error) {
      failure = { error };
    }
    for (const done of write.done) done(failure);
  }
  draining = null;
}

export const reportRepository = {
  async getByDossier(dossierId: DossierId): Promise<Report | null> {
    await this.settled();
    const reports = await store(dossierId).all();
    return reports.length > 0 ? rehydrateReport(reports[0]) : null;
  },

  async getById(dossierId: DossierId, id: UUID): Promise<Report | null> {
    await this.settled();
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

  /**
   * Write fields of a report after the report writes already asked. Settles
   * once written; rejects if this write failed.
   */
  update(dossierId: DossierId, id: UUID, changes: ReportChanges): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      const done = (failure: { error: unknown } | null) => (failure ? reject(failure.error) : resolve());
      const key = `${dossierId}:${id}`;
      const pending = pendingWrites.get(key);
      if (pending) {
        pending.changes = { ...pending.changes, ...changes };
        pending.done.push(done);
      } else {
        pendingWrites.set(key, { dossierId, id, changes, done: [done] });
      }
      if (!draining) draining = drainWrites();
    });
  },

  /** Settles once every report write asked so far is done (written or failed). */
  settled(): Promise<void> {
    return draining ?? Promise.resolve();
  },

  async delete(dossierId: DossierId, id: UUID): Promise<void> {
    await this.settled();
    await store(dossierId).delete([id]);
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
