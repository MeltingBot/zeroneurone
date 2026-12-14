import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { MoreHorizontal, Trash2, Edit2, Upload, Star, Tag, Archive, Eye, EyeOff, HardDrive, HardDriveUpload, Users } from 'lucide-react';
import { IconButton, DropdownMenu, DropdownItem } from '../common';
import type { Dossier } from '../../types';
import { exportDossierZip } from '../../services/dossierZipExport';
import type { ExportedFile } from '../../services/exportService';
import { FingerprintDialog } from '../modals/FingerprintDialog';
import { toast } from '../../stores';
import { isStorageError, storageErrorText } from '../../utils/storageErrorText';

/** What a dossier's card or row does: the same handlers in both views. */
export interface DossierActions {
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

/** The state of a dossier: closed, hidden in discreet mode, archived, shared, in the former storage. */
export function DossierBadges({ dossier, inOldStorage = false }: { dossier: Dossier; inOldStorage?: boolean }) {
  const { t } = useTranslation('pages');
  const chip = 'shrink-0 px-1 py-0.5 text-[10px] text-text-tertiary bg-bg-tertiary rounded border border-border-default';
  return (
    <>
      {dossier.closedAt && <span className={chip}>{t('home.card.closed')}</span>}
      {dossier.hiddenInDiscreet && (
        <span className="shrink-0 text-text-tertiary" title={t('home.card.hiddenInDiscreet')} data-testid="card-hidden-discreet">
          <EyeOff size={11} aria-label={t('home.card.hiddenInDiscreet')} />
        </span>
      )}
      {dossier.isArchived && <span className={chip}>{t('home.card.archived')}</span>}
      {dossier.lastSharedKey && (
        <span className="shrink-0 text-text-tertiary" title={t('home.card.shared')} data-testid="card-shared">
          <Users size={11} aria-label={t('home.card.shared')} />
        </span>
      )}
      {inOldStorage && (
        <span className="shrink-0 text-text-tertiary" title={t('home.card.oldStorage')} data-testid="card-old-storage">
          <HardDrive size={11} aria-label={t('home.card.oldStorage')} />
        </span>
      )}
    </>
  );
}

/** The favorite star of a dossier; clicking it never opens the dossier. */
export function FavoriteButton({ dossier, onToggle, className = '' }: { dossier: Dossier; onToggle: (id: string) => void; className?: string }) {
  const { t } = useTranslation('pages');
  return (
    <button
      onClick={(e) => {
        e.stopPropagation();
        onToggle(dossier.id);
      }}
      className={`p-1 rounded transition-colors ${
        dossier.isFavorite ? 'text-warning hover:text-warning' : 'text-text-tertiary hover:text-text-secondary'
      } ${dossier.isArchived ? 'opacity-60' : ''} ${className}`}
      title={dossier.isFavorite ? t('home.card.unfavorite') : t('home.card.favorite')}
    >
      <Star size={14} fill={dossier.isFavorite ? 'currentColor' : 'none'} />
    </button>
  );
}

/**
 * The "…" menu of a dossier. `redacted` (discreet mode, dossier hidden): only the two actions that name nothing
 * of it, hide/show and archive.
 */
export function DossierMenu({ dossier, actions, redacted = false }: { dossier: Dossier; actions: DossierActions; redacted?: boolean }) {
  const { t } = useTranslation('pages');
  const { onDelete, onRename, onEditTags, onToggleArchive, onToggleHidden, inOldStorage = false, onMoveStorage } = actions;
  // Fingerprint of the archive just exported, shown until closed
  const [exportedFile, setExportedFile] = useState<ExportedFile | null>(null);

  const handleExport = async () => {
    try {
      // Progress shown in a window while the archive is built
      const exported = await exportDossierZip(dossier);
      toast.success(t('home.card.exportSuccess'));
      if (exported) setExportedFile(exported);
    } catch (error) {
      console.error('[DossierCard] Export error:', error);
      // An error of the dossier's storage (open in another tab…) says why; another one stays generic
      if (isStorageError(error)) toast.error(storageErrorText(error), 8000);
      else toast.error(t('home.card.exportError'));
    }
  };

  const hideItem = (
    <DropdownItem key="hide" onClick={() => onToggleHidden(dossier.id)} data-testid="hide-discreet-action">
      <span className="flex items-center gap-2">
        {dossier.hiddenInDiscreet ? <Eye size={14} /> : <EyeOff size={14} />}
        {dossier.hiddenInDiscreet ? t('home.card.showInDiscreet') : t('home.card.hideInDiscreet')}
      </span>
    </DropdownItem>
  );
  const archiveItem = (
    <DropdownItem key="archive" onClick={() => onToggleArchive(dossier.id)} data-testid="archive-action">
      <span className="flex items-center gap-2">
        <Archive size={14} />
        {dossier.isArchived ? t('home.card.unarchive') : t('home.card.archive')}
      </span>
    </DropdownItem>
  );

  // Direct children of the menu (it clones each one): no fragment
  const items = redacted
    ? [hideItem, archiveItem]
    : [
        <DropdownItem key="rename" onClick={() => onRename(dossier.id)} data-testid="rename-action">
          <span className="flex items-center gap-2">
            <Edit2 size={14} />
            {t('home.card.rename')}
          </span>
        </DropdownItem>,
        <DropdownItem key="tags" onClick={() => onEditTags(dossier.id)} data-testid="edit-tags-action">
          <span className="flex items-center gap-2">
            <Tag size={14} />
            {t('home.card.editTags')}
          </span>
        </DropdownItem>,
        <DropdownItem key="export" onClick={handleExport} data-testid="export-action">
          <span className="flex items-center gap-2">
            <Upload size={14} />
            {t('home.card.exportZip')}
          </span>
        </DropdownItem>,
        ...(inOldStorage && onMoveStorage
          ? [
              <DropdownItem key="move" onClick={() => onMoveStorage(dossier.id)} data-testid="move-storage-action">
                <span className="flex items-center gap-2">
                  <HardDriveUpload size={14} />
                  {t('home.card.moveStorage')}
                </span>
              </DropdownItem>,
            ]
          : []),
        hideItem,
        archiveItem,
        <DropdownItem key="delete" destructive onClick={() => onDelete(dossier.id)} data-testid="delete-action">
          <span className="flex items-center gap-2">
            <Trash2 size={14} />
            {t('home.card.delete')}
          </span>
        </DropdownItem>,
      ];

  return (
    <div onClick={(e) => e.stopPropagation()}>
      <DropdownMenu
        trigger={
          <IconButton size="sm" data-testid="card-menu" aria-label={t('home.cardActions')}>
            <MoreHorizontal size={14} />
          </IconButton>
        }
      >
        {items}
      </DropdownMenu>
      {/* In the wrapper that keeps clicks from the card: a click in the window does not open the dossier */}
      {exportedFile && <FingerprintDialog file={exportedFile} onClose={() => setExportedFile(null)} />}
    </div>
  );
}
