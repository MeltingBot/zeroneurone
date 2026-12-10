import { useCallback, useEffect, useRef, useState } from 'react';
import type { LakeStats } from '../../db/lakeStatsDoc';
import { recomputeReferentialStats, referentialStats } from '../../services/referentialBrowse';
import { isCorrupt } from './isCorrupt';

export interface DataLakeStatsState {
  /** The stored statistics; null when none yet (or still being read) */
  stats: LakeStats | null;
  /** A computation runs: rows read out of those to read */
  computing: { done: number; total: number } | null;
  /** Computes them again over the whole lake (one at a time) */
  recompute: () => void;
}

/**
 * The statistics of a referential, read from its base (one small read, again at each `version`). None stored
 * (a DataLake from before them): computed once, by the paged scan, as the page opens; cancelled when the page
 * goes. Stale ones are shown as they are: the analyst recomputes them (`recompute`).
 */
export function useDataLakeStats(id: string, version: string, onCorrupt: () => void): DataLakeStatsState {
  const [read, setRead] = useState<{ id: string; stats: LakeStats | null } | null>(null);
  const [progress, setProgress] = useState<{ id: string; done: number; total: number } | null>(null);
  const running = useRef<{ id: string; ctl: AbortController } | null>(null);
  const tried = useRef(new Set<string>());

  const fail = useCallback((err: unknown, what: string) => {
    if (isCorrupt(err)) onCorrupt();
    else if ((err as { name?: string } | null)?.name !== 'AbortError') console.warn(`[ZN] DataLake ${what}`, err);
  }, [onCorrupt]);

  const recompute = useCallback(() => {
    if (id === '' || running.current) return;
    const ctl = new AbortController();
    const mine = { id, ctl };
    running.current = mine;
    setProgress({ id, done: 0, total: 0 });
    recomputeReferentialStats(id, { signal: ctl.signal, onProgress: (done, total) => { if (!ctl.signal.aborted) setProgress({ id, done, total }); } }).then(
      (stats) => { if (!ctl.signal.aborted) setRead({ id, stats }); },
      (err: unknown) => { if (!ctl.signal.aborted) fail(err, 'statistics not computed'); },
    ).finally(() => {
      if (running.current === mine) {
        running.current = null;
        if (!ctl.signal.aborted) setProgress(null);
      }
    });
  }, [id, fail]);

  // Read again at each change of the lake
  useEffect(() => {
    if (id === '') return;
    let alive = true;
    referentialStats(id).then(
      (stats) => {
        if (!alive) return;
        // A computation running writes its own result: the read it overtook says nothing new
        if (stats === null && running.current) return;
        setRead({ id, stats });
        // A lake from before the statistics: computed once, here
        if (stats === null && !tried.current.has(id)) {
          tried.current.add(id);
          recompute();
        }
      },
      (err: unknown) => { if (alive) fail(err, 'statistics not read'); },
    );
    return () => { alive = false; };
  }, [id, version, recompute, fail]);

  // Cancelled when the page goes, or shows another lake
  useEffect(() => () => {
    running.current?.ctl.abort();
    running.current = null;
  }, [id]);

  return {
    stats: read?.id === id ? read.stats : null,
    computing: progress?.id === id ? progress : null,
    recompute,
  };
}
