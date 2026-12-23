import { create } from 'zustand';
import type { DossierId, SavedQuery } from '../types';
import type { QueryNode, ParseError, QueryResult } from '../services/query/types';
import { parseQuery } from '../services/query/parser';
import { findRefusedMatches } from '../services/query/matchesCheck';
import { serializeQuery } from '../services/query/serializer';
import { evaluateQuery } from '../services/query/evaluator';
import { queryRepository } from '../db/repositories/queryRepository';
import { useDossierStore } from './dossierStore';
import { useSelectionStore } from './selectionStore';
import { useViewStore } from './viewStore';
import { useTabStore } from './tabStore';
import { assertDossierWritable } from '../utils/dossierLock';
import { emit as emitPluginEvent } from '../plugins/pluginEventBus';
import { sameQuery } from '../utils/viewFiltersQuery';
import { neuronedbStarted, referentialExists, withExistingDossierBase } from '../db/storageSelect';
import { compareAnswers, runOnNeuroneDB, type EngineAnswer } from '../services/query/ndb/run';
import { useMassQuery } from '../services/massQuery';
import { lakeKey, sameTarget, type DataLakeTarget } from '../utils/dataLakeTarget';

interface QueryState {
  // Current query
  currentText: string;
  currentAst: QueryNode | null;
  parseError: ParseError | null;

  // Editor mode
  /** `guided`: the DataLake's guided search (QueryGuided), shown while the query aims at the DataLake */
  editorMode: 'visual' | 'text' | 'guided';

  // Output mode
  outputMode: 'canvas' | 'table' | 'both' | 'none';

  // Results
  results: QueryResult | null;

  // Filter active on canvas
  isFilterActive: boolean;
  matchingElementIds: Set<string>;
  matchingLinkIds: Set<string>;

  // Saved queries
  savedQueries: SavedQuery[];

  // Table columns
  tableColumns: string[];

  /** The query the filters panel wrote (viewFiltersToQuery) while it is the
   *  query (possibly being edited); null once another query took its place */
  filterPart: QueryNode | null;

  /**
   * The DataLake the query runs on (massQuery.ts), the dossier's or a referential's, rather than the working
   * graph (null); follows the view (the DataLake shown, or none) until toggled
   */
  massTarget: DataLakeTarget | null;

  // Recent queries of the open dossier (in-session history, max 5)
  recentQueries: string[];
  /** Recent queries of the other dossiers opened this session, kept apart */
  recentByDossier: Record<string, string[]>;

  // Actions
  /** The query typed; `run`: run at once on a DataLake too (a query chosen, not typed: execute). */
  setText: (text: string, opts?: { run?: boolean }) => void;
  setAst: (ast: QueryNode | null, opts?: { run?: boolean }) => void;
  /** Write the filters' query, when the query is empty or already theirs */
  setFilterPart: (part: QueryNode | null) => void;
  setEditorMode: (mode: 'visual' | 'text' | 'guided') => void;
  setOutputMode: (mode: 'canvas' | 'table' | 'both' | 'none') => void;
  /** The query on the imported mass (true) or on the working graph, in any view */
  /** The DataLake the query aims at, or the working graph (null) */
  setMassTarget: (onMass: DataLakeTarget | null) => void;
  /**
   * Runs the query. On a DataLake (the mass), only when `run` is asked (the run button, Ctrl + Enter, a query
   * chosen from a menu or the saved ones): an edit leaves the last answer shown until then.
   */
  execute: (opts?: { run?: boolean }) => void;
  clear: () => void;
  selectAllResults: () => void;
  deselectAllResults: () => void;
  /** Select what the query did not find, of the kind it found (elements, links
   *  or both); when that is already the selection, select the results again */
  invertResults: () => void;
  /** Whether the selection is exactly what invertResults selects */
  isInverseSelected: () => boolean;
  clearRecentQueries: () => void;
  /** Merge queries into a dossier's history (open or not), most recent first */
  mergeRecentQueries: (dossierId: DossierId, queries: string[]) => void;

