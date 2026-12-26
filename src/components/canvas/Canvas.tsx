import { useCallback, useMemo, useRef, useEffect, useState, type MutableRefObject } from 'react';
import { propertiesOf, VALUES_SEPARATOR } from '../../utils/propertyRows';
import { useTranslation } from 'react-i18next';
import { ReactFlow, ReactFlowProvider, useReactFlow, useStoreApi as useFlowStoreApi, applyNodeChanges, type Connection, type Node, type Edge, type OnNodesChange, type OnEdgesChange, type NodeMouseHandler, type OnConnect, type OnConnectStart, type OnReconnect, type HandleType, SelectionMode, ConnectionMode, type NodeChange } from '@xyflow/react';

import { Grid3x3, Magnet, Map as MapIcon, Box, Link2, X, Eye, EyeOff, List } from 'lucide-react';
import '@xyflow/react/dist/style.css';

import { shownElements, tabGhostIds } from './canvasMembership';
import { ElementNode, LowDetailContext } from './ElementNode';
import { LowDetailHandleRepair } from './lowDetailHandles';
import { GroupNode } from './GroupNode';
import { AnnotationNode } from './AnnotationNode';
import { DraggableMinimap } from './DraggableMinimap';
import { CanvasLegend } from './CanvasLegend';
import { CanvasGrid } from './CanvasGrid';
import { SuggestionPreviewLines } from './SuggestionPreviewLines';
import { AlignmentGuides, computeGuides } from './AlignmentGuides';
import { CustomEdge, type RouteHandles } from './CustomEdge';
import { LinkBundlePicker } from './LinkBundlePicker';
import type { BundleItem } from './LinkBundleTooltip';
import { SimpleEdge } from './SimpleEdge';
import { ContextMenu } from './ContextMenu';
import { CanvasContextMenu } from './CanvasContextMenu';
import { DataLakePointMenu } from '../panels/DataLakePointMenu';
import { useDataLakeMenu } from '../../services/dataLakeMenu';
import { IMPORTED_ELEMENTS } from '../../db/importedData';
import { LinkContextMenu } from './LinkContextMenu';
import { MergeElementsModal } from '../modals/MergeElementsModal';
import { anyNodeInView } from '../../utils/nodesInView';
import { usePlugins } from '../../plugins/usePlugins';
import { AlignDropdown } from './AlignDropdown';
import { LayoutDropdown } from './LayoutDropdown';
import { ImportPlacementOverlay } from './ImportPlacementOverlay';
import { OverviewLayer, type OverviewHandle } from './overview/OverviewLayer';
import { LinksLayer } from './overview/LinksLayer';
import { MassLayer } from './mass/MassLayer';
import { useDossierMass } from '../../hooks/useDossierMass';
import { withLakeBase } from '../../db/storageSelect';
import { currentLake, useLake } from '../../hooks/useLake';
import { pickMassGeoOnCanvas, pickMassOnCanvas } from '../../services/massView';
import { planeOf } from '../../services/dataLakePlanes';
import { CANVAS_MIN_ZOOM, DATALAKE_MIN_ZOOM } from '../../services/massGeoLayout';
import { useImportedZone } from '../../services/importedZone';
import { useDataLakeTagFilter } from '../../services/dataLakeTagFilter';
import { useImportedFocus } from '../../services/importedFocus';
import { pickMassLink } from '../../services/massLinkPick';
import { useDataLakePick } from '../../services/dataLakePick';
import { DataLakePickToolbar } from './mass/DataLakePickToolbar';
import { DataLakeTemporalBar, DataLakeTemporalToggle } from '../common/DataLakeTemporal';
import { buildOverviewScene, linkFlagsOf, nodeFootprint } from './overview/overviewScene';
import { displayedIcon } from '../../utils/elementIcon';
import { setDragShift } from './dragShift';
import { hitLink, linksTouching } from './overview/overviewHitTest';
import { NODE_GHOST, type OverviewScene } from './overview/overviewTypes';
import { linkVisualState, type LinkVisualContext } from '../../utils/linkVisualState';
import { estimateHandles } from './estimatedHandles';
import { ViewToolbar } from '../common/ViewToolbar';

import { useDossierStore, useSelectionStore, useViewStore, useInsightsStore, useHistoryStore, useUIStore, useSyncStore, useTabStore, useQueryStore, useClipboardStore, useTagSetStore, toast } from '../../stores';
import type { Element, Link, OrthogonalRoute, Position, Asset } from '../../types';
import type { Point } from '../../utils/freeBends';
import { CLEARED_ROUTE, routeFields } from '../../utils/routeFollow';
import { computeElementDimensions } from '../../utils/elementDimensions';
import { resolveAbsolutePosition } from '../../utils/graphFormat';
import { buildDegreeMap, scaleByDegree, storedPosition } from '../../utils/degreeSize';
import { AssetPreviewModal } from '../modals/AssetPreviewModal';
import { hasFilePreview } from '../../utils/fileTypes';
import { sourceWebLinks } from '../../utils/sourceLinks';
import { withDossierLinkDefaults } from '../../utils/dossierOptions';
import { useEvaluationModel } from '../../hooks/useEvaluationModel';
import type { RemoteUserPresence } from './ElementNode';
import { generateUUID, sanitizeLinkLabel, isUrl, toUrl } from '../../utils';
import { urlsOf } from '../../utils/textColumnType';
import { downloadMedia, linkPropertyUrls } from '../../services/linkedMedia';
import { getDimmedElementIds } from '../../utils/filterUtils';
import { useHiddenElementIds } from '../../hooks/useHiddenElementIds';
import { dateLocale, formatPropertyValue } from '../../utils/dates';
import { edgeLinkIds, isRenderedPartOf, reportedLinkIds } from '../../utils/selectionEcho';
import { collectTemporalDates, datePropertyRules, computeCanvasTemporalClassification, closestDateIndex, shiftNavigator, summarizeActiveEvents, sameEventSummary, type TemporalEventSummary } from '../../utils/temporalUtils';
import { TemporalNavigatorBar, TemporalToggleButton } from '../common/TemporalNavigatorBar';
import { metadataService } from '../../services/metadataService';
import { useTabFilterIds } from '../../hooks/useTabFilterIds';
import { captureTabMembership } from './canvasClipboard';
import { LinkWidthScale } from './LinkWidthScale';
import { LinkEndsTooltip } from './LinkEndsTooltip';
import { CanvasCaptureHandler, CanvasZoomControls, RevealSelectionOnOpen, FitViewController } from './CanvasControllers';
import { elementToNode, detachOrphanNodes } from './canvasConversion';
import { hasAncestorIn, parentsFirst } from './groupNesting';
import { useCanvasKeyboard } from './useCanvasKeyboard';
import { useCanvasPaste } from './useCanvasPaste';
import { useCanvasSelectionActions } from './useCanvasSelectionActions';
import { useImportPlacement } from './useImportPlacement';
import { useCanvasEdges } from './useCanvasEdges';
import type { ContextMenuState, PreviewState } from './canvasHookTypes';
import { useShallow } from 'zustand/react/shallow';

interface LinkContextMenuState {
  x: number;
  y: number;
  linkId: string;
}

/** Zoom below which nodes render as plain boxes. Labels are unreadable there. */
const LOW_DETAIL_ZOOM = 0.35;

/** Below this many elements, drawing every label and thumbnail costs nothing
 *  measurable, so zooming out keeps the full rendering. Stripping a 26-element
 *  board down to flat shapes bought no frame time and only made it unreadable. */
const LOW_DETAIL_MIN_ELEMENTS = 400;

/** Overview layer (flag canvasOverviewLayer): replaces React Flow only when
 *  zoomed out (below LOW_DETAIL_ZOOM) over so many nodes that mounting them
 *  would stall. Below that count React Flow stays, nodes can be dragged and
 *  linked. Left once a gesture ends above OVERVIEW_EXIT_ZOOM or over fewer
 *  than OVERVIEW_EXIT_VISIBLE nodes: the gaps keep a gesture hovering around
 *  a threshold from flipping thousands of nodes back and forth. */
const OVERVIEW_ENTER_VISIBLE = 1500;
const OVERVIEW_EXIT_VISIBLE = 1000;
const OVERVIEW_EXIT_ZOOM = 0.4;
/** Selection box: how often the nodes it takes are written to the store */
const BOX_SELECTION_THROTTLE_MS = 80;

/** No cycle highlighted: a stable empty map, so the edges are not rebuilt. */
const EMPTY_LINK_FLOW: ReadonlyMap<string, 'forward' | 'backward' | 'both'> = new Map();
const EMPTY_LINK_SET: ReadonlySet<string> = new Set();

const nodeTypes = {
  element: ElementNode,
  groupFrame: GroupNode,
  annotation: AnnotationNode,
};

const edgeTypes = {
  custom: CustomEdge,
  simple: SimpleEdge,
};

type FlowStoreApi = ReturnType<typeof useFlowStoreApi>;

/** Hands React Flow's store to the canvas, which renders the provider itself. */
function FlowStoreBridge({ storeRef }: { storeRef: MutableRefObject<FlowStoreApi | null> }) {
  storeRef.current = useFlowStoreApi();
  return null;
}

// Viewport controller - watches for pending viewport changes and applies them
function ViewportController() {
  const { setViewport } = useReactFlow();
  const pendingViewport = useViewStore((s) => s.pendingViewport);
  const clearPendingViewport = useViewStore((s) => s.clearPendingViewport);

  useEffect(() => {
    if (pendingViewport) {
      setViewport(pendingViewport, { duration: 300 });
      clearPendingViewport();
    }
  }, [pendingViewport, setViewport, clearPendingViewport]);

  return null;
}

const EMPTY_ID_SET: Set<string> = new Set();

// Return `prev` when both sets hold the same ids (keeps memo dependencies stable)
function reuseIfSameSet(prev: Set<string>, next: Set<string>): Set<string> {
  if (prev === next) return prev;
  if (prev.size !== next.size) return next;
  for (const id of next) {
    if (!prev.has(id)) return next;
  }
  return prev;
}

