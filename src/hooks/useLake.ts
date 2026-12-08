import { useTabStore } from '../stores/tabStore';
import { lakeKey } from '../utils/dataLakeTarget';

/**
 * The DataLake the views show: `key`, what reads it (withLakeBase) and caches what it read (lakeKey);
 * `shared`, a referential's (docs/datalake-commun-v1.md): its rows are copied into the graph, not corrected,
 * deleted nor dated from a dossier until step 4, and the plugins' row actions are not offered (step 7).
 */
export function useLake(dossierId: string): { key: string; shared: boolean } {
  const target = useTabStore((s) => s.dataLake);
  return { key: lakeKey(dossierId, target), shared: target?.kind === 'referential' };
}

/** The same, outside React: the DataLake shown now. */
export function currentLake(dossierId: string): { key: string; shared: boolean } {
  const target = useTabStore.getState().dataLake;
  return { key: lakeKey(dossierId, target), shared: target?.kind === 'referential' };
}