  // Saved queries
  loadSavedQueries: (dossierId: DossierId) => Promise<void>;
  saveQuery: (dossierId: DossierId, name: string, description: string) => Promise<void>;
  deleteSavedQuery: (id: string) => Promise<void>;
  applySavedQuery: (query: SavedQuery) => void;

}

/**
 * Elements the filter keeps in view: those the query found, and the ends of
 * the links it found — a query on links alone would otherwise leave them lost
 * among the dimmed elements, or dim nothing at all.
 */
/** Members of the open canvas tab; null outside a tab (whole dossier) */
export function activeTabPool(): ReadonlySet<string> | null {
  const { activeTabId, memberSet } = useTabStore.getState();
  return activeTabId !== null ? memberSet : null;
}

/** What the query did not find, of the kind it found; hidden elements and, in a tab, non-members left out */
function inverseOf(results: { elementIds: Set<string>; linkIds: Set<string> }): { elements: string[]; links: string[] } {
  const { elements, links } = useDossierStore.getState();
  const { hiddenElementIds } = useViewStore.getState();
  const pool = activeTabPool();
  const kept = (id: string) => !hiddenElementIds.has(id) && (!pool || pool.has(id));
  return {
    elements: results.elementIds.size > 0
      ? elements.filter((el) => !results.elementIds.has(el.id) && kept(el.id)).map((el) => el.id)
      : [],
    links: results.linkIds.size > 0
      ? links.filter((l) => !results.linkIds.has(l.id) && kept(l.fromId) && kept(l.toId)).map((l) => l.id)
      : [],
  };
}

/**
 * Keep the results inside the open tab: its members, and the links between
 * them. The query runs on the whole dossier so that conditions following
 * links still see the elements outside the tab.
 */
function scopeToTab(results: QueryResult): QueryResult {
  const pool = activeTabPool();
  if (!pool) return results;
  const elementIds = new Set<string>();
  for (const id of results.elementIds) if (pool.has(id)) elementIds.add(id);
  const linkIds = new Set<string>();
  if (results.linkIds.size > 0) {
    for (const link of useDossierStore.getState().links) {
      if (results.linkIds.has(link.id) && pool.has(link.fromId) && pool.has(link.toId)) linkIds.add(link.id);
    }
  }
  return { ...results, elementIds, linkIds };
}

export function withLinkEnds(results: { elementIds: Set<string>; linkIds: Set<string> }): Set<string> {
  if (results.linkIds.size === 0) return results.elementIds;
  const ids = new Set(results.elementIds);
  for (const link of useDossierStore.getState().links) {
    if (results.linkIds.has(link.id)) { ids.add(link.fromId); ids.add(link.toId); }
  }
  return ids;
}

/**
 * query:executed. A query runs at each keystroke, and again whenever the data
 * changes: one event per text and target (the working graph, or the
 * DataLake), sent once typing has paused, and not again for automatic re-runs
 * of the same text. On the DataLake: once answered, and again when a scan
 * has read the whole of it (`complete`).
 */
const QUERY_TRACE_DELAY_MS = 2000;
let queryTraceTimer: ReturnType<typeof setTimeout> | null = null;
let lastTracedQuery = '';

function traceQuery(text: string, target: 'graph' | 'datalake' = 'graph'): void {
  if (queryTraceTimer) clearTimeout(queryTraceTimer);
  queryTraceTimer = setTimeout(() => {
    queryTraceTimer = null;
    const dossierId = useDossierStore.getState().currentDossier?.id;
    const state = useQueryStore.getState();
    if (!dossierId || state.currentText.trim() !== text) return;
    const key = `${dossierId}\n${target}\n${text}`;
    if (key === lastTracedQuery) return;
    if (target === 'datalake') {
      // The DataLake's answer (massQuery.ts), once there: the elements found, no link
      const m = useMassQuery.getState();
      if (m.phase !== 'done' || m.dossierId !== dossierId) return;
      // A scan answers step by step: once when first answered, again when read to its end
      const complete = m.scan === null || m.scan.next === null;
      if (`${key}\n${complete}` === lastTracedQuery) return;
      lastTracedQuery = `${key}\n${complete}`;
      emitPluginEvent('query:executed', dossierId, undefined, { text, elements: m.total ?? 0, links: 0, target, complete });
      return;
    }
    lastTracedQuery = key;
    emitPluginEvent('query:executed', dossierId, undefined, {
      text,
      elements: state.results?.elementIds.size ?? 0,
      links: state.results?.linkIds.size ?? 0,
      target,
      complete: true,
    });
  }, QUERY_TRACE_DELAY_MS);
}

