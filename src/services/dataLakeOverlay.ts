import { useEffect, useMemo, useState } from 'react';
import { activeNow, useDataLakeTemporal, windowKey, type Active } from './dataLakeTemporal';
import { useMassQuery, type MassQueryState } from './massQuery';
import type { NeuroneDBHandle } from '../db/neuronedbStorage';
import type { IdSetSource } from './dataLakeIdSet';

/**
 * What the DataLake's canvas and map put forward, the rest faded: the answer
 * of a query on the DataLake (the elements found, or both ends of the links
 * found, with these links), the elements active over the window of its
 * temporal navigator, or both at once (the elements in both). `on` while one
 * of them is there, `ids` null while what it holds is still read.
 */
export interface DataLakeOverlay {
  on: boolean;
  ids: string[] | null;
  /** Links drawn between elements put forward (ends' ids) */
  pairs: [string, string][];
  /** A key of what is put forward, to read its places once */
  key: string;
  /** The query's answer alone, found through the indexes: its key (the base can keep it whole, answerSet); null otherwise */
  query: string | null;
}

/** How a view gets the set of what is put forward: kept whole by the base for a query's answer, else its ids sent. */
export function overlaySetSource(base: Pick<NeuroneDBHandle, 'idSet' | 'idSetOfQuery'>, o: DataLakeOverlay): IdSetSource {
  const ids = o.ids ?? [];
  const key = o.query;
  if (key === null) return ids;
  return async () => (await useMassQuery.getState().answerSet(base, key)) ?? base.idSet(ids);
}

export function useDataLakeOverlay(dossierId: string | undefined): DataLakeOverlay {
  const temporalOn = useDataLakeTemporal((s) => s.active);
  const temporalKey = useDataLakeTemporal(windowKey);
  const temporal = useDataLakeTemporal((s) => (s.result?.key === temporalKey ? s.result.value : null));
  const qDossier = useMassQuery((s) => s.dossierId);
  const qKey = useMassQuery((s) => s.key);
  const qPhase = useMassQuery((s) => s.phase);
  const qIds = useMassQuery((s) => s.ids);
  const qLinks = useMassQuery((s) => s.links);
  const qTotal = useMassQuery((s) => s.total);
  const qServed = useMassQuery((s) => s.served);
  // Every id found, past those kept in memory (KEPT_IDS): read again through the indexes, once per answer
  const [allIds, setAllIds] = useState<{ key: string; ids: string[] } | null>(null);
  const truncated = qDossier === dossierId && qPhase === 'done' && !qLinks && qServed === 'indexes' && qTotal !== null && qTotal > qIds.length;
  useEffect(() => {
    if (!truncated || qKey === null) return;
    let cancelled = false;
    void useMassQuery.getState().allFoundIds().then((ids) => {
      if (!cancelled && ids) setAllIds({ key: qKey, ids });
    }).catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [truncated, qKey]);
  const fullIds = truncated && allIds?.key === qKey ? allIds.ids : null;

  return useMemo(
    () => combineOverlay({ dossierId, temporalOn, temporalKey, temporal, qDossier, qKey, qPhase, qIds, qLinks, qServed, fullIds }),
    [dossierId, temporalOn, temporalKey, temporal, qDossier, qKey, qPhase, qIds, qLinks, qServed, fullIds],
  );
}

interface OverlayInputs {
  dossierId: string | undefined;
  temporalOn: boolean;
  temporalKey: string;
  temporal: Active | null;
  qDossier: string | null;
  qKey: string | null;
  qPhase: MassQueryState['phase'];
  qIds: string[];
  qLinks: MassQueryState['links'];
  qServed: MassQueryState['served'];
  /** Every id found past those kept in memory, when read again (null: those kept) */
  fullIds: string[] | null;
}

/** What is put forward, from the query's answer and the temporal window (the hook's and the plugins' reading). */
function combineOverlay({ dossierId, temporalOn, temporalKey, temporal, qDossier, qKey, qPhase, qIds, qLinks, qServed, fullIds }: OverlayInputs): DataLakeOverlay {
  // The query's answer, when it is this dossier's and has one
  const answered = qDossier === dossierId && (qPhase === 'done' || qPhase === 'scanning');
  let query: { ids: Set<string>; pairs: [string, string][] } | null = null;
  if (answered) {
    if (qLinks) {
      const ids = new Set<string>();
      const pairs: [string, string][] = [];
      for (const h of qLinks) {
        ids.add(h.from.id);
        ids.add(h.to.id);
        pairs.push([h.from.id, h.to.id]);
      }
      query = { ids, pairs };
    } else query = { ids: new Set(fullIds ?? qIds), pairs: [] };
  }
  if (!temporalOn && !query) return { on: false, ids: null, pairs: [], key: '', query: null };
  if (!temporalOn) {
    // Its answer alone, whole through the indexes: one key, whatever ids are read again past those kept (the base keeps it whole)
    const whole = !qLinks && qPhase === 'done' && qServed === 'indexes' ? qKey : null;
    return { on: true, ids: [...query!.ids], pairs: query!.pairs, key: whole !== null ? `qs|${whole}|${qIds.length}` : `q|${qKey}|${query!.ids.size}`, query: whole };
  }
  // The navigator on: its window's elements, kept to the query's when there is one
  if (!temporal || temporal.kind !== 'active') return { on: true, ids: temporal?.kind === 'over' ? [] : null, pairs: [], key: `t|${temporalKey}|${query ? `${qKey}|${query.ids.size}` : ''}`, query: null };
  const ids = query ? [...temporal.ids].filter((id) => query!.ids.has(id)) : [...temporal.ids];
  const kept = new Set(ids);
  const pairs = temporal.links.filter(([a, b]) => kept.has(a) && kept.has(b));
  return { on: true, ids, pairs, key: `t|${temporalKey}|${query ? `${qKey}|${query.ids.size}` : ''}`, query: null };
}

/**
 * What the DataLake `lake` (lakeKey) puts forward now, read outside React (the plugins' scope): as
 * useDataLakeOverlay, the ids found past those kept in memory left out; `total`: how many there are.
 */
export function overlayNow(lake: string): DataLakeOverlay & { total: number } {
  const t = useDataLakeTemporal.getState();
  const q = useMassQuery.getState();
  const out = combineOverlay({
    dossierId: lake,
    temporalOn: t.active,
    temporalKey: windowKey(t),
    temporal: activeNow(t),
    qDossier: q.dossierId,
    qKey: q.key,
    qPhase: q.phase,
    qIds: q.ids,
    qLinks: q.links,
    qServed: q.served,
    fullIds: null,
  });
  // The query's answer alone, past the ids kept: its total
  const past = !t.active && !q.links && q.dossierId === lake && q.phase === 'done' && q.total !== null && q.total > q.ids.length;
  // A window holding too many items: how many (none of them listed)
  const active = activeNow(t);
  const over = t.active && active?.kind === 'over' ? active.total : null;
  return { ...out, total: over ?? (past ? q.total! : out.ids?.length ?? 0) };
}
