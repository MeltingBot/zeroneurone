import { useCallback, useEffect, useRef, useState } from 'react';
import { withReferentialBase } from '../../db/storageSelect';
import { defaultTableSettings, readTableDoc, writeTableDoc, type LakeTableSettings } from '../../db/lakeTableDoc';
import { isCorrupt } from './isCorrupt';

/** Quiet time before a change is written: a drag or a stream of resizes makes one write. */
export const SETTINGS_DEBOUNCE_MS = 500;

/**
 * The settings of a DataLake's table, read from its base once and written back (debounced) when they change.
 * `settings` is null while they are read (the table waits for the page size). A failed write is logged, never
 * thrown: the table keeps working with what is on screen.
 */
export function useLakeTableSettings(id: string, onCorrupt: () => void) {
  const [state, setState] = useState<{ id: string; settings: LakeTableSettings } | null>(null);
  const latest = useRef<{ id: string; settings: LakeTableSettings } | null>(null);
  const dirty = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const corrupt = useRef(onCorrupt);
  useEffect(() => {
    corrupt.current = onCorrupt;
  }, [onCorrupt]);

  const flush = useCallback(() => {
    if (timer.current !== null) clearTimeout(timer.current);
    timer.current = null;
    const pending = latest.current;
    if (!dirty.current || !pending) return;
    dirty.current = false;
    withReferentialBase(pending.id, (base) => writeTableDoc(base, pending.settings)).catch((err: unknown) => console.warn('[ZN] DataLake table settings not kept', err));
  }, []);

  useEffect(() => {
    let alive = true;
    withReferentialBase(id, (base) => readTableDoc(base)).then(
      (doc) => {
        if (!alive) return;
        const next = { id, settings: doc ?? defaultTableSettings() };
        latest.current = next;
        dirty.current = false;
        setState(next);
      },
      (err: unknown) => {
        if (!alive) return;
        if (isCorrupt(err)) corrupt.current();
        else console.warn('[ZN] DataLake table settings not read', err);
        const next = { id, settings: defaultTableSettings() };
        latest.current = next;
        dirty.current = false;
        setState(next);
      },
    );
    return () => {
      alive = false;
      flush();
      latest.current = null;
    };
  }, [id, flush]);

  const update = useCallback((change: (s: LakeTableSettings) => LakeTableSettings) => {
    const cur = latest.current;
    if (!cur) return;
    const next = { id: cur.id, settings: change(cur.settings) };
    latest.current = next;
    dirty.current = true;
    setState(next);
    if (timer.current !== null) clearTimeout(timer.current);
    timer.current = setTimeout(flush, SETTINGS_DEBOUNCE_MS);
  }, [flush]);

  return { settings: state && state.id === id ? state.settings : null, update };
}