type DualStats = {
  runs: number;
  exact: number;
  divergences: { text: string; missing: string[]; extra: string[] }[];
  lastMs: number;
  /** Answers shown, by who gave them. */
  served: { engine: number; memory: number };
};

/** The development check's counters (window.__znQueryDual). */
function dualStats(): DualStats {
  const w = window as unknown as { __znQueryDual?: DualStats };
  return (w.__znQueryDual ??= { runs: 0, exact: 0, divergences: [], lastMs: 0, served: { engine: 0, memory: 0 } });
}

/** The development check: on in development, or when localStorage holds `zn:query:dual`. */
function dualOn(): boolean {
  let on = import.meta.env.DEV;
  try {
    on ||= localStorage.getItem('zn:query:dual') !== null;
  } catch {
    // no storage: the setting is off
  }
  return on;
}

/** Records one comparison of ZN's answer with the engine's; a difference is logged. */
function recordDual(text: string, zn: QueryResult, engine: EngineAnswer, ms: number): void {
  const diff = compareAnswers(zn, engine);
  const stats = dualStats();
  stats.runs++;
  if (engine.exact) stats.exact++;
  stats.lastMs = Math.round(ms);
  if (diff.missing.length > 0 || diff.extra.length > 0) {
    stats.divergences.push({ text, ...diff });
    console.warn('[ZN] NeuroneDB query differs', { text, ...diff });
  }
}

/** Waits a frame: the Y.Doc's changes (a collaborator's included) reach the store, and its writes, at a frame. */
const nextFrame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));

/**
 * The engine's answer for a query on the open dossier's base, once the
 * writes asked before it have reached the base (the next frame, then
 * withBase's barrier); null when the dossier has no base.
 */
async function askEngine(dossierId: string, ast: QueryNode, indexOnly = false): Promise<{ answer: EngineAnswer; ms: number } | null> {
  await nextFrame();
  const t0 = performance.now();
  const answer = await withExistingDossierBase(dossierId as DossierId, (base) => runOnNeuroneDB(base, ast, { indexOnly }));
  return answer === null ? null : { answer, ms: performance.now() - t0 };
}

/**
 * Development check, for a query ZN answers in memory: it also runs on the
 * dossier's base, and any difference with ZN's answer is counted and logged;
 * nothing shown changes.
 */
function compareWithNeuroneDB(text: string, ast: QueryNode, zn: QueryResult): void {
  const dossierId = useDossierStore.getState().currentDossier?.id;
  if (!dualOn() || !dossierId || !neuronedbStarted()) return;
  void askEngine(dossierId, ast)
    .then((r) => {
      if (r !== null) recordDual(text, zn, r.answer, r.ms);
    })
    .catch((err) => console.warn('[ZN] NeuroneDB query failed', err));
}

/** The engine may answer the panel (localStorage `zn:query:engine` = 'off' keeps ZN's evaluator, to compare). */
function engineAllowed(): boolean {
  try {
    return localStorage.getItem('zn:query:engine') !== 'off';
  } catch {
    return true;
  }
}

/**
 * Runs of the engine: one at a time (the base answers one request at a time),
 * the latest asked waiting for the running one, those in between dropped; an
 * answer is shown only if no later query was asked.
 */
let runSeq = 0;
let engineRunning = false;
let engineWaiting: (() => void) | null = null;