export function Canvas() {
  // Below this zoom a label is a few pixels tall and unreadable, so the node's
  // text, tags, badges and thumbnail cost DOM for nothing. Rendering a plain
  // coloured box instead is what makes a 5 000-element overview usable — but it
  // is only worth the loss of legibility once there are enough nodes to pay for
  // it, hence the element-count gate below.
  const [isZoomedOut, setIsZoomedOut] = useState(false);

  const { t } = useTranslation('common');
  const { t: tPages, i18n } = useTranslation('pages');
  const reactFlowWrapper = useRef<HTMLDivElement>(null);
  const lastMousePosRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 });

  // Stores — individual selectors to avoid re-renders when unrelated state changes
  const currentDossier = useDossierStore((s) => s.currentDossier);
  const evaluationModel = useEvaluationModel();
  const elements = useDossierStore((s) => s.elements);

  // Zooming out only strips detail on boards big enough for it to buy anything.
  // With the overview layer on, zooming out far over many nodes switches to it.
  const overviewEnabled = useUIStore((s) => s.canvasOverviewLayer);
  const isLowDetail = isZoomedOut && elements.length >= LOW_DETAIL_MIN_ELEMENTS;
  const links = useDossierStore((s) => s.links);

  // Overview layer: zoomed far out on a large board, React Flow keeps its
  // nodes hidden and one <canvas> draws them all (see overview/OverviewLayer)
  const [overviewActive, setOverviewActiveState] = useState(false);
  const overviewActiveRef = useRef(false);
  const overviewHandleRef = useRef<OverviewHandle | null>(null);
  const overviewEnabledRef = useRef(overviewEnabled);
  overviewEnabledRef.current = overviewEnabled;
  /** Last viewport change, current even before React re-renders. */
  const liveViewportRef = useRef(useViewStore.getState().viewport);
  /** Read by React Flow at mount only. */
  const [initialViewport] = useState(() => useViewStore.getState().viewport);
  const setOverviewActive = useCallback((next: boolean) => {
    if (overviewActiveRef.current === next) return;
    overviewActiveRef.current = next;
    setOverviewActiveState(next);
  }, []);

  // O(1) element lookup map — avoids O(n) .find() in hot paths (drag, resize, context menu)
  const elementMap = useMemo(() => new Map(elements.map(el => [el.id, el])), [elements]);
  const linkMap = useMemo(() => new Map(links.map(l => [l.id, l])), [links]);
  const assets = useDossierStore((s) => s.assets);
  const comments = useDossierStore((s) => s.comments);
  const createElement = useDossierStore((s) => s.createElement);
  const updateElement = useDossierStore((s) => s.updateElement);
  const updateElementPositions = useDossierStore((s) => s.updateElementPositions);
  const createLink = useDossierStore((s) => s.createLink);
  const updateLink = useDossierStore((s) => s.updateLink);
  const deleteElements = useDossierStore((s) => s.deleteElements);
  const deleteLinks = useDossierStore((s) => s.deleteLinks);
  const addAsset = useDossierStore((s) => s.addAsset);
  const createGroup = useDossierStore((s) => s.createGroup);
  const removeFromGroup = useDossierStore((s) => s.removeFromGroup);
  const dissolveGroup = useDossierStore((s) => s.dissolveGroup);
  const mergeElementsAction = useDossierStore((s) => s.mergeElements);
  const pasteElements = useDossierStore((s) => s.pasteElements);
  const loadDossier = useDossierStore((s) => s.loadDossier);

  // Wrapper size for viewport culling
  const [wrapperSize, setWrapperSize] = useState({ width: 800, height: 600 });

  useEffect(() => {
    if (!reactFlowWrapper.current) return;
    let resizeTimer: ReturnType<typeof setTimeout> | null = null;
    const observer = new ResizeObserver(entries => {
      const { width, height } = entries[0].contentRect;
      if (resizeTimer) clearTimeout(resizeTimer);
      resizeTimer = setTimeout(() => setWrapperSize({ width, height }), 250);
    });
    observer.observe(reactFlowWrapper.current);
    return () => { observer.disconnect(); if (resizeTimer) clearTimeout(resizeTimer); };
  }, []);

  const [isDraggingFile, setIsDraggingFile] = useState(false);

  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);

  const [canvasContextMenu, setCanvasContextMenu] = useState<{ x: number; y: number; canvasX: number; canvasY: number } | null>(null);

  const [mergeElements, setMergeElements] = useState<Element[] | null>(null);

  const [linkContextMenu, setLinkContextMenu] = useState<LinkContextMenuState | null>(null);

  const canvasPlugins = usePlugins('contextMenu:canvas');
  const elementPlugins = usePlugins('contextMenu:element');
  const linkPlugins = usePlugins('contextMenu:link');

  const [preview, setPreview] = useState<PreviewState | null>(null);

  // Global in-memory clipboard (module-level store) — survives dossier switch,
  // which is what enables cross-dossier paste. See clipboardStore.
  const setClipboard = useClipboardStore((s) => s.setClipboard);
  // Marker to write to system clipboard when copying elements internally
  // This allows detecting if user copied something else externally since then
  const CLIPBOARD_MARKER = '__ZERONEURONE_INTERNAL_COPY__';

  // Build clipboard data with element/link info for cross-component paste
  const buildClipboardData = useCallback((elementIds: string[], linkIds: string[] = []) => {
    const copiedElements = elements.filter(el => elementIds.includes(el.id));
    // Links picked explicitly always go; links between copied elements only with a label
    const copiedLinks = links.filter(l => linkIds.includes(l.id) ||
      (elementIds.includes(l.fromId) && elementIds.includes(l.toId) && l.label));
    // An unlabeled link reads as "Source → Target" in the report
    const elementLabel = (id: string) => elements.find(el => el.id === id)?.label || `#${id.slice(-6)}`;

    const data = {
      // Sanitize labels to escape special characters (| and ]]) that would break link format
      elements: copiedElements.map(el => ({
        id: el.id,
        label: sanitizeLinkLabel(el.label, el.id),
      })),
      links: copiedLinks.map(l => ({
        id: l.id,
        label: sanitizeLinkLabel(l.label || `${elementLabel(l.fromId)} → ${elementLabel(l.toId)}`, l.id),
      })),
    };

    return `${CLIPBOARD_MARKER}:${JSON.stringify(data)}`;
  }, [elements, links]);

  // Write elements (and the links between them) to the global clipboard + system
  // clipboard marker. Links are captured now (not rebuilt at paste time) so paste
  // works even in another dossier where the source links are no longer loaded.
  // Links alone (no element) only feed the report: the in-memory clipboard is
  // emptied so a later canvas paste does not bring back older elements.
  const writeClipboard = useCallback((elsToCopy: Element[], linkIds: string[] = []) => {
    if (elsToCopy.length === 0 && linkIds.length === 0) return;
    const idSet = new Set(elsToCopy.map((el) => el.id));
    const linksToCopy = links.filter((l) => idSet.has(l.fromId) && idSet.has(l.toId));
    setClipboard(elsToCopy, linksToCopy, currentDossier?.id ?? null);
    const clipboardData = buildClipboardData(elsToCopy.map((el) => el.id), linkIds);
    navigator.clipboard.writeText(clipboardData).catch(() => {});
  }, [links, currentDossier, setClipboard, buildClipboardData]);

  const pushAction = useHistoryStore((s) => s.pushAction);

  // Delete elements with their attached links, recorded for undo along with
  // the tabs they belonged to (an undo puts them back in those tabs)
  const deleteElementsWithHistory = useCallback(async (ids: string[]) => {
    if (ids.length === 0) return;
    const idSet = new Set(ids);
    const attachedLinks = links.filter((l) => idSet.has(l.fromId) || idSet.has(l.toId));
    pushAction({
      type: 'delete-elements',
      undo: { elements: elements.filter((el) => idSet.has(el.id)), links: attachedLinks, tabMembership: captureTabMembership(ids) },
      redo: { elementIds: ids, linkIds: attachedLinks.map((l) => l.id) },
    });
    await deleteElements(ids);
  }, [elements, links, pushAction, deleteElements]);

  // Selection store — individual selectors prevent re-renders when unrelated selection state changes
  const selectedElementIds = useSelectionStore((s) => s.selectedElementIds);
  const selectedLinkIds = useSelectionStore((s) => s.selectedLinkIds);
  const editingElementId = useSelectionStore((s) => s.editingElementId);
  const editingLinkId = useSelectionStore((s) => s.editingLinkId);
  const selectElement = useSelectionStore((s) => s.selectElement);
  const selectElements = useSelectionStore((s) => s.selectElements);
  const selectLink = useSelectionStore((s) => s.selectLink);
  const selectLinks = useSelectionStore((s) => s.selectLinks);
  const toggleLink = useSelectionStore((s) => s.toggleLink);
  const selectBoth = useSelectionStore((s) => s.selectBoth);
  const clearSelection = useSelectionStore((s) => s.clearSelection);
  const getSelectedElementIds = useSelectionStore((s) => s.getSelectedElementIds);
  const getSelectedLinkIds = useSelectionStore((s) => s.getSelectedLinkIds);
  const startEditingElement = useSelectionStore((s) => s.startEditingElement);
  const startEditingLink = useSelectionStore((s) => s.startEditingLink);
  const stopEditing = useSelectionStore((s) => s.stopEditing);

  // One selector per field: the viewport changes on every frame of a pan or
  // zoom, and subscribing to it would re-render the whole canvas each time.
  // Handlers read it with useViewStore.getState() when they need it.
  const setViewport = useViewStore((s) => s.setViewport);
  const filters = useViewStore((s) => s.filters);
  const hiddenElementIds = useViewStore((s) => s.hiddenElementIds);
  const hideElement = useViewStore((s) => s.hideElement);
  const hideElements = useViewStore((s) => s.hideElements);
  const showElement = useViewStore((s) => s.showElement);
  const showElements = useViewStore((s) => s.showElements);
  const requestFitView = useViewStore((s) => s.requestFitView);
  const requestViewportChange = useViewStore((s) => s.requestViewportChange);
  // Hidden by hand, or outside the filters when the user chose to hide them
  const viewHiddenIds = useHiddenElementIds();

  const activeTabId = useTabStore((s) => s.activeTabId);
  // The DataLake: the imported mass instead of the working graph (tabStore)
  const dataLake = useTabStore((s) => s.dataLake);
  const extraTabIds = useTabStore((s) => s.extraTabIds);
  const tabMemberSet = useTabStore((s) => s.memberSet);
  const tabExcludedSet = useTabStore((s) => s.excludedSet);
  const canvasTabs = useTabStore((s) => s.tabs);
  const addTabMembers = useTabStore((s) => s.addMembers);
  const removeTabMembers = useTabStore((s) => s.removeMembers);
  const excludeFromTab = useTabStore((s) => s.excludeFromTab);
  const getTabsForElement = useTabStore((s) => s.getTabsForElement);
  const setActiveTab = useTabStore((s) => s.setActiveTab);
  const createTab = useTabStore((s) => s.createTab);
  const saveTabViewport = useTabStore((s) => s.saveTabViewport);

  // Synchronous ghost computation — no useEffect delay
  const localGhostIds = useMemo(
    () => tabGhostIds(links, activeTabId, tabMemberSet, tabExcludedSet),
    [links, activeTabId, tabMemberSet, tabExcludedSet],
  );

  // Frozen viewport for edge culling — edges are NOT recalculated during pan/zoom.
  // React Flow already applies CSS transform during movement, so edges scale naturally.
  // We only recalculate edge visibility when movement stops (onMoveEnd).
  // Additionally, edges are hidden via CSS during movement to avoid Firefox SVG painting cost.
  // cullingViewport is a ref (not state) to avoid triggering a re-render on every move-end.
  // Edge recomputation is triggered via edgeVersion bump instead.
  const isViewportMovingRef = useRef(false);
  const cullingViewportRef = useRef(useViewStore.getState().viewport);
  const [isViewportMoving, setIsViewportMoving] = useState(false);
  // Clicked link with an end outside the view: its ends, where it was clicked
  const [linkTip, setLinkTip] = useState<{ linkId: string; x: number; y: number; toLeft: boolean } | null>(null);
  // Clicked merged line: its links, where it was clicked, to pick one alone
  const [bundleTip, setBundleTip] = useState<{ ids: string[]; items: BundleItem[]; x: number; y: number; toLeft: boolean } | null>(null);

  // Viewport when the current gesture began: a press on the pane starts a
  // gesture whose end React Flow reports later (150 ms with panOnScroll), so
  // a double-click arrives "while moving" though nothing moved.
  const moveStartViewportRef = useRef<{ x: number; y: number; zoom: number } | null>(null);
  const handleMoveStart = useCallback(() => {
    setLinkTip(null);
    setBundleTip(null);
    moveStartViewportRef.current = { ...liveViewportRef.current };
    isViewportMovingRef.current = true;
    setIsViewportMoving(true);
  }, []);
  /** A gesture in progress that has moved the view (pan or zoom). */
  const viewportReallyMoving = (): boolean => {
    if (!isViewportMovingRef.current) return false;
    const a = moveStartViewportRef.current;
    const b = liveViewportRef.current;
    return !a || a.x !== b.x || a.y !== b.y || a.zoom !== b.zoom;
  };

  const handleMoveEnd = useCallback(() => {
    isViewportMovingRef.current = false;
    setIsViewportMoving(false);
    // Leave the overview once the gesture is over, never during it
    const live = liveViewportRef.current;
    if (overviewActiveRef.current &&
        (live.zoom >= OVERVIEW_EXIT_ZOOM || countNodesInView(live, OVERVIEW_EXIT_VISIBLE) < OVERVIEW_EXIT_VISIBLE)) {
      setOverviewActive(false);
    }
    cullingViewportRef.current = useViewStore.getState().viewport;
    // Bump edgeVersion to trigger re-cull with the updated viewport
    setEdgeVersion(v => v + 1);
  }, [setOverviewActive]);

  const {
    highlightedElementIds: insightsHighlightedIds,
    findPaths,
    findAllPaths,
    clearHighlight,
  } = useInsightsStore(
    useShallow((s) => ({
      highlightedElementIds: s.highlightedElementIds,
      findPaths: s.findPaths,
      findAllPaths: s.findAllPaths,
      clearHighlight: s.clearHighlight,
    })),
  );
  // Links of the highlighted cycles, or of a path that followed link direction,
  // with the way each is walked (their dashes move)
  const cycleLinkFlow = useInsightsStore((s) => (
    s.highlightType === 'cycle' ? s.cycleLinkFlow
      : s.highlightType === 'path' && s.pathDirected ? s.pathLinkFlow
        : EMPTY_LINK_FLOW
  ));
  // Links of an undirected path: they glow, with no sense to show
  const undirectedPathFlow = useInsightsStore((s) => (
    s.highlightType === 'path' && !s.pathDirected ? s.pathLinkFlow : EMPTY_LINK_FLOW
  ));
  // ...and the bridge link a role sentence is about
  const roleLinkIds = useInsightsStore((s) => (s.highlightType === 'role' ? s.roleLinkIds : EMPTY_LINK_SET));
  const pathGlowLinks = useMemo(
    () => (roleLinkIds.size > 0 ? roleLinkIds : new Set(undirectedPathFlow.keys())),
    [undirectedPathFlow, roleLinkIds],
  );
  // Element picked in the cycle list: a stronger glow
  const focusedElementId = useInsightsStore((s) => (s.highlightType === 'cycle' || s.highlightType === 'role' ? s.focusedElementId : null));

  // Query store for ZNQuery canvas filter
  const queryFilterActive = useQueryStore((s) => s.isFilterActive);
  const queryMatchElementIds = useQueryStore((s) => s.matchingElementIds);
  const queryMatchLinkIds = useQueryStore((s) => s.matchingLinkIds);

  // Sync store for collaboration presence
  const { updateSelection, updateLinkSelection, updateDragging, updateEditing, updateEditingLink } = useSyncStore(useShallow((s) => ({ updateSelection: s.updateSelection, updateLinkSelection: s.updateLinkSelection, updateDragging: s.updateDragging, updateEditing: s.updateEditing, updateEditingLink: s.updateEditingLink })));
  const syncMode = useSyncStore((state) => state.mode);
  const remoteUsers = useSyncStore((state) => state.remoteUsers);

  // Pre-compute remote user presence per element/link (single subscription instead of n+m)
  // Structural comparison: returns same Map reference if content hasn't changed,
  // preventing unnecessary node/edge rebuilds when awareness fires for cursor moves
  const prevRemoteElementMapRef = useRef(new Map<string, RemoteUserPresence[]>());
  const remoteUsersByElement = useMemo(() => {
    if (!remoteUsers || remoteUsers.length === 0) {
      if (prevRemoteElementMapRef.current.size === 0) return prevRemoteElementMapRef.current;
      prevRemoteElementMapRef.current = new Map();
      return prevRemoteElementMapRef.current;
    }
    const map = new Map<string, RemoteUserPresence[]>();
    for (const user of remoteUsers) {
      const dragging = user.dragging || [];
      const selections = user.selection || [];
      const allIds = new Set([...dragging, ...selections]);
      for (const id of allIds) {
        const list = map.get(id) || [];
        list.push({
          name: user.name,
          color: user.color,
          isDragging: dragging.includes(id),
        });
        map.set(id, list);
      }
    }
    // Structural equality check: reuse previous reference if content is identical
    const prev = prevRemoteElementMapRef.current;
    if (map.size === prev.size) {
      let identical = true;
      for (const [id, users] of map) {
        const prevUsers = prev.get(id);
        if (!prevUsers || prevUsers.length !== users.length) { identical = false; break; }
        for (let i = 0; i < users.length; i++) {
          if (users[i].name !== prevUsers[i].name || users[i].color !== prevUsers[i].color || users[i].isDragging !== prevUsers[i].isDragging) {
            identical = false; break;
          }
        }
        if (!identical) break;
      }
      if (identical) return prev;
    }
    prevRemoteElementMapRef.current = map;
    return map;
  }, [remoteUsers]);

  const prevRemoteLinkMapRef = useRef(new Map<string, { name: string; color: string; isEditing?: boolean }[]>());
  const remoteUsersByLink = useMemo(() => {
    if (!remoteUsers || remoteUsers.length === 0) {
      if (prevRemoteLinkMapRef.current.size === 0) return prevRemoteLinkMapRef.current;
      prevRemoteLinkMapRef.current = new Map();
      return prevRemoteLinkMapRef.current;
    }
    const map = new Map<string, { name: string; color: string; isEditing?: boolean }[]>();
    for (const user of remoteUsers) {
      const linkSelections = user.linkSelection || [];
      const editingLink = user.editingLink;
      const allLinkIds = new Set([...linkSelections, ...(editingLink ? [editingLink] : [])]);
      for (const id of allLinkIds) {
        const list = map.get(id) || [];
        list.push({
          name: user.name,
          color: user.color,
          isEditing: editingLink === id,
        });
        map.set(id, list);
      }
    }
    // Structural equality check
    const prev = prevRemoteLinkMapRef.current;
    if (map.size === prev.size) {
      let identical = true;
      for (const [id, users] of map) {
        const prevUsers = prev.get(id);
        if (!prevUsers || prevUsers.length !== users.length) { identical = false; break; }
        for (let i = 0; i < users.length; i++) {
          if (users[i].name !== prevUsers[i].name || users[i].color !== prevUsers[i].color || users[i].isEditing !== prevUsers[i].isEditing) {
            identical = false; break;
          }
        }
        if (!identical) break;
      }
      if (identical) return prev;
    }
    prevRemoteLinkMapRef.current = map;
    return map;
  }, [remoteUsers]);

  // UI store for theme mode and canvas settings
  const pushMetadataImport = useUIStore((state) => state.pushMetadataImport);
  const setSidePanelTab = useUIStore((state) => state.setSidePanelTab);
  const themeMode = useUIStore((state) => state.themeMode);
  const snapToGrid = useUIStore((state) => state.snapToGrid);
  const showAlignGuides = useUIStore((state) => state.showAlignGuides);
  const gridSize = useUIStore((state) => state.gridSize);
  const toggleSnapToGrid = useUIStore((state) => state.toggleSnapToGrid);
  const toggleAlignGuides = useUIStore((state) => state.toggleAlignGuides);
  const showMinimap = useUIStore((state) => state.showMinimap);
  const toggleMinimap = useUIStore((state) => state.toggleMinimap);
  const showLegend = currentDossier?.options?.showLegend === true;
  const toggleLegend = useCallback(() => {
    if (!currentDossier) return;
    const options = { ...currentDossier.options, showLegend: !showLegend };
    useDossierStore.getState().updateDossier(currentDossier.id, { options }).catch(() => {});
  }, [currentDossier, showLegend]);

  // Import placement mode
  const importPlacementMode = useUIStore((state) => state.importPlacementMode);
  const importPlacementData = useUIStore((state) => state.importPlacementData);
  const exitImportPlacementMode = useUIStore((state) => state.exitImportPlacementMode);

  // Temporal navigator (same controls as the map): classify elements and links
  // at the selected instant or over the selected period. Display-only state
  // (viewStore.canvasTemporal), never synced; a saved view keeps it.
  const canvasTemporal = useViewStore((s) => s.canvasTemporal);
  const setCanvasTemporal = useViewStore((s) => s.setCanvasTemporal);
  // Date properties kept in the filters panel date the elements, as on the
  // timeline and the map
  const includedDateProperties = useViewStore((s) => s.filters.includedDateProperties);
  const excludedDateProperties = useViewStore((s) => s.filters.excludedDateProperties);
  const dateRangeProperties = useViewStore((s) => s.filters.dateRangeProperties);
  const keepDateProperty = useMemo(
    () => datePropertyRules({ includedDateProperties, excludedDateProperties, dateRangeProperties }),
    [includedDateProperties, excludedDateProperties, dateRangeProperties]
  );
  const temporalDates = useMemo(
    () => collectTemporalDates(elements, links, keepDateProperty),
    [elements, links, keepDateProperty]
  );
  const [isTemporalPlaying, setIsTemporalPlaying] = useState(false);
  const temporalClassification = useMemo(() => {
    if (!canvasTemporal.active || !canvasTemporal.date) return null;
    return computeCanvasTemporalClassification(elements, links, canvasTemporal.date, canvasTemporal.periodEnd, keepDateProperty);
  }, [canvasTemporal.active, canvasTemporal.date, canvasTemporal.periodEnd, elements, links, keepDateProperty]);

  const handleToggleTemporal = useCallback(() => {
    if (!canvasTemporal.active && temporalDates.length > 0) {
      setCanvasTemporal({ active: true, date: temporalDates[closestDateIndex(temporalDates, Date.now())] });
    } else {
      setCanvasTemporal({ active: false, date: null, periodEnd: null });
      setIsTemporalPlaying(false);
    }
  }, [canvasTemporal.active, temporalDates, setCanvasTemporal]);

  // Play every 800ms (same pace as the map): next date, or slide the period
  // one step keeping its width; stop at the end
  useEffect(() => {
    if (!isTemporalPlaying || temporalDates.length === 0) return;
    const interval = setInterval(() => {
      const { date, periodEnd } = useViewStore.getState().canvasTemporal;
      const next = date ? shiftNavigator(temporalDates, date, periodEnd, 1) : { start: temporalDates[0], periodEnd: null };
      if (!next) {
        setIsTemporalPlaying(false);
        return;
      }
      setCanvasTemporal({ date: next.start, periodEnd: next.periodEnd });
    }, 800);
    return () => clearInterval(interval);
  }, [isTemporalPlaying, temporalDates, setCanvasTemporal]);

  // Undated elements/links hidden by the cursor (stable references: the window moves often)
  const prevTemporalHiddenElementsRef = useRef(EMPTY_ID_SET);
  const temporalHiddenElementIds = useMemo(() => {
    const next = temporalClassification && !canvasTemporal.showUndated
      ? temporalClassification.undatedElementIds
      : EMPTY_ID_SET;
    prevTemporalHiddenElementsRef.current = reuseIfSameSet(prevTemporalHiddenElementsRef.current, next);
    return prevTemporalHiddenElementsRef.current;
  }, [temporalClassification, canvasTemporal.showUndated]);
  const prevTemporalHiddenLinksRef = useRef(EMPTY_ID_SET);
  // Dated links outside the instant/period are hidden (they appear and
  // disappear with the cursor); undated ones too unless shown greyed.
  const temporalHiddenLinkIds = useMemo(() => {
    const next = !temporalClassification
      ? EMPTY_ID_SET
      : canvasTemporal.showUndated
        ? temporalClassification.inactiveLinkIds
        : new Set([...temporalClassification.inactiveLinkIds, ...temporalClassification.undatedLinkIds]);
    prevTemporalHiddenLinksRef.current = reuseIfSameSet(prevTemporalHiddenLinksRef.current, next);
    return prevTemporalHiddenLinksRef.current;
  }, [temporalClassification, canvasTemporal.showUndated]);

  // Events shown under each active element: the most recent one, a count of
  // the others (period mode), and the full dated list (clickable popover).
  const prevTemporalEventSummariesRef = useRef(new Map<string, TemporalEventSummary>());
  const temporalEventSummaries = useMemo(() => {
    const next = new Map<string, TemporalEventSummary>();
    if (temporalClassification) {
      for (const [id, events] of temporalClassification.activeEventsByElement) {
        next.set(id, summarizeActiveEvents(events, i18n.language));
      }
    }
    // Keep previous summary objects when unchanged, so only nodes whose events
    // changed are rebuilt; keep the previous Map when nothing changed at all.
    const prev = prevTemporalEventSummariesRef.current;
    let changed = prev.size !== next.size;
    for (const [id, summary] of next) {
      const p = prev.get(id);
      if (p && sameEventSummary(p, summary)) {
        next.set(id, p);
      } else {
        changed = true;
      }
    }
    if (!changed) return prev;
    prevTemporalEventSummariesRef.current = next;
    return next;
  }, [temporalClassification, i18n.language]);

  // Calculate dimmed element IDs based on filters, focus, and insights highlighting
  // Stabilized: returns the same Set reference if contents haven't changed,
  // preventing unnecessary cascading to nodes and edges useMemos.
  const prevDimmedRef = useRef(new Set<string>());
  const tabFilterIds = useTabFilterIds();
  const dimmedElementIds = useMemo(() => {
    let newDimmed: Set<string>;

    // If insights highlighting is active, dim everything except highlighted elements
    if (insightsHighlightedIds.size > 0) {
      newDimmed = new Set<string>();
      elements.forEach((el) => {
        if (!insightsHighlightedIds.has(el.id)) {
          newDimmed.add(el.id);
        }
      });
    } else {
      // Otherwise use filter-based dimming
      newDimmed = getDimmedElementIds(elements, filters, hiddenElementIds, evaluationModel, tabFilterIds);
    }

    // ZNQuery canvas filter: dim elements not matching the query
    if (queryFilterActive && queryMatchElementIds.size > 0) {
      for (const el of elements) {
        if (!queryMatchElementIds.has(el.id)) {
          newDimmed.add(el.id);
        }
      }
    }

    // Temporal navigator: dated elements with nothing at the instant/period,
    // and undated ones when shown greyed (hidden otherwise, see visible filter)
    if (temporalClassification) {
      for (const id of temporalClassification.inactiveElementIds) newDimmed.add(id);
      if (canvasTemporal.showUndated) {
        for (const id of temporalClassification.undatedElementIds) newDimmed.add(id);
      }
    }

    // Stabilize reference: return previous Set if contents are identical
    const prev = prevDimmedRef.current;
    if (newDimmed.size === prev.size) {
      let same = true;
      for (const id of newDimmed) {
        if (!prev.has(id)) { same = false; break; }
      }
      if (same) return prev;
    }
    prevDimmedRef.current = newDimmed;
    return newDimmed;
  }, [elements, links, filters, hiddenElementIds, insightsHighlightedIds, queryFilterActive, queryMatchElementIds, evaluationModel, temporalClassification, canvasTemporal.showUndated, tabFilterIds]);

  // Emphasized (glow) element IDs: the positive "result set" of an active
  // narrowing — insights highlight, ZNQuery filter, or view filters. These are
  // the non-dimmed elements, so they pop with a glow instead of relying only on
  // the others being faded. Focus mode alone does not emphasize (navigational).
  const filtersActive = useViewStore((s) => s.hasActiveFilters());
  const prevEmphasizedRef = useRef(new Set<string>());
  const emphasizedElementIds = useMemo(() => {
    const narrowingActive =
      insightsHighlightedIds.size > 0 ||
      (queryFilterActive && queryMatchElementIds.size > 0) ||
      filtersActive;

    let next: Set<string>;
    if (temporalClassification) {
      // Canvas time cursor: glow on elements with an event inside the window
      next = new Set<string>();
      for (const id of temporalClassification.activeElementIds) {
        if (!dimmedElementIds.has(id)) next.add(id);
      }
    } else if (!narrowingActive) {
      next = new Set<string>();
    } else {
      next = new Set<string>();
      for (const el of elements) {
        if (!dimmedElementIds.has(el.id)) next.add(el.id);
      }
    }

    // Stabilize reference to avoid cascading re-renders when unchanged
    const prev = prevEmphasizedRef.current;
    if (next.size === prev.size) {
      let same = true;
      for (const id of next) {
        if (!prev.has(id)) { same = false; break; }
      }
      if (same) return prev;
    }
    prevEmphasizedRef.current = next;
    return next;
  }, [elements, dimmedElementIds, insightsHighlightedIds, queryFilterActive, queryMatchElementIds, filtersActive, temporalClassification]);

  // Pre-compute comment counts per element (O(c) instead of O(n*c))
  const commentCountMap = useMemo(() => {
    const map = new Map<string, number>();
    for (const c of comments) {
      if (!c.resolved && c.targetType === 'element') {
        map.set(c.targetId, (map.get(c.targetId) || 0) + 1);
      }
    }
    return map;
  }, [comments]);

  const assetMap = useMemo(() => {
    const map = new Map<string, string | null>();
    assets.forEach((asset) => {
      map.set(asset.id, asset.thumbnailDataUrl);
    });
    return map;
  }, [assets]);

  const handleElementResize = useCallback(
    (elementId: string, width: number, height: number, position?: { x: number; y: number }) => {
      const element = elementMap.get(elementId);
      if (element) {
        // Enlarged by its links: store the size it has without the option, and
        // the position that draws it where the resize left it (it grows around
        // its center)
        const drawn = scaledElementCacheRef.current.get(elementId);
        const factor = drawn && drawn.shown !== drawn.src && drawn.shown.visual.customWidth
          ? drawn.shown.visual.customWidth / computeElementDimensions(drawn.src.visual, drawn.src.label || '', drawn.hasImage).width
          : 1;
        const baseWidth = Math.round(width / factor);
        const baseHeight = Math.round(height / factor);
        updateElement(elementId, {
          visual: {
            customWidth: baseWidth,
            customHeight: baseHeight,
          },
        });
        if (factor !== 1 && drawn) {
          const topLeft = position ?? drawn.shown.position;
          updateElementPositions([{ id: elementId, position: { x: topLeft.x + (width - baseWidth) / 2, y: topLeft.y + (height - baseHeight) / 2 } }]);
        } else if (position) {
          // When resizing from non-bottom-right corners, NodeResizer changes the position
          updateElementPositions([{ id: elementId, position }]);
        }
        // Switch back from localNodes to store-derived nodes
        isDraggingRef.current = false;
      }
    },
    [elementMap, updateElement, updateElementPositions]
  );

  const handleElementLabelChange = useCallback(
    (elementId: string, newLabel: string) => {
      const element = elementMap.get(elementId);
      const oldLabel = element?.label ?? '';

      // Only track if label actually changed
      if (oldLabel !== newLabel) {
        pushAction({
          type: 'update-element',
          undo: { elementId, changes: { label: oldLabel } },
          redo: { elementId, changes: { label: newLabel } },
        });
      }

      updateElement(elementId, { label: newLabel });
    },
    [elementMap, updateElement, pushAction]
  );

  const handleLinkLabelChange = useCallback(
    (linkId: string, newLabel: string) => {
      const oldLink = links.find((l) => l.id === linkId);
      if (oldLink && oldLink.label !== newLabel) {
        pushAction({
          type: 'update-link',
          undo: { linkId, linkChanges: { label: oldLink.label } },
          redo: { linkId, linkChanges: { label: newLabel } },
        });
      }
      updateLink(linkId, { label: newLabel });
    },
    [links, updateLink, pushAction]
  );

  // Get display settings from dossier using specific selectors for reactivity
  const showConfidenceIndicator = useDossierStore(
    (state) => state.currentDossier?.settings?.showConfidenceIndicator ?? false
  );
  // Model whose badge is shown on nodes/edges, null when badges are off
  const confidenceDisplay = showConfidenceIndicator ? evaluationModel : null;
  const tagDisplayMode = useDossierStore(
    (state) => state.currentDossier?.settings?.tagDisplayMode ?? 'icons'
  );
  const tagDisplaySize = useDossierStore(
    (state) => state.currentDossier?.settings?.tagDisplaySize ?? 'small'
  );
  const showTagIcons = useDossierStore(
    (state) => state.currentDossier?.settings?.showTagIcons === true
  );
  // An element without an icon of its own shows its tag's (displayedIcon)
  const tagSets = useTagSetStore((state) => state.tagSets);
  const linkAnchorMode = useDossierStore(
    (state) => state.currentDossier?.settings?.linkAnchorMode ?? 'manual'
  );
  const linkCurveMode = useDossierStore(
    (state) => state.currentDossier?.settings?.linkCurveMode ?? 'curved'
  );
  const linkMultiplicity = useDossierStore(
    (state) => state.currentDossier?.settings?.linkMultiplicity ?? 'multiple'
  );
  const showLinkDates = useDossierStore((state) => state.currentDossier?.settings?.showLinkDates === true);
  const showLinkFiles = useDossierStore((state) => state.currentDossier?.settings?.showLinkFiles !== false);
  const displayedProperties = useMemo(
    () => currentDossier?.settings?.displayedProperties ?? [],
    [currentDossier?.settings?.displayedProperties]
  );

  // --- Stable callback refs (eliminates 500+ closure recreations per recalcul) ---
  const handleResizeRef = useRef(handleElementResize);
  const handleLabelChangeRef = useRef(handleElementLabelChange);
  const updateElementRef = useRef(updateElement);

  useEffect(() => {
    handleResizeRef.current = handleElementResize;
    handleLabelChangeRef.current = handleElementLabelChange;
    updateElementRef.current = updateElement;
  });

  const callbacksCache = useRef(new Map<string, {
    onResize: (w: number, h: number, pos?: { x: number; y: number }) => void;
    onLabelChange: (val: string) => void;
  }>());

  function getCallbacks(elementId: string, isAnnotation: boolean) {
    let cached = callbacksCache.current.get(elementId);
    if (!cached) {
      cached = {
        onResize: (w: number, h: number, pos?: { x: number; y: number }) => handleResizeRef.current(elementId, w, h, pos),
        onLabelChange: isAnnotation
          ? (val: string) => updateElementRef.current(elementId, { notes: val })
          : (val: string) => handleLabelChangeRef.current(elementId, val),
      };
      callbacksCache.current.set(elementId, cached);
    }
    return cached;
  }

  // Clean stale entries from callbacks cache when elements change
  useEffect(() => {
    const currentIds = new Set(elements.map(el => el.id));
    for (const id of callbacksCache.current.keys()) {
      if (!currentIds.has(id)) callbacksCache.current.delete(id);
    }
  }, [elements]);

  // --- Phase A: Node structures (depends on data only) ---
  // Incremental: only rebuild structures for elements whose reference changed.
  // When 1 element changes out of 3000, only 1 structure is rebuilt.
  type NodeStructure = { el: Element; thumbnail: string | null; isLoadingAsset: boolean; unresolvedCommentCount: number; badgeProperty: { value: string; type: string } | null; displayedPropertyValues: { key: string; value: string }[] };
  const prevElementsByIdRef = useRef(new Map<string, Element>());
  const nodeStructureCacheRef = useRef(new Map<string, NodeStructure>());

  // Track property display settings to invalidate cache when they change
  const prevBadgeKeyRef = useRef(filters.badgePropertyKey);
  const prevDisplayedPropsRef = useRef(displayedProperties);
  // Date property values are formatted in the UI language
  const propertyDateLocale = dateLocale(i18n.language);
  const prevPropertyDateLocaleRef = useRef(propertyDateLocale);

  // "Size by number of links" option: elements drawn larger, display only.
  // Scaled copies are cached so an element keeps the same object (and its
  // node is not rebuilt) until itself, its degree or its thumbnail changes.
  const sizeByDegree = currentDossier?.settings?.sizeByDegree === true;
  const degreeMap = useMemo(() => (sizeByDegree ? buildDegreeMap(links) : null), [sizeByDegree, links]);
  const scaledElementCacheRef = useRef(new Map<string, { src: Element; degree: number; hasImage: boolean; shown: Element }>());
  // React Flow (controlled mode) sends dimension changes via onNodesChange after ResizeObserver
  // measurement. We must persist these on our node objects so the MiniMap's nodeHasDimensions()
  // check passes. Without this, nodes never get `measured` set and the MiniMap is empty.
  // The overview layer draws from them too.
  const measuredDimensionsRef = useRef(new Map<string, { width: number; height: number }>());
  /** Stored position of an element from where its node is drawn (they differ when enlarged by its links). */
  const toStoredPosition = useCallback((id: string, drawnPosition: Position): Position => {
    const entry = scaledElementCacheRef.current.get(id);
    return entry && entry.shown !== entry.src ? storedPosition(entry.src, entry.shown, drawnPosition) : drawnPosition;
  }, []);

  const nodeStructures = useMemo(() => {
    const prevElements = prevElementsByIdRef.current;
    const cache = nodeStructureCacheRef.current;

    // Invalidate entire cache when property display settings change
    if (prevBadgeKeyRef.current !== filters.badgePropertyKey ||
        prevDisplayedPropsRef.current !== displayedProperties ||
        prevPropertyDateLocaleRef.current !== propertyDateLocale) {
      cache.clear();
      prevBadgeKeyRef.current = filters.badgePropertyKey;
      prevDisplayedPropsRef.current = displayedProperties;
      prevPropertyDateLocaleRef.current = propertyDateLocale;
    }

    const buildStructure = (el: Element): NodeStructure => {
      const firstAssetId = el.assetIds?.[0];
      const thumbnail = firstAssetId ? assetMap.get(firstAssetId) ?? null : null;
      const isLoadingAsset = Boolean(firstAssetId) && !assetMap.has(firstAssetId);
      const unresolvedCommentCount = commentCountMap.get(el.id) || 0;

      let badgeProperty: { value: string; type: string } | null = null;
      if (filters.badgePropertyKey) {
        const props = propertiesOf(el.properties, filters.badgePropertyKey);
        if (props.length > 0) {
          const valueStr = props.map((p) => formatPropertyValue(p.value, p.type, i18n.language, p.timeZone)).join(VALUES_SEPARATOR);
          badgeProperty = { value: valueStr, type: props[0].type || 'text' };
        }
      }

      const displayedPropertyValues = displayedProperties
        .map(key => {
          // Every value of the key (a merge may leave several)
          const props = propertiesOf(el.properties, key);
          if (props.length === 0) return null;
          const valueStr = props.map((p) => formatPropertyValue(p.value, p.type, i18n.language, p.timeZone)).join(VALUES_SEPARATOR);
          return { key, value: valueStr };
        })
        .filter((p): p is { key: string; value: string } => p !== null);

      return { el, thumbnail, isLoadingAsset, unresolvedCommentCount, badgeProperty, displayedPropertyValues };
    };

    // Tab filtering: on "Tous" all elements pass, on specific tab only members + ghosts
    // The DataLake draws the mass (MassLayer), not the working graph
    const filtered = dataLake ? [] : shownElements(elements, { viewHiddenIds, temporalHiddenElementIds, activeTabId, tabMemberSet, ghostIds: localGhostIds });
    const scaledCache = scaledElementCacheRef.current;
    // A node whose drawn size changes with the option keeps its last measured
    // size until React Flow measures it again, which never happens while the
    // overview layer draws the canvas: drop it, the size is then computed.
    const sizeOf = (el: Element) => `${el.visual.customWidth ?? ''}x${el.visual.customHeight ?? ''}`;
    let visible = filtered;
    if (degreeMap) {
      const nextScaled = new Map<string, { src: Element; degree: number; hasImage: boolean; shown: Element }>();
      visible = filtered.map((el) => {
        const degree = degreeMap.get(el.id) ?? 0;
        const firstAssetId = el.assetIds?.[0];
        // Drawn as its icon: the footprint of an image
        const hasImage = (Boolean(firstAssetId && assetMap.get(firstAssetId)) && el.visual.hideMedia !== true) || displayedIcon(el, showTagIcons) !== null;
        const prev = scaledCache.get(el.id);
        let entry = prev;
        if (!prev || prev.src !== el || prev.degree !== degree || prev.hasImage !== hasImage) {
          entry = { src: el, degree, hasImage, shown: scaleByDegree(el, degree, hasImage) };
          if (sizeOf(entry.shown) !== sizeOf(prev?.shown ?? el)) measuredDimensionsRef.current.delete(el.id);
        }
        nextScaled.set(el.id, entry!);
        return entry!.shown;
      });
      scaledElementCacheRef.current = nextScaled;
    } else if (scaledCache.size > 0) {
      for (const [id, entry] of scaledCache) {
        if (entry.shown !== entry.src) measuredDimensionsRef.current.delete(id);
      }
      scaledElementCacheRef.current = new Map();
    }

    const result = visible.map(el => {
      // Reuse cached structure only when nothing affecting its output has changed.
      // Important: asset thumbnail availability can flip mid-session when chunks
      // finish arriving over a low-bandwidth link, so we must compare it too.
      const cached = cache.get(el.id);
      const firstAssetId = el.assetIds?.[0];
      const currentThumbnail = firstAssetId ? assetMap.get(firstAssetId) ?? null : null;
      const currentIsLoadingAsset = Boolean(firstAssetId) && !assetMap.has(firstAssetId);
      if (cached && prevElements.get(el.id) === el &&
          cached.unresolvedCommentCount === (commentCountMap.get(el.id) || 0) &&
          cached.thumbnail === currentThumbnail &&
          cached.isLoadingAsset === currentIsLoadingAsset) {
        return cached;
      }
      const ns = buildStructure(el);
      cache.set(el.id, ns);
      return ns;
    });

    const newPrev = new Map<string, Element>();
    for (const el of visible) newPrev.set(el.id, el);
    prevElementsByIdRef.current = newPrev;

    // Clean removed elements from cache
    for (const id of cache.keys()) {
      if (!newPrev.has(id)) cache.delete(id);
    }

    return result;
  }, [elements, degreeMap, viewHiddenIds, temporalHiddenElementIds, assetMap, commentCountMap, filters.badgePropertyKey, displayedProperties, propertyDateLocale, activeTabId, tabMemberSet, localGhostIds, dataLake, showTagIcons, tagSets]);

  // --- Measured dimensions cache ---
  // --- Phase B: Final node assembly (incremental patching for performance) ---
  // Instead of rebuilding ALL nodes on every visual change (selection, dimming, remote presence),
  // we only rebuild nodes whose visual state actually changed. Unchanged nodes keep the same
  // object reference, so React.memo (arePropsEqual) skips re-rendering them entirely.
  const prevNodesRef = useRef<Node[]>([]);
  const prevNodeStructuresByIdRef = useRef(new Map<string, typeof nodeStructures[number]>());
  const prevNodesByIdRef = useRef(new Map<string, Node>());
  const prevSelectedIdsRef = useRef(selectedElementIds);
  const prevDimmedIdsRef = useRef(dimmedElementIds);
  const prevHighlightedIdsRef = useRef(emphasizedElementIds);
  const prevEditingIdRef = useRef(editingElementId);
  const prevRemoteUsersRef = useRef(remoteUsersByElement);
  const prevShowConfRef = useRef(confidenceDisplay);
  const prevTagModeRef = useRef(tagDisplayMode);
  const prevTagSizeRef = useRef(tagDisplaySize);
  const prevTagIconsRef = useRef(showTagIcons);
  const prevThemeRef = useRef(themeMode);
  const prevTabMemberSetRef = useRef(tabMemberSet);
  const prevActiveTabIdRef = useRef(activeTabId);
  const prevEventSummariesRef = useRef(temporalEventSummaries);
  const prevFocusedIdRef = useRef(focusedElementId);

  // Which nodes carry at least one link. Stable: it depends on the links
  // themselves, not on the viewport, so panning never invalidates it.
  const linkedNodeIds = useMemo(() => {
    const ids = new Set<string>();
    for (const lk of links) {
      ids.add(lk.fromId);
      ids.add(lk.toId);
    }
    return ids;
  }, [links]);

  const builtNodes = useMemo(() => {
    // Switching tab is not a global change: only the nodes whose ghost status
    // changes are rebuilt (see the ghost status diff below)
    const globalSettingsChanged =
      prevShowConfRef.current !== confidenceDisplay ||
      prevTagModeRef.current !== tagDisplayMode ||
      prevTagSizeRef.current !== tagDisplaySize ||
      prevTagIconsRef.current !== showTagIcons ||
      prevThemeRef.current !== themeMode;

    const buildNode = (ns: typeof nodeStructures[number]) => {
      const callbacks = getCallbacks(ns.el.id, Boolean(ns.el.isAnnotation));
      const isGhostNode = activeTabId !== null && !tabMemberSet.has(ns.el.id);
      // Ghost elements that are children of a group have relative positions
      // but their parent group may not be visible on this tab. Convert to absolute.
      const el = isGhostNode && ns.el.parentGroupId
        ? { ...ns.el, position: resolveAbsolutePosition(ns.el, elementMap) }
        : ns.el;
      const node = elementToNode(
        el,
        selectedElementIds.has(ns.el.id),
        dimmedElementIds.has(ns.el.id),
        ns.thumbnail,
        callbacks.onResize,
        editingElementId === ns.el.id,
        remoteUsersByElement.get(ns.el.id),
        callbacks.onLabelChange,
        stopEditing,
        ns.unresolvedCommentCount,
        ns.isLoadingAsset,
        ns.badgeProperty,
        confidenceDisplay,
        ns.displayedPropertyValues,
        tagDisplayMode,
        tagDisplaySize,
        themeMode,
        isGhostNode,
        emphasizedElementIds.has(ns.el.id),
        linkedNodeIds.has(ns.el.id),
        temporalEventSummaries.get(ns.el.id),
        focusedElementId === ns.el.id,
        showTagIcons,
      );
      // Restore measured dimensions so React Flow's MiniMap nodeHasDimensions() returns true
      const dims = measuredDimensionsRef.current.get(ns.el.id);
      if (dims) {
        (node as any).measured = dims;
      }
      return node;
    };

    // Full rebuild on first render or global settings change (theme, tag mode, etc.)
    if (globalSettingsChanged || prevNodesRef.current.length === 0) {
      const result = nodeStructures.map(buildNode)
        .sort((a, b) => {
          if (a.type === 'groupFrame' && b.type !== 'groupFrame') return -1;
          if (a.type !== 'groupFrame' && b.type === 'groupFrame') return 1;
          return 0;
        });
      prevNodesRef.current = result;
      const newStructMap = new Map<string, typeof nodeStructures[number]>();
      const newNodeMap = new Map<string, Node>();
      for (let i = 0; i < nodeStructures.length; i++) {
        newStructMap.set(nodeStructures[i].el.id, nodeStructures[i]);
        newNodeMap.set(result[i].id, result[i]);
      }
      prevNodeStructuresByIdRef.current = newStructMap;
      prevNodesByIdRef.current = newNodeMap;
      prevSelectedIdsRef.current = selectedElementIds;
      prevDimmedIdsRef.current = dimmedElementIds;
      prevHighlightedIdsRef.current = emphasizedElementIds;
      prevEventSummariesRef.current = temporalEventSummaries;
      prevFocusedIdRef.current = focusedElementId;
      prevEditingIdRef.current = editingElementId;
      prevRemoteUsersRef.current = remoteUsersByElement;
      prevShowConfRef.current = confidenceDisplay;
      prevTagModeRef.current = tagDisplayMode;
      prevTagSizeRef.current = tagDisplaySize;
      prevTagIconsRef.current = showTagIcons;
      prevThemeRef.current = themeMode;
      prevTabMemberSetRef.current = tabMemberSet;
      prevActiveTabIdRef.current = activeTabId;
      return result;
    }

    // Incremental: identify which nodes need rebuilding
    const needsRebuild = new Set<string>();
    const structMap = prevNodeStructuresByIdRef.current;
    const nodeMap = prevNodesByIdRef.current;

    // Structure diff + update refs in single pass
    // Also collect changed structures for lookup during patching
    const changedStructures = new Map<string, typeof nodeStructures[number]>();
    for (const ns of nodeStructures) {
      if (structMap.get(ns.el.id) !== ns) {
        needsRebuild.add(ns.el.id);
        changedStructures.set(ns.el.id, ns);
      }
      structMap.set(ns.el.id, ns); // Mutate ref in place
    }

    if (prevSelectedIdsRef.current !== selectedElementIds) {
      for (const id of selectedElementIds) {
        if (!prevSelectedIdsRef.current.has(id)) needsRebuild.add(id);
      }
      for (const id of prevSelectedIdsRef.current) {
        if (!selectedElementIds.has(id)) needsRebuild.add(id);
      }
    }

    // Dimmed diff (often skipped: dimmedElementIds is now reference-stable)
    if (prevDimmedIdsRef.current !== dimmedElementIds) {
      for (const id of dimmedElementIds) {
        if (!prevDimmedIdsRef.current.has(id)) needsRebuild.add(id);
      }
      for (const id of prevDimmedIdsRef.current) {
        if (!dimmedElementIds.has(id)) needsRebuild.add(id);
      }
    }

    // Emphasis diff (glow): rebuild nodes entering/leaving the result set
    if (prevHighlightedIdsRef.current !== emphasizedElementIds) {
      for (const id of emphasizedElementIds) {
        if (!prevHighlightedIdsRef.current.has(id)) needsRebuild.add(id);
      }
      for (const id of prevHighlightedIdsRef.current) {
        if (!emphasizedElementIds.has(id)) needsRebuild.add(id);
      }
    }

    // Temporal navigator event summary diff (summaries are recreated only when
    // their content changes, so reference inequality means a visual change)
    if (prevEventSummariesRef.current !== temporalEventSummaries) {
      for (const [id, summary] of temporalEventSummaries) {
        if (prevEventSummariesRef.current.get(id) !== summary) needsRebuild.add(id);
      }
      for (const id of prevEventSummariesRef.current.keys()) {
        if (!temporalEventSummaries.has(id)) needsRebuild.add(id);
      }
    }

    // Focus diff (element picked in the cycle list)
    if (prevFocusedIdRef.current !== focusedElementId) {
      if (prevFocusedIdRef.current) needsRebuild.add(prevFocusedIdRef.current);
      if (focusedElementId) needsRebuild.add(focusedElementId);
    }

    if (prevEditingIdRef.current !== editingElementId) {
      if (prevEditingIdRef.current) needsRebuild.add(prevEditingIdRef.current);
      if (editingElementId) needsRebuild.add(editingElementId);
    }

    if (prevRemoteUsersRef.current !== remoteUsersByElement) {
      const allRemoteIds = new Set([
        ...remoteUsersByElement.keys(),
        ...prevRemoteUsersRef.current.keys(),
      ]);
      for (const id of allRemoteIds) {
        if (remoteUsersByElement.get(id) !== prevRemoteUsersRef.current.get(id)) {
          needsRebuild.add(id);
        }
      }
    }

    // Ghost status diff: a node is a ghost inside a tab when it is not a
    // member. Switching tab (or to "All", where nothing is a ghost) rebuilds
    // only the nodes whose status changes.
    if (prevTabMemberSetRef.current !== tabMemberSet || prevActiveTabIdRef.current !== activeTabId) {
      const prevTab = prevActiveTabIdRef.current;
      const prevMembers = prevTabMemberSetRef.current;
      for (const ns of nodeStructures) {
        const wasGhost = prevTab !== null && !prevMembers.has(ns.el.id);
        const isGhost = activeTabId !== null && !tabMemberSet.has(ns.el.id);
        if (wasGhost !== isGhost) needsRebuild.add(ns.el.id);
      }
    }

    prevSelectedIdsRef.current = selectedElementIds;
    prevDimmedIdsRef.current = dimmedElementIds;
    prevHighlightedIdsRef.current = emphasizedElementIds;
    prevEventSummariesRef.current = temporalEventSummaries;
    prevFocusedIdRef.current = focusedElementId;
    prevEditingIdRef.current = editingElementId;
    prevRemoteUsersRef.current = remoteUsersByElement;
    prevTabMemberSetRef.current = tabMemberSet;
    prevActiveTabIdRef.current = activeTabId;

    // Detect additions/removals by comparing count
    const hasAdditionsOrRemovals = nodeStructures.length !== prevNodesRef.current.length;

    if (hasAdditionsOrRemovals) {
      // Rebuild array structure but reuse unchanged node objects
      const result = nodeStructures.map(ns => {
        if (!needsRebuild.has(ns.el.id)) {
          const existing = nodeMap.get(ns.el.id);
          if (existing) return existing;
        }
        const newNode = buildNode(ns);
        nodeMap.set(ns.el.id, newNode); // Mutate ref in place
        return newNode;
      }).sort((a, b) => {
        if (a.type === 'groupFrame' && b.type !== 'groupFrame') return -1;
        if (a.type !== 'groupFrame' && b.type === 'groupFrame') return 1;
        return 0;
      });

      // Clean removed elements from structMap/nodeMap
      if (nodeStructures.length < prevNodesRef.current.length) {
        const currentIds = new Set(nodeStructures.map(ns => ns.el.id));
        for (const id of nodeMap.keys()) {
          if (!currentIds.has(id)) { nodeMap.delete(id); structMap.delete(id); }
        }
      }

      prevNodesRef.current = result;
      return result;
    }

    // No additions/removals: early exit when nothing changed
    if (needsRebuild.size === 0) {
      return prevNodesRef.current;
    }

    // Patch only affected nodes — unchanged nodes keep same object reference
    const result = prevNodesRef.current.map(node => {
      if (!needsRebuild.has(node.id)) return node; // Same reference = React.memo skip
      const ns = changedStructures.get(node.id) ?? structMap.get(node.id);
      if (!ns) return node;
      const newNode = buildNode(ns);
      nodeMap.set(node.id, newNode); // Mutate ref in place
      return newNode;
    });

    prevNodesRef.current = result;
    return result;
  }, [nodeStructures, selectedElementIds, dimmedElementIds, emphasizedElementIds, temporalEventSummaries, focusedElementId, editingElementId, stopEditing, confidenceDisplay, tagDisplayMode, tagDisplaySize, showTagIcons, themeMode, remoteUsersByElement, activeTabId, tabMemberSet, elementMap, linkedNodeIds]);
  // A group not drawn (deleted, or hidden by a filter): its elements on their
  // own. A group in another one comes after it, whatever changed since.
  const nodes = useMemo(
    () => parentsFirst(detachOrphanNodes(builtNodes, (id) => {
      const group = elementMap.get(id);
      return group && resolveAbsolutePosition(group, elementMap);
    })),
    [builtNodes, elementMap],
  );

  // A dossier opens framed on its graph. When the nodes arrive after that
  // framing (a large dossier still loading) and none is in view, it is framed
  // again. Checked once per dossier, its nodes loaded.
  const viewCheckedRef = useRef<string | null>(null);
  useEffect(() => {
    const dossierId = currentDossier?.id;
    if (!dossierId || viewCheckedRef.current === dossierId || nodes.length === 0) return;
    viewCheckedRef.current = dossierId;
    const view = useViewStore.getState();
    if (view.pendingFitView || view.pendingViewport) return;
    const bounds = reactFlowWrapper.current?.getBoundingClientRect();
    if (!bounds?.width || !bounds.height) return;
    if (!anyNodeInView(nodes, view.viewport, bounds.width, bounds.height)) requestFitView();
  }, [currentDossier?.id, nodes, requestFitView]);

  // Collaboration presence: what this user selects and edits
  useEffect(() => {
    const selectedIds = Array.from(selectedElementIds);
    updateSelection(selectedIds);
  }, [selectedElementIds, updateSelection]);

  useEffect(() => {
    updateEditing(editingElementId);
  }, [editingElementId, updateEditing]);

  useEffect(() => {
    const selectedIds = Array.from(selectedLinkIds);
    updateLinkSelection(selectedIds);
  }, [selectedLinkIds, updateLinkSelection]);

  useEffect(() => {
    updateEditingLink(editingLinkId);
  }, [editingLinkId, updateEditingLink]);

  // Handle curve offset change for edge dragging (2D offset), stored for the current route style
  const handleCurveOffsetChange = useCallback(
    (linkId: string, offset: { x: number; y: number }) => {
      updateLink(linkId, linkCurveMode === 'orthogonal' ? { orthogonalOffset: offset } : { curveOffset: offset });
    },
    [updateLink, linkCurveMode]
  );

  // Right-angle route drawn by hand: saved with undo. Its ends stay on the sides it was drawn
  // from (auto anchors would turn them as nodes move and undo the drawing).
  // Links of the selection (selected, or between two selected elements) with a route drawn by hand
  const selectionRoutedLinks = useMemo(() => {
    const drawn = (l: Link) => {
      const fields = routeFields(l);
      return !!fields.orthogonalRoute || !!fields.bendPoints?.length
        || (!!fields.orthogonalOffset && (fields.orthogonalOffset.x !== 0 || fields.orthogonalOffset.y !== 0))
        || fields.curveOffset.x !== 0 || fields.curveOffset.y !== 0;
    };
    return links.filter((l) => drawn(l)
      && (selectedLinkIds.has(l.id) || (selectedElementIds.has(l.fromId) && selectedElementIds.has(l.toId))));
  }, [links, selectedLinkIds, selectedElementIds]);

  // Every route drawn by hand on those links back to automatic, in one undo step
  const handleResetSelectionRoutes = useCallback(() => {
    if (selectionRoutedLinks.length === 0) return;
    const ids = selectionRoutedLinks.map((l) => l.id);
    pushAction({
      type: 'update-bulk',
      undo: { bulkLinks: selectionRoutedLinks.map((l) => ({ id: l.id, changes: routeFields(l) })) },
      redo: { bulkCalls: [{ kind: 'links', ids, changes: CLEARED_ROUTE }] },
    });
    useDossierStore.getState().updateLinks(ids, CLEARED_ROUTE);
  }, [selectionRoutedLinks, pushAction]);

  const handleOrthogonalRouteChange = useCallback(
    (linkId: string, route: OrthogonalRoute, handles: RouteHandles) => {
      const link = linkMap.get(linkId);
      if (!link) return;
      const pinAnchors = (link.anchorMode ?? linkAnchorMode) === 'auto';
      const changes = {
        orthogonalRoute: route,
        ...(pinAnchors ? { anchorMode: 'manual' as const, ...handles } : {}),
      };
      const previous = {
        orthogonalRoute: link.orthogonalRoute ?? null,
        ...(pinAnchors
          ? { anchorMode: link.anchorMode ?? null, sourceHandle: link.sourceHandle ?? null, targetHandle: link.targetHandle ?? null }
          : {}),
      };
      updateLink(linkId, changes);
      pushAction({
        type: 'update-link',
        undo: { linkId, linkChanges: previous },
        redo: { linkId, linkChanges: changes },
      });
    },
    [linkMap, linkAnchorMode, updateLink, pushAction]
  );

  // Bend points of a straight link: saved with undo, ends pinned for the same reason
  const handleBendPointsChange = useCallback(
    (linkId: string, points: Point[] | null, handles: RouteHandles) => {
      const link = linkMap.get(linkId);
      if (!link) return;
      const pinAnchors = (link.anchorMode ?? linkAnchorMode) === 'auto' && points !== null;
      const changes = {
        bendPoints: points,
        ...(pinAnchors ? { anchorMode: 'manual' as const, ...handles } : {}),
      };
      const previous = {
        bendPoints: link.bendPoints ?? null,
        ...(pinAnchors
          ? { anchorMode: link.anchorMode ?? null, sourceHandle: link.sourceHandle ?? null, targetHandle: link.targetHandle ?? null }
          : {}),
      };
      updateLink(linkId, changes);
      pushAction({
        type: 'update-link',
        undo: { linkId, linkChanges: previous },
        redo: { linkId, linkChanges: changes },
      });
    },
    [linkMap, linkAnchorMode, updateLink, pushAction]
  );

  // --- Stable edge callback refs (eliminates closure recreations per edge recalc) ---
  const handleLinkLabelChangeRef = useRef(handleLinkLabelChange);
  const handleCurveOffsetChangeRef = useRef(handleCurveOffsetChange);
  const handleOrthogonalRouteChangeRef = useRef(handleOrthogonalRouteChange);
  const handleBendPointsChangeRef = useRef(handleBendPointsChange);

  useEffect(() => {
    handleLinkLabelChangeRef.current = handleLinkLabelChange;
    handleCurveOffsetChangeRef.current = handleCurveOffsetChange;
    handleOrthogonalRouteChangeRef.current = handleOrthogonalRouteChange;
    handleBendPointsChangeRef.current = handleBendPointsChange;
  });

  const edgeCallbacksCache = useRef(new Map<string, {
    onLabelChange: (newLabel: string) => void;
    onCurveOffsetChange: (offset: { x: number; y: number }) => void;
    onOrthogonalRouteChange: (route: OrthogonalRoute, handles: RouteHandles) => void;
    onBendPointsChange: (points: Point[] | null, handles: RouteHandles) => void;
  }>());

  function getEdgeCallbacks(linkId: string) {
    let cached = edgeCallbacksCache.current.get(linkId);
    if (!cached) {
      cached = {
        onLabelChange: (newLabel: string) => handleLinkLabelChangeRef.current(linkId, newLabel),
        onCurveOffsetChange: (offset: { x: number; y: number }) => handleCurveOffsetChangeRef.current(linkId, offset),
        onOrthogonalRouteChange: (route: OrthogonalRoute, handles: RouteHandles) =>
          handleOrthogonalRouteChangeRef.current(linkId, route, handles),
        onBendPointsChange: (points: Point[] | null, handles: RouteHandles) =>
          handleBendPointsChangeRef.current(linkId, points, handles),
      };
      edgeCallbacksCache.current.set(linkId, cached);
    }
    return cached;
  }

  // Clean stale entries from edge callbacks cache when links change
  useEffect(() => {
    const currentIds = new Set(links.map(l => l.id));
    for (const id of edgeCallbacksCache.current.keys()) {
      if (!currentIds.has(id)) edgeCallbacksCache.current.delete(id);
    }
  }, [links]);

  // Dragging state refs (no state to avoid re-renders during drag)
  const isDraggingRef = useRef(false);
  const lastElementCreatedAtRef = useRef(0);
  const draggingNodeIdsRef = useRef<Set<string>>(new Set());
  const isHandlingSelectionRef = useRef(false);

  // Ref for sync mode - used inside handleNodesChange without adding it as dependency
  const syncModeRef = useRef(syncMode);
  syncModeRef.current = syncMode;

  // Local nodes state for smooth drag - ReactFlow controls this during drag
  const [localNodes, setLocalNodes] = useState<Node[]>(nodes);

  // Ref to access latest nodes from store in handleNodesChange without adding as dep
  const nodesRef = useRef(nodes);
  nodesRef.current = nodes;

  // Alignment guides: drawn from the dragged node's position
  const [draggedNodeInfo, setDraggedNodeInfo] = useState<{ id: string; position: { x: number; y: number } } | null>(null);
  const lastGuideUpdateRef = useRef<number>(0);
  const GUIDE_THROTTLE_MS = 100;

  // Use store-derived nodes when not dragging (avoids double render),
  // local nodes during drag for smooth visual updates
  const displayNodes = isDraggingRef.current ? localNodes : nodes;

  // Many nodes leaving at once (switching to a smaller tab): React Flow drops
  // them from its store before their components unmount, and each still
  // subscribed component then reads a missing node and throws, an error React
  // swallows. At 10 000 nodes that is most of a second. So they leave in two
  // renders: first kept but hidden (unmounted cleanly), then removed. Nodes
  // arriving wait for the second render too: placed among thousands of
  // siblings being removed, each insertion scans them.
  const RETIRE_IN_TWO_STEPS = 500;
  const lastFlowNodesRef = useRef<Node[]>([]);
  const overviewNodeCacheRef = useRef(new WeakMap<Node, Node>());
  const hiddenCopy = (n: Node, dark: boolean, unnamed: string): Node => {
    const cache = overviewNodeCacheRef.current;
    let hidden = cache.get(n);
    if (!hidden) {
      const size = nodeFootprint(n, dark, unnamed);
      hidden = { ...n, hidden: true, selected: false, draggable: false, initialWidth: size.width, initialHeight: size.height };
      cache.set(n, hidden);
    }
    return hidden;
  };
  // Entering the overview mid-gesture: React Flow applies the new zoom at
  // once but gets the hidden nodes only a render later (its nodes prop is
  // synced in an effect). For that one frame it would show the far-out view
  // with every node visible and mount thousands of them, a blank canvas for
  // seconds. So the hidden nodes go straight into its store first. Same
  // cached copies as the render that follows.
  const flowStoreRef = useRef<FlowStoreApi | null>(null);
  const hideAllFlowNodesNow = () => {
    const store = flowStoreRef.current;
    if (!store) return;
    const dark = themeMode === 'dark';
    const unnamed = t('empty.unnamed');
    store.getState().setNodes(lastFlowNodesRef.current.map((n) => (n.hidden ? n : hiddenCopy(n, dark, unnamed))));
  };
  const hideAllFlowNodesNowRef = useRef(hideAllFlowNodesNow);
  hideAllFlowNodesNowRef.current = hideAllFlowNodesNow;
  const sizedNodeCacheRef = useRef(new WeakMap<Node, { node: Node; measured: boolean }>());
  const [retireTick, setRetireTick] = useState(0);
  const { nodes: flowNodes, retiring } = useMemo(() => {
    const last = lastFlowNodesRef.current;
    let result = displayNodes;
    let retiring = false;
    // Cheap guard first: only a large drop in count can hide a large exit.
    if (displayNodes.length + RETIRE_IN_TWO_STEPS <= last.length) {
      const kept = new Set(displayNodes.map((n) => n.id));
      const leaving: Node[] = [];
      for (const n of last) {
        if (!n.hidden && !kept.has(n.id)) leaving.push({ ...n, hidden: true, selected: false });
      }
      if (leaving.length >= RETIRE_IN_TWO_STEPS) {
        // Same order as before for the nodes that stay: a reordered node is
        // moved in the DOM, and each move scans its siblings.
        const next = new Map(displayNodes.map((n) => [n.id, n]));
        const leavingById = new Map(leaving.map((n) => [n.id, n]));
        result = last.flatMap((n) => next.get(n.id) ?? leavingById.get(n.id) ?? []);
        retiring = true;
      }
    }
    // With the overview layer, React Flow must never mount a node only because
    // it was not measured (its forced initial render): after the overview, or
    // on a dossier opened zoomed out, that is thousands of full nodes at once
    // and a blank canvas for seconds. React Flow drops a node's handles when
    // the object it gets has no `measured`, so a node measured before gets its
    // size back; one never measured gets an estimated size and handles, and is
    // measured for real once on screen.
    const dark = themeMode === 'dark';
    const unnamed = t('empty.unnamed');
    if (overviewEnabled) {
      const sizedCache = sizedNodeCacheRef.current;
      result = result.map((n) => {
        const dims = measuredDimensionsRef.current.get(n.id);
        const cached = sizedCache.get(n);
        if (cached && cached.measured === Boolean(dims)) return cached.node;
        let sized: Node;
        if (dims) {
          sized = n.measured ? n : { ...n, measured: dims };
        } else {
          const size = nodeFootprint(n, dark, unnamed);
          const shape = (n.data as { element?: Element }).element?.visual.shape;
          // `measured` too: React Flow holds fitView back until every shown
          // node has one, then runs it late, at the next real measurement
          sized = {
            ...n,
            measured: size,
            initialWidth: size.width,
            initialHeight: size.height,
            handles: estimateHandles(n.type, shape, size.width, size.height),
          };
        }
        sizedCache.set(n, { node: sized, measured: Boolean(dims) });
        return sized;
      });
    }

    // Overview: every node stays in React Flow (keeping its measured size and
    // handles) but hidden, so none is mounted. An empty array would remount
    // them all on the way back. Cached per node: unchanged nodes keep their copy.
    if (overviewActive) {
      result = result.map((n) => hiddenCopy(n, dark, unnamed));
    }
    lastFlowNodesRef.current = result;
    return { nodes: result, retiring };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [displayNodes, retireTick, overviewActive, overviewEnabled]);
  // Explicit flag: with the overview layer the nodes are always a new array
  // (sized copies), and comparing identities re-rendered the canvas every frame
  const hasRetiringNodes = !overviewActive && retiring;
  useEffect(() => {
    if (!hasRetiringNodes) return;
    const id = requestAnimationFrame(() => setRetireTick((t) => t + 1));
    return () => cancelAnimationFrame(id);
  }, [hasRetiringNodes, flowNodes]);

  // Track node positions in a ref (updated every frame, but doesn't trigger re-renders)
  const nodePositionsRef = useRef(new Map<string, Position>());
  /** Displayed nodes whose corner lies in a viewport (with a margin), counted up to `cap`. */
  function countNodesInView(v: { x: number; y: number; zoom: number }, cap: number): number {
    const flow = flowStoreRef.current?.getState();
    if (!flow || v.zoom <= 0) return 0;
    const margin = 100;
    const x0 = -v.x / v.zoom - margin, y0 = -v.y / v.zoom - margin;
    const x1 = (flow.width - v.x) / v.zoom, y1 = (flow.height - v.y) / v.zoom;
    let count = 0;
    for (const p of nodePositionsRef.current.values()) {
      if (p.x >= x0 && p.x <= x1 && p.y >= y0 && p.y <= y1 && ++count >= cap) break;
    }
    return count;
  }
  const linkVisualContext: LinkVisualContext = useMemo(() => ({
    selectedLinkIds,
    dimmedElementIds,
    emphasizedElementCount: emphasizedElementIds.size,
    queryFilterActive,
    queryMatchLinkIds,
    temporal: temporalClassification,
    showUndated: canvasTemporal.showUndated,
    flowLinks: cycleLinkFlow,
    glowLinks: pathGlowLinks,
  }), [selectedLinkIds, dimmedElementIds, emphasizedElementIds, queryFilterActive, queryMatchLinkIds, temporalClassification, canvasTemporal.showUndated, cycleLinkFlow, pathGlowLinks]);

  // Version counter to trigger edge recomputation on drag-end / structural changes
  const [edgeVersion, setEdgeVersion] = useState(0);
  const edgeVersionTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const { allEdges, edges } = useCanvasEdges({
    edgeVersion,
    setEdgeVersion,
    edgeVersionTimerRef,
    links,
    displayNodes,
    nodePositionsRef,
    isDraggingRef,
    isViewportMovingRef,
    cullingViewportRef,
    wrapperSize,
    overviewActive,
    isLowDetail,
    linkVisualContext,
    temporalHiddenLinkIds,
    viewHiddenIds,
    selectedLinkIds,
    selectedElementIds,
    dimmedElementIds,
    emphasizedElementIds,
    cycleLinkFlow,
    pathGlowLinks,
    queryFilterActive,
    queryMatchLinkIds,
    temporalClassification,
    showUndated: canvasTemporal.showUndated,
    linkAnchorMode,
    linkCurveMode,
    linkMultiplicity,
    confidenceDisplay,
    propertyDateLocale,
    language: i18n.language,
    displayedProperties,
    showLinkDates,
    showLinkFiles,
    editingLinkId,
    stopEditing,
    remoteUsersByLink,
    getEdgeCallbacks,
  });

  // What the overview layer draws: the nodes as assembled for React Flow (tab,
  // hidden and time filters applied, selection and dimming resolved) and the
  // links the edges would show, with no viewport culling and no cap.
  const overviewScene = useMemo<OverviewScene | null>(() => {
    if (!overviewActive) return null;
    return buildOverviewScene({
      nodes,
      links,
      isLinkShown: (link) => !temporalHiddenLinkIds.has(link.id) && !viewHiddenIds.has(link.fromId) && !viewHiddenIds.has(link.toId),
      linkFlags: (link) => linkFlagsOf(linkVisualState(link, linkVisualContext)),
      dark: themeMode === 'dark',
      fallbackLabel: t('empty.unnamed'),
    });
  }, [overviewActive, nodes, links, temporalHiddenLinkIds, viewHiddenIds, linkVisualContext, themeMode, t]);
  // Minimap outside the overview: drawn from the same kind of scene, nodes
  // only. React Flow's own minimap mounts one subscribed component per node,
  // which every viewport change then re-evaluates (seconds at 10 000 nodes).
  const minimapScene = useMemo<OverviewScene | null>(() => {
    if (!overviewEnabled || !showMinimap || overviewActive) return null;
    return buildOverviewScene({
      nodes,
      links: [],
      isLinkShown: () => false,
      linkFlags: () => 0,
      dark: themeMode === 'dark',
      fallbackLabel: t('empty.unnamed'),
      nodesOnly: true,
    });
  }, [overviewEnabled, showMinimap, overviewActive, nodes, themeMode, t]);
  const overviewSceneRef = useRef(overviewScene);
  overviewSceneRef.current = overviewScene;

  // Dragging in the overview: an element, or the selection it belongs to.
  // The press is taken from React Flow (capture phase) only when it lands on
  // a movable element, so a press on empty canvas still pans and Shift still
  // draws a selection box. A press that does not move stays a click.
  const OVERVIEW_DRAG_THRESHOLD_PX = 3;
  /** Clicks before this time end a drag: they select nothing. */
  const suppressClickUntilRef = useRef(0);
  const overviewDragDepsRef = useRef({ elementMap, updateElementPositions, pushAction, updateDragging, snapToGrid, gridSize });
  overviewDragDepsRef.current = { elementMap, updateElementPositions, pushAction, updateDragging, snapToGrid, gridSize };
  const handleOverviewPointerDown = useCallback((event: React.PointerEvent) => {
    if (!overviewActiveRef.current || event.button !== 0 || event.shiftKey) return;
    const handle = overviewHandleRef.current;
    const scene = overviewSceneRef.current;
    if (!handle || !scene) return;
    // A drag takes an element only when pressed right on it: the click reach
    // around tiny nodes covers most of a dense view, which must still pan.
    // An element already selected keeps that reach (aimed at on purpose).
    const selected = useSelectionStore.getState().selectedElementIds;
    let hitId = handle.hitTestClient(event.clientX, event.clientY, 0);
    if (!hitId) {
      const near = handle.hitTestClient(event.clientX, event.clientY);
      if (near && selected.has(near)) hitId = near;
    }
    if (!hitId) return;
    const { elementMap: els } = overviewDragDepsRef.current;

    // What moves: the selection if the element is in it, else the element alone;
    // never a locked element or a ghost, nor what is inside a group that moves too
    const parentOf = (id: string) => els.get(id)?.parentGroupId;
    const candidates = selected.has(hitId) ? [...selected] : [hitId];
    const candidateSet = new Set(candidates);
    const ids = candidates.filter((id) => {
      const el = els.get(id);
      const i = scene.indexById.get(id);
      if (!el || i === undefined || el.isPositionLocked || scene.flags[i] & NODE_GHOST) return false;
      return !hasAncestorIn(id, candidateSet, parentOf);
    });
    if (ids.length === 0) return;

    // Drawn nodes to offset: the moved ones and everything inside moved groups
    const moving = new Set(ids);
    const indices: number[] = [];
    for (let i = 0; i < scene.nodeCount; i++) {
      if (moving.has(scene.ids[i]) || hasAncestorIn(scene.ids[i], moving, parentOf)) indices.push(i);
    }

    event.preventDefault(); // no compatibility mousedown: d3-zoom does not pan
    event.stopPropagation(); // nor does React Flow's pane start a selection
    const startX = event.clientX, startY = event.clientY;
    const zoom = useViewStore.getState().viewport.zoom || 1;
    let dragging = false;
    let cancelled = false;
    let dx = 0, dy = 0;
    const swallowClick = () => { suppressClickUntilRef.current = performance.now() + 300; };

    const onMove = (e: PointerEvent) => {
      if (cancelled) return;
      if (!dragging) {
        if (Math.hypot(e.clientX - startX, e.clientY - startY) < OVERVIEW_DRAG_THRESHOLD_PX) return;
        dragging = true;
        overviewDragDepsRef.current.updateDragging(ids);
      }
      dx = (e.clientX - startX) / zoom;
      dy = (e.clientY - startY) / zoom;
      handle.previewOffset(indices, dx, dy);
    };
    const stop = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
      window.removeEventListener('keydown', onKey, true);
    };
    const cancel = () => {
      cancelled = true;
      if (!dragging) return;
      handle.cancelOffset();
      overviewDragDepsRef.current.updateDragging([]);
    };
    const onCancel = () => { stop(); cancel(); };
    // Escape puts everything back; the button is still down, the release that
    // follows must not count as a click
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || cancelled) return;
      e.preventDefault();
      e.stopPropagation();
      cancel();
    };
    const onUp = () => {
      stop();
      if (cancelled) { swallowClick(); return; }
      if (!dragging) return; // a click: React Flow's pane click selects it
      swallowClick();
      const { elementMap: current, updateElementPositions: commit, pushAction: push, updateDragging: setDragging, snapToGrid: snap, gridSize: grid } = overviewDragDepsRef.current;
      const undoPositions: { id: string; position: Position }[] = [];
      const redoPositions: { id: string; position: Position }[] = [];
      for (const id of ids) {
        const el = current.get(id);
        if (!el) continue;
        let x = el.position.x + dx, y = el.position.y + dy;
        if (snap && grid > 0) { x = Math.round(x / grid) * grid; y = Math.round(y / grid) * grid; }
        if (x === el.position.x && y === el.position.y) continue;
        undoPositions.push({ id, position: { ...el.position } });
        redoPositions.push({ id, position: { x, y } });
      }
      setDragging([]);
      if (redoPositions.length === 0) {
        handle.cancelOffset();
        return;
      }
      handle.endOffset();
      push({ type: 'move-elements', undo: { positions: undoPositions }, redo: { positions: redoPositions } });
      commit(redoPositions);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
    window.addEventListener('keydown', onKey, true);
  }, []);

  // The click that ends a drag is not a selection click
  const handleOverviewClickCapture = useCallback((event: React.MouseEvent) => {
    if (performance.now() > suppressClickUntilRef.current) return;
    suppressClickUntilRef.current = 0;
    event.stopPropagation();
  }, []);

  // Shift+box over the overview: same result as React Flow's partial selection
  const handleOverviewBoxSelect = useCallback((scene: OverviewScene, indices: number[]) => {
    selectBoth(indices.map((i) => scene.ids[i]), linksTouching(scene, indices), false);
  }, [selectBoth]);

  const edgesRef = useRef(edges);
  edgesRef.current = edges;

  // Links layer: every shown link React Flow does not draw (over the cap, off
  // screen at the last re-cull, not yet added), on a canvas under the nodes.
  // The visual is the analysis: no link of the graph goes missing.
  const linksLayerScene = useMemo<OverviewScene | null>(() => {
    if (overviewActive) return null;
    const drawn = new Set<string>();
    for (const e of edges) {
      drawn.add(e.id);
      // The links merged into a line are drawn by it
      for (const id of (e.data as { bundle?: { ids: string[] } } | undefined)?.bundle?.ids ?? []) drawn.add(id);
    }
    const rest = links.filter((link) => !drawn.has(link.id));
    if (rest.length === 0) return null;
    return buildOverviewScene({
      nodes,
      links: rest,
      isLinkShown: (link) => !temporalHiddenLinkIds.has(link.id) && !viewHiddenIds.has(link.fromId) && !viewHiddenIds.has(link.toId),
      linkFlags: (link) => linkFlagsOf(linkVisualState(link, linkVisualContext)),
      dark: themeMode === 'dark',
      fallbackLabel: t('empty.unnamed'),
      linksOnly: true,
    });
  }, [overviewActive, edges, links, nodes, temporalHiddenLinkIds, viewHiddenIds, linkVisualContext, themeMode, t]);
  const linksLayerSceneRef = useRef(linksLayerScene);
  linksLayerSceneRef.current = linksLayerScene;

  const dragStartPositionsRef = useRef<Map<string, Position>>(new Map());
  /** Drawn position of each dragged node when its drag started (see dragShift) */
  const dragDrawnStartRef = useRef<Map<string, Position>>(new Map());
  /** Elements moving with the drag, kept while the dragged set stays the same */
  const dragMovingRef = useRef<{ key: string; moving: Set<string> } | null>(null);

  // Throttle for position sync during drag (for collaboration)
  const lastDragSyncRef = useRef<number>(0);
  const DRAG_SYNC_THROTTLE_MS = 200; // Sync positions every 200ms during drag (reduced for performance)

  // Selection box (Shift + drag): since React Flow 12.12 the nodes the box
  // takes only come as 'select' changes (it no longer flags its own copies,
  // so onSelectionChange sees nothing). They are applied to the selection
  // store here while the box is drawn. The box replaces the selection.
  // Nothing is written without such a change: in the overview, React Flow's
  // nodes are hidden and the overview layer does the box selection.
  const boxSelectionRef = useRef<Set<string> | null>(null);
  const boxSelectionTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const flushBoxSelection = useCallback(() => {
    if (!boxSelectionTimerRef.current) return; // no change since the last write
    clearTimeout(boxSelectionTimerRef.current);
    boxSelectionTimerRef.current = null;
    const ids = boxSelectionRef.current;
    if (ids) selectBoth([...ids], [], false);
  }, [selectBoth]);
  const handleSelectionStart = useCallback(() => {
    // Changes are relative to what React Flow shows as selected
    boxSelectionRef.current = new Set(nodesRef.current.filter((n) => n.selected).map((n) => n.id));
  }, []);
  const handleSelectionEnd = useCallback(() => {
    flushBoxSelection();
    boxSelectionRef.current = null;
  }, [flushBoxSelection]);

  // Handle node changes (position, selection)
  // HYBRID: Apply position changes locally for smooth drag, sync to Zustand periodically and on drag end
  const handleNodesChange: OnNodesChange = useCallback(
    (changes) => {
      const box = boxSelectionRef.current;
      if (box) {
        let boxChanged = false;
        for (const c of changes) {
          if (c.type !== 'select') continue;
          if (c.selected) box.add(c.id); else box.delete(c.id);
          boxChanged = true;
        }
        if (boxChanged && !boxSelectionTimerRef.current) {
          boxSelectionTimerRef.current = setTimeout(flushBoxSelection, BOX_SELECTION_THROTTLE_MS);
        }
      }

      // Filter out changes we handle ourselves:
      // - 'remove': deletion controlled by Zustand
      // - 'select': selection controlled by selectionStore (avoid double-processing)
      // - 'position' on locked elements
      const safeChanges = changes.filter(c => {
        if (c.type === 'remove') return false;
        if (c.type === 'select') return false;
        if (c.type === 'position') {
          const element = elementMap.get(c.id);
          if (element?.isPositionLocked) return false;
        }
        return true;
      });
      if (safeChanges.length === 0) return;

      // Capture dimension changes from React Flow's ResizeObserver measurement.
      // In controlled mode, React Flow doesn't internally apply these — we must persist
      // them so the MiniMap (which checks nodeHasDimensions on the user node) can render.
      // Mutate existing node objects in-place: React 18 batches the zustand set({}) from
      // updateNodeInternals with our mutation, so the MiniMap sees measured dims on re-render.
      for (const change of safeChanges) {
        if (change.type === 'dimensions' && 'dimensions' in change && change.dimensions) {
          measuredDimensionsRef.current.set(change.id, change.dimensions as { width: number; height: number });
          // Mutate current node object so the MiniMap picks it up immediately
          const existing = nodesRef.current.find(n => n.id === change.id);
          if (existing) {
            (existing as any).measured = { ...change.dimensions };
          }
        }
      }

      // Track dragging state BEFORE applying changes to localNodes
      const positionChanges = changes.filter(
        (c): c is NodeChange & { type: 'position'; id: string; dragging?: boolean; position?: Position } =>
          c.type === 'position'
      );

      const nowDragging = new Set<string>();
      const draggingChangesWithPosition: { id: string; position: Position }[] = [];

      for (const change of positionChanges) {
        if ('dragging' in change && change.dragging === true) {
          nowDragging.add(change.id);
          if (change.position) {
            draggingChangesWithPosition.push({ id: change.id, position: change.position });
          }
          // Capture starting position for undo (only on first drag event)
          if (!dragStartPositionsRef.current.has(change.id)) {
            const element = elementMap.get(change.id);
            if (element) {
              dragStartPositionsRef.current.set(change.id, { ...element.position });
            }
            // Where the node is drawn when the drag starts (off its stored position when enlarged by its links)
            const drawn = nodesRef.current.find((n) => n.id === change.id);
            if (drawn) dragDrawnStartRef.current.set(change.id, { ...drawn.position });
          }
        }
      }

      const wasDragging = isDraggingRef.current;
      const isNowDragging = nowDragging.size > 0;

      // Hand-drawn routes of the links whose two ends are dragged together follow the drag
      // (the store moves them for good on drop)
      const moved = draggingChangesWithPosition.find((c) => dragDrawnStartRef.current.has(c.id));
      if (moved) {
        const start = dragDrawnStartRef.current.get(moved.id)!;
        const key = [...nowDragging].sort().join(',');
        if (dragMovingRef.current?.key !== key) {
          // The dragged elements and everything inside a dragged group
          const moving = new Set(nowDragging);
          for (const el of elementMap.values()) {
            let parent = el.parentGroupId;
            for (let depth = 0; parent && depth < 32; depth++) {
              if (nowDragging.has(parent)) { moving.add(el.id); break; }
              parent = elementMap.get(parent)?.parentGroupId ?? null;
            }
          }
          dragMovingRef.current = { key, moving };
        }
        setDragShift({ moving: dragMovingRef.current.moving, delta: { x: moved.position.x - start.x, y: moved.position.y - start.y } });
      }

      // Apply changes to local nodes only during drag/resize (for smooth visual updates).
      // When not dragging, displayNodes uses `nodes` directly → avoids double render.
      if (!wasDragging && isNowDragging) {
        // Drag START: initialize localNodes from current store-derived nodes
        isDraggingRef.current = true;
        setLocalNodes(applyNodeChanges(safeChanges, nodesRef.current));
      } else if (wasDragging && isNowDragging) {
        // DURING drag: update localNodes incrementally
        setLocalNodes(nds => applyNodeChanges(safeChanges, nds));
      } else if (wasDragging && !isNowDragging) {
        // Drag END or DURING resize: keep isDraggingRef = true for now.
        // It will be set to false AFTER updateElementPositions updates the store,
        // so displayNodes = nodes already has the final positions when the switch happens.
        setLocalNodes(nds => applyNodeChanges(safeChanges, nds));
      } else if (!isNowDragging && positionChanges.some(c => c.position)) {
        // Non-drag position changes (e.g., from NodeResizer on non-bottom-right corners).
        // Switch to localNodes mode so the node visually moves during resize.
        isDraggingRef.current = true;
        setLocalNodes(applyNodeChanges(safeChanges, nodesRef.current));
      } else if (!isNowDragging && !wasDragging && safeChanges.some(c => c.type === 'dimensions' && 'resizing' in c && (c as any).resizing)) {
        // NodeResizer dimension changes (resize from bottom-right corner, no position change).
        // Switch to localNodes mode so dimensions update smoothly during resize.
        isDraggingRef.current = true;
        setLocalNodes(applyNodeChanges(safeChanges, nodesRef.current));
      }

      // Update alignment guides during drag (throttled to reduce recomputations)
      if (showAlignGuides && nowDragging.size === 1 && draggingChangesWithPosition.length > 0) {
        const now = Date.now();
        if (now - lastGuideUpdateRef.current >= GUIDE_THROTTLE_MS) {
          lastGuideUpdateRef.current = now;
          const dragInfo = draggingChangesWithPosition[0];
          setDraggedNodeInfo({ id: dragInfo.id, position: dragInfo.position });
        }
      } else if (nowDragging.size === 0) {
        setDraggedNodeInfo(null);
      }

      const prevDragging = draggingNodeIdsRef.current;
      if (nowDragging.size !== prevDragging.size ||
          [...nowDragging].some(id => !prevDragging.has(id))) {
        draggingNodeIdsRef.current = nowDragging;
        updateDragging(Array.from(nowDragging));
      }

      // Throttled sync during drag - only needed for real-time collaboration
      // In local mode, positions are synced on drag end only (much better perf)
      if (syncModeRef.current === 'shared' && draggingChangesWithPosition.length > 0) {
        const now = Date.now();
        if (now - lastDragSyncRef.current >= DRAG_SYNC_THROTTLE_MS) {
          lastDragSyncRef.current = now;
          // Validate positions before syncing
          const validUpdates = draggingChangesWithPosition.filter(
            u => u.position && Number.isFinite(u.position.x) && Number.isFinite(u.position.y)
          ).map((u) => ({ ...u, position: toStoredPosition(u.id, u.position) }));
          if (validUpdates.length > 0) {
            updateElementPositions(validUpdates);
          }
        }
      }

      // Final sync when drag ends (dragging: false with position)
      const dragEndChanges = positionChanges.filter(
        (c): c is NodeChange & { type: 'position'; id: string; position: Position; dragging: boolean } =>
          'position' in c && c.position !== undefined && 'dragging' in c && c.dragging === false
      );

      if (dragEndChanges.length > 0) {
        const updates = dragEndChanges.map((c) => ({
          id: c.id,
          position: { ...c.position },
        }));

        // Apply alignment guide snapping on drag end (single node only)
        if (showAlignGuides && updates.length === 1) {
          const update = updates[0];
          const guides = computeGuides(update.id, update.position, nodesRef.current);
          if (guides.length > 0) {
            // Find the closest x and y guide to snap to
            const xGuide = guides.find(g => g.type === 'x');
            const yGuide = guides.find(g => g.type === 'y');
            if (xGuide) {
              update.position = { ...update.position, x: xGuide.snappedValue };
            }
            if (yGuide) {
              update.position = { ...update.position, y: yGuide.snappedValue };
            }
            // Update local nodes to reflect the snapped position
            setLocalNodes(nds => nds.map(n =>
              n.id === update.id ? { ...n, position: update.position } : n
            ));
          }
        }

        // Nodes enlarged by their links are drawn off their stored position
        for (const update of updates) update.position = toStoredPosition(update.id, update.position);

        // Build undo/redo positions from tracked start positions
        const undoPositions: { id: string; position: Position }[] = [];
        const redoPositions: { id: string; position: Position }[] = [];

        for (const update of updates) {
          const startPos = dragStartPositionsRef.current.get(update.id);
          if (startPos) {
            // Only track if position actually changed
            if (startPos.x !== update.position.x || startPos.y !== update.position.y) {
              undoPositions.push({ id: update.id, position: startPos });
              redoPositions.push({ id: update.id, position: update.position });
            }
          }
        }

        if (undoPositions.length > 0) {
          pushAction({
            type: 'move-elements',
            undo: { positions: undoPositions },
            redo: { positions: redoPositions },
          });
        }

        for (const update of updates) {
          dragStartPositionsRef.current.delete(update.id);
          dragDrawnStartRef.current.delete(update.id);
        }
        dragMovingRef.current = null;

        draggingNodeIdsRef.current.clear();

        setDraggedNodeInfo(null);

        // Update store FIRST (synchronous), then release isDraggingRef.
        // This ensures displayNodes = nodes has the final positions when the switch happens.
        updateElementPositions(updates);
        // The routes moved in the store: drawn from there again
        setDragShift(null);
        isDraggingRef.current = false;

        // Trigger edge recomputation now that drag is done (cancel any pending debounce)
        if (edgeVersionTimerRef.current) {
          clearTimeout(edgeVersionTimerRef.current);
          edgeVersionTimerRef.current = null;
        }
        setEdgeVersion(v => v + 1);
      }
    },
    [updateElementPositions, updateDragging, elementMap, pushAction, showAlignGuides, toStoredPosition, flushBoxSelection]
  );

  // Handle edge changes - in controlled mode, we don't need to handle edge changes
  // All edge modifications go through our Zustand store (createLink, deleteLink, updateLink)
  const handleEdgesChange: OnEdgesChange = useCallback(
    (_changes) => {
      // Edges are controlled by Zustand store, no action needed here
    },
    []
  );

  // Track the node the user actually started dragging from. In ConnectionMode.Loose
  // each side has overlapping source+target handles, so React Flow's normalized
  // connection.source/target don't reliably reflect the drag origin — the true
  // origin is what onConnectStart reports.
  const connectStartNodeRef = useRef<string | null>(null);
  const handleConnectStart: OnConnectStart = useCallback((_event, params) => {
    connectStartNodeRef.current = params.nodeId ?? null;
  }, []);

  // Handle connection (link creation). The relation goes from the drag origin
  // (fromId) to the drop target (toId), so a link drawn A→B is stored A→B.
  const handleConnect: OnConnect = useCallback(
    async (connection: Connection) => {
      if (
        connection.source &&
        connection.target &&
        connection.source !== connection.target
      ) {
        // If the drag started from the node React Flow labeled as `target`, swap
        // so the origin becomes fromId. Fall back to source when origin unknown.
        const origin = connectStartNodeRef.current;
        const swap = origin === connection.target && origin !== connection.source;

        const fromId = swap ? connection.target : connection.source;
        const toId = swap ? connection.source : connection.target;

        const linkDossier = useDossierStore.getState().currentDossier;
        const created = await createLink(fromId, toId, withDossierLinkDefaults(linkDossier, {
          sourceHandle: swap
            ? (connection.targetHandle ?? null)
            : (connection.sourceHandle ?? null),
          targetHandle: swap
            ? (connection.sourceHandle ?? null)
            : (connection.targetHandle ?? null),
        }));

        // Drawn from an element of a multi-selection: link every other selected
        // element to the same target too (auto anchors), as one undo step.
        const selected = useSelectionStore.getState().selectedElementIds;
        const others = selected.has(fromId)
          ? useDossierStore.getState().elements.filter(
              (el) => selected.has(el.id) && el.id !== fromId && el.id !== toId && !el.isAnnotation
            )
          : [];
        const links = [created];
        for (const el of others) {
          links.push(await createLink(el.id, toId, withDossierLinkDefaults(linkDossier)));
        }

        pushAction({
          type: 'create-link',
          undo: {},
          redo: { linkIds: links.map((l) => l.id), links },
        });
        connectStartNodeRef.current = null;
      }
    },
    [createLink, pushAction]
  );

  // Which endpoint stayed put during a reconnect. In ConnectionMode.Loose every
  // node exposes overlapping source+target handles, so React Flow's normalized
  // connection.source/target don't say which end moved — onReconnectStart does.
  // Careful: it reports the type of the OPPOSITE (anchored) handle, so grabbing
  // the tail (source) yields 'target' here.
  const reconnectFixedEndRef = useRef<HandleType | null>(null);
  const handleReconnectStart = useCallback(
    (_event: React.MouseEvent | React.TouchEvent, _edge: Edge, fixedEndType: HandleType) => {
      reconnectFixedEndRef.current = fixedEndType;
    },
    []
  );

  const handleReconnect: OnReconnect = useCallback(
    async (oldEdge: Edge, newConnection: Connection) => {
      const fixedEnd = reconnectFixedEndRef.current;
      reconnectFixedEndRef.current = null;

      if (
        !newConnection.source ||
        !newConnection.target ||
        newConnection.source === newConnection.target
      ) {
        return;
      }

      // The head (target) moved when the anchored end is the source.
      // Fall back to the old prefix heuristic if the drag origin is unknown.
      const startedFromTarget =
        fixedEnd !== null
          ? fixedEnd === 'source'
          : (newConnection.sourceHandle?.startsWith('target-') ||
             newConnection.targetHandle?.startsWith('source-')) ?? false;

      // The end that stayed put keeps the node + handle it was rendered with.
      const fixedNodeId = startedFromTarget ? oldEdge.source : oldEdge.target;
      const fixedHandleId = startedFromTarget
        ? (oldEdge.sourceHandle ?? null)
        : (oldEdge.targetHandle ?? null);

      // Identify the moved end by elimination: whichever side of the new
      // connection isn't the untouched one.
      const sourceSideIsFixed =
        newConnection.source === fixedNodeId &&
        (newConnection.sourceHandle ?? null) === fixedHandleId;
      const movedNodeId = sourceSideIsFixed ? newConnection.target : newConnection.source;
      const movedHandleId = sourceSideIsFixed
        ? (newConnection.targetHandle ?? null)
        : (newConnection.sourceHandle ?? null);

      // Loose mode can report a handle of the opposite type (e.g. 'target-left'
      // grabbed while moving the tail) — realign the prefix with the role.
      const alignHandle = (handle: string | null, type: 'source' | 'target'): string | null => {
        if (!handle) return null;
        const position = handle.split('-')[1];
        return position ? `${type}-${position}` : handle;
      };

      const fromId = startedFromTarget ? fixedNodeId : movedNodeId;
      const toId = startedFromTarget ? movedNodeId : fixedNodeId;
      if (!fromId || !toId || fromId === toId) return;

      // Dropping an endpoint back on the node it already sat on means the user is
      // repositioning the anchor, not rewiring the link — pin it to 'manual' so the
      // chosen handle survives an auto-mode dossier. Rewiring to another node keeps
      // the existing mode, letting auto placement resume.
      const isReanchor = oldEdge.source === fromId && oldEdge.target === toId;

      const previous = links.find((l) => l.id === oldEdge.id);
      const changes = {
        fromId,
        toId,
        sourceHandle: alignHandle(startedFromTarget ? fixedHandleId : movedHandleId, 'source'),
        targetHandle: alignHandle(startedFromTarget ? movedHandleId : fixedHandleId, 'target'),
        ...(isReanchor ? { anchorMode: 'manual' as const } : {}),
      };

      await updateLink(oldEdge.id, changes);

      if (previous) {
        pushAction({
          type: 'update-link',
          undo: {
            linkId: oldEdge.id,
            linkChanges: {
              fromId: previous.fromId,
              toId: previous.toId,
              sourceHandle: previous.sourceHandle ?? null,
              targetHandle: previous.targetHandle ?? null,
              ...(isReanchor ? { anchorMode: previous.anchorMode } : {}),
            },
          },
          redo: { linkId: oldEdge.id, linkChanges: changes },
        });
      }
    },
    [updateLink, links, pushAction]
  );

  const handleNodeClick: NodeMouseHandler = useCallback(
    (event, node) => {
      const isMultiSelect = event.shiftKey || event.ctrlKey || event.metaKey;
      selectElement(node.id, isMultiSelect);
    },
    [selectElement]
  );

  const handleNodeContextMenu: NodeMouseHandler = useCallback(
    (event, node) => {
      event.preventDefault();
      setCanvasContextMenu(null);
      setLinkContextMenu(null);

      const element = elementMap.get(node.id);
      if (element) {
        // Files the preview shows (image, PDF, mail, text…), the first one opened
        const previewAssets = element.assetIds
          .map(id => assets.find(a => a.id === id))
          .filter((a): a is Asset => !!a && hasFilePreview(a.filename, a.mimeType));

        // For annotations, show a notes excerpt instead of "unnamed"
        let elementLabel = element.label;
        if (!elementLabel && element.isAnnotation && element.notes) {
          const firstLine = element.notes.split('\n')[0].trim();
          elementLabel = firstLine.length > 40 ? firstLine.slice(0, 40) + '...' : firstLine;
        }

        setContextMenu({
          x: event.clientX,
          y: event.clientY,
          elementId: element.id,
          elementLabel: elementLabel || t('empty.unnamed'),
          previewAsset: previewAssets[0] ?? null,
          previewAssets,
        });
      }
    },
    [elementMap, assets]
  );

  const closeContextMenu = useCallback(() => {
    setContextMenu(null);
  }, []);

  /** The URLs of the link properties of these elements, and their download (media only) */
  const mediaDownload = (ids: readonly string[], close: () => void) => {
    const jobs = ids
      .map((id) => ({ elementId: id, urls: linkPropertyUrls(elementMap.get(id)?.properties ?? []) }))
      .filter((job) => job.urls.length > 0);
    const count = jobs.reduce((n, job) => n + job.urls.length, 0);
    const start = () => {
      close();
      toast.info(tPages('dossier.contextMenu.downloadingMedia', { count }));
      void downloadMedia(jobs, addAsset, true).then(({ ok, failed, skipped }) => {
        const message = tPages('dossier.contextMenu.downloadMediaResult', { ok, failed, skipped });
        if (ok > 0) toast.success(message); else toast.warning(message);
      });
    };
    return { count, start };
  };

  const closeCanvasContextMenu = useCallback(() => {
    setCanvasContextMenu(null);
  }, []);

  const closeLinkContextMenu = useCallback(() => {
    setLinkContextMenu(null);
  }, []);

  const handleEdgeContextMenu = useCallback(
    (event: React.MouseEvent, edge: Edge) => {
      event.preventDefault();

      setContextMenu(null);
      setCanvasContextMenu(null);

      // A merged line: its links selected, with the menu of a selection
      const bundleIds = (edge.data as { bundle?: { ids: string[] } } | undefined)?.bundle?.ids;
      if (bundleIds) {
        selectLinks(bundleIds);
        const viewport = useViewStore.getState().viewport;
        const bounds = reactFlowWrapper.current?.getBoundingClientRect();
        setCanvasContextMenu({
          x: event.clientX,
          y: event.clientY,
          canvasX: (event.clientX - (bounds?.left ?? 0) - viewport.x) / viewport.zoom,
          canvasY: (event.clientY - (bounds?.top ?? 0) - viewport.y) / viewport.zoom,
        });
        return;
      }

      setLinkContextMenu({
        x: event.clientX,
        y: event.clientY,
        linkId: edge.id,
      });
    },
    [selectLinks]
  );

  /** Link drawn on a canvas (overview, links layer) under a screen point */
  const canvasLinkAt = useCallback((clientX: number, clientY: number): string | null => {
    const linkScene = overviewActiveRef.current ? overviewSceneRef.current : linksLayerSceneRef.current;
    if (!linkScene || !reactFlowWrapper.current) return null;
    const bounds = reactFlowWrapper.current.getBoundingClientRect();
    const { x: vx, y: vy, zoom } = useViewStore.getState().viewport;
    const l = hitLink(
      linkScene,
      (clientX - bounds.left - vx) / zoom,
      (clientY - bounds.top - vy) / zoom,
      LINK_HIT_TOLERANCE_PX / zoom,
      LINK_HIT_MAX_IN_REACH,
    );
    return l >= 0 ? linkScene.linkIds[l] : null;
  }, []);

  const handlePaneContextMenu = useCallback(
    (event: MouseEvent | React.MouseEvent<globalThis.Element, MouseEvent>) => {
      event.preventDefault();
      // DataLake: the menu of the point under the pointer, if any; never the graph's menu
      if (useTabStore.getState().dataLake) {
        setCanvasContextMenu(null);
        useDataLakeMenu.getState().close();
        const dossierId = useDossierStore.getState().currentDossier?.id;
        const bounds = reactFlowWrapper.current?.getBoundingClientRect();
        if (!dossierId || !bounds) return;
        const lake = currentLake(dossierId);
        const { x: vx, y: vy, zoom } = useViewStore.getState().viewport;
        const cx = (event.clientX - bounds.left - vx) / zoom;
        const cy = (event.clientY - bounds.top - vy) / zoom;
        const layout = useTabStore.getState().dataLakeLayout;
        const at = { x: event.clientX, y: event.clientY };
        void withLakeBase(lake.key, async (base) => {
          const tags = useDataLakeTagFilter.getState().tags;
          const hit = layout === 'geo' ? await pickMassGeoOnCanvas(base, cx, cy, Math.max(6, 10 / zoom), tags) : await pickMassOnCanvas(base, cx, cy, Math.max(6, 10 / zoom), tags, planeOf(layout));
          return hit ? (await base.getMany(IMPORTED_ELEMENTS, [hit.id]))[0] : null;
        }).then((doc) => {
          if (doc) useDataLakeMenu.getState().open(at.x, at.y, doc as unknown as Record<string, unknown>);
        }).catch(() => {});
        return;
      }
      // Overview: nodes are drawn on a canvas, a right-click on one reaches
      // the pane. Same menu as on the node, acting on the selection when the
      // element belongs to a multiple one.
      if (overviewActiveRef.current) {
        const hitId = overviewHandleRef.current?.hitTestClient(event.clientX, event.clientY);
        if (hitId) {
          handleNodeContextMenu(event as React.MouseEvent, { id: hitId } as Node);
          return;
        }
      }
      setContextMenu(null);
      setLinkContextMenu(null);

      // A link drawn on a canvas: its own menu, as on a React Flow edge
      const linkId = canvasLinkAt(event.clientX, event.clientY);
      if (linkId) {
        setCanvasContextMenu(null);
        selectLink(linkId);
        setLinkContextMenu({ x: event.clientX, y: event.clientY, linkId });
        return;
      }

      // Calculate canvas position from screen position (same formula as double-click)
      const viewport = useViewStore.getState().viewport;
      const bounds = reactFlowWrapper.current?.getBoundingClientRect();
      const canvasX = bounds
        ? (event.clientX - bounds.left - viewport.x) / viewport.zoom
        : (event.clientX - viewport.x) / viewport.zoom;
      const canvasY = bounds
        ? (event.clientY - bounds.top - viewport.y) / viewport.zoom
        : (event.clientY - viewport.y) / viewport.zoom;

      setCanvasContextMenu({
        x: event.clientX,
        y: event.clientY,
        canvasX,
        canvasY,
      });
    },
    [handleNodeContextMenu, canvasLinkAt, selectLink]
  );

  const {
    addIdsToTab,
    canAddToGroup,
    canCreateTab,
    canGroupSelection,
    createTabFromIds,
    handleCanvasContextMenuCreate,
    handleCanvasContextMenuCreateAnnotation,
    canLinkSelection,
    handleAddToGroup,
    handleCanvasContextMenuCreateGroup,
    handleContextMenuCopy,
    handleContextMenuCut,
    handleContextMenuDelete,
    handleContextMenuDuplicate,
    handleContextMenuFocus,
    handleContextMenuHide,
    handleContextMenuPreview,
    handleContextMenuShow,
    handleContextMenuShowOnly,
    handleCopyAsDot,
    handleCopyAsMermaid,
    handleCopyUrl,
    handleDissolveGroup,
    handleFindAllPaths,
    handleFindPaths,
    handleFindSimilar,
    handleGatherGroup,
    handleGroupGather,
    handleGroupSelection,
    handleMergeElements,
    handleOpenUrl,
    handleQueryFromSelection,
    handleRemoveFromGroup,
    handleSelectionCopy,
    handleSelectionCut,
    handleSelectionDelete,
    handleSelectionDuplicate,
    handleSelectionHide,
    handleSelectionShowOnly,
    handleSelectionToggleLock,
    handleLinkSelection,
    handleSelectionFocus,
    handleSelectLinks,
    handleSelectNeighbors,
    handleSuggestLinks,
    handleToggleLock,
    moveIdsHere,
    moveIdsToTab,
    otherSelectedElement,
    removeIdsFromActiveTab,
    selectionLocked,
    showAllHidden,
    viewTabIds,
  } = useCanvasSelectionActions({
    elements,
    links,
    elementMap,
    assetMap,
    degreeMap,
    allEdges,
    currentDossier,
    contextMenu,
    setContextMenu,
    closeContextMenu,
    canvasContextMenu,
    setMergeElements,
    setPreview,
    overviewActiveRef,
    overviewSceneRef,
    selectedElementIds,
    selectedLinkIds,
    getSelectedElementIds,
    clearSelection,
    selectElement,
    selectElements,
    selectLinks,
    createElement,
    createLink,
    updateElement,
    createGroup,
    removeFromGroup,
    dissolveGroup,
    pasteElements,
    deleteElementsWithHistory,
    writeClipboard,
    pushAction,
    hideElement,
    hideElements,
    showElement,
    showElements,
    activeTabId,
    extraTabIds,
    canvasTabs,
    addTabMembers,
    removeTabMembers,
    excludeFromTab,
    setActiveTab,
    createTab,
    saveTabViewport,
    findPaths,
    findAllPaths,
    setSidePanelTab,
    t,
    tPages,
  });
  // Double-click detection for edges (since onEdgeDoubleClick doesn't work reliably)
  const edgeClickCountRef = useRef<{ id: string; count: number; timer: ReturnType<typeof setTimeout> | null }>({
    id: '',
    count: 0,
    timer: null,
  });

  /** Shows the ends of a clicked link when one of them is outside the view */
  const showLinkEnds = useCallback((linkId: string, clientX: number, clientY: number) => {
    const wrapper = reactFlowWrapper.current;
    const link = links.find((l) => l.id === linkId);
    if (!wrapper || !link) return;
    const bounds = wrapper.getBoundingClientRect();
    const { x: vx, y: vy, zoom } = useViewStore.getState().viewport;
    const onScreen = (id: string) => {
      const pos = nodePositionsRef.current.get(id);
      if (!pos) return false;
      const sx = pos.x * zoom + vx, sy = pos.y * zoom + vy;
      return sx >= 0 && sx <= bounds.width && sy >= 0 && sy <= bounds.height;
    };
    if (onScreen(link.fromId) && onScreen(link.toId)) {
      setLinkTip(null);
      return;
    }
    const x = clientX - bounds.left;
    // Near the right edge it opens to the left of the pointer
    setLinkTip({ linkId, x, y: clientY - bounds.top, toLeft: x > bounds.width - 440 });
  }, [links]);

  const handleEdgeClick = useCallback(
    (event: React.MouseEvent, edge: Edge) => {
      // Shift / Ctrl / Cmd adds the link to the selection, or removes it
      const isMultiSelect = event.shiftKey || event.ctrlKey || event.metaKey;

      // A merged line selects all its links (no label to edit on it), and lists them where it was
      // clicked to pick one alone
      const bundle = (edge.data as { bundle?: { ids: string[]; items: BundleItem[] } } | undefined)?.bundle;
      if (bundle) {
        selectLinks(bundle.ids, isMultiSelect);
        // One list at a time: the ends of a link clicked before go
        setLinkTip(null);
        const bounds = reactFlowWrapper.current?.getBoundingClientRect();
        if (bounds && !isMultiSelect) {
          const x = event.clientX - bounds.left;
          setBundleTip({ ids: bundle.ids, items: bundle.items, x, y: event.clientY - bounds.top, toLeft: x > bounds.width - 340 });
        }
        return;
      }

      const clickData = edgeClickCountRef.current;

      if (clickData.id === edge.id) {
        clickData.count += 1;
      } else {
        // Different edge - reset
        if (clickData.timer) clearTimeout(clickData.timer);
        clickData.id = edge.id;
        clickData.count = 1;
      }

      if (clickData.count === 1) {
        // First click - select and start timer
        if (isMultiSelect) toggleLink(edge.id);
        else {
          selectLink(edge.id);
          showLinkEnds(edge.id, event.clientX, event.clientY);
        }
        clickData.timer = setTimeout(() => {
          clickData.count = 0;
        }, 300);
      } else if (clickData.count >= 2) {
        // Double-click detected - start editing
        if (clickData.timer) {
          clearTimeout(clickData.timer);
          clickData.timer = null;
        }
        clickData.count = 0;
        startEditingLink(edge.id);
      }
    },
    [selectLink, selectLinks, toggleLink, startEditingLink, showLinkEnds]
  );

  // Focus canvas wrapper when component mounts (for keyboard events after view switch)
  useEffect(() => {
    // Small delay to ensure the component is fully rendered
    const timer = setTimeout(() => {
      // Never taken from a field being typed in meanwhile (the dossier's title opened at once, say):
      // it would close on losing the focus
      const active = document.activeElement as HTMLElement | null;
      if (active?.isContentEditable || (active !== null && ['INPUT', 'TEXTAREA', 'SELECT'].includes(active.tagName))) return;
      reactFlowWrapper.current?.focus();
    }, 100);
    return () => clearTimeout(timer);
  }, []);

  const { isImportingPlacement, placeImport } = useImportPlacement({
    reactFlowWrapper,
    elements,
    activeTabId,
    addTabMembers,
    pasteElements,
    updateElement,
    addAsset,
    loadDossier,
    pushAction,
    selectElements,
    exitImportPlacementMode,
    requestFitView,
    tPages,
  });

  /** Click reach around a link drawn on a canvas, in screen pixels. */
  const LINK_HIT_TOLERANCE_PX = 4;
  /** More links than this under the click: a dense tangle, the click clears the selection. */
  const LINK_HIT_MAX_IN_REACH = 2;

  const handlePaneClick = useCallback(async (event: React.MouseEvent) => {
    if (importPlacementMode && importPlacementData && !isImportingPlacement) {
      await placeImport(event, importPlacementData);
      return;
    }

    // DataLake: a dot of the mass clicked opens its element in the side panel
    if (useTabStore.getState().dataLake) {
      const dossierId = useDossierStore.getState().currentDossier?.id;
      const bounds = reactFlowWrapper.current?.getBoundingClientRect();
      if (!dossierId || !bounds) return;
      const { x: vx, y: vy, zoom } = useViewStore.getState().viewport;
      const cx = (event.clientX - bounds.left - vx) / zoom;
      const cy = (event.clientY - bounds.top - vy) / zoom;
      const layout = useTabStore.getState().dataLakeLayout;
      const tags = useDataLakeTagFilter.getState().tags;
      const lake = currentLake(dossierId);
      const hit: { id: string; label: string; place?: [number, number][] } | null = await withLakeBase(lake.key, (base) => (layout === 'geo'
        ? pickMassGeoOnCanvas(base, cx, cy, Math.max(6, 10 / zoom), tags)
        : pickMassOnCanvas(base, cx, cy, Math.max(6, 10 / zoom), tags, planeOf(layout)))).catch(() => null);
      if (hit && !hit.place && (event.ctrlKey || event.metaKey)) {
        // Ctrl / Cmd + click: picked (or taken out), to add several at once from the panel; the pick is
        // of the DataLake shown (its key), as the rectangle's (MassLayer) and the map's
        useDataLakePick.getState().toggle(lake.key, { id: hit.id, label: hit.label });
        useUIStore.getState().setSidePanelTab('imported');
      } else if (hit?.place) {
        // Several at its very place (antennas of one support): those within a few metres of it, the radius set in the panel
        const place = hit.place;
        if (layout === 'geo') {
          const lng = place.reduce((a, p) => a + p[0], 0) / place.length;
          const lat = place.reduce((a, p) => a + p[1], 0) / place.length;
          useImportedZone.getState().openPlace(lake.key, { lat, lng });
        } else useImportedZone.getState().open(lake.key, place, { kind: 'place' });
        useUIStore.getState().setSidePanelTab('imported');
      } else if (hit) {
        useImportedFocus.getState().open({ id: hit.id, label: hit.label, kind: null });
        useUIStore.getState().setSidePanelTab('imported');
      } else {
        // A link clicked: one end opened, its links with the other unfolded (their fields)
        const link = pickMassLink(cx, cy, Math.max(4, 6 / zoom));
        if (link) {
          useImportedFocus.getState().open({ ...link.a, kind: null }, link.b.id);
          useUIStore.getState().setSidePanelTab('imported');
        }
      }
      return;
    }

    // Overview: nodes are drawn on a canvas, so a click on one reaches the pane
    if (overviewActiveRef.current) {
      const hitId = overviewHandleRef.current?.hitTestClient(event.clientX, event.clientY);
      if (hitId) {
        selectElement(hitId, event.shiftKey || event.ctrlKey || event.metaKey);
        return;
      }
    }

    // Links drawn on a canvas (overview, links layer) reach the pane too
    {
      const linkId = canvasLinkAt(event.clientX, event.clientY);
      if (linkId) {
        if (event.shiftKey || event.ctrlKey || event.metaKey) toggleLink(linkId);
        else {
          selectLink(linkId);
          showLinkEnds(linkId, event.clientX, event.clientY);
        }
        return;
      }
    }

    clearSelection();
    // Also reset any Insights highlight (bridges, clusters, centrality…) so a
    // click on empty canvas restores the normal display.
    clearHighlight();
  }, [selectElement, selectLink, toggleLink, clearSelection, clearHighlight, importPlacementMode, importPlacementData, isImportingPlacement, placeImport, showLinkEnds, canvasLinkAt]);

  const handlePaneDoubleClick = useCallback(
    async (event: React.MouseEvent) => {
      if (!reactFlowWrapper.current) return;
      // DataLake: read only, nothing is created there
      if (useTabStore.getState().dataLake) return;

      // Overview: a double-click zooms in (nothing can be edited at this
      // scale), centred on the element under the cursor if any. The move end
      // that follows brings React Flow's nodes back. Checked before the
      // moving guard: the pane's own pointer-down still counts as a gesture
      // in progress when the double-click arrives.
      if (overviewActiveRef.current && !isDraggingRef.current) {
        const bounds = reactFlowWrapper.current.getBoundingClientRect();
        const sx = event.clientX - bounds.left;
        const sy = event.clientY - bounds.top;
        const { x: vx, y: vy, zoom } = useViewStore.getState().viewport;
        const hitId = overviewHandleRef.current?.hitTestClient(event.clientX, event.clientY);
        const scene = overviewSceneRef.current;
        const i = hitId && scene ? scene.indexById.get(hitId) : undefined;
        if (hitId && scene && i !== undefined) {
          selectElement(hitId);
          const cx = scene.x[i] + scene.w[i] / 2;
          const cy = scene.y[i] + scene.h[i] / 2;
          requestViewportChange({ x: bounds.width / 2 - cx, y: bounds.height / 2 - cy, zoom: 1 });
        } else {
          // Keep the point under the cursor in place
          const nextZoom = Math.min(1, Math.max(zoom * 4, OVERVIEW_EXIT_ZOOM * 1.25));
          const fx = (sx - vx) / zoom;
          const fy = (sy - vy) / zoom;
          requestViewportChange({ x: sx - fx * nextZoom, y: sy - fy * nextZoom, zoom: nextZoom });
        }
        return;
      }

      // Guard: skip if dragging or the view is being moved
      if (isDraggingRef.current || viewportReallyMoving()) return;

      // Guard: cooldown to prevent rapid successive element creation (500ms)
      const now = Date.now();
      if (now - lastElementCreatedAtRef.current < 500) return;
      lastElementCreatedAtRef.current = now;

      const viewport = useViewStore.getState().viewport;
      const bounds = reactFlowWrapper.current.getBoundingClientRect();
      const position = {
        x: (event.clientX - bounds.left - viewport.x) / viewport.zoom,
        y: (event.clientY - bounds.top - viewport.y) / viewport.zoom,
      };

      const newElement = await createElement(t('labels.newElement'), position);

      if (activeTabId) {
        addTabMembers(activeTabId, [newElement.id]);
      }

      pushAction({
        type: 'create-element',
        undo: {},
        redo: { elements: [newElement], elementIds: [newElement.id] },
      });

      selectElement(newElement.id);
    },
    [createElement, selectElement, pushAction, activeTabId, addTabMembers, requestViewportChange]
  );

  // Handle double click on node - start inline label editing
  const handleNodeDoubleClick: NodeMouseHandler = useCallback(
    (event, node) => {
      event.stopPropagation(); // Prevent pane double-click from creating new element
      selectElement(node.id);
      startEditingElement(node.id);
    },
    [selectElement, startEditingElement]
  );

  // Double click on edge: inline label editing. React Flow does not fire it
  // reliably, so handleEdgeClick detects double clicks too; both may run,
  // which is harmless (startEditingLink only sets state).
  const handleEdgeDoubleClick = useCallback(
    (event: React.MouseEvent, edge: Edge) => {
      event.stopPropagation();
      selectLink(edge.id);
      // A merged line stands for several links: no label of its own to edit
      if (!(edge.data as { bundle?: unknown } | undefined)?.bundle) startEditingLink(edge.id);
    },
    [selectLink, startEditingLink]
  );

  const handleFileDrop = useCallback(
    async (event: React.DragEvent) => {
      event.preventDefault();
      setIsDraggingFile(false);

      const files = Array.from(event.dataTransfer.files);
      if (files.length === 0) return;
      if (!reactFlowWrapper.current) return;

      const viewport = useViewStore.getState().viewport;
      const bounds = reactFlowWrapper.current.getBoundingClientRect();
      const basePosition = {
        x: (event.clientX - bounds.left - viewport.x) / viewport.zoom,
        y: (event.clientY - bounds.top - viewport.y) / viewport.zoom,
      };

      // Check if dropped on an element
      const target = event.target as HTMLElement;
      const nodeElement = target.closest('[data-id]');

      if (nodeElement) {
        // Dropped on an element - attach files to it
        const elementId = nodeElement.getAttribute('data-id');
        if (elementId) {
          const targetElement = elementMap.get(elementId);
          const batchId = generateUUID();
          for (const [index, file] of files.entries()) {
            const asset = await addAsset(elementId, file);
            // Record in history so the attachment can be undone
            pushAction({
              type: 'add-asset',
              undo: { snapshot: { elementId, assetId: asset.id } },
              redo: { snapshot: { elementId, file } },
            });
            try {
              const buffer = await file.arrayBuffer();
              const metadata = await metadataService.extractMetadata(file, buffer);
              if (metadata && (metadata.properties.length > 0 || metadata.geo)) {
                pushMetadataImport({
                  elementId,
                  elementLabel: targetElement?.label || '',
                  filename: file.name,
                  metadata,
                  batch: { id: batchId, index, size: files.length },
                });
              }
            } catch (err) {
              console.error('Metadata extraction failed:', err);
            }
          }
          return;
        }
      }

      // Dropped on empty canvas - create new elements with files
      const createdElements: Element[] = [];
      const batchId = generateUUID();
      for (let i = 0; i < files.length; i++) {
        const file = files[i];
        const position = {
          x: basePosition.x + i * 80,
          y: basePosition.y + i * 20,
        };

        const label = file.name.replace(/\.[^/.]+$/, ''); // Remove extension
        const newElement = await createElement(label, position, { date: new Date() });
        createdElements.push(newElement);
        if (activeTabId) {
          addTabMembers(activeTabId, [newElement.id]);
        }
        await addAsset(newElement.id, file);
        try {
          const buffer = await file.arrayBuffer();
          const metadata = await metadataService.extractMetadata(file, buffer);
          if (metadata && (metadata.properties.length > 0 || metadata.geo)) {
            pushMetadataImport({
              elementId: newElement.id,
              elementLabel: newElement.label,
              filename: file.name,
              metadata,
              batch: { id: batchId, index: i, size: files.length },
            });
          }
        } catch (err) {
          console.error('Metadata extraction failed:', err);
        }
      }

      // Record creation so the dropped element(s) can be undone (undo deletes them).
      if (createdElements.length > 0) {
        pushAction({
          type: 'create-elements',
          undo: {},
          redo: { elements: createdElements, elementIds: createdElements.map((e) => e.id) },
        });
      }
    },
    [createElement, addAsset, elementMap, pushMetadataImport, activeTabId, addTabMembers, pushAction]
  );

  const handleFileDragOver = useCallback((event: React.DragEvent) => {
    event.preventDefault();
    // Check if dragging files (not internal drag)
    if (event.dataTransfer.types.includes('Files')) {
      setIsDraggingFile(true);
    }
  }, []);

  const handleFileDragLeave = useCallback((event: React.DragEvent) => {
    event.preventDefault();
    // Only set false if leaving the wrapper entirely
    const relatedTarget = event.relatedTarget as HTMLElement;
    if (!reactFlowWrapper.current?.contains(relatedTarget)) {
      setIsDraggingFile(false);
    }
  }, []);

  useCanvasKeyboard({
    reactFlowWrapper,
    lastMousePosRef,
    elements,
    links,
    allEdges,
    currentDossier,
    selectedLinkIds,
    getSelectedElementIds,
    getSelectedLinkIds,
    clearSelection,
    selectElements,
    selectElement,
    selectLinks,
    deleteElementsWithHistory,
    deleteLinks,
    createElement,
    createGroup,
    pasteElements,
    updateElementPositions,
    pushAction,
    writeClipboard,
    activeTabId,
    tabMemberSet,
    addTabMembers,
  });

  const { handleCanvasContextMenuPaste } = useCanvasPaste({
    reactFlowWrapper,
    lastMousePosRef,
    clipboardMarker: CLIPBOARD_MARKER,
    canvasContextMenu,
    elements,
    links,
    currentDossier,
    getSelectedElementIds,
    selectElements,
    createElement,
    addAsset,
    pasteElements,
    pushAction,
    activeTabId,
    addTabMembers,
  });

  // Halo scale at load and after a programmatic viewport change (fit, tab
  // switch). Followed outside React: a re-render per zoom frame would cost more.
  useEffect(() => {
    const apply = (zoom: number) =>
      reactFlowWrapper.current?.style.setProperty('--zn-inv-zoom', String(1 / Math.max(zoom, 0.01)));
    apply(useViewStore.getState().viewport.zoom);
    return useViewStore.subscribe((state, prev) => {
      if (state.viewport.zoom !== prev.viewport.zoom) apply(state.viewport.zoom);
    });
  }, []);

  const handleViewportChange = useCallback(
    ({ x, y, zoom }: { x: number; y: number; zoom: number }) => {
      setViewport({ x, y, zoom });
      // Halos keep their on-screen size: read by the nodes through CSS, so
      // zooming re-renders nothing
      reactFlowWrapper.current?.style.setProperty('--zn-inv-zoom', String(1 / Math.max(zoom, 0.01)));
      // Only re-render on a threshold crossing: setting the same value is a
      // no-op in React, so this stays free during a pan.
      setIsZoomedOut((prev) => {
        const next = zoom < LOW_DETAIL_ZOOM;
        return prev === next ? prev : next;
      });
      liveViewportRef.current = { x, y, zoom };
      // Enter the overview as soon as the zoom drops, before React Flow mounts
      // more and more nodes during the gesture
      if (overviewEnabledRef.current && !overviewActiveRef.current && zoom < LOW_DETAIL_ZOOM &&
          countNodesInView({ x, y, zoom }, OVERVIEW_ENTER_VISIBLE) >= OVERVIEW_ENTER_VISIBLE) {
        // Called before React Flow stores the new transform
        hideAllFlowNodesNowRef.current();
        setOverviewActive(true);
      }
    },
    [setViewport, setOverviewActive]
  );

  // Flag switched, or what is displayed changed (another tab, an import):
  // follow at the current viewport. A small tab of a large dossier stays in
  // React Flow.
  useEffect(() => {
    if (!overviewEnabled) {
      setOverviewActive(false);
      return;
    }
    const live = liveViewportRef.current;
    if (overviewActiveRef.current) {
      if (countNodesInView(live, OVERVIEW_EXIT_VISIBLE) < OVERVIEW_EXIT_VISIBLE) setOverviewActive(false);
    } else if (live.zoom < LOW_DETAIL_ZOOM && countNodesInView(live, OVERVIEW_ENTER_VISIBLE) >= OVERVIEW_ENTER_VISIBLE) {
      hideAllFlowNodesNowRef.current();
      setOverviewActive(true);
    }
  }, [overviewEnabled, nodes.length, setOverviewActive]);

  // Handle selection change from selection box — throttled to avoid 60fps store updates
  const selectionChangeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingSelectionRef = useRef<{ nodes: Node[]; edges: Edge[] } | null>(null);
  const SELECTION_THROTTLE_MS = 80;

  // Whether React Flow's selected nodes/edges are exactly the rendered part of
  // the selection in the store
  const isRenderedPartOfSelection = useCallback((selNodes: Node[], selEdges: Edge[]) => {
    const { selectedElementIds: storeEls, selectedLinkIds: storeLinks } = useSelectionStore.getState();
    return isRenderedPartOf(
      selNodes.map((n) => n.id), storeEls, new Set(nodesRef.current.map((n) => n.id)),
    ) && isRenderedPartOf(
      // A merged line: the links it stands for, not its id alone (one picked from its list stays picked)
      reportedLinkIds(selEdges, storeLinks), storeLinks, new Set(edgesRef.current.flatMap(edgeLinkIds)),
    );
  }, []);

  const handleSelectionChange = useCallback(
    ({ nodes: selectedNodes, edges: selectedEdges }: { nodes: Node[]; edges: Edge[] }) => {
      if (isHandlingSelectionRef.current) return;

      pendingSelectionRef.current = { nodes: selectedNodes, edges: selectedEdges };

      if (selectionChangeTimerRef.current) return; // already scheduled

      selectionChangeTimerRef.current = setTimeout(() => {
        selectionChangeTimerRef.current = null;
        const pending = pendingSelectionRef.current;
        if (!pending) return;
        pendingSelectionRef.current = null;

        // Echo of a selection made elsewhere (filters, query): React Flow only
        // reports what it renders, and edges off screen are not rendered.
        // Writing that back would drop them from the selection.
        if (isRenderedPartOfSelection(pending.nodes, pending.edges)) return;

        if (pending.nodes.length > 0 || pending.edges.length > 0) {
          isHandlingSelectionRef.current = true;
          selectBoth(
            pending.nodes.map((n) => n.id),
            pending.edges.map((e) => e.id),
            false
          );
          queueMicrotask(() => {
            isHandlingSelectionRef.current = false;
          });
        }
      }, SELECTION_THROTTLE_MS);
    },
    [selectBoth, isRenderedPartOfSelection]
  );

  // Toolbar counts: the dossier, or in a tab its members and the links between them
  // The DataLake shown: the dossier's or a referential's (its key reads it)
  const lake = useLake(currentDossier?.id ?? '');
  const mass = useDossierMass(currentDossier ? lake.key : undefined);
  /** Where the DataLake layer puts its settings in the toolbar (MassLayer) */
  const [dataLakeToolbar, setDataLakeToolbar] = useState<HTMLDivElement | null>(null);
  const toolbarCounts = useMemo(() => {
    if (dataLake) return { elements: mass?.elements ?? 0, links: mass?.links ?? 0 };
    if (activeTabId === null) return { elements: elements.length, links: links.length };
    let elementCount = 0;
    for (const el of elements) if (tabMemberSet.has(el.id)) elementCount++;
    let linkCount = 0;
    for (const link of links) if (tabMemberSet.has(link.fromId) && tabMemberSet.has(link.toId)) linkCount++;
    return { elements: elementCount, links: linkCount };
  }, [dataLake, mass, activeTabId, tabMemberSet, elements, links]);

  return (
    <ReactFlowProvider>
      <div className="w-full h-full flex flex-col">
        {/* Toolbar */}
        <ViewToolbar
          leftContent={
            <div className="flex items-center gap-3 min-w-0 grow">
              <div className="flex items-center gap-2 text-xs text-text-secondary shrink-0">
                <span className="flex items-center gap-1">
                  <Box size={12} />
                  {toolbarCounts.elements}
                </span>
                <span className="flex items-center gap-1">
                  <Link2 size={12} />
                  {toolbarCounts.links}
                </span>
              </div>
              {dataLake && (
                <>
                  <DataLakePickToolbar dossierId={currentDossier ? lake.key : undefined} />
                  {/* The DataLake layer's settings (layout, tag), put here by it */}
                  <div ref={setDataLakeToolbar} className="contents" />
                </>
              )}
              {selectedElementIds.size + selectedLinkIds.size > 0 && (
                // No width of its own (its gap taken inside it): it fills the room left on the toolbar's
                // line, its count shortened then cut when short, so a selection never moves the toolbar
                <div className="-ml-3 w-0 grow flex items-center gap-1.5 min-w-0 overflow-hidden">
                  <div className="ml-3 w-px h-4 bg-border-default shrink-0" />
                  <div className="flex items-center gap-1.5 min-w-0">
                    <span className="text-xs text-accent font-medium truncate">
                      {selectedElementIds.size === 1 && selectedLinkIds.size === 0
                        ? tPages('dossier.toolbar.oneElement')
                        : selectedLinkIds.size === 1 && selectedElementIds.size === 0
                        ? tPages('dossier.toolbar.oneLink')
                        : tPages('dossier.toolbar.selectedCount', { count: selectedElementIds.size + selectedLinkIds.size })}
                    </span>
                    <button
                      onClick={clearSelection}
                      className="p-0.5 text-text-tertiary hover:text-text-primary rounded transition-colors shrink-0"
                      title={tPages('dossier.toolbar.deselect')}
                    >
                      <X size={12} />
                    </button>
                  </div>
                </div>
              )}
            </div>
          }
          // In the DataLake: no media, no comments, nothing to align nor lay out; redaction stays
          showMediaToggle={!dataLake}
          showCommentBadgesToggle={!dataLake}
          rightContent={
            <>
              {!dataLake && (
              <>
              <button
                onClick={toggleSnapToGrid}
                className={`p-1.5 rounded transition-colors ${snapToGrid ? 'bg-accent/10 text-accent' : 'text-text-secondary hover:bg-bg-tertiary'}`}
                title={tPages('dossier.toolbar.snapToGrid')}
              >
                <Grid3x3 size={16} />
              </button>
              <button
                onClick={toggleAlignGuides}
                className={`p-1.5 rounded transition-colors ${showAlignGuides ? 'bg-accent/10 text-accent' : 'text-text-secondary hover:bg-bg-tertiary'}`}
                title={tPages('dossier.toolbar.alignGuides')}
              >
                <Magnet size={16} />
              </button>
              <button
                onClick={toggleLegend}
                className={`p-1.5 rounded transition-colors ${showLegend ? 'bg-accent/10 text-accent' : 'text-text-secondary hover:bg-bg-tertiary'}`}
                title={tPages('dossier.toolbar.legend')}
              >
                <List size={16} />
              </button>
              <button
                onClick={toggleMinimap}
                className={`p-1.5 rounded transition-colors ${showMinimap ? 'bg-accent/10 text-accent' : 'text-text-secondary hover:bg-bg-tertiary'}`}
                title={tPages('dossier.toolbar.minimap')}
              >
                <MapIcon size={16} />
              </button>
              {(temporalDates.length > 0 || canvasTemporal.active) && (
                <TemporalToggleButton active={canvasTemporal.active} onClick={handleToggleTemporal} />
              )}
              <div className="w-px h-4 bg-border-default mx-1" />
              <AlignDropdown />
              <LayoutDropdown />
              <div className="w-px h-4 bg-border-default mx-1" />
              </>
              )}
              {/* The DataLake's own navigator, apart from the graph's */}
              {dataLake && <DataLakeTemporalToggle dossierId={currentDossier ? lake.key : undefined} />}
              <CanvasZoomControls />
            </>
          }
        />

        {/* Temporal navigator: glows what happens at the instant/period, dims the rest */}
        {canvasTemporal.active && temporalDates.length > 0 && (
          <TemporalNavigatorBar
            dates={temporalDates}
            selectedDate={canvasTemporal.date}
            periodEnd={canvasTemporal.periodEnd}
            onChange={(date, periodEnd) => setCanvasTemporal({ date, periodEnd })}
            isPlaying={isTemporalPlaying}
            onTogglePlay={() => setIsTemporalPlaying(!isTemporalPlaying)}
            extraControls={
              <button
                onClick={() => setCanvasTemporal({ showUndated: !canvasTemporal.showUndated })}
                className={`p-1 rounded ${!canvasTemporal.showUndated ? 'bg-accent text-white' : 'text-text-secondary hover:text-text-primary hover:bg-bg-tertiary'}`}
                title={tPages(canvasTemporal.showUndated ? 'dossier.toolbar.temporalUndatedHide' : 'dossier.toolbar.temporalUndatedShow')}
              >
                {canvasTemporal.showUndated ? <Eye size={14} /> : <EyeOff size={14} />}
              </button>
            }
          />
        )}

        {dataLake && <DataLakeTemporalBar dossierId={currentDossier ? lake.key : undefined} />}

        {/* Canvas */}
        <div
          ref={reactFlowWrapper}
          className={`zn-canvas-surface flex-1 relative outline-none ${importPlacementMode ? 'cursor-crosshair' : ''} ${isViewportMoving && elements.length > 500 ? 'edges-hidden' : ''}`}
          data-testid="canvas"
          data-datalake={dataLake ? '' : undefined}
          data-tutorial="canvas"
          data-report-capture="canvas"
          onPointerDownCapture={handleOverviewPointerDown}
          onClickCapture={handleOverviewClickCapture}
          onMouseMove={(e) => { lastMousePosRef.current = { x: e.clientX, y: e.clientY }; }}
          onDrop={handleFileDrop}
          onDragOver={handleFileDragOver}
          onDragLeave={handleFileDragLeave}
          tabIndex={0}
          onKeyDown={(e) => {
            // Backup handler for delete key when window listener doesn't work
            if ((e.key === 'Delete' || e.key === 'Backspace') &&
                !(e.target instanceof HTMLInputElement) &&
                !(e.target instanceof HTMLTextAreaElement)) {
              e.preventDefault();
              const selectedEls = getSelectedElementIds();
              const selectedLks = getSelectedLinkIds();
              if (selectedEls.length > 0) {
                void deleteElementsWithHistory(selectedEls);
              }
              if (selectedLks.length > 0) {
                const linksToDelete = links.filter(l => selectedLks.includes(l.id));
                pushAction({
                  type: 'delete-link',
                  undo: { links: linksToDelete },
                  redo: { linkIds: selectedLks },
                });
                deleteLinks(selectedLks);
              }
              clearSelection();
            }
          }}
        >
          {/* The links of a clicked merged line, while they are the selection */}
          {bundleTip && selectedLinkIds.size === bundleTip.ids.length && bundleTip.ids.every((id) => selectedLinkIds.has(id)) && (
            <LinkBundlePicker
              items={bundleTip.items}
              x={bundleTip.x}
              y={bundleTip.y}
              toLeft={bundleTip.toLeft}
              onPick={(id) => {
                setBundleTip(null);
                selectLink(id);
                useUIStore.getState().setSidePanelTab('detail');
              }}
            />
          )}
          {/* Gone with the selection: a click elsewhere, Escape, another link */}
          {linkTip && selectedLinkIds.has(linkTip.linkId) && (() => {
            const link = links.find((l) => l.id === linkTip.linkId);
            return link ? (
              <LinkEndsTooltip
                link={link}
                from={elementMap.get(link.fromId)}
                to={elementMap.get(link.toId)}
                x={linkTip.x}
                y={linkTip.y}
                toLeft={linkTip.toLeft}
              />
            ) : null;
          })()}
          <LowDetailContext.Provider value={isLowDetail}>
            <ReactFlow
              nodes={flowNodes}
              edges={edges}
              onNodesChange={handleNodesChange}
              onEdgesChange={handleEdgesChange}
              onConnectStart={handleConnectStart}
              onConnect={handleConnect}
              onReconnectStart={handleReconnectStart}
              onReconnect={handleReconnect}
              onNodeClick={handleNodeClick}
              onNodeDoubleClick={handleNodeDoubleClick}
              onNodeContextMenu={handleNodeContextMenu}
              onEdgeClick={handleEdgeClick}
              onEdgeDoubleClick={handleEdgeDoubleClick}
              onEdgeContextMenu={handleEdgeContextMenu}
              onPaneClick={handlePaneClick}
              onPaneContextMenu={handlePaneContextMenu}
              onSelectionContextMenu={handlePaneContextMenu}
              onDoubleClick={handlePaneDoubleClick}
              onViewportChange={handleViewportChange}
              onMoveStart={handleMoveStart}
              onMoveEnd={handleMoveEnd}
              onSelectionChange={handleSelectionChange}
              onSelectionStart={handleSelectionStart}
              onSelectionEnd={handleSelectionEnd}
              nodeTypes={nodeTypes}
              edgeTypes={edgeTypes}
              defaultViewport={initialViewport}
              snapToGrid={snapToGrid}
              snapGrid={[gridSize, gridSize]}
              // The DataLake drawn over the whole world (overseas included) needs a far lower zoom
              minZoom={dataLake ? DATALAKE_MIN_ZOOM : CANVAS_MIN_ZOOM}
              maxZoom={4}
              selectionMode={SelectionMode.Partial}
              connectionMode={ConnectionMode.Loose}
              connectionRadius={40}
              edgesReconnectable
              selectNodesOnDrag={false}
              selectionOnDrag
              panOnDrag
              selectionKeyCode="Shift"
              deleteKeyCode={null}
              disableKeyboardA11y
              panOnScroll
              zoomOnScroll
              zoomOnDoubleClick={false}
              fitView={false}
              nodeDragThreshold={2}
              onlyRenderVisibleElements
              proOptions={{ hideAttribution: true }}
            >
              <CanvasGrid gridSize={gridSize} lines={snapToGrid} />
              {overviewEnabled && (
                <OverviewLayer
                  active={overviewActive}
                  scene={overviewScene}
                  themeMode={themeMode}
                  handleRef={overviewHandleRef}
                  onBoxSelect={handleOverviewBoxSelect}
                />
              )}
              <LinksLayer scene={linksLayerScene} themeMode={themeMode} />
              {dataLake ? <MassLayer key={lake.key} dossierId={currentDossier ? lake.key : undefined} themeMode={themeMode} toolbarSlot={dataLakeToolbar} /> : null}
              <LinkWidthScale />
              <FlowStoreBridge storeRef={flowStoreRef} />
              <CanvasCaptureHandler />
              <LowDetailHandleRepair isLowDetail={isLowDetail} />
              <ViewportController />
              <RevealSelectionOnOpen />
              <FitViewController />
              {/* With the overview layer, drawn from a scene on a canvas: React Flow's
                  minimap skips hidden nodes and costs one component per node */}
              {dataLake ? null : <DraggableMinimap scene={overviewActive ? overviewScene : minimapScene} />}
              {dataLake ? null : <CanvasLegend />}
              <ImportPlacementOverlay />
              <SuggestionPreviewLines />
            </ReactFlow>
          </LowDetailContext.Provider>

          {/* Alignment guides overlay */}
          {showAlignGuides && draggedNodeInfo && (
            <AlignmentGuides
              draggedNodeId={draggedNodeInfo.id}
              dragPosition={draggedNodeInfo.position}
              nodes={displayNodes}
            />
          )}

          {/* File drop overlay */}
          {isDraggingFile && (
            <div className="absolute inset-0 bg-accent/10 border-2 border-dashed border-accent flex items-center justify-center pointer-events-none z-50">
              <div className="bg-bg-primary px-4 py-2 sketchy-border-soft node-shadow">
                <p className="text-sm text-accent font-medium">
                  Deposer pour creer un element
                </p>
              </div>
            </div>
          )}

          {/* Empty-canvas hint (onboarding) — fades out once content exists */}
          {elements.length === 0 && !isDraggingFile && !dataLake && (
            <div className="absolute inset-0 flex items-center justify-center pointer-events-none z-10">
              <p className="text-xs text-text-tertiary text-center px-4 max-w-md leading-relaxed">
                {tPages('home.onboarding.canvasHint')}
              </p>
            </div>
          )}

          {/* Context menu for elements */}
          {contextMenu && (() => {
            // URLs of the right-clicked element (single selection): the source
            // metadata field if it's a URL, or each web link written in it as
            // Markdown, plus any URL property (type 'link' or a value that
            // looks like a URL).
            const ctxEl = selectedElementIds.size <= 1 ? elementMap.get(contextMenu.elementId) : undefined;
            const propertyUrls = (ctxEl?.properties ?? []).flatMap(p => {
              const v = String(p.value ?? '').trim();
              if (!v || (p.type !== 'link' && !isUrl(v))) return [];
              // A link property may hold several URLs, one per line
              const urls = (p.type === 'link' && urlsOf(v)) || [v];
              return urls.map((u, i) => ({ key: urls.length > 1 ? `${p.key} ${i + 1}` : p.key, url: toUrl(u) }));
            });
            const sourceUrls = !ctxEl?.source
              ? []
              : isUrl(ctxEl.source) && !/\s/.test(ctxEl.source.trim())
                ? [{ key: t('labels.source'), url: toUrl(ctxEl.source) }]
                : sourceWebLinks(ctxEl.source).map(l => ({ key: `${t('labels.source')} · ${l.label}`, url: l.target }));
            const elementUrls = [...sourceUrls, ...propertyUrls];
            // Media behind the link properties of the right-clicked element, or of the selection holding it
            const media = mediaDownload(
              selectedElementIds.size > 1 && selectedElementIds.has(contextMenu.elementId)
                ? [...selectedElementIds] : [contextMenu.elementId],
              closeContextMenu,
            );
            // Shown alone: every element still shown is a target or a group
            // holding one (what "show only" keeps)
            let shownAloneHiddenCount = 0;
            if (hiddenElementIds.size > 0) {
              const targets = new Set(selectedElementIds.size > 1 && selectedElementIds.has(contextMenu.elementId)
                ? selectedElementIds : [contextMenu.elementId]);
              const kept = new Set(targets);
              for (const id of targets) {
                let parent = elementMap.get(id)?.parentGroupId ?? null;
                while (parent && !kept.has(parent)) { kept.add(parent); parent = elementMap.get(parent)?.parentGroupId ?? null; }
              }
              const shownAlone = [...targets].every((id) => !hiddenElementIds.has(id))
                && elements.every((el) => hiddenElementIds.has(el.id) || kept.has(el.id));
              if (shownAlone) shownAloneHiddenCount = hiddenElementIds.size;
            }
            return (
            <ContextMenu
              x={contextMenu.x}
              y={contextMenu.y}
              elementId={contextMenu.elementId}
              elementLabel={contextMenu.elementLabel}
              onOpenDetail={() => {
                selectElement(contextMenu.elementId);
                useUIStore.getState().setSidePanelTab('detail');
              }}
              isHidden={hiddenElementIds.has(contextMenu.elementId)}
              hasPreviewableAsset={!!contextMenu.previewAsset}
              otherSelectedId={otherSelectedElement?.id}
              otherSelectedLabel={otherSelectedElement?.label || t('empty.unnamed')}
              onFocus={handleContextMenuFocus}
              onHide={handleContextMenuHide}
              onShowOnly={handleContextMenuShowOnly}
              onShow={handleContextMenuShow}
              shownAloneHiddenCount={shownAloneHiddenCount}
              onShowHidden={showAllHidden}
              onDelete={handleContextMenuDelete}
              onCopy={handleContextMenuCopy}
              onCut={handleContextMenuCut}
              onDuplicate={handleContextMenuDuplicate}
              onCopyAsMermaid={handleCopyAsMermaid}
              onCopyAsDot={handleCopyAsDot}
              onPreview={handleContextMenuPreview}
              onFindPaths={handleFindPaths}
              onFindAllPaths={handleFindAllPaths}
              onMerge={selectedElementIds.size >= 2 ? handleMergeElements : undefined}
              isGroup={!!elementMap.get(contextMenu.elementId)?.isGroup}
              isInGroup={!!elementMap.get(contextMenu.elementId)?.parentGroupId}
              hasMultipleSelected={selectedElementIds.size > 1}
              selectedCount={selectedElementIds.size}
              onGroupSelection={canGroupSelection ? handleGroupSelection : undefined}
              onGroupGather={canGroupSelection ? handleGroupGather : undefined}
              onAddToGroup={canAddToGroup ? handleAddToGroup : undefined}
              onGatherGroup={handleGatherGroup}
              onDissolveGroup={handleDissolveGroup}
              onRemoveFromGroup={handleRemoveFromGroup}
              isPositionLocked={!!elementMap.get(contextMenu.elementId)?.isPositionLocked}
              onToggleLock={handleToggleLock}
              tabs={canvasTabs}
              activeTabId={activeTabId}
              onAddToTab={(tabId) => addIdsToTab(
                tabId,
                selectedElementIds.size > 1 ? Array.from(selectedElementIds) : [contextMenu.elementId],
              )}
              onNewTabFromSelection={canCreateTab ? () => createTabFromIds(
                selectedElementIds.size > 1 ? Array.from(selectedElementIds) : [contextMenu.elementId],
              ) : undefined}
              onMoveToTab={activeTabId !== null ? (tabId) => moveIdsToTab(
                tabId,
                selectedElementIds.size > 1 ? Array.from(selectedElementIds) : [contextMenu.elementId],
              ) : undefined}
              onMoveHere={activeTabId !== null ? () => moveIdsHere([contextMenu.elementId]) : undefined}
              onRemoveFromTab={() => removeIdsFromActiveTab(
                selectedElementIds.size > 1 ? Array.from(selectedElementIds) : [contextMenu.elementId],
              )}
              isGhostElement={activeTabId !== null && !tabMemberSet.has(contextMenu.elementId)}
              elementTabIds={getTabsForElement(contextMenu.elementId).map(t => t.id)}
              viewTabIds={viewTabIds}
              onGoToTab={(tabId) => {
                setActiveTab(tabId);
                closeContextMenu();
              }}
              onFindSimilar={selectedElementIds.size === 1 ? handleFindSimilar : undefined}
              onQueryFromSelection={selectedElementIds.size > 1 ? handleQueryFromSelection : undefined}
              onSuggestLinks={handleSuggestLinks}
              onSelectNeighbors={handleSelectNeighbors}
              onSelectLinks={allEdges.length > 0 || (overviewScene?.linkCount ?? 0) > 0 ? handleSelectLinks : undefined}
              onLinkSelection={canLinkSelection && selectedElementIds.has(contextMenu.elementId) ? handleLinkSelection : undefined}
              urls={elementUrls}
              onOpenUrl={handleOpenUrl}
              onCopyUrl={handleCopyUrl}
              mediaUrlCount={media.count}
              onDownloadMedia={media.start}
              pluginExtensions={elementPlugins}
              menuContext={{
                elementIds: selectedElementIds.size > 1
                  ? Array.from(selectedElementIds)
                  : [contextMenu.elementId],
                linkIds: [],
                dossierId: currentDossier?.id || '',
                hasTextAssets: contextMenu.previewAssets.some((a) => a.mimeType.startsWith('image/') || a.mimeType === 'application/pdf'),
              }}
              onClose={closeContextMenu}
            />
            );
          })()}

          {/* Context menu for canvas (empty space) */}
          <DataLakePointMenu />
          {canvasContextMenu && (() => {
            const media = mediaDownload([...selectedElementIds], closeCanvasContextMenu);
            return (
            <CanvasContextMenu
              x={canvasContextMenu.x}
              y={canvasContextMenu.y}
              onCreateElement={handleCanvasContextMenuCreate}
              onCreateGroup={handleCanvasContextMenuCreateGroup}
              onCreateAnnotation={handleCanvasContextMenuCreateAnnotation}
              onPaste={handleCanvasContextMenuPaste}
              selectedCount={selectedElementIds.size}
              onCopySelection={handleSelectionCopy}
              onCutSelection={handleSelectionCut}
              onDuplicateSelection={handleSelectionDuplicate}
              onDeleteSelection={handleSelectionDelete}
              onHideSelection={handleSelectionHide}
              onShowOnlySelection={handleSelectionShowOnly}
              onResetRoutes={selectionRoutedLinks.length > 0 ? handleResetSelectionRoutes : undefined}
              selectionLocked={selectionLocked}
              onToggleLockSelection={handleSelectionToggleLock}
              onGroupSelection={canGroupSelection ? handleGroupSelection : undefined}
              onGroupGather={canGroupSelection ? handleGroupGather : undefined}
              onAddToGroup={canAddToGroup ? handleAddToGroup : undefined}
              onCopyAsMermaid={handleCopyAsMermaid}
              onCopyAsDot={handleCopyAsDot}
              onFocusSelection={handleSelectionFocus}
              pathPair={selectedElementIds.size === 2 ? Array.from(selectedElementIds) as [string, string] : null}
              onFindPaths={handleFindPaths}
              onFindAllPaths={handleFindAllPaths}
              onMerge={selectedElementIds.size >= 2 ? handleMergeElements : undefined}
              onLinkSelection={canLinkSelection ? handleLinkSelection : undefined}
              onSelectNeighbors={handleSelectNeighbors}
              mediaUrlCount={media.count}
              onDownloadMedia={media.start}
              onFindSimilar={handleFindSimilar}
              onQueryFromSelection={handleQueryFromSelection}
              onSelectLinks={allEdges.length > 0 || (overviewScene?.linkCount ?? 0) > 0 ? handleSelectLinks : undefined}
              hiddenCount={hiddenElementIds.size}
              onShowHidden={showAllHidden}
              onSuggestLinks={handleSuggestLinks}
              tabs={canvasTabs}
              onAddSelectionToTab={(tabId) => addIdsToTab(tabId, Array.from(selectedElementIds))}
              onNewTabFromSelection={canCreateTab ? () => createTabFromIds(Array.from(selectedElementIds)) : undefined}
              activeTabId={activeTabId}
              onMoveSelectionToTab={activeTabId !== null ? (tabId) => moveIdsToTab(tabId, Array.from(selectedElementIds)) : undefined}
              onRemoveSelectionFromTab={activeTabId !== null ? () => removeIdsFromActiveTab(Array.from(selectedElementIds)) : undefined}
              onClose={closeCanvasContextMenu}
              pluginExtensions={[
                ...canvasPlugins,
                ...(selectedElementIds.size > 0 ? elementPlugins : []),
              ]}
              menuContext={{
                elementIds: Array.from(selectedElementIds),
                linkIds: Array.from(selectedLinkIds),
                canvasPosition: { x: canvasContextMenu.canvasX, y: canvasContextMenu.canvasY },
                hasTextAssets: false,
                dossierId: currentDossier?.id || '',
              }}
            />
            );
          })()}

          {/* Context menu for links */}
          {linkContextMenu && linkMap.has(linkContextMenu.linkId) && (
            <LinkContextMenu
              x={linkContextMenu.x}
              y={linkContextMenu.y}
              link={linkMap.get(linkContextMenu.linkId)!}
              from={elementMap.get(linkMap.get(linkContextMenu.linkId)!.fromId)}
              to={elementMap.get(linkMap.get(linkContextMenu.linkId)!.toId)}
              onOpenDetail={() => {
                selectLink(linkContextMenu.linkId);
                useUIStore.getState().setSidePanelTab('detail');
              }}
              onEditLabel={() => {
                startEditingLink(linkContextMenu.linkId);
                closeLinkContextMenu();
              }}
              onResetRoute={(() => {
                // Offset of the current route style only (curves and right angles keep their own)
                const menuLink = links.find((l) => l.id === linkContextMenu.linkId);
                if (!menuLink) return undefined;
                if (linkCurveMode === 'orthogonal') {
                  // Right angles: the offset and the route drawn by hand, both back to automatic
                  const offset = menuLink.orthogonalOffset;
                  const moved = !!offset && (offset.x !== 0 || offset.y !== 0);
                  if (!moved && !menuLink.orthogonalRoute) return undefined;
                  return () => {
                    const reset = { orthogonalOffset: null, orthogonalRoute: null };
                    updateLink(menuLink.id, reset);
                    pushAction({
                      type: 'update-link',
                      undo: { linkId: menuLink.id, linkChanges: { orthogonalOffset: offset ?? null, orthogonalRoute: menuLink.orthogonalRoute ?? null } },
                      redo: { linkId: menuLink.id, linkChanges: reset },
                    });
                    closeLinkContextMenu();
                  };
                }
                if (linkCurveMode === 'straight') {
                  // Straight: the bend points placed by hand
                  if (!menuLink.bendPoints?.length) return undefined;
                  return () => {
                    updateLink(menuLink.id, { bendPoints: null });
                    pushAction({
                      type: 'update-link',
                      undo: { linkId: menuLink.id, linkChanges: { bendPoints: menuLink.bendPoints } },
                      redo: { linkId: menuLink.id, linkChanges: { bendPoints: null } },
                    });
                    closeLinkContextMenu();
                  };
                }
                const offset = menuLink.curveOffset;
                if (!offset || (offset.x === 0 && offset.y === 0)) return undefined;
                return () => {
                  updateLink(menuLink.id, { curveOffset: { x: 0, y: 0 } });
                  closeLinkContextMenu();
                };
              })()}
              onReverse={(() => {
                // Turns the arrow round, as the Direction setting of the detail panel
                const menuLink = linkMap.get(linkContextMenu.linkId)!;
                const direction = menuLink.direction || (menuLink.directed ? 'forward' : 'none');
                if (direction !== 'forward' && direction !== 'backward') return undefined;
                const reversed = direction === 'forward' ? 'backward' : 'forward';
                return () => {
                  updateLink(menuLink.id, { direction: reversed, directed: true });
                  pushAction({
                    type: 'update-link',
                    undo: { linkId: menuLink.id, linkChanges: { direction: menuLink.direction, directed: menuLink.directed } },
                    redo: { linkId: menuLink.id, linkChanges: { direction: reversed, directed: true } },
                  });
                };
              })()}
              onSelectEnds={() => {
                const menuLink = linkMap.get(linkContextMenu.linkId)!;
                selectElements([menuLink.fromId, menuLink.toId]);
              }}
              onCopy={() => writeClipboard([], [linkContextMenu.linkId])}
              onDelete={() => {
                const linkToDelete = links.find((l) => l.id === linkContextMenu.linkId);
                if (linkToDelete) {
                  pushAction({
                    type: 'delete-link',
                    undo: { links: [linkToDelete] },
                    redo: { linkIds: [linkContextMenu.linkId] },
                  });
                }
                deleteLinks([linkContextMenu.linkId]);
                closeLinkContextMenu();
              }}
              onClose={closeLinkContextMenu}
              pluginExtensions={linkPlugins}
              menuContext={{
                elementIds: [],
                linkIds: [linkContextMenu.linkId],
                dossierId: currentDossier?.id || '',
                hasTextAssets: false,
              }}
            />
          )}

        </div>

        {/* Merge Elements Modal */}
        {mergeElements && (
          <MergeElementsModal
            isOpen={true}
            onClose={() => setMergeElements(null)}
            elements={mergeElements}
            onMerge={async (targetId, sourceIds, keep) => {
              // One after the other into the kept element; one Ctrl+Z undoes them all
              const snapshots = [];
              for (const sourceId of sourceIds) snapshots.push(await mergeElementsAction(targetId, sourceId, keep));
              pushAction({
                type: 'merge-elements',
                undo: { snapshot: snapshots },
                redo: { snapshot: snapshots },
              });
              clearSelection();
            }}
          />
        )}

        {/* Asset Preview Modal */}
        {preview && (
          <AssetPreviewModal
            asset={preview.asset}
            assets={preview.list}
            onClose={() => setPreview(null)}
          />
        )}
      </div>
    </ReactFlowProvider>
  );
}
