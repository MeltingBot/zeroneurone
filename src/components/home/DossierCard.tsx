import { useState, useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';
import { MoreHorizontal, Trash2, Edit2, Upload, Star, Tag, Archive, Database, Eye, EyeOff, HardDrive, HardDriveUpload } from 'lucide-react';
import { IconButton, DropdownMenu, DropdownItem } from '../common';
import { formatRelativeTime } from '../../utils';
import type { Dossier } from '../../types';
import { dossierRepository } from '../../db/repositories';
import { exportDossierZip } from '../../services/dossierZipExport';
import { toast } from '../../stores';
import { useDiscreetMode } from '../../hooks/useDiscreetMode';
import { isRedacted } from '../../utils/discreetRedaction';
import { isStorageError, storageErrorText } from '../../utils/storageErrorText';

interface DossierCardProps {
  dossier: Dossier;
  onDelete: (id: string) => void;
  onRename: (id: string) => void;
  onToggleFavorite: (id: string) => void;
  onEditTags: (id: string) => void;
  onToggleArchive: (id: string) => void;
  onToggleHidden: (id: string) => void;
  /** Still in the former storage (no DataLake): marked, and its move offered */
  inOldStorage?: boolean;
  onMoveStorage?: (id: string) => void;
}

export function DossierCard({
  dossier,
  onDelete,
  onRename,
  onToggleFavorite,
  onEditTags,
  onToggleArchive,
  onToggleHidden,
  inOldStorage = false,
  onMoveStorage,
}: DossierCardProps) {
  const { t, i18n } = useTranslation('pages');
  const navigate = useNavigate();
  const [discreet] = useDiscreetMode();
  const redacted = isRedacted(dossier, discreet);
  // null: not counted yet; 'unknown': the count failed (a dash, never a made-up 0)
  const [stats, setStats] = useState<{ elementCount: number; linkCount: number; lakeCount: number } | 'unknown' | null>(null);

  // Recount on every list reload (loadDossiers gives new objects), not only on
  // mount: the first count can run before the writes of the dossier just left,
  // or of an import into an existing dossier, reach Dexie.
  useEffect(() => {
    let cancelled = false;
    dossierRepository.getStats(dossier.id).then(
      (s) => {
        if (!cancelled) setStats(s);
      },
      (err) => {
        console.warn('[DossierCard] Counts unavailable', dossier.id, err);
        if (!cancelled) setStats('unknown');
      },
    );
    return () => { cancelled = true; };
  }, [dossier]);

  const handleOpen = () => {
    navigate(`/dossier/${dossier.id}`);
  };

  const handleMenuClick = (e: React.MouseEvent) => {
    e.stopPropagation();
  };

  const handleFavoriteClick = (e: React.MouseEvent) => {
    e.stopPropagation();
    onToggleFavorite(dossier.id);
  };

  const handleExport = async () => {
    try {
      // Progress shown in a window while the archive is built
      await exportDossierZip(dossier);
      toast.success(t('home.card.exportSuccess'));
    } catch (error) {
      console.error('[DossierCard] Export error:', error);
      // An error of the dossier's storage (open in another tab…) says why; another one stays generic
      if (isStorageError(error)) toast.error(storageErrorText(error), 8000);
      else toast.error(t('home.card.exportError'));
    }
  };

  const hideItem = (
    <DropdownItem onClick={() => onToggleHidden(dossier.id)} data-testid="hide-discreet-action">
      <span className="flex items-center gap-2">
        {dossier.hiddenInDiscreet ? <Eye size={14} /> : <EyeOff size={14} />}
        {dossier.hiddenInDiscreet ? t('home.card.showInDiscreet') : t('home.card.hideInDiscreet')}
      </span>
    </DropdownItem>
  );
  const archiveItem = (
    <DropdownItem onClick={() => onToggleArchive(dossier.id)} data-testid="archive-action">
      <span className="flex items-center gap-2">
        <Archive size={14} />
        {dossier.isArchived ? t('home.card.unarchive') : t('home.card.archive')}
      </span>
    </DropdownItem>
  );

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
            <div onClick={handleMenuClick}>
              <DropdownMenu
                trigger={
                  <IconButton size="sm" data-testid="card-menu" aria-label={t('home.cardActions')}>
                    <MoreHorizontal size={14} />
                  </IconButton>
                }
              >
                {hideItem}
                {archiveItem}
              </DropdownMenu>
            </div>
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
      <button
        onClick={handleFavoriteClick}
        className={`absolute top-2 right-2 p-1 rounded transition-colors z-10 ${
          dossier.isFavorite
            ? 'text-warning hover:text-warning'
            : 'text-text-tertiary hover:text-text-secondary'
        } ${dossier.isArchived ? 'opacity-60' : ''}`}
        title={dossier.isFavorite ? t('home.card.unfavorite') : t('home.card.favorite')}
      >
        <Star size={14} fill={dossier.isFavorite ? 'currentColor' : 'none'} />
      </button>

      <div className="p-3">
        <div className="flex items-start justify-between gap-2 pr-6">
          <div className={`flex-1 min-w-0 ${dossier.isArchived ? 'opacity-60' : ''}`}>
            <div className="flex items-center gap-1.5">
              <h3 className="text-sm font-medium text-text-primary truncate" title={dossier.name}>
                {dossier.name}
              </h3>
              {dossier.closedAt && (
                <span className="shrink-0 px-1 py-0.5 text-[10px] text-text-tertiary bg-bg-tertiary rounded border border-border-default">
                  {t('home.card.closed')}
                </span>
              )}
              {dossier.hiddenInDiscreet && (
                <span className="shrink-0 text-text-tertiary" title={t('home.card.hiddenInDiscreet')} data-testid="card-hidden-discreet">
                  <EyeOff size={11} aria-label={t('home.card.hiddenInDiscreet')} />
                </span>
              )}
              {dossier.isArchived && (
                <span className="shrink-0 px-1 py-0.5 text-[10px] text-text-tertiary bg-bg-tertiary rounded border border-border-default">
                  {t('home.card.archived')}
                </span>
              )}
              {inOldStorage && (
                <span className="shrink-0 text-text-tertiary" title={t('home.card.oldStorage')} data-testid="card-old-storage">
                  <HardDrive size={11} aria-label={t('home.card.oldStorage')} />
                </span>
              )}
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
                  {new Intl.NumberFormat(i18n.language, { notation: 'compact', maximumFractionDigits: 1 }).format(stats.lakeCount)}
                </span>
              )}
            </p>
          </div>
          <div onClick={handleMenuClick}>
            <DropdownMenu
              trigger={
                <IconButton size="sm" data-testid="card-menu" aria-label={t('home.cardActions')}>
                  <MoreHorizontal size={14} />
                </IconButton>
              }
            >
              <DropdownItem onClick={() => onRename(dossier.id)} data-testid="rename-action">
                <span className="flex items-center gap-2">
                  <Edit2 size={14} />
                  {t('home.card.rename')}
                </span>
              </DropdownItem>
              <DropdownItem onClick={() => onEditTags(dossier.id)} data-testid="edit-tags-action">
                <span className="flex items-center gap-2">
                  <Tag size={14} />
                  {t('home.card.editTags')}
                </span>
              </DropdownItem>
              <DropdownItem onClick={handleExport} data-testid="export-action">
                <span className="flex items-center gap-2">
                  <Upload size={14} />
                  {t('home.card.exportZip')}
                </span>
              </DropdownItem>
              {inOldStorage && onMoveStorage && (
                <DropdownItem onClick={() => onMoveStorage(dossier.id)} data-testid="move-storage-action">
                  <span className="flex items-center gap-2">
                    <HardDriveUpload size={14} />
                    {t('home.card.moveStorage')}
                  </span>
                </DropdownItem>
              )}
              {hideItem}
              {archiveItem}
              <DropdownItem destructive onClick={() => onDelete(dossier.id)} data-testid="delete-action">
                <span className="flex items-center gap-2">
                  <Trash2 size={14} />
                  {t('home.card.delete')}
                </span>
              </DropdownItem>
            </DropdownMenu>
          </div>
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