/** ZN's evaluator, in memory, over the open dossier's elements and links. */
function inMemory(ast: QueryNode): QueryResult {
  const { elements, links } = useDossierStore.getState();
  return evaluateQuery(ast, elements, links);
}

/** Whether the query runs on the imported mass: aimed at it, and not the filters' query */
export function queriesMass(state: Pick<QueryState, 'massTarget' | 'filterPart'> = useQueryStore.getState()): boolean {
  return state.massTarget !== null && state.filterPart === null;
}

/** The query joins the recent ones (not the filters' query, which the filters panel gives back). */
function rememberQuery(text: string): void {
  const state = useQueryStore.getState();
  const trimmed = text.trim();
  if (trimmed && state.filterPart === null && state.recentQueries[0] !== trimmed) {
    useQueryStore.setState({ recentQueries: [trimmed, ...state.recentQueries.filter((q) => q !== trimmed)].slice(0, 5) });
  }
}

/**
 * Shows a query's results (kept inside the open tab), on the views when the
 * output asks for it; the query joins the recent ones (not the filters' query,
 * which the filters panel gives back).
 */
function showResults(text: string, whole: QueryResult): void {
  const state = useQueryStore.getState();
  const results = scopeToTab(whole);
  const isActive = state.outputMode === 'canvas' || state.outputMode === 'both';
  const trimmed = text.trim();
  useQueryStore.setState({
    results,
    matchingElementIds: isActive ? withLinkEnds(results) : new Set(),
    matchingLinkIds: isActive ? results.linkIds : new Set(),
    isFilterActive: isActive,
  });
  rememberQuery(text);
  if (trimmed) traceQuery(trimmed);
}

