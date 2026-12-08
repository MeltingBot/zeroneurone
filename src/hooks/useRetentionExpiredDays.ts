import { useCallback, useSyncExternalStore } from 'react';
import type { Dossier } from '../types';
import { retentionExpiresAt } from '../utils/dossierLock';

/** Nothing to listen to: the clock is read again at each render. */
const still = () => () => {};

/**
 * Days the dossier is past its retention, counted up (null: no retention, not past it, or counted from its
 * closure while it is open). Read from the clock at each render, outside the render itself.
 */
export function useRetentionExpiredDays(dossier: Dossier | null): number | null {
  const read = useCallback(() => {
    if (!dossier?.retentionDays) return null;
    const expiresAt = retentionExpiresAt(dossier, dossier.retentionDays)?.getTime();
    if (expiresAt === undefined) return null;
    const diff = Date.now() - expiresAt;
    return diff > 0 ? Math.ceil(diff / 86400000) : null;
  }, [dossier]);
  return useSyncExternalStore(still, read);
}
