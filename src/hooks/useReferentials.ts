import { useCallback, useEffect, useState } from 'react';
import { listReferentials, type ReferentialSummary } from '../db/storageSelect';

/** Emitted (window) by every action that changes the referentials, so that each listing reads them again. */
export const REFERENTIALS_CHANGED = 'referentialsChanged';

export function emitReferentialsChanged(): void {
  window.dispatchEvent(new Event(REFERENTIALS_CHANGED));
}

/**
 * The referentials (DataLakes shared by the dossiers), read again on mount, after an action
 * (`referentialsChanged`), and when the browser tab becomes visible. `rows` is null until first read.
 */
export function useReferentials(enabled = true): { rows: ReferentialSummary[] | null; reload: () => void } {
  const [rows, setRows] = useState<ReferentialSummary[] | null>(null);

  const reload = useCallback(() => {
    listReferentials()
      .then(setRows)
      .catch((err) => {
        console.warn('[ZN] Referentials not listed', err);
        setRows([]);
      });
  }, []);

  useEffect(() => {
    if (!enabled) return;
    reload();
    const onVisible = () => {
      if (document.visibilityState === 'visible') reload();
    };
    window.addEventListener(REFERENTIALS_CHANGED, reload);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      window.removeEventListener(REFERENTIALS_CHANGED, reload);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [enabled, reload]);

  return { rows, reload };
}
