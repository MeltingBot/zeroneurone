import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { BarChart3, CalendarClock, CalendarPlus, HardDrive, Lock, LockOpen, RefreshCw, TriangleAlert, Info } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { referentialInfo, type ReferentialInfo } from '../../services/referentialBrowse';
import { IconButton } from '../common';
import type { DataLakeStatsState } from './useDataLakeStats';
import { SideSection } from './SideSection';
import { formatSize } from './formatSize';

function Line({ icon: Icon, label, value, testId }: { icon: LucideIcon; label: string; value: string; testId: string }) {
  return (
    <li className="flex items-center gap-1.5 text-xs" title={label}>
      <Icon size={14} aria-hidden="true" className="shrink-0 text-text-secondary" />
      {label !== value ? <span className="sr-only">{label}</span> : null}
      <span className="text-text-primary tabular-nums truncate" data-testid={testId}>{value}</span>
    </li>
  );
}

/** Facts of the base: creation, last import, size on disk, encryption (read once per version, from the record), and the date of its statistics. */
export function DataLakeInfo({ id, version, statistics }: { id: string; version: string; statistics: DataLakeStatsState }) {
  const { t, i18n } = useTranslation('modals');
  const [read, setRead] = useState<{ id: string; data: ReferentialInfo | null } | null>(null);
  useEffect(() => {
    let alive = true;
    referentialInfo(id).then(
      (data) => { if (alive) setRead({ id, data }); },
      (err: unknown) => console.warn('[ZN] DataLake info not read', err),
    );
    return () => { alive = false; };
  }, [id, version]);

  const info = read?.id === id ? read.data : null;
  if (!info) return null;
  const date = (ms: number) => new Date(ms).toLocaleDateString(i18n.language, { year: 'numeric', month: 'short', day: 'numeric' });
  return (
    <SideSection id="info" title={t('dataLakePage.info')} icon={<Info size={12} />}>
    <ul className="space-y-1" data-testid="datalake-info">
      <Line icon={CalendarPlus} label={t('dataLakePage.created')} value={date(info.createdAt)} testId="datalake-info-created" />
      {info.updatedAt !== undefined ? <Line icon={CalendarClock} label={t('dataLakePage.updated')} value={date(info.updatedAt)} testId="datalake-info-updated" /> : null}
      {info.size !== undefined ? <Line icon={HardDrive} label={t('dataLakePage.size')} value={formatSize(info.size, i18n.language)} testId="datalake-info-size" /> : null}
      <li className="flex items-center gap-1.5 text-xs" title={t('dataLakePage.statsAt')} data-testid="datalake-stats">
        <BarChart3 size={14} aria-hidden="true" className="shrink-0 text-text-secondary" />
        <span className="sr-only">{t('dataLakePage.statsAt')}</span>
        {statistics.computing ? (
          <span className="flex-1 min-w-0 flex items-center gap-1.5" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={statistics.computing.total > 0 ? Math.min(100, Math.round((statistics.computing.done / statistics.computing.total) * 100)) : 0} aria-label={t('dataLakePage.computing')} title={t('dataLakePage.computing')} data-testid="datalake-stats-computing">
            <span className="block flex-1 h-1 bg-bg-tertiary rounded-sm overflow-hidden">
              <span className="block h-full bg-text-tertiary" style={{ width: `${statistics.computing.total > 0 ? Math.min(100, Math.round((statistics.computing.done / statistics.computing.total) * 100)) : 0}%` }} />
            </span>
          </span>
        ) : (
          <span className="text-text-primary tabular-nums truncate" data-testid="datalake-stats-at">
            {statistics.stats?.at !== undefined ? new Date(statistics.stats.at).toLocaleString(i18n.language, { dateStyle: 'medium', timeStyle: 'short' }) : '–'}
          </span>
        )}
        {statistics.stats?.stale && !statistics.computing ? (
          <span className="shrink-0 text-text-secondary" title={t('dataLakePage.statsStale')} data-testid="datalake-stats-stale">
            <TriangleAlert size={14} aria-label={t('dataLakePage.statsStale')} />
          </span>
        ) : null}
        <IconButton
          size="sm"
          onClick={statistics.recompute}
          disabled={statistics.computing !== null}
          className="ml-auto shrink-0"
          data-testid="datalake-stats-recompute"
          aria-label={t('dataLakePage.recompute')}
          title={t('dataLakePage.recompute')}
        >
          <RefreshCw size={12} />
        </IconButton>
      </li>
      <Line
        icon={info.encrypted ? Lock : LockOpen}
        label={info.encrypted ? t('dataLakePage.encrypted') : `${t('dataLakePage.notEncrypted')} · ${t('dataLakePage.encryptionHint')}`}
        value={info.encrypted ? t('dataLakePage.encrypted') : t('dataLakePage.notEncrypted')}
        testId="datalake-info-encrypted"
      />
    </ul>
    </SideSection>
  );
}
