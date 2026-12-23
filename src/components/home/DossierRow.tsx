import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';
import { Database } from 'lucide-react';
import { formatRelativeTime } from '../../utils';
import type { Dossier } from '../../types';
import { useDiscreetMode } from '../../hooks/useDiscreetMode';
import { isRedacted } from '../../utils/discreetRedaction';
import { DossierBadges, DossierMenu, FavoriteButton, type DossierActions } from './dossierParts';
import { compactCount, useDossierStats } from './dossierStats';

interface DossierRowProps extends DossierActions {
  dossier: Dossier;
}

const ROW = 'flex items-center gap-3 px-2 h-9 border-b border-border-default last:border-b-0 bg-bg-primary hover:bg-bg-secondary cursor-pointer has-[[aria-expanded="true"]]:relative has-[[aria-expanded="true"]]:z-10';

/** A dossier on one line of the list view: the same data, counts and menu as its card. */
export function DossierRow({ dossier, ...actions }: DossierRowProps) {
  const { t, i18n } = useTranslation('pages');
  const navigate = useNavigate();
  const [discreet] = useDiscreetMode();
  const redacted = isRedacted(dossier, discreet);
  const stats = useDossierStats(dossier);
  const open = () => navigate(`/dossier/${dossier.id}`);
  const known = stats !== null && stats !== 'unknown' ? stats : null;
  const num = (n: number) => n.toLocaleString(i18n.language);

  // Discreet mode, dossier marked hidden: neutral bars, nothing of the dossier in the DOM; the row still opens it
  if (redacted) {
    const bar = 'block bg-bg-tertiary border border-border-default rounded';
    return (
      <div
        onClick={open}
        onKeyDown={(e) => { if (e.key === 'Enter' && e.target === e.currentTarget) open(); }}
        role="button"
        tabIndex={0}
        aria-label={t('home.discreet.hiddenDossier')}
        data-testid={`dossier-card-${dossier.id}`}
        data-redacted="true"
        className={ROW}
      >
        <span className="w-6 shrink-0" aria-hidden="true" />
        <span className="flex-1 min-w-0" aria-hidden="true"><span className={`${bar} h-3 w-40`} /></span>
        <span className="hidden sm:block w-28 shrink-0" aria-hidden="true"><span className={`${bar} h-2.5 w-16`} /></span>
        <DossierMenu dossier={dossier} actions={actions} redacted />
      </div>
    );
  }

  const dim = dossier.isArchived ? 'opacity-60' : '';
  const tags = Array.isArray(dossier.tags) ? dossier.tags : [];
  const cell = 'hidden sm:block shrink-0 text-xs text-text-secondary text-right tabular-nums whitespace-nowrap';
  return (
    <div onClick={open} data-testid={`dossier-card-${dossier.id}`} className={ROW}>
      <FavoriteButton dossier={dossier} onToggle={actions.onToggleFavorite} className="shrink-0" />
      <div className={`flex-1 min-w-0 flex items-center gap-1.5 ${dim}`}>
        <span className="text-sm font-medium text-text-primary truncate" title={dossier.name}>{dossier.name}</span>
        <DossierBadges dossier={dossier} inOldStorage={actions.inOldStorage} />
      </div>
      <span className={`${cell} w-28 text-left text-text-tertiary ${dim}`}>
        {t('home.card.modified', { time: formatRelativeTime(dossier.updatedAt, i18n.language) })}
      </span>
      {stats === 'unknown' ? (
        <span className={`${cell} w-[17.5rem]`} data-testid="card-counts-unknown" title={t('home.card.countsUnknown')}>
          <span aria-hidden="true">–</span>
          <span className="sr-only">{t('home.card.countsUnknown')}</span>
        </span>
      ) : (
        <>
          <span className={`${cell} w-24`}>{known ? t('home.card.elementCount', { count: known.elementCount }) : ' '}</span>
          <span className={`${cell} w-20`}>{known && known.linkCount > 0 ? t('home.card.linkCount', { count: known.linkCount }) : ' '}</span>
          <span className={`${cell} w-20`}>
            {known && known.lakeCount > 0 && (
              <span data-testid="card-datalake" className="inline-flex items-center gap-1" title={t('home.card.dataLakeExact', { count: known.lakeCount, n: num(known.lakeCount) })}>
                <Database size={11} aria-label="DataLake" />
                {compactCount(known.lakeCount, i18n.language)}
              </span>
            )}
          </span>
        </>
      )}
      <div className={`hidden md:flex shrink-0 w-44 items-center gap-1 overflow-hidden ${dim}`}>
        {tags.slice(0, 2).map((tag) => (
          <span key={tag} className="px-1.5 py-0.5 text-[10px] bg-bg-tertiary text-text-secondary rounded border border-border-default truncate max-w-[5.5rem]">{tag}</span>
        ))}
        {tags.length > 2 && (
          <span className="px-1.5 py-0.5 text-[10px] bg-bg-tertiary text-text-tertiary rounded border border-border-default shrink-0">+{tags.length - 2}</span>
        )}
      </div>
      <DossierMenu dossier={dossier} actions={actions} />
    </div>
  );
}
