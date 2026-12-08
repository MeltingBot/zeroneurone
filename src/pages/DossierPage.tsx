import { useEffect, useState, lazy, Suspense, useCallback, useRef } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { ArrowLeft, Search, Filter, LayoutGrid, Calendar, Map, Table, Download, Upload, FileText, Keyboard, BookOpen, Github, Coffee, MoreVertical, Tags, Lock } from 'lucide-react';
import { useRetentionExpiredDays } from '../hooks/useRetentionExpiredDays';
import { WriteLockBanner } from '../components/common/WriteLockBanner';
import { Layout, IconButton, Modal, Button, LanguageSwitcher, ErrorBoundary } from '../components/common';
import { SidePanel } from '../components/panels';
import { SearchModal, ExportModal, SynthesisModal, ShortcutsModal, MetadataImportModal, ImportIntoCurrentModal, JsonMappingImportModal, TagSetManagerModal } from '../components/modals';
import { CollaborationInfo } from '../components/collaboration';

// Lazy load with auto-reload on chunk load failure (stale cache after deploy)
function lazyWithRetry<T extends React.ComponentType<object>>(
  factory: () => Promise<{ default: T }>,
): React.LazyExoticComponent<T> {
  return lazy(() =>
    factory().catch(() => {
      const key = 'zn_chunk_retry';
      const last = sessionStorage.getItem(key);
      // Reload once per session to fetch fresh assets
      if (!last || Date.now() - Number(last) > 10_000) {
        sessionStorage.setItem(key, String(Date.now()));
        window.location.reload();
      }
      // If we already retried, let the ErrorBoundary handle it
      return factory();
    }),
  );
}

// Lazy load heavy components for better initial load
const Canvas = lazyWithRetry(() => import('../components/canvas').then(m => ({ default: m.Canvas })));
const TimelineView = lazyWithRetry(() => import('../components/timeline').then(m => ({ default: m.TimelineView })));
const MapView = lazyWithRetry(() => import('../components/map').then(m => ({ default: m.MapView })));
const MatrixView = lazyWithRetry(() => import('../components/matrix').then(m => ({ default: m.MatrixView })));
import { storage } from '../db/storage';
import { withExistingDossierBase } from '../db/storageSelect';
import { IMPORTED_ELEMENTS, IMPORTED_LINKS } from '../db/importedData';
import { DossierTitle } from '../components/common/DossierTitle';
import { useDossierStore, useUIStore, useViewStore, useSyncStore, useSelectionStore, useInsightsStore, useTabStore, toast } from '../stores';
import { TabBar } from '../components/canvas/TabBar';
import { searchService } from '../services/searchService';
import { syncService } from '../services/syncService';
import { fileService } from '../services/fileService';
import type { DisplayMode, DossierId } from '../types';
import { useEvaluationModel } from '../hooks/useEvaluationModel';
import { usePlugins } from '../plugins/usePlugins';
import { getPlugins } from '../plugins/pluginRegistry';
import { useShallow } from 'zustand/react/shallow';
import { DossierRecovery } from '../components/common/DossierRecovery';
import { useThemeToggle } from '../components/common/useThemeToggle';
import { reconcileCopies } from '../services/referentialCopies';
import { findDrifts, ignoreDrifts, realign, type CopyDrift, type DriftReport } from '../services/referentialAlign';
import { ReferentialAlignModal } from '../components/modals/ReferentialAlignModal';
import { useToastStore } from '../stores/toastStore';

const viewOptions: { mode: DisplayMode; icon: typeof LayoutGrid; labelKey: string; shortcut: string }[] = [
  { mode: 'canvas', icon: LayoutGrid, labelKey: 'canvas', shortcut: '1' },
  { mode: 'map', icon: Map, labelKey: 'map', shortcut: '2' },
  { mode: 'timeline', icon: Calendar, labelKey: 'timeline', shortcut: '3' },
  { mode: 'matrix', icon: Table, labelKey: 'matrix', shortcut: '4' },
];

/** Match a keyboard shortcut string like "Ctrl+Shift+P" against a KeyboardEvent */
function matchesShortcutKeys(e: KeyboardEvent, keys: string): boolean {
  const parts = keys.toLowerCase().split('+');
  const key = parts.pop() || '';
  const needCtrl = parts.includes('ctrl') || parts.includes('mod');
  const needShift = parts.includes('shift');
  const needAlt = parts.includes('alt');
  const hasCtrl = e.ctrlKey || e.metaKey;
  return hasCtrl === needCtrl && e.shiftKey === needShift && e.altKey === needAlt && e.key.toLowerCase() === key;
}