export const useQueryStore = create<QueryState>((set, get) => ({
  currentText: '',
  currentAst: null,
  parseError: null,
  editorMode: 'visual',
  outputMode: 'none',
  results: null,
  isFilterActive: false,
  matchingElementIds: new Set(),
  matchingLinkIds: new Set(),
  savedQueries: [],
  tableColumns: ['label', 'tags', 'confidence', 'date'],
  filterPart: null,
  massTarget: null,
  recentQueries: [],
  recentByDossier: {},

  setText: (text: string, opts) => {
    const result = text.trim() ? parseQuery(text) : { ast: null, error: null };
    set({
      filterPart: null,
      currentText: text,
      currentAst: result.ast,
      parseError: result.error,
    });
    // Auto-execute if we have a valid AST
    if (result.ast) {
      if (get().outputMode === 'none') {
        set({ outputMode: 'canvas' });
      }
      get().execute(opts);
    } else {
      runSeq++; // an engine answer still coming is not shown
      set({ results: null, matchingElementIds: new Set(), matchingLinkIds: new Set(), isFilterActive: false });
    }
  },

  setAst: (ast: QueryNode | null, opts) => {
    const text = ast ? serializeQuery(ast) : '';
    // Built without text (visual builder): a MATCHES pattern the engine cannot run is said, as when
    // typed; the query is kept for editing, and execute() does not run it
    const refused = ast ? findRefusedMatches(ast) : null;
    set({
      filterPart: null,
      currentAst: ast,
      currentText: text,
      parseError: refused ? { message: refused, position: 0, expected: 'regular expression' } : null,
    });
    if (ast) {
      // Auto-activate canvas filter when building visually
      if (get().outputMode === 'none') {
        set({ outputMode: 'canvas' });
      }
      get().execute(opts);
    } else {
      runSeq++; // an engine answer still coming is not shown
      set({ results: null, matchingElementIds: new Set(), matchingLinkIds: new Set(), isFilterActive: false });
    }
  },

  setFilterPart: (part) => {
    const { currentAst, currentText, filterPart } = get();
    // Another query (typed, focus, saved…) is not replaced: the filters keep
    // narrowing the views beside it, as they always did
    if (filterPart === null && currentText.trim() !== '') return;
    if (sameQuery(part, filterPart) && sameQuery(part, currentAst)) return;
    // As setAst, the query marked as the filters' before it runs (not a recent query)
    set({ filterPart: part, currentAst: part, currentText: part ? serializeQuery(part) : '', parseError: null });
    if (part) {
      if (get().outputMode === 'none') set({ outputMode: 'canvas' });
      get().execute();
    } else {
      runSeq++; // an engine answer still coming is not shown
      set({ results: null, matchingElementIds: new Set(), matchingLinkIds: new Set(), isFilterActive: false });
    }
  },

  setEditorMode: (mode) => set({ editorMode: mode }),

  setOutputMode: (mode) => {
    const isActive = mode === 'canvas' || mode === 'both';
    const { results } = get();
    // What the query keeps on the views is computed only when it applies to
    // them: switching it on again (e.g. from table only) must fill it
    set({
      outputMode: mode,
      isFilterActive: isActive && results !== null,
      matchingElementIds: isActive && results ? withLinkEnds(results) : new Set(),
      matchingLinkIds: isActive && results ? results.linkIds : new Set(),
    });
  },

  setMassTarget: (onMass) => {
    if (sameTarget(get().massTarget, onMass)) return;
    set({ massTarget: onMass });
    if (!onMass) useMassQuery.getState().clear();
    if (get().currentAst) get().execute();
  },

  execute: (opts) => {
    const { currentAst, currentText } = get();
    const seq = ++runSeq;
    // A MATCHES pattern the engine cannot run (visual builder): said by parseError, nothing run
    if (!currentAst || findRefusedMatches(currentAst)) {
      set({ results: null, matchingElementIds: new Set(), matchingLinkIds: new Set() });
      return;
    }
    const dossierId = useDossierStore.getState().currentDossier?.id;
    // On the imported mass: its own answer (massQuery.ts), nothing of the graph's kept on the views
    // (a shared DataLake's own page has no dossier: its key alone names the base)
    if ((dossierId || get().massTarget?.kind === 'referential') && neuronedbStarted() && queriesMass(get())) {
      set({ results: null, isFilterActive: false, matchingElementIds: new Set(), matchingLinkIds: new Set() });
      // Run on demand: a query typed in part reads nothing, the last answer stays shown
      if (!opts?.run) return;
      rememberQuery(currentText);
      // Planned on the DataLake aimed at: its key keeps what is read of each apart (massQuery.ts)
      useMassQuery.getState().plan(lakeKey(dossierId ?? '', get().massTarget), currentAst, currentText);
      return;
    }
    useMassQuery.getState().clear();
    // ZN's evaluator in memory: no base, or the setting off (and below, a query the engine's indexes do not serve)
    if (!dossierId || !neuronedbStarted() || !engineAllowed()) {
      const whole = inMemory(currentAst);
      compareWithNeuroneDB(currentText, currentAst, whole);
      dualStats().served.memory++;
      showResults(currentText, whole);
      return;
    }
    const ast = currentAst;
    const text = currentText;
    const run = async () => {
      engineRunning = true;
      try {
        const t0 = performance.now();
        // Through the indexes only: a query the engine would answer by reading everything goes to memory
        const r = await askEngine(dossierId, ast, true);
        // A later query asked, or another dossier opened: this answer is not shown
        if (seq !== runSeq || useDossierStore.getState().currentDossier?.id !== dossierId) return;
        // The engine's answer when it is ZN's (exact); otherwise (not exact, or not served by the
        // indexes: NEAR, LIKE on short words, a field without index…) ZN's evaluator, as before
        if (r === null || !r.answer.exact || r.answer.elementIds === null || r.answer.linkIds === null) {
          const whole = inMemory(ast);
          if (r !== null && !r.answer.unplanned && dualOn()) recordDual(text, whole, r.answer, r.ms);
          // Not served by the indexes: the development check runs the engine in full, after the answer is shown
          if (r !== null && r.answer.unplanned) setTimeout(() => compareWithNeuroneDB(text, ast, whole), 0);
          dualStats().served.memory++;
          showResults(text, whole);
          return;
        }
        const whole: QueryResult = { elementIds: r.answer.elementIds, linkIds: r.answer.linkIds, executionTime: performance.now() - t0 };
        dualStats().served.engine++;
        showResults(text, whole);
        // The development check after the answer is shown, not before (ZN's evaluator costs its time)
        const answer = r.answer;
        const ms = r.ms;
        if (dualOn()) setTimeout(() => recordDual(text, inMemory(ast), answer, ms), 0);
      } catch (err) {
        console.warn('[ZN] NeuroneDB query failed, answered in memory', err);
        if (seq === runSeq) {
          dualStats().served.memory++;
          showResults(text, inMemory(ast));
        }
      } finally {
        engineRunning = false;
        const next = engineWaiting;
        engineWaiting = null;
        next?.();
      }
    };
    if (engineRunning) engineWaiting = () => void run();
    else void run();
  },

  selectAllResults: () => {
    const { results } = get();
    if (!results) return;
    useSelectionStore.getState().selectBoth(
      [...results.elementIds],
      [...results.linkIds],
      true,
    );
  },

  deselectAllResults: () => {
    const { results } = get();
    if (!results) return;
    const sel = useSelectionStore.getState();
    results.elementIds.forEach((id) => sel.deselectElement(id));
    results.linkIds.forEach((id) => sel.deselectLink(id));
  },

  invertResults: () => {
    const { results } = get();
    if (!results) return;
    if (get().isInverseSelected()) {
      useSelectionStore.getState().selectBoth([...results.elementIds], [...results.linkIds], false);
      return;
    }
    const { elements: otherElements, links: otherLinks } = inverseOf(results);
    useSelectionStore.getState().selectBoth(otherElements, otherLinks, false);
  },

  isInverseSelected: () => {
    const { results } = get();
    if (!results) return false;
    const { selectedElementIds, selectedLinkIds } = useSelectionStore.getState();
    const inverse = inverseOf(results);
    if (inverse.elements.length + inverse.links.length === 0) return false;
    return inverse.elements.length === selectedElementIds.size && inverse.links.length === selectedLinkIds.size
      && inverse.elements.every((id) => selectedElementIds.has(id)) && inverse.links.every((id) => selectedLinkIds.has(id));
  },

  clearRecentQueries: () => set({ recentQueries: [] }),

  mergeRecentQueries: (dossierId, queries) => {
    const merge = (existing: string[]) => [...queries, ...existing]
      .filter((q, i, arr) => q && arr.indexOf(q) === i)
      .slice(0, 5);
    if (dossierId === openDossierId) {
      set({ recentQueries: merge(get().recentQueries) });
    } else {
      const { recentByDossier } = get();
      set({ recentByDossier: { ...recentByDossier, [dossierId]: merge(recentByDossier[dossierId] ?? []) } });
    }
  },

  clear: () => {
    runSeq++; // an engine answer still coming is not shown
    set({
      currentText: '',
      currentAst: null,
      filterPart: null,
      parseError: null,
      results: null,
      isFilterActive: false,
      matchingElementIds: new Set(),
      matchingLinkIds: new Set(),
    });
  },

  loadSavedQueries: async (dossierId: DossierId) => {
    const queries = await queryRepository.getByDossierId(dossierId);
    set({ savedQueries: queries });
  },

  saveQuery: async (dossierId: DossierId, name: string, description: string) => {
    assertDossierWritable();
    const { currentAst, currentText, outputMode, tableColumns, massTarget } = get();
    if (!currentAst) return;

    const saved = await queryRepository.create(dossierId, {
      name,
      description,
      ast: currentAst,
      queryText: currentText,
      defaultOutput: outputMode === 'none' ? 'canvas' : outputMode,
      tableColumns,
      // On a referential: saved with it, run on it again
      ...(massTarget?.kind === 'referential' && queriesMass(get()) ? { target: { kind: 'referential' as const, id: massTarget.id } } : {}),
    });

    set(state => ({ savedQueries: [...state.savedQueries, saved] }));
  },

  deleteSavedQuery: async (id: string) => {
    assertDossierWritable();
    const query = get().savedQueries.find((q) => q.id === id);
    if (query) await queryRepository.delete(query.dossierId, id);
    set(state => ({ savedQueries: state.savedQueries.filter(q => q.id !== id) }));
  },

  applySavedQuery: (query: SavedQuery) => {
    const target = query.target;
    if (target?.kind === 'referential') {
      // Saved on a referential: shown and aimed at again (the query's target follows the view), when it is
      // still here (deleted, or of another browser: aimed at what is aimed at now)
      void referentialExists(target.id)
        .catch(() => false)
        .then((here) => {
          if (here) useTabStore.getState().setDataLake({ kind: 'referential', id: target.id });
          applyQuery(query);
        });
      return;
    }
    applyQuery(query);
  },

}));

