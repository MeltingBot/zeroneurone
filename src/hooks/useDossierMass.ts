import { useEffect, useState } from 'react';
import { onReferentialLeader, withLakeBase, withReferentialBase } from '../db/storageSelect';
import { forgetIdSets } from '../services/dataLakeIdSet';
import { GEO_INDEX, IMPORTED_ELEMENTS } from '../db/importedData';
import { lakeKey, referentialOfLake } from '../utils/dataLakeTarget';
import { emit } from '../plugins/pluginEventBus';
import { massCounts, massSize } from '../services/massView';
import { massQueryChanged } from '../services/massQuery';

export type MassSize = { elements: number; links: number; geo: number };
/** The mass without the count of its elements on the map (a read of the geographic index): `geo`, whether some are. */
export type MassCounts = { elements: number; links: number; geo: boolean };

/** Mass size per dossier, read once per session (null: the dossier has none). */
const known = new Map<string, Promise<MassSize | null>>();
const knownCounts = new Map<string, Promise<MassCounts | null>>();
/** Views of a dossier's mass, to read it again when it changes. */
const listeners = new Map<string, Set<() => void>>();

/** Forgets what was read for a dossier (a mass just loaded or restored). */
export function forgetDossierMass(dossierId: string): void {
  known.delete(dossierId);
  knownCounts.delete(dossierId);
}

/** A mass just written into a dossier: what was read is forgotten, and its views read it again. */
export function dossierMassChanged(dossierId: string): void {
  forgetDossierMass(dossierId);
  massQueryChanged(dossierId);
  for (const listener of listeners.get(dossierId) ?? []) listener();
  emitLakeChanged(dossierId, 'rows');
}

/**
 * dossier:dataLakeChanged for the plugins: a dossier's DataLake changed in this tab (`rows`: rows
 * loaded, written, deleted, emptied, recovered; `corrected`: rows corrected in place). Not for a
 * referential (its key `ref:<id>`): it belongs to no dossier. `meta.at` (ms) is the dossier's lakeChangedAt.
 */
function emitLakeChanged(key: string, change: 'rows' | 'corrected'): void {
  if (referentialOfLake(key) !== null) return;
  const at = new Date();
  // Noted on the dossier too (lakeChangedAt), for a plugin that is not listening now
  void import('../services/lakeChangedAt')
    .then(({ noteLakeChanged }) => noteLakeChanged(key, at))
    .catch((err) => console.warn('[ZN] lakeChangedAt not noted for', key, err));
  emit('dossier:dataLakeChanged', key, undefined, { change, at: at.getTime() });
}

// A referential whose leading tab changed (docs/datalake-commun-v1.md §5.1): its id sets are gone with the
// old leader's worker; they are made again, and its views read it again
onReferentialLeader((id) => {
  // Its views read it again once the old sets are forgotten (not with them)
  void withReferentialBase(id, async (base) => forgetIdSets(base))
    .catch(() => {})
    .then(() => dossierMassChanged(lakeKey('', { kind: 'referential', id })));
});

/** Views of a dossier's rows, to read them again once corrected */
const editListeners = new Map<string, Set<() => void>>();

/**
 * Rows of a dossier's mass corrected in place (dataLakeEdit.ts): its size is
 * unchanged, so it is not read again (its views stay mounted); the query
 * planned again, the rows' views told.
 */
export function dossierMassEdited(dossierId: string): void {
  massQueryChanged(dossierId);
  for (const listener of editListeners.get(dossierId) ?? []) listener();
  emitLakeChanged(dossierId, 'corrected');
}

/** Calls `listener` after each correction of the dossier's rows (dossierMassEdited); the returned function stops. */
export function onDossierMassEdited(dossierId: string, listener: () => void): () => void {
  let views = editListeners.get(dossierId);
  if (!views) editListeners.set(dossierId, (views = new Set()));
  views.add(listener);
  return () => {
    views.delete(listener);
    if (views.size === 0) editListeners.delete(dossierId);
  };
}

/** Calls `listener` after each change of the dossier's mass (dossierMassChanged); the returned function stops. */
export function onDossierMassChanged(dossierId: string, listener: () => void): () => void {
  let views = listeners.get(dossierId);
  if (!views) listeners.set(dossierId, (views = new Set()));
  views.add(listener);
  return () => {
    views.delete(listener);
    if (views.size === 0) listeners.delete(dossierId);
  };
}

/**
 * The size of the dossier's imported mass (importedData.ts): null when it has
 * none (or an empty one), undefined while it is being read; read once per
 * dossier, and again after dossierMassChanged.
 */
export function useDossierMass(dossierId: string | undefined): MassSize | null | undefined {
  const [found, setFound] = useState<{ dossierId: string; version: number; size: MassSize | null } | null>(null);
  const [version, setVersion] = useState(0);
  useEffect(() => {
    if (!dossierId) return;
    return onDossierMassChanged(dossierId, () => setVersion((v) => v + 1));
  }, [dossierId]);
  useEffect(() => {
    if (!dossierId) return;
    let cancelled = false;
    let pending = known.get(dossierId);
    if (pending === undefined) {
      pending = withLakeBase(dossierId, (base) => massSize(base)).catch(() => null);
      known.set(dossierId, pending);
    }
    void pending.then((size) => {
      if (!cancelled) setFound({ dossierId, version, size });
    });
    return () => {
      cancelled = true;
    };
  }, [dossierId, version]);
  // A size read before the last change is not known any more (an import just written: not « no mass »)
  return found !== null && found.dossierId === dossierId && found.version === version ? found.size : undefined;
}

/**
 * The elements and links of the dossier's imported mass, and whether some are on the map, without the
 * count of those (useDossierMass reads it): for the views that need no more (the graph). Same states and refresh.
 */
export function useDossierMassCounts(dossierId: string | undefined): MassCounts | null | undefined {
  const [found, setFound] = useState<{ dossierId: string; version: number; size: MassCounts | null } | null>(null);
  const [version, setVersion] = useState(0);
  useEffect(() => {
    if (!dossierId) return;
    return onDossierMassChanged(dossierId, () => setVersion((v) => v + 1));
  }, [dossierId]);
  useEffect(() => {
    if (!dossierId) return;
    let cancelled = false;
    let pending = knownCounts.get(dossierId);
    if (pending === undefined) {
      pending = withLakeBase(dossierId, async (base) => {
        const counts = await massCounts(base);
        if (counts === null) return null;
        // The bounds of the geographic index (in memory), not a count: it may still hold points moved away since
        const geo = counts.hasGeo && (await base.extent(IMPORTED_ELEMENTS, GEO_INDEX)) !== null;
        return { elements: counts.elements, links: counts.links, geo };
      }).catch(() => null);
      knownCounts.set(dossierId, pending);
    }
    void pending.then((size) => {
      if (!cancelled) setFound({ dossierId, version, size });
    });
    return () => {
      cancelled = true;
    };
  }, [dossierId, version]);
  return found !== null && found.dossierId === dossierId && found.version === version ? found.size : undefined;
}
