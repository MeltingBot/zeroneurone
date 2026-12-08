import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { X } from 'lucide-react';
import { withLakeBase } from '../../../db/storageSelect';
import { IMPORTED_ELEMENTS } from '../../../db/importedData';
import { ADD_LIMIT, addedNote, rowOf } from '../../../services/dataLakeRows';
import { useDataLakePick } from '../../../services/dataLakePick';
import { copiedIds } from '../../../services/importedPromotion';
import { targetOfLake } from '../../../utils/dataLakeTarget';
import { useDossierStore, useUIStore } from '../../../stores';
import { addImportedRows } from '../../panels/ImportedRowList';

/**
 * The points of the DataLake picked (Ctrl + click, Shift + drag:
 * dataLakePick.ts) in the canvas toolbar, as the graph's selection: how
 * many, a cross to drop them, and the button that adds them to the working
 * graph at once (with the links between them, one undo step). `dossierId`:
 * the key of the DataLake shown (lakeKey), whose points are picked.
 */
export function DataLakePickToolbar({ dossierId }: { dossierId: string | undefined }) {
  const { t } = useTranslation('pages');
  const { t: tPanels } = useTranslation('panels');
  const points = useDataLakePick((s) => (dossierId && s.dossierId === dossierId ? s.points : null));
  const elements = useDossierStore((s) => s.elements);
  const [busy, setBusy] = useState(false);
  if (!dossierId || !points || points.length === 0) return null;

  const inGraph = copiedIds(elements, targetOfLake(dossierId));
  const free = points.filter((p) => !inGraph.has(p.id));
  const add = async () => {
    setBusy(true);
    try {
      const docs = await withLakeBase(dossierId, (base) => base.getMany(IMPORTED_ELEMENTS, free.map((p) => p.id)));
      const rows = (docs ?? []).filter((d): d is NonNullable<typeof d> => d !== null).map(rowOf);
      const made = await addImportedRows(rows, dossierId);
      useUIStore.getState().showToast('success', addedNote(tPanels, made));
      useDataLakePick.getState().clear();
    } catch (err) {
      useUIStore.getState().showToast('error', tPanels('imported.readFailed', { message: err instanceof Error ? err.message : String(err) }));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex items-center gap-1.5" data-testid="datalake-pick">
      <span className="text-xs text-accent font-medium" data-testid="datalake-pick-count">
        {t('dossier.toolbar.selectedCount', { count: points.length })}
      </span>
      <button
        onClick={() => useDataLakePick.getState().clear()}
        className="p-0.5 text-text-tertiary hover:text-text-primary rounded transition-colors"
        title={t('dossier.toolbar.deselect')}
        data-testid="datalake-pick-clear"
      >
        <X size={12} />
      </button>
      <button
        onClick={() => void add()}
        disabled={busy || free.length === 0 || free.length > ADD_LIMIT}
        className="px-2 py-0.5 text-xs font-medium rounded border border-border-default bg-bg-primary text-text-primary hover:bg-bg-tertiary disabled:opacity-40"
        title={free.length > ADD_LIMIT ? tPanels('imported.zoneAddLimit', { max: ADD_LIMIT }) : undefined}
        data-testid="datalake-pick-add"
      >
        {tPanels('imported.zoneAdd', { count: free.length })}
      </button>
    </div>
  );
}
