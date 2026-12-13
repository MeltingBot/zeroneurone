import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Loader2 } from 'lucide-react';
import { buildFraction, buildRemainingMs, useLakeActivity } from '../../db/lakeActivity';
import { dateLocale } from '../../utils/dates';
import { formatDuration } from '../../utils/formatDuration';

/** Shown once the base has been at work this long: short reads do not make it blink. */
const SHOW_AFTER_MS = 300;
/** The time left is recomputed this often, between two reports of the engine. */
const TICK_MS = 1000;

const SIZE = 16;
const STROKE = 2;
const RADIUS = (SIZE - STROKE) / 2;
const CIRCUMFERENCE = 2 * Math.PI * RADIUS;

/** A ring filled to `fraction` (0 to 1), from the top. */
function Ring({ fraction }: { fraction: number }) {
  return (
    <svg width={SIZE} height={SIZE} viewBox={`0 0 ${SIZE} ${SIZE}`} aria-hidden="true">
      <circle cx={SIZE / 2} cy={SIZE / 2} r={RADIUS} fill="none" stroke="var(--color-border-default)" strokeWidth={STROKE} />
      <circle
        cx={SIZE / 2}
        cy={SIZE / 2}
        r={RADIUS}
        fill="none"
        stroke="currentColor"
        strokeWidth={STROKE}
        strokeDasharray={`${fraction * CIRCUMFERENCE} ${CIRCUMFERENCE}`}
        transform={`rotate(-90 ${SIZE / 2} ${SIZE / 2})`}
      />
    </svg>
  );
}

/**
 * A turning icon while the referential's base works for this tab (lakeActivity): its title names the
 * indexes being built, if any. While they build and the engine reports how far it has read, the icon is a
 * ring filled to their cumulated progress, and the title adds the percentage and the time left once it can
 * be estimated. The place is kept when it is idle, so the header does not move.
 */
export function LakeBusy({ id }: { id: string }) {
  const { t, i18n } = useTranslation(['common', 'pages']);
  const busy = useLakeActivity((s) => (s.running[id] ?? 0) > 0);
  const builds = useLakeActivity((s) => s.indexing[id]);
  const [shown, setShown] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!busy) return;
    const timer = setTimeout(() => setShown(true), SHOW_AFTER_MS);
    return () => {
      clearTimeout(timer);
      setShown(false);
    };
  }, [busy]);
  const fraction = builds ? buildFraction(builds) : null;
  const reporting = fraction !== null;
  useEffect(() => {
    if (!reporting) return;
    const timer = setInterval(() => setNow(Date.now()), TICK_MS);
    return () => clearInterval(timer);
  }, [reporting]);
  const active = busy && shown;
  let label = builds?.length ? t('pages:matrix.dataLake.indexing', { fields: [...new Set(builds.map((b) => b.name))].join(', ') }) : t('common:status.loading');
  let percent: number | null = null;
  if (builds && fraction !== null) {
    percent = Math.floor(fraction * 100);
    const left = buildRemainingMs(builds, now);
    const share = new Intl.NumberFormat(dateLocale(i18n.language), { style: 'percent', maximumFractionDigits: 0 }).format(percent / 100);
    label += ` ${share}${left === null ? '' : ` · ${formatDuration(left, i18n.language)}`}`;
  }
  return (
    <span
      className="inline-flex w-4 h-4 items-center justify-center shrink-0 text-text-secondary"
      role="status"
      aria-label={active ? label : undefined}
      title={active ? label : undefined}
      data-testid="datalake-busy"
      data-busy={active ? 'true' : 'false'}
      {...(active && percent !== null ? { 'data-progress': String(percent) } : {})}
    >
      {active ? percent !== null && fraction !== null ? <Ring fraction={fraction} /> : <Loader2 size={14} className="animate-spin" aria-hidden="true" /> : null}
    </span>
  );
}
