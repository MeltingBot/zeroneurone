import { useDossierStore } from '../stores/dossierStore';
import { useQueryStore } from '../stores/queryStore';
import { useTabStore } from '../stores/tabStore';
import { lakeKey } from '../utils/dataLakeTarget';
import { useDossierMass } from './useDossierMass';

/**
 * Whether the query panel aims at a DataLake: the one aimed at holding rows, the query aimed at it (not
 * the filters' query), in any view. `canAim`: the toggle between the graph and the DataLake is offered
 * (for the DataLake shown, else the dossier's). `dossierId`: the open dossier; `lake`: the key of the
 * DataLake to read (lakeKey), the dossier's or a referential's.
 */
export function useQueryOnMass(): { onMass: boolean; canAim: boolean; dossierId: string | undefined; lake: string | undefined } {
  const dossierId = useDossierStore((s) => s.currentDossier?.id);
  const massTarget = useQueryStore((s) => s.massTarget);
  const shown = useTabStore((s) => s.dataLake);
  const filterPart = useQueryStore((s) => s.filterPart);
  // On a shared DataLake's own page there is no dossier: the target alone names the DataLake
  const lake = dossierId ? lakeKey(dossierId, massTarget ?? shown) : massTarget?.kind === 'referential' ? lakeKey('', massTarget) : undefined;
  const mass = useDossierMass(lake);
  const canAim = !!mass && mass.elements > 0;
  return { onMass: canAim && massTarget !== null && filterPart === null, canAim, dossierId, lake };
}
