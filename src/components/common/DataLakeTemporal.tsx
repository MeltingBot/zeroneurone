import { useEffect, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { withLakeBase } from '../../db/storageSelect';
import { useDossierMass } from '../../hooks/useDossierMass';
import { ACTIVE_LIMIT, dataLakeActive, dataLakeSteps, stepWindow, useDataLakeTemporal, windowKey } from '../../services/dataLakeTemporal';
import { closestDateIndex, shiftNavigator } from '../../utils/temporalUtils';
import { useImportedFocus } from '../../services/importedFocus';
import { TemporalNavigatorBar, TemporalToggleButton } from './TemporalNavigatorBar';

/**
 * The temporal navigator of the DataLake (dataLakeTemporal.ts) in its canvas
 * and map: the graph's toggle and bar, over the DataLake's steps. The bar
 * plays as the graph's (a step every 800 ms) and reads what its window holds.
 */

/** The step holding `at`: the last one starting at or before it (the first when it is before all). */
function stepOf(dates: readonly number[], at: number): number {
  let lo = 0;
  let hi = dates.length - 1;
  if (hi < 0) return -1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (dates[mid]! <= at) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

/** The DataLake's steps, read once per dossier and size of its mass. */
function useSteps(dossierId: string | undefined) {
  const size = useDossierMass(dossierId);
  const key = dossierId && size ? `${dossierId}|${size.elements}|${size.links}` : '';
  const steps = useDataLakeTemporal((s) => (s.steps?.key === key ? s.steps.value : undefined));
  useEffect(() => {
    if (!dossierId || key === '' || useDataLakeTemporal.getState().steps?.key === key) return;
    let cancelled = false;
    void withLakeBase(dossierId, (base) => dataLakeSteps(base))
      .then((value) => {
        if (!cancelled) useDataLakeTemporal.getState().set({ steps: { key, value: value ?? null } });
      })
      .catch((err) => console.warn('[ZN] DataLake dates not read', err));
    return () => {
      cancelled = true;
    };
  }, [dossierId, key]);
  return steps;
}

/** The toggle, as the graph's; nothing when the DataLake holds no date. */
export function DataLakeTemporalToggle({ dossierId }: { dossierId: string | undefined }) {
  const steps = useSteps(dossierId);
  const active = useDataLakeTemporal((s) => s.active);
  if (!steps || steps.dates.length === 0) return null;
  const toggle = () => {
    const { set } = useDataLakeTemporal.getState();
    if (active) set({ active: false, date: null, periodEnd: null, playing: false });
    else set({ active: true, date: steps.dates[closestDateIndex(steps.dates.map((d) => new Date(d)), Date.now())]!, periodEnd: null });
  };
  return <TemporalToggleButton active={active} onClick={toggle} />;
}

/** The bar, while the navigator is on; reads what its window holds. */
export function DataLakeTemporalBar({ dossierId }: { dossierId: string | undefined }) {
  const { t, i18n } = useTranslation('pages');
  const steps = useSteps(dossierId);
  const active = useDataLakeTemporal((s) => s.active);
  const date = useDataLakeTemporal((s) => s.date);
  const periodEnd = useDataLakeTemporal((s) => s.periodEnd);
  const playing = useDataLakeTemporal((s) => s.playing);
  const key = useDataLakeTemporal(windowKey);
  const result = useDataLakeTemporal((s) => (s.result?.key === key ? s.result.value : null));
  const dates = useMemo(() => (steps ? steps.dates.map((d) => new Date(d)) : []), [steps]);

  // What the window holds, read once per window
  useEffect(() => {
    if (!dossierId || key === '' || !steps || date === null) return;
    if (useDataLakeTemporal.getState().result?.key === key) return;
    let cancelled = false;
    const window = stepWindow(steps, date, periodEnd);
    void withLakeBase(dossierId, (base) => dataLakeActive(base, window))
      .then((value) => {
        if (!cancelled && value) useDataLakeTemporal.getState().set({ result: { key, value } });
      })
      .catch((err) => console.warn('[ZN] DataLake window not read', err));
    return () => {
      cancelled = true;
    };
  }, [dossierId, key, steps, date, periodEnd]);

  // A message shown (a plugin locating a link): the bar on the step of its hour, so that what is lit is its moment
  const shownAt = useImportedFocus((st) => st.currentLink?.at ?? null);
  const shownId = useImportedFocus((st) => st.currentLink?.id ?? null);
  useEffect(() => {
    if (!active || !steps || shownAt === null || shownId === null) return;
    const i = stepOf(steps.dates, shownAt);
    if (i >= 0) useDataLakeTemporal.getState().set({ date: steps.dates[i]!, periodEnd: null, playing: false });
  }, [active, steps, shownAt, shownId]);

  // Playing: the next step, or the period slid one step; stops at the end
  useEffect(() => {
    if (!playing || dates.length === 0) return;
    const interval = setInterval(() => {
      const s = useDataLakeTemporal.getState();
      const next = s.date !== null ? shiftNavigator(dates, new Date(s.date), s.periodEnd !== null ? new Date(s.periodEnd) : null, 1) : { start: dates[0]!, periodEnd: null };
      if (!next) {
        s.set({ playing: false });
        return;
      }
      s.set({ date: next.start.getTime(), periodEnd: next.periodEnd ? next.periodEnd.getTime() : null });
    }, 800);
    return () => clearInterval(interval);
  }, [playing, dates]);

  if (!active || dates.length === 0) return null;
  return (
    <TemporalNavigatorBar
      dates={dates}
      selectedDate={date !== null ? new Date(date) : null}
      periodEnd={periodEnd !== null ? new Date(periodEnd) : null}
      onChange={(start, end) => useDataLakeTemporal.getState().set({ date: start.getTime(), periodEnd: end ? end.getTime() : null })}
      isPlaying={playing}
      onTogglePlay={() => useDataLakeTemporal.getState().set({ playing: !playing })}
      extraControls={
        result?.kind === 'over' ? (
          <span className="text-xs text-warning" data-testid="datalake-temporal-over">
            {t('dataLakeTimeline.narrow', { count: result.total, formatted: result.total.toLocaleString(i18n.language), limit: ACTIVE_LIMIT.toLocaleString(i18n.language) })}
          </span>
        ) : null
      }
    />
  );
}
