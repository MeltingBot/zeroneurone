import { useTranslation } from 'react-i18next';
import { Hash, Percent, Search, List } from 'lucide-react';
import type { LakeStats } from '../../db/lakeStatsDoc';
import { SideSection } from './SideSection';

/** Each property: its distinct values and fill rate over the whole lake (stored statistics); a marker on those the search reads. */
export function DataLakeProfile({ stats }: { stats: LakeStats | null }) {
  const { t, i18n } = useTranslation('modals');
  const num = (n: number) => n.toLocaleString(i18n.language);
  // Rounded down: a lake that is nearly full is not shown as complete
  const shown = (r: number) => (r >= 1 ? 1 : Math.floor(r * 100) / 100);
  const percent = (r: number) => new Intl.NumberFormat(i18n.language, { style: 'percent', maximumFractionDigits: 0 }).format(shown(r));
  const fields = stats?.properties ?? [];
  if (!stats || (fields.length === 0 && !stats.searchesLabel)) return null;
  const searched = new Set(stats.searched ?? []);
  const total = stats.total ?? 0;
  const marker = (
    <span className="shrink-0 text-text-secondary" title={t('dataLakePage.searched')} data-testid="datalake-profile-searched">
      <Search size={12} aria-label={t('dataLakePage.searched')} />
    </span>
  );
  return (
    <SideSection id="properties" title={t('dataLakePage.properties')} icon={<List size={12} />}>
    <ul className="space-y-1.5" data-testid="datalake-profile">
      {stats.searchesLabel ? (
        <li className="flex items-center justify-between gap-2 text-xs" data-testid="datalake-profile-field" data-field="label">
          <span className="truncate text-text-primary">{t('dataLakePage.label')}</span>
          {marker}
        </li>
      ) : null}
      {fields.map((f) => {
        const ratio = total > 0 ? Math.min(1, f.filled / total) : null;
        const pct = ratio === null ? null : Math.round(shown(ratio) * 100);
        const distinct = `${f.capped ? '≥ ' : ''}${num(f.distinct)}`;
        return (
          <li key={f.field} className="text-xs" data-testid="datalake-profile-field" data-field={f.field}>
            <span className="flex items-center justify-between gap-2">
              <span className="truncate text-text-primary" title={f.field}>{f.field}</span>
              <span className="flex items-center gap-1.5 shrink-0 tabular-nums text-text-secondary">
                <span className="flex items-center gap-0.5" title={t('dataLakePage.distinct')}>
                  <Hash size={12} aria-hidden="true" />
                  <span className="sr-only">{t('dataLakePage.distinct')}</span>
                  <span data-testid="datalake-profile-distinct">{distinct}</span>
                </span>
                {searched.has(f.field) ? marker : null}
              </span>
            </span>
            {pct !== null && ratio !== null ? (
              <span className="flex items-center gap-1.5 mt-0.5" title={t('dataLakePage.filled')}>
                <Percent size={12} className="shrink-0 text-text-secondary" aria-hidden="true" />
                <span className="block flex-1 h-1 bg-bg-tertiary rounded-sm overflow-hidden">
                  <span className="block h-full bg-text-tertiary" style={{ width: `${pct}%` }} />
                </span>
                <span className="sr-only">{t('dataLakePage.filled')}</span>
                <span className="min-w-9 text-right tabular-nums text-text-secondary" data-testid="datalake-profile-filled">{percent(ratio)}</span>
              </span>
            ) : null}
          </li>
        );
      })}
    </ul>
    </SideSection>
  );
}
