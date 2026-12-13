import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Loader2 } from 'lucide-react';
import { useLakeActivity } from '../../db/lakeActivity';

/** Shown once the base has been at work this long: short reads do not make it blink. */
const SHOW_AFTER_MS = 300;

/**
 * A turning icon while the referential's base works for this tab (lakeActivity): its title names the
 * indexes being built, if any. The place is kept when it is idle, so the header does not move.
 */
export function LakeBusy({ id }: { id: string }) {
  const { t } = useTranslation(['common', 'pages']);
  const busy = useLakeActivity((s) => (s.running[id] ?? 0) > 0);
  const indexing = useLakeActivity((s) => s.indexing[id]);
  const [shown, setShown] = useState(false);
  useEffect(() => {
    if (!busy) return;
    const timer = setTimeout(() => setShown(true), SHOW_AFTER_MS);
    return () => {
      clearTimeout(timer);
      setShown(false);
    };
  }, [busy]);
  const label = indexing?.length ? t('pages:matrix.dataLake.indexing', { fields: [...new Set(indexing)].join(', ') }) : t('common:status.loading');
  return (
    <span
      className="inline-flex w-4 h-4 items-center justify-center shrink-0 text-text-secondary"
      role="status"
      aria-label={busy && shown ? label : undefined}
      title={busy && shown ? label : undefined}
      data-testid="datalake-busy"
      data-busy={busy && shown ? 'true' : 'false'}
    >
      {busy && shown ? <Loader2 size={14} className="animate-spin" aria-hidden="true" /> : null}
    </span>
  );
}
