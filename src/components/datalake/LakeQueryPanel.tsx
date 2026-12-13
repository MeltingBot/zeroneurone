import { useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { X } from 'lucide-react';
import { IconButton } from '../common';
import { useQueryStore } from '../../stores/queryStore';
import { editQuery } from '../../stores/filterQuerySync';
import { useQueryOnMass } from '../../hooks/useQueryOnMass';
import { lakeKey } from '../../utils/dataLakeTarget';
import { QueryRunButton } from '../panels/QueryRunButton';
import { QueryModeButtons } from '../panels/QueryModeButtons';
import { QueryBuilderText } from '../panels/QueryBuilderText';
import { QueryBuilderVisual } from '../panels/QueryBuilderVisual';
import { QueryGuided } from '../panels/QueryGuided';
import { QueryMassResults } from '../panels/QueryMassResults';

/**
 * The query panel of a dossier, on the page of a shared DataLake: the same editors (guided, visual, text), the
 * same run and state (indexing, scan, refusals: massQuery.ts), the query store aimed at this DataLake while the
 * panel is open. The rows found are listed by the table, not here; what means something only in a dossier
 * (saved queries, adding to the graph, selecting on the canvas) is left out.
 */
export function LakeQueryPanel({ id }: { id: string }) {
  const { t } = useTranslation('panels');
  const lake = lakeKey('', { kind: 'referential', id });
  const editorMode = useQueryStore((s) => s.editorMode);
  const hasQuery = useQueryStore((s) => s.currentAst !== null || s.currentText !== '');
  const { onMass } = useQueryOnMass();

  useEffect(() => {
    const store = useQueryStore.getState();
    store.clear();
    store.setMassTarget({ kind: 'referential', id });
    return () => {
      const s = useQueryStore.getState();
      s.setMassTarget(null);
      s.clear();
    };
  }, [id]);

  return (
    <div className="flex flex-col h-full min-h-0" data-testid="datalake-query-panel">
      <div className="flex items-center gap-1 px-3 py-2 border-b border-border-default shrink-0">
        <QueryModeButtons onMass={onMass} />
        {onMass ? (
          <div className="ml-auto">
            <QueryRunButton lake={lake} />
          </div>
        ) : null}
        {hasQuery ? (
          <IconButton size="sm" className={onMass ? '' : 'ml-auto'} onClick={() => editQuery(() => useQueryStore.getState().clear())} aria-label={t('query.clear')} title={t('query.clear')} data-testid="datalake-query-clear">
            <X size={14} />
          </IconButton>
        ) : null}
      </div>
      <div className="overflow-y-auto shrink-0" style={{ maxHeight: editorMode === 'guided' ? '55%' : '45%' }}>
        {editorMode === 'text' ? <QueryBuilderText /> : editorMode === 'guided' && onMass ? <QueryGuided key={lake} dossierId={lake} /> : <QueryBuilderVisual />}
      </div>
      {onMass ? <QueryMassResults key={lake} dossierId={lake} shared bare /> : null}
    </div>
  );
}
