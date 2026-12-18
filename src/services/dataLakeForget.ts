import { useDossierStore } from '../stores/dossierStore';
import { useTabStore } from '../stores/tabStore';
import { useImportedZone } from './importedZone';
import { useMassQuery } from './massQuery';
import { dossierMassChanged } from '../hooks/useDossierMass';
import type { DossierId } from '../types';

/**
 * A dossier's DataLake just emptied or dropped: the dossier open here leaves
 * its DataLake views and query (they would read collections that are gone),
 * and the caches of its size and queries, with api.datalake.onChange, learn it.
 */
export function forgetDossierLake(dossierId: DossierId): void {
  if (useDossierStore.getState().currentDossier?.id === dossierId) {
    useImportedZone.getState().close();
    useMassQuery.getState().clear();
    useTabStore.getState().setDataLake(null);
  }
  dossierMassChanged(dossierId);
}
