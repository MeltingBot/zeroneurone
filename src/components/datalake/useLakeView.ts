import { useCallback, useState } from 'react';

export type LakeView = 'table' | 'map' | 'graph';

const STORAGE_KEY = 'zeroneurone:datalake-view';

export function readLakeView(storage: Pick<Storage, 'getItem'> | null): LakeView {
  try {
    const kept = storage?.getItem(STORAGE_KEY);
    return kept === 'map' || kept === 'graph' ? kept : 'table';
  } catch {
    return 'table';
  }
}

/** How a shared DataLake's page shows its rows, kept on this device: the table unless the map or the graph was chosen. */
export function useLakeView(): [LakeView, (view: LakeView) => void] {
  const [view, setState] = useState<LakeView>(() => readLakeView(typeof localStorage === 'undefined' ? null : localStorage));
  const set = useCallback((next: LakeView) => {
    setState(next);
    try {
      localStorage.setItem(STORAGE_KEY, next);
    } catch {
      // Not kept: the choice holds for this visit only
    }
  }, []);
  return [view, set];
}
