import { useTranslation } from 'react-i18next';
import { MoreHorizontal, Edit2, Download, Upload, Merge, Trash2, Shapes, Link2, Folder } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { IconButton, DropdownMenu, DropdownItem } from '../common';
import { formatRelativeTime } from '../../utils';
import type { ReferentialSummary } from '../../db/storageSelect';
import type { DataLakeActionsApi } from '../../hooks/useDataLakeActions';

interface DataLakeCardProps {
  lake: ReferentialSummary;
  actions: DataLakeActionsApi;
  /** A merge needs another DataLake to go into */
  canMerge: boolean;
  onRename: (lake: ReferentialSummary) => void;
  /** Opens the page of the DataLake */
  onOpen: (id: string) => void;
}

/** A count with its icon; its name is the tooltip and the text for a screen reader. A dash when not counted. */
function Count({ icon: Icon, label, value, testId }: { icon: LucideIcon; label: string; value: string; testId: string }) {
  return (
    <span className="inline-flex items-center gap-1 whitespace-nowrap" title={label}>
      <Icon size={12} aria-hidden="true" />
      <span className="sr-only">{label}</span>
      <span className="tabular-nums" data-testid={testId}>{value}</span>
    </span>
  );
}

/** A DataLake shared by the dossiers, as a card like a dossier's: counts, dossiers using it, creation date, menu. */
export function DataLakeCard({ lake, actions, canMerge, onRename, onOpen }: DataLakeCardProps) {
  const { t, i18n } = useTranslation(['modals', 'pages']);
  const { busy } = actions;
  const count = (n: number | undefined) => (n === undefined ? '–' : actions.num(n));
  const idle = busy === null;

  return (
    <div data-testid={`referential-card-${lake.id}`} className="relative">
      <div
        data-testid="referential-row"
        className="border border-border-default sketchy-border node-shadow bg-bg-primary relative has-[[aria-expanded='true']]:z-10"
      >
        <div
          onClick={() => onOpen(lake.id)}
          className="p-3 flex items-start justify-between gap-2 cursor-pointer hover:bg-bg-secondary transition-colors"
        >
          <div className="flex-1 min-w-0">
            <button
              type="button"
              title={t('modals:referentials.open')}
              className="block max-w-full text-left"
              data-testid="referential-open"
            >
              <h3 className="text-sm font-medium text-text-primary truncate" title={lake.name}>{lake.name}</h3>
            </button>
            <p className="text-xs text-text-tertiary mt-1">
              {t('modals:referentials.created', { time: formatRelativeTime(new Date(lake.createdAt), i18n.language) })}
            </p>
            <p className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-text-secondary mt-0.5">
              <Count icon={Shapes} label={t('modals:referentials.elements')} value={count(lake.elements)} testId="referential-elements-count" />
              <Count icon={Link2} label={t('modals:referentials.links')} value={count(lake.links)} testId="referential-links-count" />
              <Count icon={Folder} label={t('modals:referentials.dossiers')} value={count(lake.dossiers)} testId="referential-dossiers-count" />
            </p>
          </div>
          <div onClick={(e) => e.stopPropagation()}>
            <DropdownMenu
              trigger={
                <IconButton size="sm" data-testid="referential-card-menu" aria-label={t('modals:referentials.cardActions')}>
                  <MoreHorizontal size={14} />
                </IconButton>
              }
            >
              <DropdownItem onClick={() => onRename(lake)} disabled={!idle} data-testid="referential-rename">
                <span className="flex items-center gap-2"><Edit2 size={14} />{t('modals:rename.rename')}</span>
              </DropdownItem>
              <DropdownItem onClick={() => actions.pickFile({ id: lake.id, name: lake.name })} disabled={!idle} data-testid="referential-reimport">
                <span className="flex items-center gap-2"><Download size={14} />{t('modals:referentials.reimport')}</span>
              </DropdownItem>
              <DropdownItem onClick={() => actions.openExport(lake)} disabled={!idle} data-testid="referential-export">
                <span className="flex items-center gap-2"><Upload size={14} />{t('modals:referentialArchive.export')}</span>
              </DropdownItem>
              <DropdownItem onClick={() => actions.openMerge(lake)} disabled={!idle || !canMerge} data-testid="referential-merge">
                <span className="flex items-center gap-2"><Merge size={14} />{t('modals:referentialMerge.merge')}</span>
              </DropdownItem>
              <DropdownItem destructive onClick={() => actions.openDelete(lake)} disabled={!idle} data-testid="referential-delete">
                <span className="flex items-center gap-2"><Trash2 size={14} />{t('modals:referentialArchive.delete')}</span>
              </DropdownItem>
            </DropdownMenu>
          </div>
        </div>
      </div>
    </div>
  );
}
