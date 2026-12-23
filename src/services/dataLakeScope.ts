import { IMPORTED_ELEMENTS } from '../db/importedData';
import { withLakeBase } from '../db/storageSelect';
import { readsReferential } from './readableReferentials';
import { onDossierMassChanged } from '../hooks/useDossierMass';
import { useDossierStore } from '../stores/dossierStore';
import { useTabStore } from '../stores/tabStore';
import { lakeKey, sameTarget } from '../utils/dataLakeTarget';
import { countRows } from './dataLakeReads';
import { overlayNow } from './dataLakeOverlay';
import { useDataLakePick } from './dataLakePick';
import { useDataLakeTemporal } from './dataLakeTemporal';
import { useMassQuery } from './massQuery';

/**
 * The rows a plugin works on in the DataLake shown (contract 8): those picked when some are, else those
 * its views put forward (a query's answer, the temporal window), else the whole DataLake when it holds
 * `limit` elements at most. Nothing is read from a referential the dossier is not attached to.
 */
export interface DataLakeScope {
  /** The DataLake shown: null for the dossier's own, else the referential's id */
  referential: string | null;
  /** picked: the rows picked; shown: those put forward; all: the whole DataLake; none: too many rows, nothing picked nor put forward */
  source: 'picked' | 'shown' | 'all' | 'none';
  /** Element ids, `limit` at most, in the order of their source */
  ids: string[];
  /** How many there are in the source (the DataLake's elements for none) */
  total: number;
  /** With source none and no row: why (what its views put forward still read, a referential the dossier is not attached to) */
  reason?: 'reading' | 'unattached';
}

/** Elements of a scope at most, whatever the limit asked for. */
export const SCOPE_MAX = 20_000;

/** The scope of the DataLake shown in the open dossier `dossierId`; null when none is shown. */
export async function scopeNow(dossierId: string, limit: number): Promise<DataLakeScope | null> {
  const max = Math.max(0, Math.min(SCOPE_MAX, Math.floor(limit)));
  const lake = useTabStore.getState().dataLake;
  if (!lake || useDossierStore.getState().currentDossier?.id !== dossierId) return null;
  const referential = lake.kind === 'referential' ? lake.id : null;
  if (referential !== null && !(await readsReferential(dossierId, referential))) {
    return { referential, source: 'none', ids: [], total: 0, reason: 'unattached' };
  }
  // Still this DataLake once the attachment read
  if (!sameTarget(useTabStore.getState().dataLake, lake)) return null;
  const key = lakeKey(dossierId, lake);
  const pick = useDataLakePick.getState();
  if (pick.dossierId === key && pick.points.length > 0) {
    return { referential, source: 'picked', ids: pick.points.slice(0, max).map((p) => p.id), total: pick.points.length };
  }
  const shown = overlayNow(key);
  if (shown.on) {
    // Still read: no row yet (onScopeChange tells when they are there)
    if (shown.ids === null) return { referential, source: 'none', ids: [], total: 0, reason: 'reading' };
    return { referential, source: 'shown', ids: shown.ids.slice(0, max), total: shown.total };
  }
  return withLakeBase(key, async (base) => {
    const { elements } = await countRows(base);
    if (elements > max) return { referential, source: 'none' as const, ids: [], total: elements };
    const ids: string[] = [];
    let after: string | null = null;
    do {
      const page: { docs: Array<{ id: string }>; next: string | null } = await base.scan(IMPORTED_ELEMENTS, { limit: Math.min(1000, max - ids.length || 1), after });
      for (const d of page.docs) if (ids.length < max) ids.push(d.id);
      after = page.next;
    } while (after !== null && ids.length < max);
    return { referential, source: 'all' as const, ids, total: elements };
  }).then((r) => r ?? { referential, source: 'all' as const, ids: [], total: 0 });
}

/**
 * Calls `cb` when the scope of the open dossier `dossierId` may have changed: rows picked, a query's
 * answer, the temporal window, the DataLake shown, its rows written. Calls of one tick are one. The
 * returned function stops.
 */
export function onScopeChange(dossierId: string, cb: () => void): () => void {
  let queued = false;
  const fire = () => {
    if (queued) return;
    queued = true;
    queueMicrotask(() => {
      queued = false;
      if (useDossierStore.getState().currentDossier?.id !== dossierId) return;
      try {
        cb();
      } catch (err) {
        console.warn('[ZN] api.datalake.onScopeChange listener failed', err);
      }
    });
  };
  const stops = [
    useDataLakePick.subscribe((s, p) => { if (s.points !== p.points || s.dossierId !== p.dossierId) fire(); }),
    useMassQuery.subscribe((s, p) => { if (s.phase !== p.phase || s.ids !== p.ids || s.links !== p.links || s.dossierId !== p.dossierId) fire(); }),
    useDataLakeTemporal.subscribe((s, p) => { if (s.active !== p.active || s.result !== p.result) fire(); }),
    useTabStore.subscribe((s, p) => { if (!sameTarget(s.dataLake, p.dataLake)) fire(); }),
    onDossierMassChanged(dossierId, fire),
  ];
  return () => stops.forEach((stop) => stop());
}
