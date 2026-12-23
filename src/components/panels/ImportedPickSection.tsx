import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { X } from 'lucide-react';
import { withLakeBase } from '../../db/storageSelect';
import { IMPORTED_ELEMENTS } from '../../db/importedData';
import { rowOf, type DataLakeRow } from '../../services/dataLakeRows';
import { useDataLakePick, type PickedPoint } from '../../services/dataLakePick';
import type { ImportedHit } from '../../services/importedPromotion';
import { ImportedRowList } from './ImportedRowList';

const NO_ROWS: DataLakeRow[] = [];

/**
 * The points of the DataLake picked on its canvas or its map (dataLakePick.ts),
 * listed in the side panel as a zone's elements are (ImportedZoneSection):
 * how many, a cross to drop them, then their rows in an ImportedRowList.
 * Above the search's results when the panel's search holds words (`withSearch`):
 * then it takes at most part of the panel's height.
 */
export function ImportedPickSection({ dossierId, points, inGraph, onOpen, withSearch }: {
  dossierId: string;
  points: readonly PickedPoint[];
  inGraph: ReadonlySet<string>;
  onOpen: (hit: ImportedHit) => void;
  withSearch: boolean;
}) {
  const { t } = useTranslation('pages');
  const { t: tPanels } = useTranslation('panels');
  const key = points.map((p) => p.id).join('\u0000');
  const [loaded, setLoaded] = useState<{ key: string; rows: DataLakeRow[] } | null>(null);
  const [failed, setFailed] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    const ids = key.split('\u0000');
    void withLakeBase(dossierId, (base) => base.getMany(IMPORTED_ELEMENTS, ids))
      .then((docs) => {
        if (cancelled) return;
        // In the order they were picked
        setLoaded({ key, rows: (docs ?? []).filter((d): d is NonNullable<typeof d> => d !== null).map(rowOf) });
        setFailed(null);
      })
      .catch((err) => {
        if (!cancelled) setFailed(tPanels('imported.readFailed', { message: err instanceof Error ? err.message : String(err) }));
      });
    return () => {
      cancelled = true;
    };
  }, [dossierId, key, tPanels]);

  const shown = loaded !== null && loaded.key === key ? loaded : null;
  return (
    <div className={`flex flex-col min-h-0 ${withSearch ? 'shrink-0 max-h-[40%] border-b border-border-default' : 'flex-1'}`} data-testid="imported-pick">
      <div className="flex items-center gap-2 px-3 py-1.5 border-b border-border-default bg-bg-secondary min-h-9">
        <span className="text-xs font-medium text-accent truncate" data-testid="imported-pick-count">
          {t('dossier.toolbar.selectedCount', { count: points.length })}
        </span>
        <button
          onClick={() => useDataLakePick.getState().clear()}
          className="ml-auto p-1 rounded text-text-secondary hover:bg-bg-tertiary"
          title={t('dossier.toolbar.deselect')}
          aria-label={t('dossier.toolbar.deselect')}
          data-testid="imported-pick-clear"
        >
          <X size={14} />
        </button>
      </div>
      {failed ? <p className="px-3 py-1.5 text-xs text-error border-b border-border-default" data-testid="imported-failed">{failed}</p> : null}
      <ImportedRowList
        testId="imported-pick"
        listKey={key}
        rows={shown?.rows ?? NO_ROWS}
        loaded={shown !== null || failed !== null}
        more={null}
        reading={false}
        empty={null}
        inGraph={inGraph}
        onOpen={onOpen}
        lake={dossierId}
      />
    </div>
  );
}
