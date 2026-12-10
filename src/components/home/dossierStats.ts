import { useEffect, useState } from 'react';
import type { Dossier } from '../../types';
import { dossierRepository } from '../../db/repositories';

export type DossierStats = { elementCount: number; linkCount: number; lakeCount: number };

/**
 * The counts of a dossier. null: not counted yet; 'unknown': the count failed (a dash, never a made-up 0).
 * Recounted on every list reload (loadDossiers gives new objects), not only on mount: the first count can run
 * before the writes of the dossier just left, or of an import into an existing dossier, reach Dexie.
 */
export function useDossierStats(dossier: Dossier): DossierStats | 'unknown' | null {
  const [stats, setStats] = useState<DossierStats | 'unknown' | null>(null);
  useEffect(() => {
    let cancelled = false;
    dossierRepository.getStats(dossier.id).then(
      (s) => {
        if (!cancelled) setStats(s);
      },
      (err) => {
        console.warn('[DossierCard] Counts unavailable', dossier.id, err);
        if (!cancelled) setStats('unknown');
      },
    );
    return () => { cancelled = true; };
  }, [dossier]);
  return stats;
}

/** A DataLake size, short (12.3K), its exact value in the tooltip. */
export function compactCount(n: number, language: string): string {
  return new Intl.NumberFormat(language, { notation: 'compact', maximumFractionDigits: 1 }).format(n);
}