export function DossierPage() {
  const { t, i18n } = useTranslation('pages');
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const {
    currentDossier,
    elements,
    links,
    assets,
    comments,
    isLoading,
    loadingPhase,
    loadingDetail,
    loadingProgress,
    error,
    errorCode,
    recoveryAfter,
    loadDossier,
    unloadDossier,
  } = useDossierStore(useShallow((s) => ({ currentDossier: s.currentDossier, elements: s.elements, links: s.links, assets: s.assets, comments: s.comments, isLoading: s.isLoading, loadingPhase: s.loadingPhase, loadingDetail: s.loadingDetail, loadingProgress: s.loadingProgress, error: s.error, errorCode: s.errorCode, recoveryAfter: s.recoveryAfter, loadDossier: s.loadDossier, unloadDossier: s.unloadDossier })));

  const { searchOpen, toggleSearch, closeSearch, resetDossierState: resetUIState, showToast, panelSide } = useUIStore(useShallow((s) => ({ searchOpen: s.searchOpen, toggleSearch: s.toggleSearch, closeSearch: s.closeSearch, resetDossierState: s.resetDossierState, showToast: s.showToast, panelSide: s.panelSide })));
  const { Icon: ThemeIcon, labelKey: themeLabelKey, toggle: toggleThemeMode } = useThemeToggle();
  // One selector per field: the viewport changes on every frame of a pan, and
  // subscribing to the whole store would re-render the page each time
  const displayMode = useViewStore((s) => s.displayMode);
  const setDisplayMode = useViewStore((s) => s.setDisplayMode);
  const filtersActive = useViewStore((s) => s.hasActiveFilters());
  const clearFilters = useViewStore((s) => s.clearFilters);
  const loadViews = useViewStore((s) => s.loadViews);
  const resetViewState = useViewStore((s) => s.resetDossierState);
  const loadViewportForDossier = useViewStore((s) => s.loadViewportForDossier);
  const saveViewportForDossier = useViewStore((s) => s.saveViewportForDossier);
  const requestFitView = useViewStore((s) => s.requestFitView);

  const syncMode = useSyncStore((state) => state.mode);
  const clearSelection = useSelectionStore((state) => state.clearSelection);
  const clearInsights = useInsightsStore((state) => state.clear);
  const loadTabs = useTabStore((state) => state.loadTabs);
  const resetTabState = useTabStore((state) => state.resetDossierState);
  const canvasTabs = useTabStore((state) => state.tabs);
  const activeTabId = useTabStore((state) => state.activeTabId);
  const setActiveTab = useTabStore((state) => state.setActiveTab);

  const setReadOnly = useDossierStore((s) => s.setReadOnly);
  const isShareReadOnly = useDossierStore((s) => s.isShareReadOnly);
  const deleteDossier = useDossierStore((s) => s.deleteDossier);
  const updateElement = useDossierStore((s) => s.updateElement);
  const updateLink = useDossierStore((s) => s.updateLink);
  const updateDossier = useDossierStore((s) => s.updateDossier);

  // Confidence and grading filters do not carry over to another evaluation model
  const evaluationModel = useEvaluationModel();
  const prevEvaluationModelRef = useRef(evaluationModel);
  useEffect(() => {
    if (prevEvaluationModelRef.current === evaluationModel) return;
    prevEvaluationModelRef.current = evaluationModel;
    useViewStore.getState().setFilters({ minConfidence: null, evaluationSources: null, evaluationInfos: null });
  }, [evaluationModel]);

  const [exportOpen, setExportOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);

  // File chosen on the home page for this dossier: once it is loaded, the
  // import modal opens with it (options step, then placement on the canvas).
  const pendingDossierImport = useUIStore((state) => state.pendingDossierImport);
  const setPendingDossierImport = useUIStore((state) => state.setPendingDossierImport);
  const pendingImportFile = pendingDossierImport && !isLoading && currentDossier?.id === id && pendingDossierImport.dossierId === id
    ? pendingDossierImport.file
    : null;
  useEffect(() => {
    if (pendingImportFile) setDisplayMode('canvas');
  }, [pendingImportFile, setDisplayMode]);
  const [jsonMappingOpen, setJsonMappingOpen] = useState(false);
  const [jsonMappingInitial, setJsonMappingInitial] = useState<string | undefined>(undefined);
  const [jsonMappingName, setJsonMappingName] = useState<string | undefined>(undefined);
  const [jsonMappingFile, setJsonMappingFile] = useState<File | undefined>(undefined);

  // A dossier created on the home page for an import that is given up
  // (mapping closed, placement cancelled) is deleted while still empty
  const discardIfProvisional = useCallback(async () => {
    const ui = useUIStore.getState();
    const provisional = ui.provisionalDossierId;
    if (!provisional || provisional !== id || ui.importPlacementMode) return;
    ui.setProvisionalDossierId(null);
    const inStore = useDossierStore.getState().elements.length;
    const inDb = await storage().dossier(provisional).elements.count();
    if (inStore > 0 || inDb > 0) return;
    // Data imported in bulk lives outside the working graph: not empty either
    const inMass = await withExistingDossierBase(provisional, async (base) => {
      const c = (await base.stats()).collections;
      return (c[IMPORTED_ELEMENTS]?.docs ?? 0) + (c[IMPORTED_LINKS]?.docs ?? 0);
    }).catch(() => null);
    if (inMass !== 0 && inMass !== null) return;
    await deleteDossier(provisional).catch(() => { /* best-effort */ });
    navigate('/');
  }, [id, deleteDossier, navigate]);
  const placing = useUIStore((state) => state.importPlacementMode);
  const wasPlacing = useRef(false);
  useEffect(() => {
    if (wasPlacing.current && !placing) discardIfProvisional();
    wasPlacing.current = placing;
  }, [placing, discardIfProvisional]);

  // Mapping asked for from the home page: open once the dossier is loaded
  const pendingJsonMapping = useUIStore((state) => state.pendingJsonMapping);
  const mappingRequested = !!pendingJsonMapping && !isLoading && currentDossier?.id === id && pendingJsonMapping === id;
  useEffect(() => {
    if (mappingRequested) setDisplayMode('canvas');
  }, [mappingRequested, setDisplayMode]);

  // Open the JSON mapper pre-filled when raw JSON is pasted onto the canvas
  useEffect(() => {
    const onJsonPaste = (e: Event) => {
      const text = (e as CustomEvent<{ text: string }>).detail?.text;
      if (!text) return;
      setJsonMappingInitial(text);
      setJsonMappingOpen(true);
    };
    window.addEventListener('zn:json-mapping-paste', onJsonPaste);
    return () => window.removeEventListener('zn:json-mapping-paste', onJsonPaste);
  }, []);
  const [synthesisOpen, setSynthesisOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [tagManagerOpen, setTagManagerOpen] = useState(false);
  const [headerMenuOpen, setHeaderMenuOpen] = useState(false);
  const headerMenuRef = useRef<HTMLDivElement>(null);

  // Close header overflow menu on click outside
  useEffect(() => {
    if (!headerMenuOpen) return;
    const handler = (e: MouseEvent) => {
      if (headerMenuRef.current && !headerMenuRef.current.contains(e.target as Node)) {
        setHeaderMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, [headerMenuOpen]);

  const [collabLeaveWarning, setCollabLeaveWarning] = useState(false);
  const headerPlugins = usePlugins('header:right');

  // Handle navigation back to home - show warning if in collab mode
  const handleGoHome = useCallback(() => {
    if (syncMode === 'shared') {
      setCollabLeaveWarning(true);
    } else {
      syncService.close();
      navigate('/');
    }
  }, [navigate, syncMode]);

  const handleConfirmLeave = useCallback(() => {
    setCollabLeaveWarning(false);
    syncService.close();
    navigate('/');
  }, [navigate]);

  useEffect(() => {
    if (id) {
      loadDossier(id);
      // Restore the saved viewport for this dossier; if none (first time the
      // dossier is opened — e.g. a freshly imported one), fit the view to its
      // content instead of landing on the default origin.
      const hadViewport = loadViewportForDossier(id);
      if (!hadViewport) {
        requestFitView();
      }
      // A base that cannot be read fails the tabs too: loadDossier says why
      loadTabs(id).catch((err) => console.warn('[ZN] Tabs not loaded', id, err));
    }
    return () => {
      // Save viewport before unloading
      if (id) {
        saveViewportForDossier(id);
      }
      unloadDossier();
      searchService.clear();
      // Reset dossier-specific state (selection, filters, insights, redaction, tabs)
      clearSelection();
      clearInsights();
      resetUIState();
      resetViewState();
      resetTabState();
    };
  }, [id, loadDossier, unloadDossier, clearSelection, clearInsights, resetUIState, resetViewState, resetTabState, loadViewportForDossier, saveViewportForDossier, loadTabs, requestFitView]);

  // Option of the dossier: media blurred on opening, and as soon as the option
  // turns on while open (a joiner gets it from the sync after loading). Never
  // unblurs: once applied, showing the media is the user's choice.
  const openDossierId = currentDossier?.id;
  const blurOption = currentDossier?.options?.blurMediaOnOpen === true;
  const blurSeenRef = useRef<{ id: string; on: boolean } | null>(null);
  useEffect(() => {
    if (!openDossierId) return;
    const prev = blurSeenRef.current;
    const wasOn = prev?.id === openDossierId && prev.on;
    blurSeenRef.current = { id: openDossierId, on: blurOption };
    if (blurOption && !wasOn) useUIStore.setState({ hideMedia: true });
  }, [openDossierId, blurOption]);

  // Warn once per dossier if the browser can't write media to OPFS (typically
  // a private/incognito window) and the dossier actually has media — otherwise
  // those assets silently stay stuck loading.
  const opfsWarnedRef = useRef<string | null>(null);
  useEffect(() => {
    if (!id || isLoading || opfsWarnedRef.current === id) return;
    const hasMedia = elements.some((e) => e.assetIds && e.assetIds.length > 0);
    if (!hasMedia) return;
    opfsWarnedRef.current = id;
    fileService.isOpfsWritable().then((writable) => {
      if (!writable) toast.warning(t('dossier.opfsUnavailable'), 8000);
    });
  }, [id, isLoading, elements, t]);

  // The copies of referentials' rows in the graph and their registry entries brought in line, once per
  // opening, after the first render (docs/datalake-commun-v1.md §3.2): nothing waits on it
  // Then its copies checked against their referentials' rows (§7): those that differ signalled, listed on demand
  const copiesReconciledRef = useRef<string | null>(null);
  const [drifts, setDrifts] = useState<DriftReport | null>(null);
  const [driftsOpen, setDriftsOpen] = useState(false);
  const driftsToastRef = useRef<string | null>(null);
  // The signal goes with the dossier it was given for
  useEffect(() => () => {
    if (driftsToastRef.current) useToastStore.getState().removeToast(driftsToastRef.current);
    driftsToastRef.current = null;
  }, [id]);
  useEffect(() => {
    if (!id || isLoading || currentDossier?.id !== id || copiesReconciledRef.current === id) return;
    copiesReconciledRef.current = id;
    setDrifts(null);
    setDriftsOpen(false);
    const still = () => useDossierStore.getState().currentDossier?.id === id;
    reconcileCopies(id, useDossierStore.getState().elements)
      .then(() => (still() ? findDrifts(id, useDossierStore.getState().elements) : null))
      .then((report) => {
        if (!report || !still() || report.drifts.length === 0) return;
        setDrifts(report);
        const tm = i18n.getFixedT(null, 'modals');
        driftsToastRef.current = useToastStore.getState().addToast('info', tm('referentialAlign.toast', { count: report.drifts.length }), 0, {
          label: tm('referentialAlign.toastAction'),
          run: () => setDriftsOpen(true),
        });
      })
      .catch((err) => console.warn('[ZN] Referential copies not checked', err));
  }, [id, isLoading, currentDossier?.id, i18n]);

  /** The copies acted on gone from the list; the list closed once empty. */
  const settleDrifts = (done: readonly CopyDrift[]) => {
    const gone = new Set(done);
    const left = (drifts?.drifts ?? []).filter((d) => !gone.has(d));
    setDrifts(drifts ? { ...drifts, drifts: left } : null);
    if (left.length === 0) setDriftsOpen(false);
  };

  // Retention expiration check
  const retentionExpiredDays = useRetentionExpiredDays(currentDossier);
  const dossierId = currentDossier?.id ?? null;
  const retentionPolicy = currentDossier?.retentionPolicy || 'warn';
  // The retention found expired (this dossier, these days); its confirmation (delete, redact) asked until
  // dismissed, again when the days change
  const retentionKey = dossierId !== null && retentionExpiredDays !== null ? `${dossierId}|${retentionExpiredDays}` : null;
  const [retentionDismissed, setRetentionDismissed] = useState<string | null>(null);
  const retentionAsked = retentionKey !== null && retentionKey !== retentionDismissed ? retentionPolicy : null;
  const deleteConfirmOpen = retentionAsked === 'delete';
  const redactConfirmOpen = retentionAsked === 'redact';
  const dismissRetention = () => setRetentionDismissed(retentionKey);

  useEffect(() => {
    if (dossierId === null || retentionExpiredDays === null) {
      setReadOnly(false);
      return;
    }
    if (retentionPolicy === 'warn') {
      showToast('warning', t('dossier.retentionExpiredBanner', { days: retentionExpiredDays }));
    } else {
      // readonly, delete, redact
      setReadOnly(true);
    }
  }, [dossierId, retentionExpiredDays, retentionPolicy, setReadOnly, showToast, t]);

  // Load search index: full rebuild on dossier load, incremental updates after
  const searchInitializedRef = useRef<string | null>(null);
  useEffect(() => {
    if (!currentDossier) return;

    if (searchInitializedRef.current !== currentDossier.id) {
      // First load or dossier changed: full rebuild, in slices (changes
      // made meanwhile are applied when it ends)
      searchService.loadDossier(currentDossier.id, elements, links, assets, comments)
        .catch((err) => console.warn('[ZN] Search index build failed', err));
      searchInitializedRef.current = currentDossier.id;
    } else {
      // Subsequent changes: incremental sync (only diffs)
      searchService.syncIncremental(elements, links, assets, comments);
    }
  }, [currentDossier, elements, links, assets, comments]);

  // Load saved views for this dossier
  useEffect(() => {
    if (currentDossier) {
      loadViews(currentDossier.id);
    }
  }, [currentDossier, loadViews]);

  // Keyboard shortcuts
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      // Ignore if typing in an input
      if (
        e.target instanceof HTMLInputElement ||
        e.target instanceof HTMLTextAreaElement
      ) {
        return;
      }

      // Ctrl+K for search
      if ((e.ctrlKey || e.metaKey) && e.key === 'k') {
        e.preventDefault();
        toggleSearch();
        return;
      }


      // Tab cycling: Alt+Left/Right, Alt+0 for first tab
      if (e.altKey && !e.ctrlKey && !e.metaKey) {
        if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
          e.preventDefault();
          if (canvasTabs.length === 0) return;
          const tabIds = canvasTabs.map(t => t.id);
          const currentIndex = activeTabId ? tabIds.indexOf(activeTabId) : 0;
          const delta = e.key === 'ArrowRight' ? 1 : -1;
          const nextIndex = (currentIndex + delta + tabIds.length) % tabIds.length;
          setActiveTab(tabIds[nextIndex]);
          return;
        }
        if (e.key === '0') {
          e.preventDefault();
          if (canvasTabs.length > 0) setActiveTab(canvasTabs[0].id);
          return;
        }
      }

      // View switching shortcuts (1-3) and help (?)
      if (!e.ctrlKey && !e.metaKey && !e.altKey) {
        switch (e.key) {
          case '1':
            setDisplayMode('canvas');
            break;
          case '2':
            setDisplayMode('map');
            break;
          case '3':
            setDisplayMode('timeline');
            break;
          case '4':
            setDisplayMode('matrix');
            break;
          case '?':
            setShortcutsOpen(true);
            break;
          case 'Escape':
            setShortcutsOpen(false);
            setExportOpen(false);
            setSynthesisOpen(false);
            break;
        }
      }

      // Plugin keyboard shortcuts (evaluated after native ones)
      const pluginShortcuts = getPlugins('keyboard:shortcuts');
      for (const shortcut of pluginShortcuts) {
        if (matchesShortcutKeys(e, shortcut.keys)) {
          e.preventDefault();
          shortcut.action();
          return;
        }
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [toggleSearch, setDisplayMode, canvasTabs, activeTabId, setActiveTab]);

  if (isLoading) {
    // loadingPhase is an i18n key (opening, syncing, files, elements)
    const phaseLabel = loadingPhase
      ? t(`dossier.loading.${loadingPhase}`)
      : t('home.loading');

    // loadingDetail: for 'elements' phase it's "count|count", otherwise plain text
    let detailLabel = loadingDetail;
    if (loadingPhase === 'elements' && loadingDetail.includes('|')) {
      const [elCount, lkCount] = loadingDetail.split('|');
      detailLabel = t('dossier.loading.elementsLinks', { elements: elCount, links: lkCount });
    }

    return (
      <Layout>
        <div className="h-full flex flex-col items-center justify-center gap-3">
          <div className="w-5 h-5 border-2 border-accent border-t-transparent rounded-full animate-spin" />
          <div className="flex flex-col items-center gap-1">
            <span className="text-sm font-medium text-text-primary">{phaseLabel}</span>
            {detailLabel && (
              <span className="text-xs text-text-secondary tabular-nums">{detailLabel}</span>
            )}
          </div>
          <div className="w-48 h-1 bg-bg-tertiary rounded overflow-hidden">
            <div
              className="h-full bg-accent rounded transition-[width] duration-300"
              style={{ width: `${loadingProgress}%` }}
            />
          </div>
        </div>
      </Layout>
    );
  }

  if (error || !currentDossier) {
    const reopen = () => {
      if (!id) return;
      void loadDossier(id);
      loadTabs(id).catch((err) => console.warn('[ZN] Tabs not loaded', id, err));
    };
    return (
      <Layout>
        <div className="h-full flex flex-col items-center justify-center gap-4">
          <span className="text-sm text-error">
            {error || t('dossier.notFound')}
          </span>
          {errorCode === 'CORRUPT' && id && <DossierRecovery key={id} dossierId={id as DossierId} after={recoveryAfter} onKept={reopen} onBack={recoveryAfter ? reopen : undefined} />}
          <button
            onClick={handleGoHome}
            className="text-sm text-accent hover:underline"
          >
            {t('home.backToHome')}
          </button>
        </div>
      </Layout>
    );
  }

  // Loading fallback for lazy components
  const ViewLoader = () => (
    <div className="h-full flex items-center justify-center bg-bg-secondary">
      <div className="flex flex-col items-center gap-2">
        <div className="w-6 h-6 border-2 border-accent border-t-transparent rounded-full animate-spin" />
        <span className="text-xs text-text-secondary">{t('home.loading')}</span>
      </div>
    </div>
  );

  // Render only the active view (React Flow/Leaflet need visible container)
  // Each view is wrapped in its own ErrorBoundary for isolated error recovery
  const renderMainView = () => {
    switch (displayMode) {
      case 'canvas':
        return (
          <ErrorBoundary scope="Canvas" showHomeButton>
            <Suspense fallback={<ViewLoader />}>
              <Canvas />
            </Suspense>
          </ErrorBoundary>
        );
      case 'timeline':
        return (
          <ErrorBoundary scope="Timeline" showHomeButton>
            <Suspense fallback={<ViewLoader />}>
              <TimelineView />
            </Suspense>
          </ErrorBoundary>
        );
      case 'map':
        return (
          <ErrorBoundary scope="Carte" showHomeButton>
            <Suspense fallback={<ViewLoader />}>
              <MapView />
            </Suspense>
          </ErrorBoundary>
        );
      case 'matrix':
        return (
          <ErrorBoundary scope="Matrix" showHomeButton>
            <Suspense fallback={<ViewLoader />}>
              <MatrixView />
            </Suspense>
          </ErrorBoundary>
        );
      default:
        return (
          <ErrorBoundary scope="Canvas" showHomeButton>
            <Suspense fallback={<ViewLoader />}>
              <Canvas />
            </Suspense>
          </ErrorBoundary>
        );
    }
  };

  return (
    <Layout>
      {/* Delete confirmation modal (retention policy=delete) */}
      <Modal isOpen={deleteConfirmOpen} onClose={dismissRetention} title={t('dossier.retentionDeleteAction')}>
        <div className="space-y-4">
          <p className="text-sm text-text-primary">
            {t('dossier.retentionDeleteConfirm')}
          </p>
          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={dismissRetention}>
              {t('actions.cancel', { ns: 'common' })}
            </Button>
            <button
              className="px-3 py-1.5 text-sm text-white bg-error hover:bg-error/90 rounded"
              onClick={async () => {
                if (currentDossier) {
                  const receipt = await deleteDossier(currentDossier.id);
                  if (!receipt.ok) toast.warning(t('modals:confirmDelete.purgeIncomplete'), 8000);
                  navigate('/');
                }
              }}
            >
              {t('dossier.retentionDeleteAction')}
            </button>
          </div>
        </div>
      </Modal>

      {/* Redact confirmation modal (retention policy=redact) */}
      <Modal isOpen={redactConfirmOpen} onClose={dismissRetention} title={t('dossier.retentionRedactAction')}>
        <div className="space-y-4">
          <p className="text-sm text-text-primary">
            {t('dossier.retentionRedactConfirm')}
          </p>
          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={dismissRetention}>
              {t('actions.cancel', { ns: 'common' })}
            </Button>
            <button
              className="px-3 py-1.5 text-sm text-white bg-error hover:bg-error/90 rounded"
              onClick={async () => {
                if (!currentDossier) return;
                const redacted = '\u2588\u2588\u2588';
                for (const el of elements) {
                  await updateElement(el.id, {
                    label: redacted,
                    notes: '',
                    source: '',
                    tags: [],
                    properties: [],
                  });
                }
                for (const lk of links) {
                  await updateLink(lk.id, {
                    label: redacted,
                    notes: '',
                    source: '',
                    tags: [],
                    properties: [],
                  });
                }
                await updateDossier(currentDossier.id, {
                  description: '',
                  creator: '',
                  retentionPolicy: 'readonly',
                });
                dismissRetention();
              }}
            >
              {t('dossier.retentionRedactAction')}
            </button>
          </div>
        </div>
      </Modal>

      <header className="h-10 flex items-center justify-between px-3 border-b border-border-default bg-bg-primary gap-1">
        <div className="flex items-center gap-2 min-w-0 shrink">
          <IconButton onClick={handleGoHome} data-testid="back-to-home" aria-label={t('home.backToHome')}>
            <ArrowLeft size={16} />
          </IconButton>
          <DossierTitle dossier={currentDossier} />
          <div className="w-px h-4 bg-border-default shrink-0" />
          <div className="flex items-center gap-1 shrink-0">
            <CollaborationInfo />
          </div>
        </div>

        {/* View switcher */}
        <div className="flex items-center gap-0.5 px-1 py-0.5 bg-bg-secondary rounded shrink-0">
          {viewOptions.map((option) => {
            const Icon = option.icon;
            const isActive = displayMode === option.mode;
            const label = t(`dossier.views.${option.labelKey}`);
            return (
              <button
                key={option.mode}
                data-tutorial={`view-${option.mode}`}
                onClick={() => setDisplayMode(option.mode)}
                className={`flex items-center gap-1 px-2 py-1 rounded text-xs transition-colors ${
                  isActive
                    ? 'bg-bg-primary text-text-primary shadow-sm font-medium'
                    : 'text-text-secondary hover:text-text-primary'
                }`}
                title={`${label} (${option.shortcut})`}
              >
                <Icon size={14} />
                <span>{label}</span>
              </button>
            );
          })}
        </div>

        <div className="flex items-center gap-0.5 shrink-0">
          {/* Filter indicator */}
          {filtersActive && (
            <button
              onClick={clearFilters}
              className="p-1.5 text-accent hover:bg-accent/10 rounded transition-colors"
              title={t('dossier.header.clearFilters')}
            >
              <Filter size={14} />
            </button>
          )}
          <button
            onClick={() => setSynthesisOpen(true)}
            className="p-1.5 text-text-secondary hover:text-text-primary hover:bg-bg-tertiary rounded"
            title={t('dossier.header.generateReport')}
          >
            <FileText size={14} />
          </button>
          <button
            onClick={() => setImportOpen(true)}
            className="p-1.5 text-text-secondary hover:text-text-primary hover:bg-bg-tertiary rounded"
            title={t('dossier.header.import')}
          >
            <Download size={14} />
          </button>
          <button
            onClick={() => setExportOpen(true)}
            className="p-1.5 text-text-secondary hover:text-text-primary hover:bg-bg-tertiary rounded"
            title={t('dossier.header.export')}
          >
            <Upload size={14} />
          </button>
          <button
            onClick={toggleSearch}
            className="p-1.5 text-text-secondary hover:text-text-primary hover:bg-bg-tertiary rounded"
            title={`${t('dossier.header.search')} (Ctrl+K)`}
          >
            <Search size={14} />
          </button>
          <button
            onClick={() => setTagManagerOpen(true)}
            className="p-1.5 text-text-secondary hover:text-text-primary hover:bg-bg-tertiary rounded"
            title={t('home.manageTags')}
          >
            <Tags size={14} />
          </button>

          {/* Secondary buttons — visible on large screens */}
          <div className="hidden lg:flex items-center gap-1">
            <div className="w-px h-4 bg-border-default mx-0.5" />
            {/* Dark mode toggle */}
            <button
              onClick={toggleThemeMode}
              className="p-1.5 text-text-tertiary hover:text-text-primary hover:bg-bg-tertiary rounded transition-colors"
              title={t(`dossier.viewToolbar.${themeLabelKey}`)}
            >
              <ThemeIcon size={14} />
            </button>
            <button
              onClick={() => setShortcutsOpen(true)}
              className="p-1.5 text-text-tertiary hover:text-text-primary hover:bg-bg-tertiary rounded"
              title={`${t('dossier.header.shortcuts')} (?)`}
            >
              <Keyboard size={14} />
            </button>
            <a
              href="https://doc.zeroneurone.com"
              target="_blank"
              rel="noopener noreferrer"
              className="p-1.5 text-text-tertiary hover:text-text-primary hover:bg-bg-tertiary rounded"
              title={t('dossier.header.documentation')}
            >
              <BookOpen size={14} />
            </a>
            <a
              href="https://github.com/MeltingBot/zeroneurone"
              target="_blank"
              rel="noopener noreferrer"
              className="p-1.5 text-text-tertiary hover:text-text-primary hover:bg-bg-tertiary rounded"
              title="GitHub"
            >
              <Github size={14} />
            </a>
            <a
              href="https://ko-fi.com/yannpilpre"
              target="_blank"
              rel="noopener noreferrer"
              className="p-1.5 text-text-tertiary hover:text-text-primary hover:bg-bg-tertiary rounded"
              title={t('dossier.header.supportKofi')}
            >
              <Coffee size={14} />
            </a>
          </div>

          {/* Overflow menu — visible on small screens only */}
          <div className="relative lg:hidden" ref={headerMenuRef}>
            <button
              onClick={() => setHeaderMenuOpen(v => !v)}
              className="p-1.5 text-text-tertiary hover:text-text-primary hover:bg-bg-tertiary rounded transition-colors"
              title={t('dossier.header.more', 'Plus')}
            >
              <MoreVertical size={14} />
            </button>
            {headerMenuOpen && (
              <div className="absolute right-0 top-full mt-1 bg-bg-primary border border-border-default rounded shadow-lg z-50 py-1 min-w-[180px]">
                <button
                  onClick={() => { toggleThemeMode(); setHeaderMenuOpen(false); }}
                  className="w-full flex items-center gap-2 px-3 py-1.5 text-xs text-text-secondary hover:bg-bg-tertiary"
                >
                  <ThemeIcon size={14} />
                  {t(`dossier.viewToolbar.${themeLabelKey}`)}
                </button>
                <div className="h-px bg-border-default my-1" />
                <button
                  onClick={() => { setShortcutsOpen(true); setHeaderMenuOpen(false); }}
                  className="w-full flex items-center gap-2 px-3 py-1.5 text-xs text-text-secondary hover:bg-bg-tertiary"
                >
                  <Keyboard size={14} />
                  {t('dossier.header.shortcuts')}
                </button>
                <a
                  href="https://doc.zeroneurone.com"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="flex items-center gap-2 px-3 py-1.5 text-xs text-text-secondary hover:bg-bg-tertiary"
                  onClick={() => setHeaderMenuOpen(false)}
                >
                  <BookOpen size={14} />
                  {t('dossier.header.documentation')}
                </a>
                <a
                  href="https://github.com/MeltingBot/zeroneurone"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="flex items-center gap-2 px-3 py-1.5 text-xs text-text-secondary hover:bg-bg-tertiary"
                  onClick={() => setHeaderMenuOpen(false)}
                >
                  <Github size={14} />
                  GitHub
                </a>
                <a
                  href="https://ko-fi.com/yannpilpre"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="flex items-center gap-2 px-3 py-1.5 text-xs text-text-secondary hover:bg-bg-tertiary"
                  onClick={() => setHeaderMenuOpen(false)}
                >
                  <Coffee size={14} />
                  {t('dossier.header.supportKofi')}
                </a>
              </div>
            )}
          </div>

          {headerPlugins.map((PluginComponent, i) => <PluginComponent key={`hp-${i}`} />)}

          <LanguageSwitcher size="sm" />
        </div>
      </header>

      <WriteLockBanner />

      {isShareReadOnly && (
        <div className="flex items-center gap-1.5 px-3 py-1 text-xs text-text-secondary bg-bg-tertiary border-b border-border-default" data-testid="read-only-link-banner">
          <Lock size={12} />
          {t('dossier.readOnlyLinkBanner')}
        </div>
      )}

      {currentDossier.closedAt && (
        <div className="flex items-center gap-1.5 px-3 py-1 text-xs text-text-secondary bg-bg-tertiary border-b border-border-default">
          <Lock size={12} />
          {t('dossier.closedBanner', { date: new Date(currentDossier.closedAt).toLocaleDateString(i18n.language) })}
        </div>
      )}

      {/* Main content */}
      <div className={`flex-1 flex overflow-hidden ${
        panelSide === 'bottom' ? 'flex-col' :
        panelSide === 'left' ? 'flex-row-reverse' :
        'flex-row'
      }`}>
        <main className="flex-1 relative bg-bg-secondary flex flex-col min-h-0 min-w-0">
          <TabBar dossierId={currentDossier.id} />
          <div className="flex-1 relative min-h-0">
            {renderMainView()}
          </div>
        </main>

        {/* Side panel */}
        <ErrorBoundary scope="Panneau" compact>
          <SidePanel />
        </ErrorBoundary>
      </div>


      <SearchModal isOpen={searchOpen} onClose={closeSearch} />

      {drifts && id ? (
        <ReferentialAlignModal
          isOpen={driftsOpen}
          report={drifts}
          onRealign={async (chosen) => {
            await realign(id, chosen);
            settleDrifts(chosen);
          }}
          onIgnore={async (chosen) => {
            await ignoreDrifts(id, chosen);
            settleDrifts(chosen);
          }}
          onClose={() => setDriftsOpen(false)}
        />
      ) : null}

      <ExportModal
        isOpen={exportOpen}
        onClose={() => setExportOpen(false)}
      />

      {/* Import modal (simplified for current dossier) */}
      <ImportIntoCurrentModal
        isOpen={importOpen || pendingImportFile !== null}
        onClose={() => { setImportOpen(false); setPendingDossierImport(null); }}
        initialFile={pendingImportFile}
        onOpenJsonMapping={(initial) => {
          setJsonMappingInitial(initial?.content);
          setJsonMappingFile(initial?.file);
          setJsonMappingName(initial?.name);
          setJsonMappingOpen(true);
        }}
      />
      <JsonMappingImportModal
        isOpen={jsonMappingOpen || mappingRequested}
        onClose={() => {
          setJsonMappingOpen(false); setJsonMappingInitial(undefined); setJsonMappingFile(undefined); setJsonMappingName(undefined);
          useUIStore.getState().setPendingJsonMapping(null);
          discardIfProvisional();
        }}
        initialJson={jsonMappingInitial}
        initialName={jsonMappingName}
        // Read once: the text of the file is let go (the form keeps the records read from it)
        initialFile={jsonMappingFile}
        onInitialTaken={() => { setJsonMappingInitial(undefined); setJsonMappingFile(undefined); }}
      />

      <SynthesisModal
        isOpen={synthesisOpen}
        onClose={() => setSynthesisOpen(false)}
      />

      <ShortcutsModal
        isOpen={shortcutsOpen}
        onClose={() => setShortcutsOpen(false)}
      />

      <MetadataImportModal />

      <TagSetManagerModal
        isOpen={tagManagerOpen}
        onClose={() => setTagManagerOpen(false)}
      />

      {/* Warning when leaving a collaborative session */}
      <Modal
        isOpen={collabLeaveWarning}
        onClose={() => setCollabLeaveWarning(false)}
        title={t('dossier.collab.leaveTitle')}
        width="sm"
        footer={
          <>
            <Button variant="secondary" onClick={() => setCollabLeaveWarning(false)}>
              {t('common:actions.cancel')}
            </Button>
            <Button variant="primary" onClick={handleConfirmLeave}>
              {t('dossier.collab.leave')}
            </Button>
          </>
        }
      >
        <p className="text-sm text-text-secondary">
          {t('dossier.collab.leaveMessage')}
        </p>
        <p className="text-sm text-text-secondary mt-2">
          {t('dossier.collab.rejoinMessage')}
        </p>
      </Modal>
    </Layout>
  );
}