/** The saved query `query` shown and run, on the target aimed at. */
function applyQuery(query: SavedQuery): void {
  const set = useQueryStore.setState;
  const ast = query.ast as QueryNode;
  set({
    filterPart: null,
    currentAst: ast,
    // Text rebuilt from the saved structure: a query saved before groups
    // were always parenthesized shows them too (same results either way)
    currentText: ast ? serializeQuery(ast) : query.queryText,
    parseError: null,
    outputMode: query.defaultOutput,
    tableColumns: query.tableColumns || ['label', 'tags', 'confidence', 'date'],
  });
  useQueryStore.getState().execute({ run: true });
}

// Each dossier has its own query, results and history: nothing typed in one
// dossier is shown, applied or exported in another.
let openDossierId: string | null = useDossierStore.getState().currentDossier?.id ?? null;
useDossierStore.subscribe((state) => {
  const nextId = state.currentDossier?.id ?? null;
  if (nextId === openDossierId) return;
  const { recentQueries, recentByDossier } = useQueryStore.getState();
  const byDossier = { ...recentByDossier };
  if (openDossierId) byDossier[openDossierId] = recentQueries;
  const restored = nextId ? byDossier[nextId] ?? [] : [];
  if (nextId) delete byDossier[nextId];
  openDossierId = nextId;
  useQueryStore.getState().clear();
  useQueryStore.setState({ recentQueries: restored, recentByDossier: byDossier, savedQueries: [], massTarget: useTabStore.getState().dataLake });
});

