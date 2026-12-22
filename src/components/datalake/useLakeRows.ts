import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import { browseRows } from '../../services/referentialBrowse';
import { LakeRowsStore, type RowsParams, type RowsSnapshot } from './lakeRowsStore';

export type LakeRows = RowsSnapshot & { setView: (first: number, last: number) => void; retry: () => void };

/**
 * The rows of a DataLake for the table (lakeRowsStore.ts): read by chunks as the view moves, the far ones
 * dropped from memory. Until the effect that starts a new query has run, nothing of the former one is shown.
 */
export function useLakeRows(params: RowsParams): LakeRows {
  const [store] = useState(() => new LakeRowsStore(browseRows));
  const { id, key, text, tags, ids, pageSize, enabled, format, onCorrupt } = params;
  useEffect(() => store.attach(), [store]);
  useEffect(() => {
    store.configure({ id, key, text, tags, ids, pageSize, enabled, format, onCorrupt });
  }, [store, id, key, text, tags, ids, pageSize, enabled, format, onCorrupt]);
  const setView = useCallback((first: number, last: number) => store.setView(first, last), [store]);
  const retry = useCallback(() => store.retry(), [store]);
  const snap = useSyncExternalStore(store.subscribe, store.getSnapshot);
  const current = snap.key === key;
  return {
    ...snap,
    known: current ? snap.known : 0,
    end: current && snap.end,
    columns: current ? snap.columns : [],
    capped: current && snap.capped,
    busy: !current || snap.busy,
    failed: current && snap.failed,
    loaded: current ? snap.loaded : 0,
    rowAt: current ? snap.rowAt : () => undefined,
    setView,
    retry,
  };
}
