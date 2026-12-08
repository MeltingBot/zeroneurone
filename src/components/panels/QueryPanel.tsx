import { useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useQueryStore, withLinkEnds } from '../../stores/queryStore';
import { editQuery } from '../../stores/filterQuerySync';
import { useDossierStore } from '../../stores/dossierStore';
import { useQueryOnMass } from '../../hooks/useQueryOnMass';
import { QueryMassResults } from './QueryMassResults';
import { useViewStore } from '../../stores/viewStore';
import { useTabStore } from '../../stores/tabStore';
import { DOSSIER_LAKE } from '../../utils/dataLakeTarget';
import { useSelectionStore } from '../../stores/selectionStore';
import { useFilterOutcome, useShownSelection } from '../../hooks/useFilterOutcome';
import { QueryBuilderText } from './QueryBuilderText';
import { QueryBuilderVisual } from './QueryBuilderVisual';
import { QueryGuided } from './QueryGuided';
import { QueryResultsTable } from './QueryResultsTable';
import { SavedQueriesList } from './SavedQueriesList';
import { X, Type, LayoutList, Filter, Table2, CheckSquare, SquareDashed, Eye, History, SearchX, Trash2, Crosshair, ArrowLeftRight, Group, Network, Database, Compass } from 'lucide-react';
import { revealElements } from '../../utils/revealElement';
import { groupElements, groupableElements } from '../../utils/groupElements';