// Re-execute query when dossier data changes (#5); not a query on the mass, which the graph does not change
useDossierStore.subscribe((state, prevState) => {
  if (state.elements !== prevState.elements || state.links !== prevState.links) {
    const { currentAst } = useQueryStore.getState();
    if (currentAst && !queriesMass()) {
      useQueryStore.getState().execute();
    }
  }
});

// Re-execute when the open tab or its members change (results stay inside the tab), or when the
// DataLake opens or closes (the query's target follows the view: the mass, or back to the graph)
useTabStore.subscribe((state, prevState) => {
  if (state.dataLake !== prevState.dataLake) useQueryStore.setState({ massTarget: state.dataLake });
  if (state.activeTabId !== prevState.activeTabId || state.memberSet !== prevState.memberSet || state.dataLake !== prevState.dataLake) {
    if (useQueryStore.getState().currentAst) useQueryStore.getState().execute();
    else if (!state.dataLake) useMassQuery.getState().clear();
  }
});

// A query on the DataLake answered (by the indexes, or a step of a scan): query:executed, as for the graph
useMassQuery.subscribe((state, prev) => {
  if (state.phase !== 'done' || (prev.phase === 'done' && prev.key === state.key)) return;
  const text = useQueryStore.getState().currentText.trim();
  if (text && queriesMass()) traceQuery(text, 'datalake');
});

// No query (cleared, emptied, another dossier): nothing of the mass's answer kept
useQueryStore.subscribe((state, prevState) => {
  // The query emptied (not a text that no longer reads, typed in part: its last answer stays until the next run)
  if (state.currentAst === null && prevState.currentAst !== null && state.currentText.trim() === '') useMassQuery.getState().clear();
});
