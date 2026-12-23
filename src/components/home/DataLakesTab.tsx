import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';
import { Library, Plus, Search, X } from 'lucide-react';
import { Button, EmptyState } from '../common';
import { DataLakeCard } from './DataLakeCard';
import { RenameModal } from '../modals/RenameModal';
import { useReferentials } from '../../hooks/useReferentials';
import { filterSortDataLakes, type DataLakeSort } from '../../utils/datalakeList';
import type { ReferentialSummary } from '../../db/storageSelect';
import type { DataLakeActionsApi } from '../../hooks/useDataLakeActions';
import { useDiscreetMode } from '../../hooks/useDiscreetMode';
import { setReferentialHiddenInDiscreet } from '../../db/storageSelect';
import { emitReferentialsChanged } from '../../hooks/useReferentials';
import { toast } from '../../stores';

/**
 * The DataLakes tab of the home list: search, sort by name or creation, a card per DataLake. The flows
 * (create, import, export, merge, delete) are those of `actions`, shown by `<DataLakeActions>` of the page.
 * With none, the empty state of the dossiers' list, its button opening the creation (`onCreate`).
 */
export function DataLakesTab({ actions, onCreate }: { actions: DataLakeActionsApi; onCreate: () => void }) {
  const { t } = useTranslation(['modals', 'pages']);
  const { rows } = useReferentials();
  const [query, setQuery] = useState('');
  const [sort, setSort] = useState<DataLakeSort>('name');
  const navigate = useNavigate();
  const [renameTarget, setRenameTarget] = useState<ReferentialSummary | null>(null);

  const [discreet] = useDiscreetMode();
  const shown = useMemo(() => filterSortDataLakes(rows ?? [], query, sort, discreet), [rows, query, sort, discreet]);

  const toggleHidden = async (lake: ReferentialSummary) => {
    try {
      await setReferentialHiddenInDiscreet(lake.id, !lake.hiddenInDiscreet);
      emitReferentialsChanged();
    } catch (err) {
      console.warn('[ZN] Discreet mark not saved', lake.id, err);
      toast.error(String(err instanceof Error ? err.message : err));
    }
  };

  return (
    <div data-testid="datalakes-tab" role="tabpanel" aria-labelledby="home-tab-datalakes">
      <div className="mb-4 flex gap-2 items-center">
        <div className="flex-1 relative">
          <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-text-tertiary" />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t('pages:home.searchDataLakes')}
            aria-label={t('pages:home.searchDataLakes')}
            className="w-full pl-9 pr-8 py-1.5 text-sm border border-border-default rounded bg-bg-primary text-text-primary placeholder:text-text-tertiary"
            data-testid="datalakes-search"
            data-home-search=""
          />
          {query && (
            <button
              type="button"
              onClick={() => setQuery('')}
              aria-label={t('pages:home.clearFilters')}
              title={t('pages:home.clearFilters')}
              className="absolute right-2 top-1/2 -translate-y-1/2 text-text-tertiary hover:text-text-secondary"
            >
              <X size={14} />
            </button>
          )}
        </div>
        <select
          value={sort}
          onChange={(e) => setSort(e.target.value as DataLakeSort)}
          aria-label={t('pages:home.sort')}
          title={t('pages:home.sort')}
          className="px-3 py-1.5 text-sm border border-border-default rounded bg-bg-primary text-text-secondary"
          data-testid="datalakes-sort"
        >
          <option value="name">{t('pages:home.sortName')}</option>
          <option value="created">{t('pages:home.sortCreated')}</option>
        </select>
        {actions.busy ? <span className="text-xs text-text-secondary" role="status" aria-live="polite">{actions.busy}</span> : null}
      </div>

      {rows !== null && rows.length === 0 ? (
        <div data-testid="datalakes-empty">
          <EmptyState
            icon={Library}
            title={t('modals:referentials.empty')}
            description={t('pages:home.createFirstDataLake')}
            action={
              <Button variant="primary" onClick={onCreate} data-testid="datalakes-empty-new">
                <Plus size={16} />
                {t('modals:referentials.newTitle')}
              </Button>
            }
          />
        </div>
      ) : rows !== null && shown.length === 0 ? (
        // None found (the search, or the discreet mode hiding them): as the dossiers' list
        <div className="text-center py-12" data-testid="datalakes-no-results">
          <p className="text-sm text-text-secondary">{t('pages:home.noDataLakeResults')}</p>
          {query ? (
            <button type="button" onClick={() => setQuery('')} className="mt-2 text-sm text-accent hover:underline">
              {t('pages:home.clearFilters')}
            </button>
          ) : null}
        </div>
      ) : (
        <div className="grid gap-3 grid-cols-[repeat(auto-fill,minmax(260px,1fr))]">
          {shown.map((lake) => (
            <DataLakeCard
              key={lake.id}
              lake={lake}
              actions={actions}
              canMerge={(rows?.length ?? 0) > 1}
              onRename={setRenameTarget}
              onOpen={(id) => navigate(`/datalake/${id}`)}
              onToggleHidden={toggleHidden}
            />
          ))}
        </div>
      )}

      <RenameModal
        isOpen={renameTarget !== null}
        onClose={() => setRenameTarget(null)}
        onRename={async (name) => {
          if (renameTarget) await actions.rename(renameTarget, name);
        }}
        currentName={renameTarget?.name ?? ''}
        title={t('modals:rename.renameDataLake')}
      />
    </div>
  );
}
