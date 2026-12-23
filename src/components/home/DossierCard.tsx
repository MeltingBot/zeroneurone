import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';
import { Database } from 'lucide-react';
import { formatRelativeTime } from '../../utils';
import type { Dossier } from '../../types';
import { useDiscreetMode } from '../../hooks/useDiscreetMode';
import { isRedacted } from '../../utils/discreetRedaction';
import { DossierBadges, DossierMenu, FavoriteButton, type DossierActions } from './dossierParts';
import { compactCount, useDossierStats } from './dossierStats';

interface DossierCardProps extends DossierActions {
  dossier: Dossier;
}

export function DossierCard({ dossier, ...actions }: DossierCardProps) {
  const { t, i18n } = useTranslation('pages');
  const navigate = useNavigate();
  const [discreet] = useDiscreetMode();
  const redacted = isRedacted(dossier, discreet);
  const stats = useDossierStats(dossier);

  const handleOpen = () => {
    navigate(`/dossier/${dossier.id}`);
  };

  // Discreet mode, dossier marked hidden: neutral bars of fixed size. Nothing of the dossier (name, tags, counts,
  // dates, description) is rendered, not even in an attribute; the card still opens it.
  if (redacted) {
    const bar = 'block bg-bg-tertiary border border-border-default rounded';
    return (
      <div
        onClick={handleOpen}
        onKeyDown={(e) => { if (e.key === 'Enter' && e.target === e.currentTarget) handleOpen(); }}
        role="button"
        tabIndex={0}
        aria-label={t('home.discreet.hiddenDossier')}
        data-testid={`dossier-card-${dossier.id}`}
        data-redacted="true"
        className="border border-border-default sketchy-border node-shadow hover:bg-bg-secondary hover:node-shadow-hover bg-bg-primary cursor-pointer transition-all relative has-[[aria-expanded='true']]:z-10"
      >
        <div className="p-3">
          <div className="flex items-start justify-between gap-2">
            <div className="flex-1 min-w-0" aria-hidden="true">
              <span className={`${bar} h-3.5 w-32`} />
              <span className={`${bar} h-2.5 w-24 mt-2`} />
              <span className={`${bar} h-2.5 w-16 mt-1.5`} />
              <span className="flex gap-1 mt-2">
                <span className={`${bar} h-4 w-12`} />
                <span className={`${bar} h-4 w-12`} />
              </span>
            </div>
            <DossierMenu dossier={dossier} actions={actions} redacted />
          </div>
        </div>
      </div>
    );
  }

  return (
    <div
      onClick={handleOpen}
      data-testid={`dossier-card-${dossier.id}`}
      className={`
        border border-border-default sketchy-border node-shadow
        hover:bg-bg-secondary hover:node-shadow-hover
        bg-bg-primary
        cursor-pointer
        transition-all
        relative
        has-[[aria-expanded="true"]]:z-10
      `}
    >
      {/* Favorite star - top right corner */}
      <FavoriteButton dossier={dossier} onToggle={actions.onToggleFavorite} className="absolute top-2 right-2 z-10" />

      <div className="p-3">
        <div className="flex items-start justify-between gap-2 pr-6">
          <div className={`flex-1 min-w-0 ${dossier.isArchived ? 'opacity-60' : ''}`}>
            <div className="flex items-center gap-1.5">
              <h3 className="text-sm font-medium text-text-primary truncate" title={dossier.name}>
                {dossier.name}
              </h3>
              <DossierBadges dossier={dossier} inOldStorage={actions.inOldStorage} />
            </div>
            <p className="text-xs text-text-tertiary mt-1">
              {t('home.card.modified', { time: formatRelativeTime(dossier.updatedAt, i18n.language) })}
            </p>
            {/* Counts on their own line, each one kept whole: a line breaks between two, never inside one */}
            <p className="flex flex-wrap items-center gap-x-2 text-xs text-text-secondary mt-0.5">
              {stats === null && <span aria-hidden="true">&nbsp;</span>}
              {stats === 'unknown' && (
                <span data-testid="card-counts-unknown" title={t('home.card.countsUnknown')}>
                  <span aria-hidden="true">–</span>
                  <span className="sr-only">{t('home.card.countsUnknown')}</span>
                </span>
              )}
              {stats !== null && stats !== 'unknown' && <span className="whitespace-nowrap">{t('home.card.elementCount', { count: stats.elementCount })}</span>}
              {stats !== null && stats !== 'unknown' && stats.linkCount > 0 && <span className="whitespace-nowrap">{t('home.card.linkCount', { count: stats.linkCount })}</span>}
              {stats !== null && stats !== 'unknown' && stats.lakeCount > 0 && (
                <span data-testid="card-datalake" className="inline-flex items-center gap-1 whitespace-nowrap" title={t('home.card.dataLakeExact', { count: stats.lakeCount, n: stats.lakeCount.toLocaleString(i18n.language) })}>
                  <Database size={11} aria-label="DataLake" />
                  {compactCount(stats.lakeCount, i18n.language)}
                </span>
              )}
            </p>
          </div>
          <DossierMenu dossier={dossier} actions={actions} />
        </div>

        {/* Tags */}
        {Array.isArray(dossier.tags) && dossier.tags.length > 0 && (
          <div className={`flex flex-wrap gap-1 mt-2 ${dossier.isArchived ? 'opacity-60' : ''}`}>
            {dossier.tags.slice(0, 4).map((tag) => (
              <span
                key={tag}
                className="px-1.5 py-0.5 text-[10px] bg-bg-tertiary text-text-secondary rounded border border-border-default"
              >
                {tag}
              </span>
            ))}
            {dossier.tags.length > 4 && (
              <span className="px-1.5 py-0.5 text-[10px] bg-bg-tertiary text-text-tertiary rounded border border-border-default">
                +{dossier.tags.length - 4}
              </span>
            )}
          </div>
        )}

        {/* Description */}
        {dossier.description && (
          <p className={`text-xs text-text-tertiary mt-2 line-clamp-2 ${dossier.isArchived ? 'opacity-60' : ''}`}>
            {dossier.description}
          </p>
        )}
      </div>
    </div>
  );
}
