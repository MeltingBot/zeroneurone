import type { Dossier } from '../types';
import { withExportProgress } from './exportProgress';
import { exportService, type ExportedFile } from './exportService';
import { loadDossierSnapshot } from './dossierSnapshot';
import { downloadBlob } from '../utils/download';
import { toLocalDateKey } from '../utils/dates';

/**
 * A dossier saved as a ZIP (its DataLake included), from its stored state, the
 * progress shown; encrypted with `password` when given (.znzip, as the export
 * window makes it).
 */
export async function exportDossierZip(dossier: Dossier, password?: string): Promise<ExportedFile | undefined> {
  return withExportProgress(async () => {
    const s = await loadDossierSnapshot(dossier.id);
    if (!password) {
      // Its SHA-256 given back, to be shown
      return exportService.exportDossier(
        'zip', dossier, s.elements, s.links, s.assets, s.report, s.tabs, s.views, s.queries, s.queryHistory, s.comments,
      );
    }
    const blob = await exportService.exportToEncryptedZip(
      password, dossier, s.elements, s.links, s.assets, s.report, s.tabs, s.views, s.queries, s.queryHistory, s.comments,
    );
    const now = new Date();
    const timestamp = `${toLocalDateKey(now)}_${now.toTimeString().slice(0, 8).replace(/:/g, '-')}`;
    downloadBlob(blob, `${dossier.name.replace(/[^a-z0-9]/gi, '_')}_${timestamp}.znzip`);
    return undefined;
  });
}

/** How the export offered before a deletion is written: a plain ZIP, or one encrypted with a password typed twice */
export interface DeleteExportState {
  encrypted: boolean;
  password: string;
  confirm: string;
}

/** The export can run: a plain ZIP, or a password given twice the same */
export function exportReady(s: DeleteExportState): boolean {
  return !s.encrypted || (s.password !== '' && s.password === s.confirm);
}
