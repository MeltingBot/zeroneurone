import { useCallback, useRef, useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { useSelectionStore, useDossierStore, useViewStore, useInsightsStore, useUIStore, useQueryStore, useTabStore } from '../../stores';
import { ElementDetail } from './ElementDetail';
import { LinkDetail } from './LinkDetail';
import { MultiSelectionDetail } from './MultiSelectionDetail';
import { DossierDetail } from './DossierDetail';
import { FiltersPanel } from './FiltersPanel';
import { ViewsPanel } from './ViewsPanel';
import { InsightsPanel } from './InsightsPanel';
import { ReportPanel } from './ReportPanel';
import { QueryPanel } from './QueryPanel';
import { SuggestionsPanel } from './SuggestionsPanel';
import { ImportedDataPanel } from './ImportedDataPanel';
import { useDossierMass } from '../../hooks/useDossierMass';
import { Info, Filter, Eye, Network, PanelRightClose, PanelLeftClose, PanelBottomClose, PanelRight, PanelLeft, PanelBottom, ExternalLink, Check, FileText, Code2, Lightbulb, Database, icons } from 'lucide-react';
import { IconButton, AccordionMemory } from '../common';
import { usePlugins } from '../../plugins/usePlugins';
import { useDetachedWindow } from '../../hooks/useDetachedWindow';
import { lakeKey } from '../../utils/dataLakeTarget';

const MIN_WIDTH = 360;
const MAX_WIDTH = 600;
const DEFAULT_WIDTH = 420;
const WIDTH_STORAGE_KEY = 'zeroneurone:sidepanel-width';

const MIN_HEIGHT = 200;
const MAX_HEIGHT = 500;
const DEFAULT_HEIGHT = 300;
const HEIGHT_STORAGE_KEY = 'zeroneurone:sidepanel-height';

type PanelSide = 'left' | 'right' | 'bottom' | 'detached';

const PANEL_POSITIONS: { side: PanelSide; icon: typeof Info; labelKey: string }[] = [
  { side: 'right', icon: PanelRight, labelKey: 'tabs.panelDockRight' },
  { side: 'bottom', icon: PanelBottom, labelKey: 'tabs.panelDockBottom' },
  { side: 'left', icon: PanelLeft, labelKey: 'tabs.panelDockLeft' },
  { side: 'detached', icon: ExternalLink, labelKey: 'tabs.panelDetach' },
];

type TabId = 'detail' | 'insights' | 'suggestions' | 'filters' | 'query' | 'views' | 'report' | 'imported' | (string & {});

interface Tab {
  id: TabId;
  label: string;
  icon: typeof Info;
  badge?: boolean;
}

/** Panels of the working graph alone, left out in the DataLake (its elements are not the graph's). */
const GRAPH_ONLY_TABS: ReadonlySet<string> = new Set(['detail', 'insights', 'suggestions', 'filters', 'views', 'report']);
/** A panel of the working graph alone in the DataLake; the views tab stays on the map, for its display settings */
const graphOnly = (id: string, displayMode: string) => GRAPH_ONLY_TABS.has(id) && !(id === 'views' && displayMode === 'map');

export function SidePanel() {
  const dataLake = useTabStore((st) => st.dataLake);
  const { t } = useTranslation('panels');
  const { t: tCommon } = useTranslation('common');
  const selectedElementIds = useSelectionStore((s) => s.selectedElementIds);
  const selectedLinkIds = useSelectionStore((s) => s.selectedLinkIds);
  const elements = useDossierStore((s) => s.elements);
  const links = useDossierStore((s) => s.links);
  const currentDossier = useDossierStore((s) => s.currentDossier);
  const hasActiveFilters = useViewStore((s) => s.hasActiveFilters);
  const displayMode = useViewStore((s) => s.displayMode);
  const highlightedElementIds = useInsightsStore((s) => s.highlightedElementIds);
  const highlightType = useInsightsStore((s) => s.highlightType);
  const queryFilterActive = useQueryStore((s) => s.isFilterActive);
  const panelSide = useUIStore((s) => s.panelSide);
  const setPanelSide = useUIStore((s) => s.setPanelSide);
  const activeTab = useUIStore((s) => s.sidePanelTab) as TabId;
  const setActiveTab = useUIStore((s) => s.setSidePanelTab);
  const panelTabOrder = useUIStore((s) => s.panelTabOrder);
  const setPanelTabOrder = useUIStore((s) => s.setPanelTabOrder);
  const [draggedPanelTab, setDraggedPanelTab] = useState<string | null>(null);
  const [panelTabDropTarget, setPanelTabDropTarget] = useState<string | null>(null);
  const [isCollapsed, setIsCollapsed] = useState(false);
  const [width, setWidth] = useState(() => {
    const stored = localStorage.getItem(WIDTH_STORAGE_KEY);
    if (stored) {
      const n = parseInt(stored, 10);
      if (n >= MIN_WIDTH && n <= MAX_WIDTH) return n;
    }
    return DEFAULT_WIDTH;
  });
  const [height, setHeight] = useState(() => {
    const stored = localStorage.getItem(HEIGHT_STORAGE_KEY);
    if (stored) {
      const n = parseInt(stored, 10);
      if (n >= MIN_HEIGHT && n <= MAX_HEIGHT) return n;
    }
    return DEFAULT_HEIGHT;
  });
  const [isResizing, setIsResizing] = useState(false);
  const panelRef = useRef<HTMLElement>(null);
  const tabStripRef = useRef<HTMLDivElement>(null);

  // The open tab stays in sight when the strip scrolls
  useEffect(() => {
    const strip = tabStripRef.current;
    const tab = strip?.querySelector<HTMLElement>(`[data-panel-tab="${CSS.escape(activeTab)}"]`);
    if (!strip || !tab) return;
    if (tab.offsetLeft < strip.scrollLeft) strip.scrollLeft = tab.offsetLeft;
    else if (tab.offsetLeft + tab.offsetWidth > strip.scrollLeft + strip.clientWidth) {
      strip.scrollLeft = tab.offsetLeft + tab.offsetWidth - strip.clientWidth;
    }
  }, [activeTab, width]);

  const isBottom = panelSide === 'bottom';
  const isDetached = panelSide === 'detached';

  const [positionMenuOpen, setPositionMenuOpen] = useState(false);
  const positionMenuRef = useRef<HTMLDivElement>(null);

  // Reset collapsed state when dock mode changes
  useEffect(() => {
    setIsCollapsed(false);
    setPositionMenuOpen(false);
  }, [panelSide]);

  // Close the position menu on outside click / Escape. Listens on the panel's
  // own document so it also works when the panel lives in the detached window.
  useEffect(() => {
    if (!positionMenuOpen) return;
    const doc = positionMenuRef.current?.ownerDocument ?? document;
    const onMouseDown = (e: MouseEvent) => {
      const target = e.target as Element;
      if (positionMenuRef.current?.contains(target) || target.closest?.('[data-panel-position-trigger]')) return;
      setPositionMenuOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setPositionMenuOpen(false);
    };
    doc.addEventListener('mousedown', onMouseDown);
    doc.addEventListener('keydown', onKeyDown);
    return () => {
      doc.removeEventListener('mousedown', onMouseDown);
      doc.removeEventListener('keydown', onKeyDown);
    };
  }, [positionMenuOpen]);

  const detachedContainer = useDetachedWindow(isDetached, () => setPanelSide('right'));

  const handleMouseDown = useCallback((e: React.MouseEvent) => {
    e.preventDefault();
    setIsResizing(true);
  }, []);

  useEffect(() => {
    if (!isResizing) return;

    const handleMouseMove = (e: MouseEvent) => {
      if (!panelRef.current) return;
      const containerRect = panelRef.current.parentElement?.getBoundingClientRect();
      if (!containerRect) return;

      const side = useUIStore.getState().panelSide;
      if (side === 'bottom') {
        const newHeight = containerRect.bottom - e.clientY;
        setHeight(Math.min(MAX_HEIGHT, Math.max(MIN_HEIGHT, newHeight)));
      } else {
        const newWidth = side === 'left'
          ? e.clientX - containerRect.left
          : containerRect.right - e.clientX;
        setWidth(Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, newWidth)));
      }
    };

    const handleMouseUp = () => {
      setIsResizing(false);
      const side = useUIStore.getState().panelSide;
      if (side === 'bottom') {
        setHeight((h) => {
          localStorage.setItem(HEIGHT_STORAGE_KEY, String(h));
          return h;
        });
      } else {
        setWidth((w) => {
          localStorage.setItem(WIDTH_STORAGE_KEY, String(w));
          return w;
        });
      }
    };

    document.addEventListener('mousemove', handleMouseMove);
    document.addEventListener('mouseup', handleMouseUp);

    return () => {
      document.removeEventListener('mousemove', handleMouseMove);
      document.removeEventListener('mouseup', handleMouseUp);
    };
  }, [isResizing]);

  const selectedElements = useMemo(
    () => elements.filter((el) => selectedElementIds.has(el.id)),
    [elements, selectedElementIds]
  );
  const selectedLinks = useMemo(
    () => links.filter((link) => selectedLinkIds.has(link.id)),
    [links, selectedLinkIds]
  );
  const totalSelected = selectedElements.length + selectedLinks.length;

  // Blur any focused input in the panel when selection is cleared
  useEffect(() => {
    if (totalSelected === 0 && panelRef.current) {
      const activeElement = document.activeElement;
      if (activeElement instanceof HTMLElement && panelRef.current.contains(activeElement)) {
        activeElement.blur();
      }
    }
  }, [totalSelected]);

  const panelPlugins = usePlugins('panel:right');
  // Imported data (call records…): a tab of its own, only in a dossier that has some; for the DataLake
  // shown, the dossier's or a referential's
  const mass = useDossierMass(currentDossier ? lakeKey(currentDossier.id, dataLake) : undefined);
  const filtersActive = hasActiveFilters();
  // A suggestion hovered in its own tab is not an Insights highlight
  const insightsActive = highlightedElementIds.size > 0 && highlightType !== 'suggestion';
  // The views tab carries the display settings of the canvas or of the map
  const hasViewsTab = displayMode === 'canvas' || displayMode === 'map';

  // Switch away from views tab in a view it has no settings for
  useEffect(() => {
    if (!hasViewsTab && activeTab === 'views') {
      setActiveTab('detail');
    }
  }, [hasViewsTab, activeTab]);

  // The imported data tab goes once the dossier is known to have no mass (not while it is read)
  useEffect(() => {
    // The tab only (setSidePanelTab would open the panel too)
    if (activeTab === 'imported' && mass === null) useUIStore.setState({ sidePanelTab: 'detail' });
  }, [activeTab, mass]);

  // Entering the DataLake on a panel of the working graph alone: its own panel instead
  useEffect(() => {
    if (dataLake && mass && graphOnly(activeTab, displayMode)) useUIStore.setState({ sidePanelTab: 'imported' });
  }, [dataLake, mass, activeTab, displayMode]);

  // Switch away from removed plugin tabs
  useEffect(() => {
    const builtinIds = ['detail', 'insights', 'suggestions', 'filters', 'query', 'views', 'report', 'imported'];
    if (!builtinIds.includes(activeTab) && !panelPlugins.some((p) => p.id === activeTab)) {
      setActiveTab('detail');
    }
  }, [panelPlugins, activeTab]);

  const allTabs: Tab[] = [
    { id: 'detail', label: t('tabs.detail'), icon: Info },
    { id: 'insights', label: t('tabs.insights'), icon: Network, badge: insightsActive },
    { id: 'suggestions', label: t('tabs.suggestions'), icon: Lightbulb },
    { id: 'filters', label: t('tabs.filters'), icon: Filter, badge: filtersActive },
    { id: 'query', label: t('tabs.query'), icon: Code2, badge: queryFilterActive },
    { id: 'views', label: t('tabs.views'), icon: Eye },
    { id: 'report', label: t('tabs.report'), icon: FileText },
    ...(mass ? [{ id: 'imported' as TabId, label: t('tabs.imported'), icon: Database }] : []),
    ...panelPlugins.map((p) => ({
      id: p.id as TabId,
      label: p.label,
      icon: icons[p.icon as keyof typeof icons] || Info,
    })),
  ];
  // The user's order first; tabs not in it (a new plugin) keep theirs, after
  const rankOf = (id: string, natural: number) => {
    const i = panelTabOrder.indexOf(id);
    return i >= 0 ? i : panelTabOrder.length + natural;
  };
  const orderedTabs = allTabs
    .map((tab, natural) => ({ tab, rank: rankOf(tab.id, natural) }))
    .sort((a, b) => a.rank - b.rank)
    .map(({ tab }) => tab);
  // Views only make sense on the canvas and the map; in the DataLake, the panels of the working graph alone are left out
  const tabs = orderedTabs.filter((tab) => (tab.id !== 'views' || hasViewsTab) && !(dataLake && graphOnly(tab.id as string, displayMode)));

  // Drag a tab icon onto another: it takes its place. The whole order is
  // saved, hidden tabs (Views outside the canvas) included.
  const handleTabDrop = (targetId: string) => {
    const draggedId = draggedPanelTab;
    setDraggedPanelTab(null);
    setPanelTabDropTarget(null);
    if (!draggedId || draggedId === targetId) return;
    const ids = orderedTabs.map((tab) => tab.id as string);
    const from = ids.indexOf(draggedId);
    const to = ids.indexOf(targetId);
    if (from < 0 || to < 0) return;
    ids.splice(from, 1);
    ids.splice(to, 0, draggedId);
    setPanelTabOrder(ids);
  };

  const renderDetailContent = () => {
    if (totalSelected === 0) {
      if (currentDossier) {
        return (
          <div className="flex-1 overflow-y-auto">
            <DossierDetail dossier={currentDossier} />
          </div>
        );
      }
      return (
        <div className="flex-1 flex items-center justify-center p-4">
          <p className="text-sm text-text-tertiary text-center">
            {tCommon('empty.noDossierLoaded')}
          </p>
        </div>
      );
    }

    if (totalSelected > 1) {
      return (
        <div className="flex-1 overflow-y-auto">
          <MultiSelectionDetail />
        </div>
      );
    }

    if (selectedElements.length === 1) {
      return (
        <div className="flex-1 overflow-y-auto">
          <AccordionMemory scope="element">
            <ElementDetail key={selectedElements[0].id} element={selectedElements[0]} />
          </AccordionMemory>
        </div>
      );
    }

    if (selectedLinks.length === 1) {
      return (
        <div className="flex-1 overflow-y-auto">
          <AccordionMemory scope="link">
            <LinkDetail link={selectedLinks[0]} />
          </AccordionMemory>
        </div>
      );
    }

    return null;
  };

  const renderTabContent = () => {
    switch (activeTab) {
      case 'detail':
        return renderDetailContent();
      case 'insights':
        return (
          <div className="flex-1 overflow-y-auto">
            <InsightsPanel />
          </div>
        );
      case 'suggestions':
        return (
          <div className="flex-1 overflow-hidden">
            <SuggestionsPanel />
          </div>
        );
      case 'filters':
        return (
          <div className="flex-1 overflow-y-auto">
            <FiltersPanel />
          </div>
        );
      case 'query':
        return (
          <div className="flex-1 overflow-y-auto">
            <QueryPanel />
          </div>
        );
      case 'views':
        return (
          <div className="flex-1 overflow-y-auto">
            <ViewsPanel />
          </div>
        );
      case 'report':
        return <ReportPanel />;
      case 'imported':
        return mass && currentDossier ? (
          <div className="flex-1 overflow-hidden">
            <ImportedDataPanel key={lakeKey(currentDossier.id, dataLake)} dossierId={lakeKey(currentDossier.id, dataLake)} shared={dataLake?.kind === 'referential'} total={mass} />
          </div>
        ) : null;
      default: {
        const plugin = panelPlugins.find((p) => p.id === activeTab);
        if (plugin) {
          const PluginComponent = plugin.component;
          return (
            <div className="flex-1 overflow-y-auto">
              <PluginComponent dossierId={currentDossier?.id || ''} />
            </div>
          );
        }
        return null;
      }
    }
  };

  // --- Collapsed mode ---
  if (isCollapsed && !isDetached) {
    if (isBottom) {
      return (
        <aside className="h-8 border-t border-border-default bg-bg-primary flex items-center">
          <div className="flex items-center px-2 gap-0.5">
            {tabs.map((tab) => {
              const Icon = tab.icon;
              return (
                <button
                  key={tab.id}
                  onClick={() => {
                    setActiveTab(tab.id);
                    setIsCollapsed(false);
                  }}
                  className={`relative p-1.5 rounded transition-colors ${
                    activeTab === tab.id
                      ? 'bg-accent/10 text-accent'
                      : 'text-text-secondary hover:text-text-primary hover:bg-bg-secondary'
                  }`}
                  title={tab.label}
                >
                  <Icon size={16} />
                  {tab.badge && (
                    <span className="absolute top-0.5 right-0.5 w-2 h-2 bg-accent rounded-full" />
                  )}
                </button>
              );
            })}
          </div>
        </aside>
      );
    }

    return (
      <aside className={`w-12 ${panelSide === 'left' ? 'border-r' : 'border-l'} border-border-default bg-bg-primary flex flex-col`}>
        <div className="flex flex-col items-center py-2 gap-1">
          {tabs.map((tab) => {
            const Icon = tab.icon;
            return (
              <button
                key={tab.id}
                onClick={() => {
                  setActiveTab(tab.id);
                  setIsCollapsed(false);
                }}
                className={`relative p-2 rounded transition-colors ${
                  activeTab === tab.id
                    ? 'bg-accent/10 text-accent'
                    : 'text-text-secondary hover:text-text-primary hover:bg-bg-secondary'
                }`}
                title={tab.label}
              >
                <Icon size={18} />
                {tab.badge && (
                  <span className="absolute top-1 right-1 w-2 h-2 bg-accent rounded-full" />
                )}
              </button>
            );
          })}
        </div>
      </aside>
    );
  }

  const CurrentPositionIcon = PANEL_POSITIONS.find((p) => p.side === panelSide)?.icon ?? PanelRight;
  const CollapseIcon = isBottom ? PanelBottomClose : panelSide === 'left' ? PanelLeftClose : PanelRightClose;

  // --- Panel body (shared between docked and detached) ---
  const panelBody = (
    <aside
      ref={isDetached ? undefined : panelRef}
      className={`${
        isBottom ? 'border-t' :
        isDetached ? '' :
        panelSide === 'left' ? 'border-r' : 'border-l'
      } border-border-default bg-bg-primary flex flex-col overflow-hidden relative${
        isDetached ? ' h-full' : ''
      }`}
      style={isDetached ? undefined : isBottom ? { height: `${height}px` } : { width: `${width}px` }}
      data-testid="detail-panel"
      data-tutorial="detail-panel"
    >
      {/* Resize handle (not shown when detached) */}
      {!isDetached && (
        <div
          onMouseDown={handleMouseDown}
          className={`absolute ${
            isBottom
              ? 'top-0 left-0 right-0 h-1 cursor-ns-resize'
              : `${panelSide === 'left' ? 'right-0' : 'left-0'} top-0 bottom-0 w-1 cursor-ew-resize`
          } hover:bg-accent/30 transition-colors z-10 ${
            isResizing ? 'bg-accent/50' : ''
          }`}
        />
      )}

      {/* Header with tabs */}
      <header className="relative border-b border-border-default shrink-0">
        <div className="flex items-center h-10 px-1 overflow-hidden">
          {/* Tabs keep their size: too narrow a panel scrolls them (wheel included) */}
          <div
            ref={tabStripRef}
            onWheel={(e) => {
              const strip = e.currentTarget;
              if (strip.scrollWidth > strip.clientWidth && Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
                strip.scrollLeft += e.deltaY;
              }
            }}
            className="relative flex items-center gap-0.5 flex-1 min-w-0 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
          >
            {tabs.map((tab) => {
              const Icon = tab.icon;
              const isActive = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  onClick={() => setActiveTab(tab.id)}
                  title={tab.label}
                  data-panel-tab={tab.id}
                  draggable
                  onDragStart={(e) => {
                    e.dataTransfer.effectAllowed = 'move';
                    e.dataTransfer.setData('text/plain', tab.id);
                    setDraggedPanelTab(tab.id);
                  }}
                  onDragOver={(e) => {
                    if (!draggedPanelTab) return;
                    e.preventDefault();
                    e.dataTransfer.dropEffect = 'move';
                    if (panelTabDropTarget !== tab.id) setPanelTabDropTarget(tab.id);
                  }}
                  onDrop={(e) => {
                    e.preventDefault();
                    handleTabDrop(tab.id);
                  }}
                  onDragEnd={() => {
                    setDraggedPanelTab(null);
                    setPanelTabDropTarget(null);
                  }}
                  className={`relative shrink-0 flex items-center gap-1 py-1.5 text-xs font-medium rounded transition-colors whitespace-nowrap ${
                    isActive
                      ? 'bg-accent/10 text-accent px-2'
                      : 'text-text-secondary hover:text-text-primary hover:bg-bg-secondary px-1.5'
                  } ${draggedPanelTab === tab.id ? 'opacity-50' : ''} ${
                    panelTabDropTarget === tab.id && draggedPanelTab !== tab.id ? 'outline outline-1 outline-accent' : ''
                  }`}
                >
                  <Icon size={14} />
                  {isActive && tab.label}
                  {tab.badge && (
                    <span className="w-1.5 h-1.5 bg-accent rounded-full" />
                  )}
                </button>
              );
            })}
          </div>

          <div className="ml-auto shrink-0 flex items-center">
            {/* Panel position */}
            <IconButton
              onClick={() => setPositionMenuOpen((v) => !v)}
              title={t('tabs.panelPosition')}
              aria-haspopup="menu"
              aria-expanded={positionMenuOpen}
              data-panel-position-trigger
            >
              <CurrentPositionIcon size={14} />
            </IconButton>
            {/* Collapse button (not in detached mode) */}
            {!isDetached && (
              <IconButton onClick={() => setIsCollapsed(true)} title={t('tabs.collapsePanel')}>
                <CollapseIcon size={14} />
              </IconButton>
            )}
          </div>
        </div>

        {positionMenuOpen && (
          <div
            ref={positionMenuRef}
            role="menu"
            className="absolute right-1 top-full mt-1 bg-bg-primary border border-border-default rounded shadow-lg z-50 py-1 min-w-[180px]"
          >
            {PANEL_POSITIONS.map(({ side, icon: Icon, labelKey }) => (
              <button
                key={side}
                role="menuitemradio"
                aria-checked={panelSide === side}
                onClick={() => {
                  setPositionMenuOpen(false);
                  setPanelSide(side);
                }}
                className={`w-full flex items-center gap-2 px-3 py-1.5 text-xs hover:bg-bg-tertiary ${
                  panelSide === side ? 'text-text-primary font-medium' : 'text-text-secondary'
                }`}
              >
                <Icon size={14} />
                <span className="flex-1 text-left">{t(labelKey)}</span>
                {panelSide === side && <Check size={12} />}
              </button>
            ))}
          </div>
        )}
      </header>

      {renderTabContent()}
    </aside>
  );

  // --- Detached mode: render into popup window ---
  if (isDetached) {
    if (!detachedContainer) return null;
    return createPortal(panelBody, detachedContainer);
  }

  return panelBody;
}