export function QueryPanel() {
  const { t } = useTranslation('panels');

  const editorMode = useQueryStore((s) => s.editorMode);
  const setEditorMode = useQueryStore((s) => s.setEditorMode);
  const outputMode = useQueryStore((s) => s.outputMode);
  const setOutputMode = useQueryStore((s) => s.setOutputMode);
  const outcome = useFilterOutcome();
  const results = useQueryStore((s) => s.results);
  const clear = useQueryStore((s) => s.clear);
  const setText = useQueryStore((s) => s.setText);
  const currentAst = useQueryStore((s) => s.currentAst);
  const loadSavedQueries = useQueryStore((s) => s.loadSavedQueries);
  const selectAllResults = useQueryStore((s) => s.selectAllResults);
  const deselectAllResults = useQueryStore((s) => s.deselectAllResults);
  const invertResults = useQueryStore((s) => s.invertResults);
  // Re-read on every selection change: the invert button shows whether it is on
  useSelectionStore((s) => s.selectedElementIds);
  useSelectionStore((s) => s.selectedLinkIds);
  const inverted = useQueryStore.getState().isInverseSelected();
  // Applied on the canvas, the query selects what the views show, like the
  // filters panel (same toggle, same state); otherwise its own results
  const shownSelection = useShownSelection(outcome);
  const queryOnCanvas = outcome.queryCount !== null;
  const allResultsSelected = queryOnCanvas ? shownSelection.allSelected : (() => {
    if (!results || (results.elementIds.size === 0 && results.linkIds.size === 0)) return false;
    const { selectedElementIds, selectedLinkIds } = useSelectionStore.getState();
    for (const id of results.elementIds) if (!selectedElementIds.has(id)) return false;
    for (const id of results.linkIds) if (!selectedLinkIds.has(id)) return false;
    return true;
  })();
  const toggleResultsSelection = queryOnCanvas
    ? shownSelection.toggle
    : allResultsSelected ? deselectAllResults : selectAllResults;
  // Frame what the query found, link ends included
  const showResults = () => {
    const found = useQueryStore.getState().results;
    if (found) revealElements(withLinkEnds(found));
  };
  // Put the element results in a new canvas group, named after the query
  const elements = useDossierStore((s) => s.elements);
  const canGroupResults = useMemo(
    () => (results ? groupableElements(results.elementIds).length >= 2 : false),
    // elements: re-checked when results join or leave a group
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [results, elements]
  );
  const groupResults = () => {
    const found = useQueryStore.getState().results;
    if (!found) return;
    const text = useQueryStore.getState().currentText.trim();
    const label = text.length > 60 ? `${text.slice(0, 59)}…` : text;
    groupElements(found.elementIds, label || t('query.groupResults'), t('common:empty.unnamed'));
  };
  const recentQueries = useQueryStore((s) => s.recentQueries);
  const clearRecentQueries = useQueryStore((s) => s.clearRecentQueries);
  const currentDossier = useDossierStore((s) => s.currentDossier);
  const saveView = useViewStore((s) => s.saveView);
  const [showHistory, setShowHistory] = useState(false);
  // The query may run on the imported mass, in any view (its own answer below the editor)
  const massTarget = useQueryStore((s) => s.massTarget);
  const setMassTarget = useQueryStore((s) => s.setMassTarget);
  const { onMass, canAim: canAimMass, lake } = useQueryOnMass();

  useEffect(() => {
    if (currentDossier) {
      loadSavedQueries(currentDossier.id);
    }
  }, [currentDossier, loadSavedQueries]);

  const showTable = !onMass && results && (outputMode === 'table' || outputMode === 'both');

  // Cleared here: the filters said by the filters' query go with it
  const handleClear = useCallback(() => {
    editQuery(clear);
  }, [clear]);

  const handleToggleOutput = useCallback((mode: 'canvas' | 'table') => {
    if (outputMode === mode) {
      setOutputMode('none');
    } else if (outputMode === 'none') {
      setOutputMode(mode);
    } else if (outputMode === 'both') {
      setOutputMode(mode === 'canvas' ? 'table' : 'canvas');
    } else {
      setOutputMode('both');
    }
  }, [outputMode, setOutputMode]);

  const handleSaveAsView = useCallback(async () => {
    if (!currentDossier || !results) return;
    const name = `Query: ${useQueryStore.getState().currentText.slice(0, 40)}`;
    await saveView(currentDossier.id, name);
  }, [currentDossier, results, saveView]);

  const handleApplyHistory = useCallback((text: string) => {
    setText(text);
    setShowHistory(false);
  }, [setText]);

  return (
    <div className="flex flex-col h-full">
      {/* Header: mode toggle */}
      <div className="flex items-center gap-1 px-3 py-2 border-b border-border-default">
        <button
          onClick={() => setEditorMode('visual')}
          className={`flex items-center gap-1 px-2 py-1 text-xs font-medium rounded transition-colors ${
            editorMode === 'visual'
              ? 'bg-accent/10 text-accent'
              : 'text-text-secondary hover:text-text-primary hover:bg-bg-secondary'
          }`}
        >
          <LayoutList size={12} />
          {t('query.modeVisual')}
        </button>
        <button
          onClick={() => setEditorMode('text')}
          className={`flex items-center gap-1 px-2 py-1 text-xs font-medium rounded transition-colors ${
            editorMode === 'text'
              ? 'bg-accent/10 text-accent'
              : 'text-text-secondary hover:text-text-primary hover:bg-bg-secondary'
          }`}
        >
          <Type size={12} />
          {t('query.modeText')}
        </button>
        {onMass ? (
          <button
            onClick={() => setEditorMode('guided')}
            className={`flex items-center gap-1 px-2 py-1 text-xs font-medium rounded transition-colors ${
              editorMode === 'guided'
                ? 'bg-accent/10 text-accent'
                : 'text-text-secondary hover:text-text-primary hover:bg-bg-secondary'
            }`}
            data-testid="query-mode-guided"
          >
            <Compass size={12} />
            {t('query.guided.mode')}
          </button>
        ) : null}
        {canAimMass ? (
          <div className="ml-auto flex items-center gap-0.5" role="group" aria-label={t('query.mass.target')}>
            {([false, true] as const).map((aim) => (
              <button
                key={String(aim)}
                onClick={() => setMassTarget(aim ? (useTabStore.getState().dataLake ?? DOSSIER_LAKE) : null)}
                aria-pressed={(massTarget !== null) === aim}
                data-testid={aim ? 'query-target-mass' : 'query-target-graph'}
                className={`flex items-center gap-1 px-2 py-1 text-xs font-medium rounded transition-colors ${
                  (massTarget !== null) === aim ? 'bg-accent/10 text-accent' : 'text-text-secondary hover:text-text-primary hover:bg-bg-secondary'
                }`}
              >
                {aim ? <Database size={12} /> : <Network size={12} />}
                {t(aim ? 'query.mass.targetMass' : 'query.mass.targetGraph')}
              </button>
            ))}
          </div>
        ) : null}
      </div>

      {/* Results bar, at the top like the filters header; wraps in a narrow
          panel rather than pushing buttons out */}
      <div className="border-b border-border-default bg-bg-secondary px-3 py-2 flex flex-wrap items-center gap-x-2 gap-y-1">
        {currentAst && (
          <button
            onClick={handleClear}
            className="flex items-center gap-1 px-2 py-1.5 text-xs text-text-secondary hover:text-text-primary rounded hover:bg-bg-secondary transition-colors"
          >
            <X size={12} />
            {t('query.clear')}
          </button>
        )}

        {/* History toggle */}
        {recentQueries.length > 0 && (
          <button
            onClick={() => setShowHistory(!showHistory)}
            className={`p-1 rounded transition-colors ${
              showHistory ? 'text-accent bg-accent/10' : 'text-text-secondary hover:text-text-primary hover:bg-bg-secondary'
            }`}
            title={t('query.recentQueries')}
          >
            <History size={14} />
          </button>
        )}

        <div className="flex-1" />

        {/* Results count + actions */}
        {results && !onMass && (
          <>
            <span className="text-xs text-text-secondary">
              {results.elementIds.size} {t('query.elements')}, {results.linkIds.size} {t('query.links')}
            </span>
            {/* Filters narrow the views too: say how many elements are shown */}
            {outcome.queryCount !== null && outcome.filterCount < outcome.total && (
              <span className="text-xs text-text-tertiary" title={t('query.shownWithFiltersHint')}>
                {t('query.shownWithFilters', { count: outcome.shownIds.length })}
              </span>
            )}

            {/* Select all (#6) */}
            {(results.elementIds.size > 0 || results.linkIds.size > 0) && (
              <>
                <button
                  onClick={showResults}
                  data-testid="query-show-results"
                  className="flex items-center gap-1 px-1.5 py-1 text-xs text-text-secondary hover:text-text-primary rounded hover:bg-bg-secondary transition-colors"
                  title={t('query.showResults')}
                  aria-label={t('query.showResults')}
                >
                  <Crosshair size={12} />
                </button>
                {/* One toggle: deselects once every result is selected, selects otherwise */}
                <button
                  onClick={toggleResultsSelection}
                  aria-pressed={allResultsSelected}
                  className="flex items-center gap-1 px-1.5 py-1 text-xs text-text-secondary hover:text-text-primary rounded hover:bg-bg-secondary transition-colors"
                  title={t(allResultsSelected ? 'query.deselectAll' : 'query.selectAll')}
                  aria-label={t(allResultsSelected ? 'query.deselectAll' : 'query.selectAll')}
                >
                  {allResultsSelected ? <SquareDashed size={12} /> : <CheckSquare size={12} />}
                </button>
                <button
                  onClick={invertResults}
                  data-testid="query-invert"
                  aria-pressed={inverted}
                  className={`flex items-center gap-1 px-1.5 py-1 text-xs rounded transition-colors ${
                    inverted ? 'text-accent bg-accent/10' : 'text-text-secondary hover:text-text-primary hover:bg-bg-secondary'
                  }`}
                  title={t('query.invertSelection')}
                  aria-label={t('query.invertSelection')}
                >
                  <ArrowLeftRight size={12} />
                </button>
                <button
                  onClick={groupResults}
                  disabled={!canGroupResults}
                  data-testid="query-group-results"
                  className="flex items-center gap-1 px-1.5 py-1 text-xs text-text-secondary hover:text-text-primary rounded hover:bg-bg-secondary transition-colors disabled:opacity-40 disabled:pointer-events-none"
                  title={t('query.groupResults')}
                  aria-label={t('query.groupResults')}
                >
                  <Group size={12} />
                </button>
              </>
            )}

            {/* Save as View (#13) */}
            {(results.elementIds.size > 0 || results.linkIds.size > 0) && (
              <button
                onClick={handleSaveAsView}
                className="flex items-center gap-1 px-1.5 py-1 text-xs text-text-secondary hover:text-text-primary rounded hover:bg-bg-secondary transition-colors"
                title={t('query.saveAsView')}
              >
                <Eye size={12} />
              </button>
            )}

            {/* Output toggles */}
            <div className="flex items-center gap-1">
              <button
                onClick={() => handleToggleOutput('canvas')}
                className={`p-1 rounded transition-colors ${
                  outputMode === 'canvas' || outputMode === 'both'
                    ? 'text-accent bg-accent/10'
                    : 'text-text-secondary hover:text-text-primary hover:bg-bg-secondary'
                }`}
                title={t('query.filterMode')}
              >
                <Filter size={14} />
              </button>
              <button
                onClick={() => handleToggleOutput('table')}
                className={`p-1 rounded transition-colors ${
                  outputMode === 'table' || outputMode === 'both'
                    ? 'text-accent bg-accent/10'
                    : 'text-text-secondary hover:text-text-primary hover:bg-bg-secondary'
                }`}
                title={t('query.tableMode')}
              >
                <Table2 size={14} />
              </button>
            </div>
          </>
        )}
      </div>
      {/* Zero results indicator (#7) */}
      {results && !onMass && results.elementIds.size === 0 && results.linkIds.size === 0 && (
        <div className="flex items-center gap-2 px-3 py-2 border-b border-border-default bg-warning/5">
          <SearchX size={14} className="text-warning shrink-0" />
          <span className="text-xs text-text-secondary">{t('query.zeroResults')}</span>
        </div>
      )}
      {/* A graph predicate refused for its size (PATH: too many pairs), which found nothing */}
      {results?.refused && !onMass && (
        <div className="flex items-center gap-2 px-3 py-2 border-b border-border-default bg-warning/5" data-testid="query-graph-refused">
          <span className="text-xs text-warning">
            {t('query.mass.pathPairs', { reached: results.refused.reached.toLocaleString(), max: results.refused.max.toLocaleString() })}
          </span>
        </div>
      )}
      {/* Recent queries (#12) */}
      {showHistory && recentQueries.length > 0 && (
        <div className="border-b border-border-default px-3 py-2">
          <div className="flex items-center justify-between mb-1.5">
            <div className="flex items-center gap-1">
              <History size={12} className="text-text-tertiary" />
              <span className="text-[10px] font-medium text-text-tertiary uppercase">{t('query.recentQueries')}</span>
            </div>
            <button
              onClick={() => {
                clearRecentQueries();
                setShowHistory(false);
              }}
              className="flex items-center gap-1 px-1.5 py-0.5 text-[10px] text-text-tertiary hover:text-text-primary hover:bg-bg-secondary rounded transition-colors"
              title={t('query.clearHistory')}
            >
              <Trash2 size={10} />
              {t('query.clearHistory')}
            </button>
          </div>
          {recentQueries.map((q, i) => (
            <button
              key={i}
              onClick={() => handleApplyHistory(q)}
              className="block w-full text-left px-2 py-1 text-xs font-mono text-text-secondary hover:text-text-primary hover:bg-bg-secondary rounded truncate transition-colors"
            >
              {q}
            </button>
          ))}
        </div>
      )}

      {/* Editor */}
      <div className={`overflow-y-auto ${showTable || onMass ? '' : 'flex-1'}`} style={showTable || onMass ? { maxHeight: editorMode === 'guided' && onMass ? '55%' : '40%' } : undefined}>
        {editorMode === 'text' ? <QueryBuilderText /> : editorMode === 'guided' && onMass && currentDossier && lake ? <QueryGuided key={lake} dossierId={lake} /> : <QueryBuilderVisual />}

        <SavedQueriesList />
      </div>

      {onMass && currentDossier && lake ? <QueryMassResults key={lake} dossierId={lake} shared={lake !== currentDossier.id} /> : null}

      {/* Table results */}
      {showTable && (
        <div className="flex-1 overflow-hidden border-t border-border-default">
          <QueryResultsTable />
        </div>
      )}



    </div>
  );
}
