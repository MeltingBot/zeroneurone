import { useState, useEffect } from 'react';
import { withExportProgress } from '../../services/exportProgress';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';
import { MoreHorizontal, Trash2, Edit2, Upload, Star, Tag, Archive } from 'lucide-react';
import { IconButton, DropdownMenu, DropdownItem } from '../common';
import { formatRelativeTime } from '../../utils';
import type { Dossier } from '../../types';
import { dossierRepository } from '../../db/repositories';
import { exportService, type ExportedFile } from '../../services/exportService';
import { FingerprintDialog } from '../modals/FingerprintDialog';
import { loadDossierSnapshot } from '../../services/dossierSnapshot';
import { toast } from '../../stores';

interface DossierCardProps {
  dossier: Dossier;
  onDelete: (id: string) => void;
  onRename: (id: string) => void;
  onToggleFavorite: (id: string) => void;
  onEditTags: (id: string) => void;
  onToggleArchive: (id: string) => void;
}

export function DossierCard({
  dossier,
  onDelete,
  onRename,
  onToggleFavorite,
  onEditTags,
  onToggleArchive,
}: DossierCardProps) {
  const { t, i18n } = useTranslation('pages');
  const navigate = useNavigate();
  const [stats, setStats] = useState({ elementCount: 0, linkCount: 0 });
  // Fingerprint of the archive just exported, shown until closed
  const [exportedFile, setExportedFile] = useState<ExportedFile | null>(null);

  // Recount on every list reload (loadDossiers gives new objects), not only on
  // mount: the first count can run before the writes of the dossier just left,
  // or of an import into an existing dossier, reach Dexie.
  useEffect(() => {
    let cancelled = false;
    dossierRepository.getStats(dossier.id).then((s) => {
      if (!cancelled) setStats(s);
    });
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
      const exported = await withExportProgress(async () => {
        const s = await loadDossierSnapshot(dossier.id);
        return exportService.exportDossier(
          'zip', dossier, s.elements, s.links, s.assets, s.report, s.tabs, s.views, s.queries, s.queryHistory, s.comments,
        );
      });
      toast.success(t('home.card.exportSuccess'));
      if (exported) setExportedFile(exported);
    } catch (error) {
      console.error('[DossierCard] Export error:', error);
      toast.error(t('home.card.exportError'));
    }
  };

  return (
    <>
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
              {dossier.isArchived && (
                <span className="shrink-0 px-1 py-0.5 text-[10px] text-text-tertiary bg-bg-tertiary rounded border border-border-default">
                  {t('home.card.archived')}
                </span>
              )}
            </div>
            <p className="text-xs text-text-secondary mt-1">
              {t('home.card.modified', { time: formatRelativeTime(dossier.updatedAt, i18n.language) })} •{' '}
              {t('home.card.elementCount', { count: stats.elementCount })}
              {stats.linkCount > 0 && ` • ${t('home.card.linkCount', { count: stats.linkCount })}`}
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
              <DropdownItem onClick={() => onToggleArchive(dossier.id)} data-testid="archive-action">
                <span className="flex items-center gap-2">
                  <Archive size={14} />
                  {dossier.isArchived ? t('home.card.unarchive') : t('home.card.archive')}
                </span>
              </DropdownItem>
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
    {/* Beside the card, not in it: a click in the card opens the dossier */}
    {exportedFile && <FingerprintDialog file={exportedFile} onClose={() => setExportedFile(null)} />}
    </>
  );
}
