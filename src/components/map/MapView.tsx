import { useEffect, useRef, useMemo, useCallback, useState } from 'react';
import { useTranslation } from 'react-i18next';
import * as maplibregl from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import Supercluster from 'supercluster';
import { useDossierStore, useSelectionStore, useUIStore, useViewStore, useInsightsStore, useTabStore, useQueryStore, toast } from '../../stores';
import type { CaptureResult } from '../../stores/uiStore';
import { useHistoryStore } from '../../stores/historyStore';
import { useEvaluationModel } from '../../hooks/useEvaluationModel';
import { getDimmedElementIds } from '../../utils/filterUtils';
import { withGradedEvents } from './gradedEvents';
import type { Element, GeoData, GeoPolygon, Link, MapCamera } from '../../types';
import { getGeoCenter, isGeoPolygon, isGeoInRange, computePolygonCenter, computePolygonAreaKm2, formatAreaKm2 } from '../../utils/geo';
import { MapPin, Upload, Search, Pentagon, Trash2, Circle, Square, SquareDashed, ChevronDown, Maximize2, Crosshair, Route, X, Plus } from 'lucide-react';
import { ViewToolbar } from '../common/ViewToolbar';
import { DropdownPortal } from '../common/DropdownPortal';

import { ZoneDrawTool } from './ZoneDrawTool';
import { ZoneEditTool } from './ZoneEditTool';
import { ZoneLayers } from './ZoneLayers';
import { MapElementMenu } from './MapElementMenu';
import { MapLinkMenu } from './MapLinkMenu';
import { ContextMenuShell } from '../canvas/contextMenu/ContextMenuShell';
import type { MenuItem } from '../canvas/contextMenu/types';
import { freeCanvasSpot } from '../../utils/freeCanvasSpot';
import { TemporalNavigatorBar, TemporalToggleButton } from '../common/TemporalNavigatorBar';
import { DataLakeTemporalBar, DataLakeTemporalToggle } from '../common/DataLakeTemporal';
import { toMinuteStart, eventInterval, overlaps, navigatorWindow, closestDateIndex, computeCanvasTemporalClassification, summarizeActiveEvents, type TemporalEventSummary } from '../../utils/temporalUtils';
import { useHiddenElementIds } from '../../hooks/useHiddenElementIds';
import { TemporalEventsPopover } from '../common/TemporalEventsPopover';
import { toLocalDateKey } from '../../utils/dates';
import { DropdownMenu, DropdownItem } from '../common/DropdownMenu';
import { buildMapSVG, type MapSvgInput } from './mapSvg';
import { CanvasLegend } from '../canvas/CanvasLegend';
import { captureMapSvgInput } from './mapSvgCapture';
import { useHoverPopover } from '../../hooks/useHoverPopover';
import { useTabFilterIds } from '../../hooks/useTabFilterIds';
import { useFocusElementEvent } from '../../hooks/useFocusElementEvent';
import { emitExport } from '../../plugins/pluginEventBus';
import { downloadBlob } from '../../utils/download';
import { escapeCsvField } from '../../utils/csv';
import { resolveLayerId, buildMapStyle, ensureTerrainSource, setBasemapBuildings, add3DBuildingsLayer } from './mapStyles';
import { LINK_OUTLINE_LAYER, DENSITY_RAMP_IDS, densityColor, densityGradient, DENSITY_SOURCE, DENSITY_LAYER, DENSITY_INTENSITY, DENSITY_RADIUS, densityPointWeight, ensureDensityLayer } from './mapLayers';
import { useMapGlide } from './useMapGlide';
import { useMapTemporalGeo } from './useMapTemporalGeo';
import { useMapMarkers } from './useMapMarkers';
import { useMapLinkLayers } from './useMapLinkLayers';
import { useMapPlayback } from './useMapPlayback';
import { MASS_HEAT_RADIUS, MASS_HEAT_WEIGHT, useMapMass } from './useMapMass';
import { useMapSelectionZone } from './useMapSelectionZone';
import { DataLakeTagSelect } from '../panels/DataLakeTagSelect';
import { DataLakePointMenu } from '../panels/DataLakePointMenu';
import { useImportedZone } from '../../services/importedZone';
import { useDossierMass } from '../../hooks/useDossierMass';
import { importedIdOf } from '../../services/importedPromotion';
import type { ClusterState } from './mapHookTypes';
import { useShallow } from 'zustand/react/shallow';
import { withLakeBase } from '../../db/storageSelect';
import { lakeKey } from '../../utils/dataLakeTarget';
import { IMPORTED_ELEMENTS } from '../../db/importedData';
import { dataLakeGeoBounds } from '../../services/massView';
import { DATALAKE_MIN_ZOOM } from '../../services/massGeoLayout';
import { useImportedFocus } from '../../services/importedFocus';
import { placeGuidedPoint, useGuidedQuery } from '../../services/guidedQuery';
import { useEditPoint } from './useEditPoint';
import { placeEditPoint, useDataLakeEditPick } from '../../services/dataLakeEditPick';
import { useGuidedWhere } from './useGuidedWhere';

/** Dossiers whose DataLake map was framed on its elements once in this session. */
const framedDataLakeMaps = new Set<string>();

/** Where the map looks, as a saved view keeps it */
function cameraOf(map: maplibregl.Map): MapCamera {
  const { lng, lat } = map.getCenter();
  return { lng, lat, zoom: map.getZoom(), pitch: map.getPitch(), bearing: map.getBearing() };
}

/** Links hidden on the map: one stable empty list */
const NO_LINKS: Link[] = [];

/**
 * Where an element made from the map lands on the canvas: the free place
 * nearest the centre of its viewport, not on top of the elements already there
 */
function canvasSpotForNewElement() {
  const { viewport } = useViewStore.getState();
  const center = { x: (-viewport.x + 600) / viewport.zoom, y: (-viewport.y + 400) / viewport.zoom };
  return freeCanvasSpot(center, useDossierStore.getState().elements.map((el) => el.position));
}

export function MapView() {
  const { t, i18n } = useTranslation('pages');
  const mapContainerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);
  const markersRef = useRef<Map<string, maplibregl.Marker>>(new Map());
  const clusterMarkersRef = useRef<Map<number, maplibregl.Marker>>(new Map());
  // Link labels stay DOM overlays (boxed text, never hidden by collisions)
  const linkLabelMarkersRef = useRef<Map<string, maplibregl.Marker>>(new Map());
  // Unlocated neighbours unfolded around their located element (one overlay per element)
  const offMapMarkersRef = useRef<Map<string, maplibregl.Marker>>(new Map());
  // Pixel spread of each element marker (spiderfy), so the overlays follow it
  const markerOffsetsRef = useRef<Map<string, [number, number]>>(new Map());
  const selectLinkRef = useRef<(id: string) => void>(() => {});
  const superclusterRef = useRef<Supercluster<{ elementId: string }, Supercluster.AnyProps> | null>(null);
  const clusterStateRef = useRef<Map<string, ClusterState>>(new Map());
  const elementIdToFirstMarkerKeyRef = useRef<Map<string, string>>(new Map());
  // Per-cluster metadata for click handling (center, member keys, whether the members are
  // co-located so that zooming can never separate them — in which case we spiderfy instead).
  // Selection framing on first show: skipped when a view gives the framing
  const didAutoZoomRef = useRef(false);
  const clusterMetaRef = useRef<Map<number, { center: [number, number]; leafKeys: string[]; degenerate: boolean }>>(new Map());
  // Member markerKeys the user explicitly expanded (spiderfied) by clicking a co-located cluster.
  const forceSpiderfyKeysRef = useRef<Set<string>>(new Set());
  const mapLoadedRef = useRef(false);

  // Track clustering state for dynamic link positioning
  const [clusteringVersion, setClusteringVersion] = useState(0);

  // Place search (Nominatim)
  const [placeQuery, setPlaceQuery] = useState('');
  const [placeSearching, setPlaceSearching] = useState(false);
  const placeSearchMarkerRef = useRef<maplibregl.Marker | null>(null);

  // Map preferences (persisted in uiStore), set from the display panel
  const activeBaseLayer = useUIStore((s) => s.mapBaseLayer);
  const ofmVariant = useUIStore((s) => s.mapOfmVariant);
  const is3D = useUIStore((s) => s.map3D);
  const show3DBuildings = useUIStore((s) => s.map3DBuildings);
  const showDensity = useUIStore((s) => s.mapHeatmap);
  const densitySource = useUIStore((s) => s.mapHeatmapSource);
  const densityIntensity = useUIStore((s) => s.mapHeatmapIntensity);
  const densityRampId = useUIStore((s) => s.mapHeatmapRamp);
  const densityPerElement = useUIStore((s) => s.mapHeatmapPerElement);
  const showMarkerLabels = useUIStore((s) => s.mapMarkerLabels);
  const showTagIcons = useUIStore((s) => s.mapTagIcons);
  const showLinks = useUIStore((s) => s.mapLinks);
  const showLinkLabels = useUIStore((s) => s.mapLinkLabels);
  const show3DBuildingsRef = useRef(show3DBuildings);
  useEffect(() => { show3DBuildingsRef.current = show3DBuildings; }, [show3DBuildings]);
  const is3DRef = useRef(is3D);
  useEffect(() => { is3DRef.current = is3D; }, [is3D]);

  // Track manually dragged positions
  const [draggedPositions, setDraggedPositions] = useState<Map<string, GeoData>>(new Map());

  // Zone drawing mode
  const [isDrawingZone, setIsDrawingZone] = useState(false);
  const [showZoneShapeMenu, setShowZoneShapeMenu] = useState(false);
  const zoneShapeButtonRef = useRef<HTMLButtonElement>(null);
  const closeZoneShapeMenu = useCallback(() => setShowZoneShapeMenu(false), []);
  const zoneShape = useUIStore((s) => s.zoneShape);
  const setZoneShape = useUIStore((s) => s.setZoneShape);
  // Zone editing mode (editing polygon vertices)
  const [editingZoneId, setEditingZoneId] = useState<string | null>(null);
  // A click while a zone is drawn places a vertex: it does not open a point of the imported mass
  const drawingZoneRef = useRef(false);
  useEffect(() => { drawingZoneRef.current = isDrawingZone; }, [isDrawingZone]);

  const [temporalMode, setTemporalMode] = useState(false);
  const [selectedDate, setSelectedDate] = useState<Date | null>(null);
  // End of the selected period; null = instant mode (selectedDate only)
  const [periodEnd, setPeriodEnd] = useState<Date | null>(null);
  // Period mode: [selectedDate, periodEnd]; null in instant mode
  const periodWindow = useMemo(
    () => (temporalMode && selectedDate && periodEnd ? navigatorWindow(selectedDate, periodEnd) : null),
    [temporalMode, selectedDate, periodEnd]
  );
  const [isPlaying, setIsPlaying] = useState(false);
  const [temporalFollowCamera, setTemporalFollowCamera] = useState(false);
  const [temporalTrace, setTemporalTrace] = useState(false);
  const isPlayingRef = useRef(false);
  useEffect(() => { isPlayingRef.current = isPlaying; }, [isPlaying]);
  // Publish the temporal scrubber into the view store so other views
  // and plugins can follow the scrubbed instant (deduped in the store).
  // In period mode the published instant is the end of the period (the
  // leading edge while playing), and `startMs` the start of the window the
  // map shows.
  useEffect(() => {
    const instant = periodEnd ?? selectedDate;
    useViewStore.getState().setMapTemporal({
      active: temporalMode,
      dateMs: temporalMode && instant ? instant.getTime() : null,
      startMs: periodWindow ? periodWindow.from : null,
    });
  }, [temporalMode, selectedDate, periodEnd, periodWindow]);
  useEffect(() => () => {
    // Leaving the map view ends the scrub for followers.
    useViewStore.getState().setMapTemporal({ active: false, dateMs: null, startMs: null });
  }, []);

  const { elements: storeElements, links, assets, comments, updateElement, createElement, deleteElements, currentDossier } = useDossierStore(useShallow((s) => ({ elements: s.elements, links: s.links, assets: s.assets, comments: s.comments, updateElement: s.updateElement, createElement: s.createElement, deleteElements: s.deleteElements, currentDossier: s.currentDossier })));
  const evaluationModel = useEvaluationModel();
  const pushAction = useHistoryStore((s) => s.pushAction);
  const { selectedElementIds, selectedLinkIds, selectElement, selectLink, clearSelection, setFocusedEventId } = useSelectionStore(useShallow((s) => ({ selectedElementIds: s.selectedElementIds, selectedLinkIds: s.selectedLinkIds, selectElement: s.selectElement, selectLink: s.selectLink, clearSelection: s.clearSelection, setFocusedEventId: s.setFocusedEventId })));
  const themeMode = useUIStore((state) => state.themeMode);
  const hideMedia = useUIStore((state) => state.hideMedia);
  const anonymousMode = useUIStore((state) => state.anonymousMode);
  const showCommentBadges = useUIStore((state) => state.showCommentBadges);
  const registerCaptureHandler = useUIStore((state) => state.registerCaptureHandler);
  const unregisterCaptureHandler = useUIStore((state) => state.unregisterCaptureHandler);
  const { filters, hiddenElementIds } = useViewStore(useShallow((s) => ({ filters: s.filters, hiddenElementIds: s.hiddenElementIds })));
  // Graded events outside the grading filters are left out of the map
  // (markers, trajectories, temporal steps); the store keeps them
  const { minConfidence, evaluationSources, evaluationInfos } = filters;
  const elements = useMemo(
    () => withGradedEvents(storeElements, { minConfidence, evaluationSources, evaluationInfos }, evaluationModel),
    [storeElements, minConfidence, evaluationSources, evaluationInfos, evaluationModel],
  );
  // Hidden by hand, or outside the filters when the user chose to hide them
  const viewHiddenIds = useHiddenElementIds();
  const { highlightedElementIds: insightsHighlightedIds } = useInsightsStore(useShallow((s) => ({ highlightedElementIds: s.highlightedElementIds })));
  const queryFilterActive = useQueryStore((s) => s.isFilterActive);
  const queryMatchElementIds = useQueryStore((s) => s.matchingElementIds);
  const queryMatchLinkIds = useQueryStore((s) => s.matchingLinkIds);
  const activeTabId = useTabStore((s) => s.activeTabId);
  const tabMemberSet = useTabStore((s) => s.memberSet);
  const tabGhostIds = useTabStore((s) => s.ghostIds);
  // The DataLake: the imported mass, with the elements carried from it to the working graph
  const dataLake = useTabStore((s) => s.dataLake);
  // The DataLake shown (the dossier's or a referential's): its key reads it and keys what was read of it
  const lakeId = currentDossier ? lakeKey(currentDossier.id, dataLake) : undefined;
  // In a DataLake, the copies of its rows only (a referential's and the dossier's are not each other's)
  const mapElements = useMemo(() => (dataLake ? elements.filter((el) => importedIdOf(el, dataLake) !== null) : elements), [dataLake, elements]);

  // Calculate dimmed element IDs based on filters, focus, and insights highlighting
  const tabFilterIds = useTabFilterIds();
  const dimmedElementIds = useMemo(() => {
    let dimmed: Set<string>;
    if (insightsHighlightedIds.size > 0) {
      dimmed = new Set<string>();
      elements.forEach((el) => {
        if (!insightsHighlightedIds.has(el.id)) dimmed.add(el.id);
      });
    } else {
      dimmed = getDimmedElementIds(elements, filters, hiddenElementIds, evaluationModel, tabFilterIds);
    }
    // ZNQuery canvas filter: dim elements not matching the query
    if (queryFilterActive && queryMatchElementIds.size > 0) {
      for (const el of elements) {
        if (!queryMatchElementIds.has(el.id)) {
          dimmed.add(el.id);
        }
      }
    }
    return dimmed;
  }, [elements, links, filters, hiddenElementIds, insightsHighlightedIds, queryFilterActive, queryMatchElementIds, evaluationModel, tabFilterIds]);

  // Extend dimming: tab ghost elements appear dimmed on map
  const effectiveDimmedIds = useMemo(() => {
    if (tabGhostIds.size === 0) return dimmedElementIds;
    const combined = new Set(dimmedElementIds);
    tabGhostIds.forEach(id => combined.add(id));
    return combined;
  }, [dimmedElementIds, activeTabId, tabGhostIds]);

  const assetMap = useMemo(() => {
    const map = new Map<string, string | null>();
    assets.forEach((asset) => {
      map.set(asset.id, asset.thumbnailDataUrl);
    });
    return map;
  }, [assets]);

  const unresolvedCommentCounts = useMemo(() => {
    const counts = new Map<string, number>();
    comments.forEach((comment) => {
      if (comment.targetType === 'element' && !comment.resolved) {
        counts.set(comment.targetId, (counts.get(comment.targetId) || 0) + 1);
      }
    });
    return counts;
  }, [comments]);

  const {
    propertyIntervals,
    timeRange,
    eventDates,
    isLinkActiveAtTime,
    isOnMap,
    resolvedGeoElements,
    geoElements,
    eventZoneIds,
    geoElementIds,
    geoLinks,
  } = useMapTemporalGeo({
    elements: mapElements,
    links,
    filters,
    viewHiddenIds,
    activeTabId,
    tabMemberSet,
    tabGhostIds,
    effectiveDimmedIds,
    temporalMode,
    selectedDate,
    periodWindow,
    temporalTrace,
  });

  // Direct neighbours with no position at all (no coordinates, no located
  // event), per located element on the map: shown as a "+N" badge on its
  // marker, unfolded around it on click. Hidden, filtered-out and out-of-tab
  // neighbours do not count, nor, in temporal mode, those of inactive links.
  const offMapNeighbors = useMemo(() => {
    const result = new Map<string, Element[]>();
    if (showDensity) return result;
    // In a DataLake, its copies alone: another element of the graph is not unfolded on its map
    const byId = new Map(mapElements.map((el) => [el.id, el]));
    const isUnlocated = (el: Element) => !el.geo && !(el.events || []).some((e) => e.geo);
    const seen = new Map<string, Set<string>>();
    for (const link of links) {
      if (temporalMode && selectedDate && !isLinkActiveAtTime(link)) continue;
      for (const [anchorId, otherId] of [[link.fromId, link.toId], [link.toId, link.fromId]]) {
        if (!geoElementIds.has(anchorId) || effectiveDimmedIds.has(anchorId)) continue;
        const other = byId.get(otherId);
        if (!other || other.isAnnotation || !isUnlocated(other)) continue;
        if (!isOnMap(otherId) || effectiveDimmedIds.has(otherId)) continue;
        let ids = seen.get(anchorId);
        if (!ids) { ids = new Set(); seen.set(anchorId, ids); }
        if (ids.has(otherId)) continue;
        ids.add(otherId);
        const list = result.get(anchorId);
        if (list) list.push(other); else result.set(anchorId, [other]);
      }
    }
    for (const list of result.values()) list.sort((a, b) => (a.label || '').localeCompare(b.label || ''));
    return result;
  }, [showDensity, mapElements, links, temporalMode, selectedDate, isLinkActiveAtTime, geoElementIds, effectiveDimmedIds, isOnMap]);

  // Located elements whose unlocated neighbours are unfolded
  const [offMapExpanded, setOffMapExpanded] = useState<Set<string>>(new Set());
  const toggleOffMapRef = useRef((_elementId: string) => {});
  // Element menu (right-click on a marker); a new key per opening remounts it
  // `at`: where a zone was right-clicked, offered for a new element or zone there too
  const [elementMenu, setElementMenu] = useState<{ x: number; y: number; elementId: string; key: number; at?: { lng: number; lat: number } } | null>(null);
  const openElementMenuRef = useRef((elementId: string, x: number, y: number, at?: { lng: number; lat: number }) => {
    setElementMenu({ x, y, elementId, key: Date.now(), at });
  });
  const closeElementMenu = useCallback(() => setElementMenu(null), []);
  // Map menu (right-click on the map itself): an element or a zone there
  const [mapMenu, setMapMenu] = useState<{ x: number; y: number; lng: number; lat: number; key: number } | null>(null);
  const closeMapMenu = useCallback(() => setMapMenu(null), []);
  // Link menu (right-click on a link line)
  const [linkMenu, setLinkMenu] = useState<{ x: number; y: number; linkId: string; key: number } | null>(null);
  const closeLinkMenu = useCallback(() => setLinkMenu(null), []);
  const openMapMenuRef = useRef((_e: maplibregl.MapMouseEvent) => {});
  const zoneClickRef = useRef((_id: string, _additive: boolean) => {});
  toggleOffMapRef.current = (elementId: string) => {
    setOffMapExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(elementId)) next.delete(elementId); else next.add(elementId);
      return next;
    });
  };

  // Temporal mode: events of each element at the instant/period, same rule as
  // the canvas. Shown as a badge under the element's primary marker.
  const temporalEventSummaries = useMemo(() => {
    const summaries = new Map<string, TemporalEventSummary>();
    if (!temporalMode || !selectedDate) return summaries;
    const classification = computeCanvasTemporalClassification(elements, links, selectedDate, periodEnd);
    for (const [id, events] of classification.activeEventsByElement) {
      summaries.set(id, summarizeActiveEvents(events, i18n.language));
    }
    return summaries;
  }, [temporalMode, selectedDate, periodEnd, elements, links, i18n.language]);

  // Event list popover opened from a marker badge (markers are plain DOM, so
  // their listeners reach React state through refs)
  const eventPopover = useHoverPopover();
  const eventPopoverAnchorRef = useRef<HTMLElement | null>(null);
  const [eventPopoverElementId, setEventPopoverElementId] = useState<string | null>(null);
  const eventPopoverHandlersRef = useRef({
    open: (_elementId: string, _anchor: HTMLElement) => {},
    toggle: (_elementId: string, _anchor: HTMLElement) => {},
    scheduleClose: () => {},
  });
  const focusElementEvent = useFocusElementEvent();
  useEffect(() => {
    // A single event: the list would only repeat the badge, so no hover list
    // and a click opens the event in the side panel directly.
    const openFor = (elementId: string, anchor: HTMLElement) => {
      const summary = temporalEventSummaries.get(elementId);
      if (!summary || summary.moreCount === 0) return;
      eventPopoverAnchorRef.current = anchor;
      setEventPopoverElementId(elementId);
      eventPopover.open();
    };
    eventPopoverHandlersRef.current = {
      open: openFor,
      toggle: (elementId, anchor) => {
        const summary = temporalEventSummaries.get(elementId);
        if (!summary) return;
        if (summary.moreCount === 0) focusElementEvent(elementId, summary.events[0].id);
        else if (eventPopover.isOpen && eventPopoverAnchorRef.current === anchor) eventPopover.close();
        else openFor(elementId, anchor);
      },
      scheduleClose: eventPopover.scheduleClose,
    };
  }, [eventPopover, temporalEventSummaries, focusElementEvent]);
  const eventPopoverSummary = eventPopoverElementId ? temporalEventSummaries.get(eventPopoverElementId) : undefined;
  const closeEventPopover = eventPopover.close;
  useEffect(() => {
    if (!temporalMode) closeEventPopover();
  }, [temporalMode, closeEventPopover]);

  useEffect(() => {
    if (!mapContainerRef.current || mapRef.current) return;

    const { mapBaseLayer: initLayer, map3D: init3D, themeMode: initTheme, mapOfmVariant: initVariant } = useUIStore.getState();
    // A view being opened gives the framing; otherwise the centre of France
    const viewCamera = useViewStore.getState().pendingMapCamera;
    if (viewCamera) {
      useViewStore.getState().clearPendingMapCamera();
      didAutoZoomRef.current = true;
    }
    const map = new maplibregl.Map({
      container: mapContainerRef.current,
      style: buildMapStyle(resolveLayerId(initLayer, initTheme === 'dark', initVariant), init3D),
      center: viewCamera ? [viewCamera.lng, viewCamera.lat] : [1.888334, 46.603354], // Center of France [lng, lat]
      zoom: viewCamera?.zoom ?? 6,
      pitch: viewCamera?.pitch ?? (init3D ? 45 : 0),
      bearing: viewCamera?.bearing ?? 0,
      maxPitch: 70,
      renderWorldCopies: false,
      canvasContextAttributes: { preserveDrawingBuffer: true },
    });

    map.addControl(new maplibregl.NavigationControl({ showCompass: true, visualizePitch: true }), 'top-right');

    map.on('click', (e) => {
      // The guided search waiting for its point: this click places it, nothing else
      if (useGuidedQuery.getState().picking) {
        placeGuidedPoint(e.lngLat.lat, e.lngLat.lng);
        return;
      }
      // A DataLake element's place being pointed: this click gives it, nothing else
      if (useDataLakeEditPick.getState().picking) {
        placeEditPoint(e.lngLat.lat, e.lngLat.lng);
        return;
      }
      // Only clear selection if clicking on the map background (not a marker)
      // Shift / Ctrl / Cmd held: the click adds to the selection (a zone), it does not empty it
      const { shiftKey, ctrlKey, metaKey } = e.originalEvent;
      if (!(shiftKey || ctrlKey || metaKey) && !(e.originalEvent.target as HTMLElement).closest('.map-marker-card, .map-marker-simple, .cluster-icon, .map-offmap')) {
        clearSelection();
        // Collapse any force-expanded (spiderfied) cluster
        if (forceSpiderfyKeysRef.current.size > 0) {
          forceSpiderfyKeysRef.current = new Set();
          setClusteringVersion(v => v + 1);
        }
      }
    });

    // Link lines: registered once by layer id, valid across style reloads
    // (the layer is re-added under the same id). The outline is the widest.
    map.on('click', LINK_OUTLINE_LAYER, (e) => {
      const linkId = e.features?.[0]?.properties?.linkId;
      if (typeof linkId === 'string') {
        e.preventDefault();
        selectLinkRef.current(linkId);
      }
    });
    map.on('mouseenter', LINK_OUTLINE_LAYER, () => { map.getCanvas().style.cursor = 'pointer'; });
    map.on('mouseleave', LINK_OUTLINE_LAYER, () => { map.getCanvas().style.cursor = ''; });

    map.on('zoomend', () => {
      // Zooming re-clusters from scratch — drop any manual spiderfy expansion.
      forceSpiderfyKeysRef.current = new Set();
      setClusteringVersion(v => v + 1);
    });

    useViewStore.getState().setMapCamera(cameraOf(map));
    map.on('moveend', () => {
      setClusteringVersion(v => v + 1);
      useViewStore.getState().setMapCamera(cameraOf(map));
    });

    // The element menu and the event list are anchored to a marker: close them when the map moves
    map.on('movestart', () => {
      setElementMenu(null);
      setMapMenu(null);
      setLinkMenu(null);
      eventPopoverHandlersRef.current.scheduleClose();
    });

    map.on('contextmenu', (e) => openMapMenuRef.current(e));
    // Shift+click: MapLibre takes it for a box zoom, swallows the click and
    // reports a box zoom cancelled. On a zone, it adds it to the selection.
    map.on('boxzoomcancel', (e) => {
      const ev = e.originalEvent;
      if (!(ev instanceof MouseEvent) || !map.getLayer('zones-fill')) return;
      const rect = map.getCanvas().getBoundingClientRect();
      const id = map.queryRenderedFeatures([ev.clientX - rect.left, ev.clientY - rect.top], { layers: ['zones-fill'] })[0]?.properties?.id;
      if (typeof id === 'string') zoneClickRef.current(id, true);
    });

    map.on('load', () => {
      mapLoadedRef.current = true;
      const { map3D: load3D, map3DBuildings: loadBuildings } = useUIStore.getState();
      if (load3D) {
        ensureTerrainSource(map);
        map.setProjection({ type: 'globe' });
        map.setTerrain({ source: 'terrain-dem', exaggeration: 1.5 });
      }
      if (loadBuildings) {
        add3DBuildingsLayer(map);
      } else {
        setBasemapBuildings(map, false);
      }
      setClusteringVersion(v => v + 1);
    });

    mapRef.current = map;

    return () => {
      mapLoadedRef.current = false;
      markersRef.current.forEach(m => m.remove());
      markersRef.current.clear();
      offMapMarkersRef.current.forEach(m => m.remove());
      offMapMarkersRef.current.clear();
      clusterMarkersRef.current.forEach(m => m.remove());
      clusterMarkersRef.current.clear();
      // Link layers go with the map; their label overlays are DOM
      linkLabelMarkersRef.current.forEach(m => m.remove());
      linkLabelMarkersRef.current.clear();
      map.remove();
      mapRef.current = null;
    };
  }, [clearSelection]);

  // Switch base layer
  //
  // Skipped on mount: the map is already constructed with this exact style, so
  // calling setStyle again while the first one is still loading makes MapLibre
  // rebuild from scratch ("Unable to perform style diff"). The initial
  // 'load' handler is what flags the map ready and triggers the first link
  // build, so nothing is lost by not reloading the style here.
  const baseLayerInitRef = useRef(true);
  useEffect(() => {
    if (baseLayerInitRef.current) { baseLayerInitRef.current = false; return; }
    const map = mapRef.current;
    if (!map) return;
    // setStyle removes the link sources and layers; the link effect, re-run
    // on styledata below, adds them back
    map.setStyle(buildMapStyle(resolveLayerId(activeBaseLayer, themeMode === 'dark', ofmVariant), is3DRef.current));
    // Re-flag as loaded once the new style is actually in place.
    //
    // Neither 'style.load' nor 'idle' is reliable here. style.load only fires
    // when MapLibre rebuilds the style, not when it diffs two similar ones;
    // idle can fire before a remote style (OpenFreeMap) has finished loading.
    // In both cases the callback was missed or ran too early, so the link
    // layers were never rebuilt although their DOM markers had just been
    // removed above — switching basemap silently dropped every link line.
    //
    // 'styledata' fires once MapLibre has applied the new style, which is all
    // that adding sources and layers requires. isStyleLoaded() is deliberately
    // not consulted: it stays false while the style's own sources are still
    // fetching, so gating on it stalled the rebuild indefinitely.
    const onStyleReady = () => {
      mapLoadedRef.current = true;
      if (is3DRef.current) {
        ensureTerrainSource(map);
        map.setProjection({ type: 'globe' });
        map.setTerrain({ source: 'terrain-dem', exaggeration: 1.5 });
      }
      if (show3DBuildingsRef.current) {
        add3DBuildingsLayer(map);
      } else {
        // A freshly loaded style brings its own extrusions back: hide them
        // again so the toggle still reflects what is on screen.
        setBasemapBuildings(map, false);
      }
      setClusteringVersion(v => v + 1);
    };
    map.once('styledata', onStyleReady);
    // themeMode is a dependency: OpenFreeMap ships a light style and a dark
    // one, so switching theme reloads the style. i18n.language no longer is,
    // since the localized OSM raster entry was dropped.
  }, [activeBaseLayer, themeMode, ofmVariant]);

  // Toggle 3D mode (projection + terrain + pitch) without full style reload
  const is3DInitRef = useRef(true); // skip first render (handled by init)
  useEffect(() => {
    if (is3DInitRef.current) { is3DInitRef.current = false; return; }
    const map = mapRef.current;
    if (!map || !mapLoadedRef.current) return;
    if (is3D) {
      ensureTerrainSource(map);
      map.setProjection({ type: 'globe' });
      map.setTerrain({ source: 'terrain-dem', exaggeration: 1.5 });
      map.easeTo({ pitch: 45, duration: 600 });
      if (show3DBuildingsRef.current) add3DBuildingsLayer(map);
    } else {
      try { map.setTerrain(undefined as any); } catch { /* ignore */ }
      map.setProjection({ type: 'mercator' });
      map.easeTo({ pitch: 0, duration: 600 });
      // Remove terrain source to fully disable 3D terrain
      try { if (map.getSource('terrain-dem')) map.removeSource('terrain-dem'); } catch { /* ignore */ }
      // Keep 3D buildings if user has them enabled
      if (!show3DBuildingsRef.current && map.getLayer('3d-buildings')) {
        map.removeLayer('3d-buildings');
        setBasemapBuildings(map, false);
        // The source is deliberately left in place: on an OpenFreeMap basemap
        // it belongs to the style itself, and removing it would take the whole
        // map down. A vector source no layer consumes fetches nothing.
      }
    }
  }, [is3D]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapLoadedRef.current) return;
    if (show3DBuildings) {
      add3DBuildingsLayer(map);
    } else {
      if (map.getLayer('3d-buildings')) map.removeLayer('3d-buildings');
      setBasemapBuildings(map, false);
      // Same as above: never remove a source the basemap may own.
    }
  }, [show3DBuildings]);

  // Track drag start position for undo/redo
  const dragStartGeoRef = useRef<{ id: string; geo: import('../../types').GeoData } | null>(null);
  const isDraggingRef = useRef(false);
  // Set by useMapLinkLayers, called while a marker is dragged (useMapMarkers) or glides (useMapGlide)
  const linkDragPreviewRef = useRef((_shifts: ReadonlyMap<string, [number, number]>) => {});

  // Clean up dragged positions when elements are removed
  useEffect(() => {
    const currentIds = new Set(elements.map((el) => el.id));
    setDraggedPositions(prev => {
      let changed = false;
      const next = new Map(prev);
      next.forEach((_, id) => {
        if (!currentIds.has(id)) { next.delete(id); changed = true; }
      });
      return changed ? next : prev;
    });
  }, [elements]);

  // Compute effective positions (dragged positions override resolved positions)
  const effectiveGeoElements = useMemo(() => {
    return geoElements.map((el) => {
      const draggedPos = draggedPositions.get(el.id);
      if (draggedPos) return { ...el, geo: draggedPos };
      return el;
    });
  }, [geoElements, draggedPositions]);

  const effectiveGeoElementsRef = useRef(effectiveGeoElements);
  effectiveGeoElementsRef.current = effectiveGeoElements;

  // Elements placed on the map, and how many of them the filters keep
  const locatedCounts = useMemo(() => {
    const ids = geoElementIds;
    let kept = 0;
    for (const id of ids) if (!effectiveDimmedIds.has(id)) kept++;
    return { total: ids.size, kept };
  }, [geoElementIds, effectiveDimmedIds]);

  // Points of the density overlay. Dimmed elements (outside the filters, the
  // query or the tab) do not count: the density shows what is kept.
  const densityPoints = useMemo((): GeoJSON.Feature<GeoJSON.Point>[] => {
    if (!showDensity) return [];
    const points: GeoJSON.Feature<GeoJSON.Point>[] = [];
    const add = (geo: GeoData, w = 1) => {
      if (!isGeoInRange(geo)) return;
      const c = getGeoCenter(geo);
      points.push({ type: 'Feature', geometry: { type: 'Point', coordinates: [c.lng, c.lat] }, properties: { w } });
    };
    if (densitySource === 'elements') {
      // One point per element shown, at its current position
      for (const el of effectiveGeoElements) {
        if (el._clusterExclude || effectiveDimmedIds.has(el.id)) continue;
        add(el.geo);
      }
      return points;
    }
    // Every located event; with the navigator, those of the period, or those
    // up to the instant (the density builds up while playing)
    const instant = temporalMode && selectedDate && !periodWindow ? toMinuteStart(selectedDate).getTime() : null;
    // In a DataLake, the events of its copies alone (not those of the rest of the graph)
    for (const el of mapElements) {
      if (!isOnMap(el.id) || effectiveDimmedIds.has(el.id)) continue;
      const kept: GeoData[] = [];
      for (const ev of el.events || []) {
        if (!ev.geo) continue;
        if (periodWindow) {
          const interval = eventInterval(ev);
          if (!interval || !overlaps(interval, periodWindow)) continue;
        } else if (instant !== null) {
          if (!ev.date || toMinuteStart(ev.date).getTime() > instant) continue;
        }
        kept.push(ev.geo);
      }
      // Per element: n events weigh sqrt(n) together, not n
      const w = densityPerElement && kept.length > 0 ? 1 / Math.sqrt(kept.length) : 1;
      for (const geo of kept) add(geo, w);
    }
    return points;
  }, [showDensity, densitySource, densityPerElement, effectiveGeoElements, effectiveDimmedIds, mapElements, isOnMap, temporalMode, selectedDate, periodWindow]);

  // Synthesis capture under way: markers are not gathered in clusters
  const [captureUnclustered, setCaptureUnclustered] = useState(false);
  const { geoElementById } = useMapMarkers({
    mapRef,
    markersRef,
    clusterMarkersRef,
    offMapMarkersRef,
    markerOffsetsRef,
    superclusterRef,
    clusterStateRef,
    elementIdToFirstMarkerKeyRef,
    clusterMetaRef,
    forceSpiderfyKeysRef,
    toggleOffMapRef,
    openElementMenuRef,
    eventPopoverHandlersRef,
    dragStartGeoRef,
    isDraggingRef,
    effectiveGeoElementsRef,
    effectiveGeoElements,
    selectedElementIds,
    effectiveDimmedIds,
    assetMap,
    unresolvedCommentCounts,
    temporalEventSummaries,
    offMapNeighbors,
    offMapExpanded,
    setOffMapExpanded,
    editingZoneId,
    eventZoneIds,
    showDensity,
    unclustered: captureUnclustered,
    anonymousMode,
    showLabels: showMarkerLabels,
    showTagIcons,
    hideMedia,
    showCommentBadges,
    clusteringVersion,
    setClusteringVersion,
    setDraggedPositions,
    linkDragPreviewRef,
    selectElement,
    setFocusedEventId,
    updateElement,
    pushAction,
    t,
  });

  // The dossier's imported mass placed on the map (read by query, never in the stores)
  const mass = useDossierMass(lakeId);
  const massOnMap = dataLake ? (mass?.geo ?? 0) : 0;
  // On the DataLake's places, the density is the mass's own: its heatmap, read by counts per cell
  const massHeat = showDensity && massOnMap > 0;
  // The place of the query panel's guided search, drawn on the map
  useGuidedWhere(mapRef, mapLoadedRef, clusteringVersion);
  useEditPoint(mapRef, mapLoadedRef, clusteringVersion);
  const massHeatPoints = useMapMass({ mapRef, mapLoadedRef, version: clusteringVersion, dossierId: lakeId, geoCount: massOnMap, themeMode, suspendedRef: drawingZoneRef, heat: massHeat });
  const heatPoints = massHeat ? massHeatPoints : densityPoints;
  // Positions in the densest cell of the view: the top of the DataLake's scale
  const heatMax = useMemo(() => {
    let max = 0;
    for (const p of massHeatPoints) max = Math.max(max, Number(p.properties?.n ?? 0));
    return max;
  }, [massHeatPoints]);
  // The DataLake's zone of selection: the Zone tool draws it there (not an element of the graph)
  const selectsMass = dataLake && massOnMap > 0;
  useMapSelectionZone({ mapRef, mapLoadedRef, version: clusteringVersion, active: dataLake !== null, themeMode });
  const selectionZone = useImportedZone((s) => s.zone);
  const selectionCount = useImportedZone((s) => s.count);

  useMapLinkLayers({
    mapRef,
    mapLoadedRef,
    linkLabelMarkersRef,
    selectLinkRef,
    clusterStateRef,
    elementIdToFirstMarkerKeyRef,
    geoElementById,
    // Links hidden: none drawn, their labels go with them
    geoLinks: showLinks ? geoLinks : NO_LINKS,
    effectiveGeoElements,
    effectiveDimmedIds,
    clusteringVersion,
    anonymousMode,
    queryFilterActive,
    queryMatchLinkIds,
    showDensity,
    showLabels: showLinkLabels,
    selectLink,
    selectedLinkIds,
    linkDragPreviewRef,
  });

  // After the two hooks above, whose drawing it takes over while elements move
  const withoutGlide = useMapGlide({
    markersRef,
    offMapMarkersRef,
    clusterStateRef,
    linkDragPreviewRef,
    effectiveGeoElements,
    clusteringVersion,
    showDensity,
    temporalMode,
    selectedDate,
    periodEnd,
    temporalFollowCamera,
  });

  // Density overlay: rebuilt after a style change (clusteringVersion)
  useEffect(() => {
    if (!mapRef.current || !mapLoadedRef.current) return;
    const map = mapRef.current;
    if (!showDensity && !map.getLayer(DENSITY_LAYER)) return;
    try {
      ensureDensityLayer(map);
    } catch (err) {
      console.warn('Failed to add density layer', err);
      return;
    }
    (map.getSource(DENSITY_SOURCE) as maplibregl.GeoJSONSource | undefined)
      ?.setData({ type: 'FeatureCollection', features: heatPoints });
    if (massHeat) {
      // The DataLake's counts per cell: a radius and weight set on its grid, the same at every zoom
      map.setPaintProperty(DENSITY_LAYER, 'heatmap-radius', MASS_HEAT_RADIUS);
      map.setPaintProperty(DENSITY_LAYER, 'heatmap-intensity', 1);
      map.setPaintProperty(DENSITY_LAYER, 'heatmap-weight', ['*', ['coalesce', ['get', 'w'], 1], MASS_HEAT_WEIGHT * densityIntensity]);
    } else {
      map.setPaintProperty(DENSITY_LAYER, 'heatmap-radius', DENSITY_RADIUS);
      map.setPaintProperty(DENSITY_LAYER, 'heatmap-intensity', DENSITY_INTENSITY);
      // Lighter points as they get numerous, so that thousands of them do not
      // turn whole regions into the top colour (a lone point keeps full weight)
      map.setPaintProperty(DENSITY_LAYER, 'heatmap-weight',
        ['*', ['coalesce', ['get', 'w'], 1], densityPointWeight(heatPoints.length) * densityIntensity]);
    }
    map.setPaintProperty(DENSITY_LAYER, 'heatmap-color', densityColor(densityRampId));
    map.setLayoutProperty(DENSITY_LAYER, 'visibility', showDensity ? 'visible' : 'none');
  }, [heatPoints, massHeat, showDensity, densityIntensity, densityRampId, clusteringVersion]);

  /** In the DataLake: the map framed on every element, the whole world in view if need be (DATALAKE_MIN_ZOOM) */
  const frameDataLakeMap = useCallback(async () => {
    const map = mapRef.current;
    const id = lakeId;
    if (!map || !id) return;
    const box = map.getContainer().getBoundingClientRect();
    const b = await withLakeBase(id, (base) => dataLakeGeoBounds(base, box.width, box.height, DATALAKE_MIN_ZOOM)).catch(() => null);
    if (!b || mapRef.current !== map) return;
    map.fitBounds([[b.minX, b.minY], [b.maxX, b.maxY]], { padding: 50, maxZoom: 16 });
  }, [lakeId]);

  // Opened on what is selected: in the DataLake, the element open in its panel (a message shown keeps its own
  // place); in the graph, the selected elements with a position (after handleZoomToSelected below). Before the
  // framing on the whole DataLake, which it replaces.
  const openedOnRef = useRef(false);
  useEffect(() => {
    const map = mapRef.current;
    const id = lakeId;
    if (openedOnRef.current || !map || !mapLoadedRef.current || !id || !dataLake) return;
    openedOnRef.current = true;
    const { current, currentLink } = useImportedFocus.getState();
    if (currentLink?.place || !current) return;
    framedDataLakeMaps.add(id);
    void withLakeBase(id, (base) => base.getMany(IMPORTED_ELEMENTS, [current])).then((docs) => {
      const g = (docs?.[0] as { geo?: { lat?: unknown; lng?: unknown } } | null | undefined)?.geo;
      if (!g || typeof g.lat !== 'number' || typeof g.lng !== 'number' || mapRef.current !== map) return;
      map.easeTo({ center: [g.lng, g.lat], duration: 600 });
      map.getContainer().dataset.massFlownTo = current; // read by the e2e test
    }).catch(() => {});
  }, [dataLake, lakeId, clusteringVersion]);

  // Opened on the DataLake: framed on its elements, the first time in the dossier (not when an element is asked at once)
  useEffect(() => {
    const id = lakeId;
    if (!dataLake || massOnMap === 0 || !id || !mapLoadedRef.current || framedDataLakeMaps.has(id)) return;
    framedDataLakeMaps.add(id);
    if (useImportedFocus.getState().flyTo !== null) return;
    void frameDataLakeMap();
  }, [dataLake, massOnMap, lakeId, clusteringVersion, frameDataLakeMap]);

  const handleFit = useCallback(() => {
    // In the DataLake: its elements, as on its canvas
    if (dataLake && massOnMap > 0) {
      void frameDataLakeMap();
      return;
    }
    if (!mapRef.current || geoElements.length === 0) return;
    const coords = geoElements.map(el => [getGeoCenter(el.geo).lng, getGeoCenter(el.geo).lat] as [number, number]);
    const bounds = coords.reduce(
      (b, c) => b.extend(c),
      new maplibregl.LngLatBounds(coords[0], coords[0])
    );
    mapRef.current.fitBounds(bounds, { padding: 50 });
  }, [geoElements, dataLake, massOnMap, frameDataLakeMap]);

  const handleZoomToSelected = useCallback(() => {
    if (!mapRef.current || selectedElementIds.size === 0) return;
    const selectedGeoElements = geoElements.filter((el) => selectedElementIds.has(el.id));
    if (selectedGeoElements.length === 0) return;
    if (selectedGeoElements.length === 1) {
      const c = getGeoCenter(selectedGeoElements[0].geo);
      mapRef.current.flyTo({ center: [c.lng, c.lat], zoom: 14 });
    } else {
      const coords = selectedGeoElements.map(el => [getGeoCenter(el.geo).lng, getGeoCenter(el.geo).lat] as [number, number]);
      const bounds = coords.reduce((b, c) => b.extend(c), new maplibregl.LngLatBounds(coords[0], coords[0]));
      mapRef.current.fitBounds(bounds, { padding: 50 });
    }
  }, [geoElements, selectedElementIds]);
  // Opened on the graph's selection: framed on the selected elements with a position
  const openedOnSelectionRef = useRef(false);
  useEffect(() => {
    if (openedOnSelectionRef.current || dataLake || !mapRef.current || !mapLoadedRef.current) return;
    openedOnSelectionRef.current = true;
    if (selectedElementIds.size > 0) handleZoomToSelected();
  }, [dataLake, clusteringVersion, selectedElementIds, handleZoomToSelected]);

  // Watch for pending zone draw/edit requests (from EventsEditor)
  const pendingZoneDrawCallbackRef = useRef<((geo: GeoData) => void) | null>(null);
  const [eventEditZoneGeo, setEventEditZoneGeo] = useState<GeoPolygon | null>(null);
  const pendingZoneRequestId = useUIStore((s) => s.pendingZoneRequestId);
  useEffect(() => {
    const { pendingZoneDrawCallback, pendingZoneEditGeo } = useUIStore.getState();
    if (!pendingZoneDrawCallback) return;
    pendingZoneDrawCallbackRef.current = pendingZoneDrawCallback;
    if (pendingZoneEditGeo) {
      setEventEditZoneGeo(pendingZoneEditGeo);
    } else {
      setIsDrawingZone(true);
    }
  }, [pendingZoneRequestId]);

  const handleZoneDrawFinish = useCallback(async (geo: GeoPolygon, areaKm2: number) => {
    setIsDrawingZone(false);

    // If this was triggered by an event draw request, call the callback instead of creating element
    const pendingCb = pendingZoneDrawCallbackRef.current;
    if (pendingCb) {
      pendingZoneDrawCallbackRef.current = null;
      useUIStore.getState().clearZoneDraw();
      pendingCb(geo);
      return;
    }

    // In the DataLake: a zone of selection of the imported mass, listed in the side panel
    if (selectsMass && currentDossier) {
      useImportedZone.getState().open(currentDossier.id, geo.coordinates);
      useUIStore.getState().setSidePanelTab('imported');
      return;
    }

    try {
      const newEl = await createElement(t('map.newZone'), canvasSpotForNewElement(), {
        tags: ['Zone'],
        geo,
        visual: {
          color: '#10b981',
          borderColor: '#059669',
          shape: 'hexagon',
          size: 'medium',
          icon: 'MapPin',
          image: null,
        },
        properties: [
          { key: 'Surface', value: `${formatAreaKm2(areaKm2)} km²`, type: 'text' },
          ...(geo.radius ? [{ key: 'Rayon', value: geo.radius < 1 ? `${(geo.radius * 1000).toFixed(0)} m` : `${geo.radius.toFixed(3)} km`, type: 'text' as const }] : []),
        ],
      });
      selectElement(newEl.id);
    } catch (e) {
      console.warn('Failed to create zone element:', e);
    }
  }, [createElement, selectElement, t, selectsMass, currentDossier]);

  // Right-click on a link line: the link's menu; on a zone: its element's
  // menu. Elsewhere on the map: a new
  // element located there, or a zone to draw. Neither while a zone is drawn or
  // edited (their own clicks); the map menu not in read-only. None on the
  // DataLake's map: a right-click on its points opens the DataLake's menu.
  const writable = useDossierStore((s) => !s.isReadOnly && !s.isShareReadOnly && !s.currentDossier?.closedAt);
  useEffect(() => {
    openMapMenuRef.current = (e) => {
      if (dataLake || isDrawingZone || editingZoneId || eventEditZoneGeo) return;
      const map = mapRef.current;
      const onLink = map?.getLayer(LINK_OUTLINE_LAYER)
        ? map.queryRenderedFeatures(e.point, { layers: [LINK_OUTLINE_LAYER] })[0]?.properties?.linkId
        : undefined;
      // On a zone: the menu of its element, as on its marker
      const onZone = !onLink && map?.getLayer('zones-fill')
        ? map.queryRenderedFeatures(e.point, { layers: ['zones-fill'] })[0]?.properties?.id
        : undefined;
      if (typeof onZone === 'string') {
        e.originalEvent.preventDefault();
        if (!useSelectionStore.getState().selectedElementIds.has(onZone)) selectElement(onZone);
        openElementMenuRef.current(onZone, e.originalEvent.clientX, e.originalEvent.clientY, writable ? { lng: e.lngLat.lng, lat: e.lngLat.lat } : undefined);
        return;
      }
      if (typeof onLink === 'string') {
        e.originalEvent.preventDefault();
        setElementMenu(null);
        setMapMenu(null);
        setLinkMenu({ x: e.originalEvent.clientX, y: e.originalEvent.clientY, linkId: onLink, key: Date.now() });
        return;
      }
      if (!writable) return;
      e.originalEvent.preventDefault();
      setElementMenu(null);
      setLinkMenu(null);
      setMapMenu({ x: e.originalEvent.clientX, y: e.originalEvent.clientY, lng: e.lngLat.lng, lat: e.lngLat.lat, key: Date.now() });
    };
  }, [writable, dataLake, isDrawingZone, editingZoneId, eventEditZoneGeo, selectElement]);

  const createElementAt = useCallback(async (lng: number, lat: number) => {
    try {
      const newEl = await createElement(t('labels.newElement', { ns: 'common' }), canvasSpotForNewElement(), {
        geo: { type: 'point', lat, lng },
      });
      selectElement(newEl.id);
      useUIStore.getState().setSidePanelTab('detail');
    } catch (e) {
      console.warn('Failed to create element:', e);
    }
  }, [createElement, selectElement, t]);

  /** "New element" there and "Zone" (shapes): the map menu, and a zone's menu too */
  const createHereItems = (lng: number, lat: number): MenuItem[] => [
    { id: 'element-here', label: t('dossier.contextMenu.addElement'), icon: Plus, onSelect: () => createElementAt(lng, lat) },
    {
      id: 'zone',
      label: t('map.zone'),
      icon: Pentagon,
      children: ([
        { shape: 'polygon' as const, icon: Pentagon, label: t('map.zonePolygon') },
        { shape: 'circle' as const, icon: Circle, label: t('map.zoneCircle') },
        { shape: 'square' as const, icon: Square, label: t('map.zoneSquare') },
      ]).map(({ shape, icon, label }) => ({
        id: `zone-${shape}`, label, icon,
        onSelect: () => { setZoneShape(shape); setIsDrawingZone(true); },
      })),
    },
  ];

  const handleZoneDrawCancel = useCallback(() => {
    setIsDrawingZone(false);
    pendingZoneDrawCallbackRef.current = null;
    useUIStore.getState().clearZoneDraw();
  }, []);

  // While a zone is drawn or edited, the clicks are the tool's: a click or a
  // double-click falling on another zone neither selects nor edits it
  const zoneToolActive = isDrawingZone || !!editingZoneId || !!eventEditZoneGeo;
  const handleZoneClick = useCallback((elementId: string, additive: boolean) => {
    if (zoneToolActive) return;
    // Shift / Ctrl / Cmd: added to or taken out of the selection, as a marker
    if (additive) useSelectionStore.getState().toggleElement(elementId);
    else selectElement(elementId as any);
  }, [selectElement, zoneToolActive]);
  useEffect(() => { zoneClickRef.current = handleZoneClick; }, [handleZoneClick]);

  // Zone double-click: enter polygon edit mode (not for event-based zones)
  const handleZoneDoubleClick = useCallback((elementId: string) => {
    if (zoneToolActive || eventZoneIds.has(elementId)) return;
    setEditingZoneId(elementId);
  }, [eventZoneIds, zoneToolActive]);

  const handleZoneEditSave = useCallback((newCoords: [number, number][]) => {
    if (!editingZoneId) return;
    const el = elements.find(e => e.id === editingZoneId);
    if (!el || !el.geo || !isGeoPolygon(el.geo)) { setEditingZoneId(null); return; }

    const oldGeo = el.geo;
    const newCenter = computePolygonCenter(newCoords);
    // For circles, compute radius from center to first vertex
    let newRadius: number | undefined;
    if (oldGeo.shapeOrigin === 'circle' && newCoords.length > 0) {
      const dLat = (newCoords[0][1] - newCenter.lat) * 111.32;
      const dLng = (newCoords[0][0] - newCenter.lng) * 111.32 * Math.cos((newCenter.lat * Math.PI) / 180);
      newRadius = Math.round(Math.sqrt(dLat * dLat + dLng * dLng) * 1000) / 1000;
    }
    const newGeo: GeoPolygon = {
      type: 'polygon',
      coordinates: newCoords,
      center: newCenter,
      ...(oldGeo.shapeOrigin ? { shapeOrigin: oldGeo.shapeOrigin } : {}),
      ...(oldGeo.altitude !== undefined ? { altitude: oldGeo.altitude } : {}),
      ...(oldGeo.extrude !== undefined ? { extrude: oldGeo.extrude } : {}),
      ...(newRadius !== undefined ? { radius: newRadius } : {}),
    };
    const areaKm2 = computePolygonAreaKm2(newCoords);

    const radiusLabel = newRadius
      ? (newRadius < 1 ? `${(newRadius * 1000).toFixed(0)} m` : `${newRadius.toFixed(3)} km`)
      : null;
    const newProps = el.properties?.map(p => {
      if (p.key === 'Surface') return { ...p, value: `${formatAreaKm2(areaKm2)} km²` };
      if (p.key === 'Rayon' && radiusLabel) return { ...p, value: radiusLabel };
      return p;
    });
    pushAction({
      type: 'update-element',
      undo: { elementId: editingZoneId, changes: { geo: oldGeo, properties: el.properties } },
      redo: { elementId: editingZoneId, changes: { geo: newGeo, properties: newProps } },
    });
    updateElement(editingZoneId as any, { geo: newGeo, properties: newProps });
    // Clear any stale dragged position so effectiveGeoElements uses the fresh store data
    setDraggedPositions(prev => {
      if (!prev.has(editingZoneId)) return prev;
      const next = new Map(prev);
      next.delete(editingZoneId);
      return next;
    });
    setEditingZoneId(null);
  }, [editingZoneId, elements, updateElement, pushAction]);

  const handleZoneEditCancel = useCallback(() => {
    setEditingZoneId(null);
  }, []);

  const handleEventZoneEditSave = useCallback((newCoords: [number, number][]) => {
    const pendingCb = pendingZoneDrawCallbackRef.current;
    if (pendingCb) {
      const newGeo: GeoPolygon = {
        type: 'polygon',
        coordinates: newCoords,
        center: computePolygonCenter(newCoords),
        altitude: eventEditZoneGeo?.altitude,
        extrude: eventEditZoneGeo?.extrude,
      };
      pendingZoneDrawCallbackRef.current = null;
      useUIStore.getState().clearZoneDraw();
      pendingCb(newGeo);
    }
    setEventEditZoneGeo(null);
  }, [eventEditZoneGeo]);

  const handleEventZoneEditCancel = useCallback(() => {
    pendingZoneDrawCallbackRef.current = null;
    useUIStore.getState().clearZoneDraw();
    setEventEditZoneGeo(null);
  }, []);

  // Check if there are polygon zones (to show map even without point elements)
  const hasZonePolygons = useMemo(() => {
    return elements.some(el => el.geo && isGeoPolygon(el.geo));
  }, [elements]);

  // Delete selected elements from map (Delete / Backspace) with undo support
  const handleDeleteSelected = useCallback(async () => {
    if (selectedElementIds.size === 0) return;
    const ids = Array.from(selectedElementIds) as string[];
    const elsToDelete = elements.filter(e => ids.includes(e.id));
    const relevantLinks = links.filter(l => ids.includes(l.fromId) || ids.includes(l.toId));

    // Capture tab membership for undo
    const { getTabsForElement } = useTabStore.getState();
    const tabMembership: Record<string, string[]> = {};
    let hasTabMembership = false;
    for (const elId of ids) {
      for (const tab of getTabsForElement(elId)) {
        if (!tabMembership[tab.id]) tabMembership[tab.id] = [];
        tabMembership[tab.id].push(elId);
        hasTabMembership = true;
      }
    }

    pushAction({
      type: 'delete-elements',
      undo: { elements: elsToDelete, links: relevantLinks, tabMembership: hasTabMembership ? tabMembership : undefined },
      redo: { elementIds: ids, linkIds: relevantLinks.map(l => l.id) },
    });
    await deleteElements(ids);
    clearSelection();
  }, [selectedElementIds, elements, links, clearSelection, deleteElements, pushAction]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (isDrawingZone || editingZoneId) return;
      if (e.key === 'Delete' || e.key === 'Backspace') {
        // Don't trigger if user is typing in an input
        const tag = (e.target as HTMLElement)?.tagName;
        if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
        if (selectedElementIds.size > 0) {
          e.preventDefault();
          handleDeleteSelected();
        }
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [isDrawingZone, editingZoneId, selectedElementIds, handleDeleteSelected]);

  const mapExportBaseName = useCallback(
    () => `${currentDossier?.name || 'map'}_carte_${toLocalDateKey(new Date())}`,
    [currentDossier?.name],
  );

  // The dossier legend, under the exported map when it is shown
  const mapLegend = useCallback((): MapSvgInput['legend'] => {
    const dossier = useDossierStore.getState().currentDossier;
    return dossier?.options?.showLegend && dossier.legend
      ? { title: t('dossier.legend.title'), entries: dossier.legend }
      : undefined;
  }, [t]);

  // The map as on screen, in SVG: basemap as an image, the rest as vectors
  const handleExportSvg = useCallback(async () => {
    const map = mapRef.current;
    if (!map) return;
    try {
      const input = await withoutGlide(() => captureMapSvgInput(
        map,
        { markers: markersRef.current, clusters: clusterMarkersRef.current, linkLabels: linkLabelMarkersRef.current },
        { anonymous: anonymousMode, hideMedia },
      ));
      downloadBlob(new Blob([buildMapSVG({ ...input, legend: mapLegend() })], { type: 'image/svg+xml' }), `${mapExportBaseName()}.svg`);
      emitExport('map-svg');
    } catch (err) {
      console.error('Map SVG export failed:', err);
      toast.error(t('map.exportError'));
    }
  }, [anonymousMode, hideMedia, mapExportBaseName, mapLegend, t, withoutGlide]);

  // The synthesis captures the map in SVG, framed on the places shown (the
  // elements outside its scope are hidden by then, so these are its places),
  // every marker on its own so that none is lost in a cluster
  const captureSvgRef = useRef<() => Promise<CaptureResult | null>>(async () => null);
  useEffect(() => {
    captureSvgRef.current = async () => {
      const map = mapRef.current;
      if (!map) return null;
      // Framing before the map has loaded can be lost: wait for it
      if (!map.loaded()) {
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, 8000);
          map.once('load', () => { clearTimeout(timer); resolve(); });
        });
      }
      setCaptureUnclustered(true);
      map.resize();
      const coords: [number, number][] = [];
      for (const el of geoElements) {
        if (isGeoPolygon(el.geo)) coords.push(...el.geo.coordinates);
        else { const c = getGeoCenter(el.geo); coords.push([c.lng, c.lat]); }
      }
      if (coords.length > 0) {
        const bounds = coords.reduce((b, c) => b.extend(c), new maplibregl.LngLatBounds(coords[0], coords[0]));
        map.fitBounds(bounds, { padding: 60, animate: false, maxZoom: 15 });
      }
      // Wait for the tiles of the new frame, then for the markers to follow
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, 6000);
        map.once('idle', () => { clearTimeout(timer); resolve(); });
        map.triggerRepaint();
      });
      await new Promise(resolve => setTimeout(resolve, 300));
      try {
        const input = await withoutGlide(() => captureMapSvgInput(
          map,
          { markers: markersRef.current, clusters: clusterMarkersRef.current, linkLabels: linkLabelMarkersRef.current },
          { anonymous: anonymousMode, hideMedia },
        ));
        return { format: 'svg', data: buildMapSVG({ ...input, legend: mapLegend() }) };
      } catch (err) {
        console.warn('Map capture failed:', err);
        return null;
      } finally {
        setCaptureUnclustered(false);
      }
    };
  }, [geoElements, anonymousMode, hideMedia, mapLegend, withoutGlide]);
  useEffect(() => {
    registerCaptureHandler('map', () => captureSvgRef.current());
    return () => unregisterCaptureHandler('map');
  }, [registerCaptureHandler, unregisterCaptureHandler]);

  const handleToggleTemporal = () => {
    if (!temporalMode && eventDates.length > 0) {
      setTemporalMode(true);
      setSelectedDate(eventDates[closestDateIndex(eventDates, Date.now())]);
    } else {
      setTemporalMode(false);
      setSelectedDate(null);
      setPeriodEnd(null);
      setIsPlaying(false);
    }
  };

  // In the DataLake the navigator is the DataLake's: the graph's one, left on
  // from the other tab or from before the mass was read, would stay shown
  // under it (its toggle hidden) and keep filtering the graph's markers.
  // Turned off during render, on entering the DataLake (React's "adjusting
  // state when a prop changes").
  const lakeNavigator = dataLake && massOnMap > 0;
  const [lakeNavigatorSeen, setLakeNavigatorSeen] = useState(lakeNavigator);
  if (lakeNavigator !== lakeNavigatorSeen) {
    setLakeNavigatorSeen(lakeNavigator);
    if (lakeNavigator && temporalMode) {
      setTemporalMode(false);
      setSelectedDate(null);
      setPeriodEnd(null);
      setIsPlaying(false);
    }
  }

  useMapPlayback({
    mapRef,
    eventDates,
    temporalMode,
    selectedDate,
    setSelectedDate,
    periodEnd,
    setPeriodEnd,
    isPlaying,
    setIsPlaying,
    isPlayingRef,
    temporalFollowCamera,
    resolvedGeoElements,
    propertyIntervals,
  });

  // ── Listen for flyToPolygon events from detail panel ──────────────
  useEffect(() => {
    const handler = (e: Event) => {
      const coords = (e as CustomEvent).detail?.coordinates as [number, number][] | undefined;
      if (!coords || coords.length < 2 || !mapRef.current) return;
      // Small delay to let mode switch render the map
      setTimeout(() => {
        const map = mapRef.current;
        if (!map) return;
        let minLng = Infinity, minLat = Infinity, maxLng = -Infinity, maxLat = -Infinity;
        for (const [lng, lat] of coords) {
          if (lng < minLng) minLng = lng;
          if (lng > maxLng) maxLng = lng;
          if (lat < minLat) minLat = lat;
          if (lat > maxLat) maxLat = lat;
        }
        map.fitBounds([[minLng, minLat], [maxLng, maxLat]], { padding: 60, maxZoom: 16 });
      }, 100);
    };
    window.addEventListener('map:flyToPolygon', handler);
    return () => window.removeEventListener('map:flyToPolygon', handler);
  }, []);

  // ── Edit a zone's outline on the map (detail panel, element menu) ──
  // The double-click on a zone does the same; event-sourced zones excepted
  const startZoneEdit = useCallback((elementId: string) => {
    const el = useDossierStore.getState().elements.find((e) => e.id === elementId);
    if (!el?.geo || !isGeoPolygon(el.geo) || eventZoneIds.has(elementId)) return;
    setIsDrawingZone(false);
    setEditingZoneId(elementId);
    window.dispatchEvent(new CustomEvent('map:flyToPolygon', { detail: { coordinates: el.geo.coordinates } }));
  }, [eventZoneIds]);
  useEffect(() => {
    const handler = (e: Event) => {
      const elementId = (e as CustomEvent).detail?.elementId as string | undefined;
      if (elementId) startZoneEdit(elementId);
    };
    window.addEventListener('map:editZone', handler);
    return () => window.removeEventListener('map:editZone', handler);
  }, [startZoneEdit]);

  // ── Listen for flyToElement events (from search modal) ──────────────
  useEffect(() => {
    const handler = (e: Event) => {
      const elementId = (e as CustomEvent).detail?.elementId as string | undefined;
      if (!elementId || !mapRef.current) return;
      const target = geoElements.find(el => el.id === elementId);
      if (!target) return;
      const c = getGeoCenter(target.geo);
      mapRef.current.flyTo({ center: [c.lng, c.lat], zoom: 14 });
    };
    window.addEventListener('map:flyToElement', handler);
    return () => window.removeEventListener('map:flyToElement', handler);
  }, [geoElements]);

  // ── Listen for fitElements events (query results, several elements) ──
  useEffect(() => {
    const handler = (e: Event) => {
      const ids = new Set(((e as CustomEvent).detail?.elementIds as string[] | undefined) ?? []);
      if (!mapRef.current || ids.size === 0) return;
      const coords = geoElements.filter(el => ids.has(el.id))
        .map(el => { const c = getGeoCenter(el.geo); return [c.lng, c.lat] as [number, number]; });
      if (coords.length === 0) return;
      if (coords.length === 1) { mapRef.current.flyTo({ center: coords[0], zoom: 14 }); return; }
      const bounds = coords.reduce((b, c) => b.extend(c), new maplibregl.LngLatBounds(coords[0], coords[0]));
      mapRef.current.fitBounds(bounds, { padding: 60, maxZoom: 15 });
    };
    window.addEventListener('map:fitElements', handler);
    return () => window.removeEventListener('map:fitElements', handler);
  }, [geoElements]);

  // ── A view opened while the map shows: go to its framing ──────────────
  const pendingMapCamera = useViewStore((s) => s.pendingMapCamera);
  useEffect(() => {
    const map = mapRef.current;
    if (!pendingMapCamera || !map) return;
    useViewStore.getState().clearPendingMapCamera();
    didAutoZoomRef.current = true;
    const { lng, lat, zoom, pitch, bearing } = pendingMapCamera;
    map.jumpTo({ center: [lng, lat], zoom, pitch, bearing });
  }, [pendingMapCamera]);

  // ── Auto-zoom to selected elements on mount ──────────────
  useEffect(() => {
    if (didAutoZoomRef.current) return;
    const map = mapRef.current;
    if (!map || !mapLoadedRef.current || geoElements.length === 0) return;
    // Decided once, when the map first shows elements: a selection made later
    // on the map must not make it fly at the next change of an element
    didAutoZoomRef.current = true;
    const selIds = useSelectionStore.getState().selectedElementIds;
    if (selIds.size === 0) return;
    const selectedGeo = geoElements.filter((el) => selIds.has(el.id));
    if (selectedGeo.length === 0) return;
    // Small delay so markers are placed first
    setTimeout(() => {
      if (!mapRef.current) return;
      if (selectedGeo.length === 1) {
        const c = getGeoCenter(selectedGeo[0].geo);
        mapRef.current.flyTo({ center: [c.lng, c.lat], zoom: 14 });
      } else {
        const coords = selectedGeo.map(el => [getGeoCenter(el.geo).lng, getGeoCenter(el.geo).lat] as [number, number]);
        const bounds = coords.reduce((b, c) => b.extend(c), new maplibregl.LngLatBounds(coords[0], coords[0]));
        mapRef.current.fitBounds(bounds, { padding: 50 });
      }
    }, 300);
  }, [geoElements, clusteringVersion]);

  // Not while a point or a zone is being placed (it would cover the map)
  // Nor while the guided search's place is drawn on it
  const editPointOpen = useDataLakeEditPick((s) => s.open);
  const guidedPicking = useGuidedQuery((s) => s.picking) || editPointOpen;
  const guidedWhere = useGuidedQuery((s) => s.where !== null);
  const guidedMode = useQueryStore((s) => s.editorMode === 'guided');
  const guidedShown = guidedWhere && guidedMode;
  const showEmptyState = geoElements.length === 0 && !temporalMode && !hasZonePolygons && massOnMap === 0 && !guidedPicking && !isDrawingZone && !guidedShown;

  const handlePlaceSearch = async () => {
    if (!placeQuery.trim() || !mapRef.current) return;
    setPlaceSearching(true);
    try {
      const res = await fetch(
        `https://nominatim.openstreetmap.org/search?format=json&q=${encodeURIComponent(placeQuery)}&limit=1`,
        { headers: { 'Accept-Language': i18n.language } }
      );
      const data = await res.json();
      if (data.length > 0) {
        const { lon, lat, boundingbox } = data[0];
        const map = mapRef.current!;
        placeSearchMarkerRef.current?.remove();
        const el = document.createElement('div');
        el.className = 'place-search-marker';
        el.style.cssText = 'width:12px;height:12px;border-radius:50%;background:var(--color-accent, #e07a5f);border:2px solid white;box-shadow:0 1px 3px rgba(0,0,0,0.3);';
        const marker = new maplibregl.Marker({ element: el })
          .setLngLat([parseFloat(lon), parseFloat(lat)])
          .addTo(map);
        placeSearchMarkerRef.current = marker;
        if (boundingbox) {
          const [s, n, w, e] = boundingbox.map(Number);
          map.fitBounds([[w, s], [e, n]], { padding: 60, maxZoom: 16 });
        } else {
          map.flyTo({ center: [parseFloat(lon), parseFloat(lat)], zoom: 14 });
        }
        // Auto-remove marker after 8s
        setTimeout(() => { marker.remove(); if (placeSearchMarkerRef.current === marker) placeSearchMarkerRef.current = null; }, 8000);
      }
    } catch { /* ignore */ }
    setPlaceSearching(false);
  };

  return (
    <div className="h-full flex flex-col bg-bg-secondary relative">
      {/* Toolbar */}
      <ViewToolbar
        leftContent={
          <div className="flex items-center gap-3">
            {dataLake && massOnMap > 0 ? <DataLakeTagSelect dossierId={lakeId} size={mass?.elements ?? 0} /> : null}
            <span className="text-xs text-text-secondary">
              {dataLake && massOnMap > 0
                ? t('map.dataLakeLocated', { formatted: massOnMap.toLocaleString(i18n.language), carried: locatedCounts.total })
                : showDensity
                ? t('map.densityPoints', { count: densityPoints.length })
                : locatedCounts.kept < locatedCounts.total
                  ? t('map.elementsLocatedFiltered', { kept: locatedCounts.kept, count: locatedCounts.total })
                  : t('map.elementsLocated', { count: locatedCounts.total })}
              {geoLinks.length > 0 && (
                <span className="ml-2 text-text-tertiary">{t('map.linksCount', { count: geoLinks.length })}</span>
              )}
            </span>
            {dataLake && selectionZone && (
              <span data-testid="map-zone-chip" className="inline-flex items-center gap-1 h-6 pl-2 pr-0.5 text-[10px] text-text-primary border border-border-default rounded bg-bg-primary">
                {selectionZone.kind === 'place' ? <MapPin size={11} className="text-accent" /> : selectionZone.kind === 'box' ? <SquareDashed size={11} className="text-accent" /> : <Pentagon size={11} className="text-accent" />}
                {selectionCount?.id === selectionZone.id && selectionCount.value !== null
                  ? selectionZone.kind !== 'zone'
                    ? selectionCount.value.toLocaleString(i18n.language)
                    : t('map.selectionZoneCount', { formatted: selectionCount.value.toLocaleString(i18n.language) })
                  : selectionCount?.failed
                    ? t('map.selectionZoneFailed')
                    : t('map.selectionZoneCounting')}
                <button
                  onClick={() => useImportedZone.getState().close()}
                  className="p-0.5 rounded text-text-tertiary hover:text-text-primary hover:bg-bg-tertiary"
                  title={t('map.selectionZoneClose')}
                  aria-label={t('map.selectionZoneClose')}
                  data-testid="map-zone-close"
                >
                  <X size={11} />
                </button>
              </span>
            )}
          </div>
        }
        rightContent={
          <>
            {/* Place search */}
            <form
              className="flex items-center mr-2"
              onSubmit={(e) => { e.preventDefault(); handlePlaceSearch(); }}
            >
              <input
                type="text"
                value={placeQuery}
                onChange={(e) => setPlaceQuery(e.target.value)}
                placeholder={t('map.searchPlace')}
                title={t('map.searchPlaceExternal')}
                className="h-6 w-36 px-2 text-[10px] border border-border-default rounded-l bg-bg-primary text-text-primary placeholder:text-text-tertiary focus:outline-none focus:border-accent"
              />
              <button
                type="submit"
                disabled={placeSearching || !placeQuery.trim()}
                className="h-6 px-1.5 border border-l-0 border-border-default rounded-r text-text-secondary hover:bg-bg-tertiary disabled:opacity-40"
              >
                <Search size={11} />
              </button>
            </form>

            {/* Draw zone button with shape dropdown */}
            <div className="relative mr-2">
              <div className="flex items-center">
                <button
                  onClick={() => setIsDrawingZone(v => !v)}
                  className={`px-2 h-6 text-[10px] flex items-center gap-1 border border-border-default rounded-l ${isDrawingZone ? 'bg-accent text-white' : 'text-text-secondary hover:bg-bg-tertiary'}`}
                  title={isDrawingZone ? t('map.cancelDraw') : selectsMass ? t('map.selectionZoneDraw') : t('map.drawZone')}
                  data-testid="map-zone-draw"
                >
                  {zoneShape === 'circle' ? <Circle size={11} /> : zoneShape === 'square' ? <Square size={11} /> : <Pentagon size={11} />}
                  {/* On the DataLake's places the zone selects rows of the mass, it makes no element */}
                  {selectsMass ? t('map.selectionTool') : t('map.zone')}
                </button>
                <button
                  ref={zoneShapeButtonRef}
                  onClick={() => setShowZoneShapeMenu(v => !v)}
                  className={`h-6 px-1 border border-l-0 border-border-default rounded-r ${isDrawingZone ? 'bg-accent text-white' : 'text-text-secondary hover:bg-bg-tertiary'}`}
                >
                  <ChevronDown size={10} />
                </button>
              </div>
              <DropdownPortal anchorRef={zoneShapeButtonRef} isOpen={showZoneShapeMenu} onClose={closeZoneShapeMenu} className="min-w-[120px]">
                  {([
                    { shape: 'polygon' as const, icon: Pentagon, label: t('map.zonePolygon', 'Polygone') },
                    { shape: 'circle' as const, icon: Circle, label: t('map.zoneCircle', 'Cercle') },
                    { shape: 'square' as const, icon: Square, label: t('map.zoneSquare', 'Carré') },
                  ]).map(({ shape, icon: Icon, label }) => (
                    <button
                      key={shape}
                      onClick={() => {
                        setZoneShape(shape);
                        setShowZoneShapeMenu(false);
                        if (!isDrawingZone) setIsDrawingZone(true);
                      }}
                      className={`w-full px-3 py-1.5 text-xs flex items-center gap-2 hover:bg-bg-tertiary ${zoneShape === shape ? 'font-medium text-text-primary' : 'text-text-secondary'}`}
                    >
                      <Icon size={12} />
                      {label}
                    </button>
                  ))}
              </DropdownPortal>
            </div>

            {/* Temporal mode toggle */}
            {/* In the DataLake: its own navigator, over its dates */}
            {lakeNavigator ? (
              <DataLakeTemporalToggle dossierId={lakeId} />
            ) : timeRange && (
              <TemporalToggleButton active={temporalMode} onClick={handleToggleTemporal} />
            )}
            {selectedElementIds.size > 0 && (
              <>
                <button
                  onClick={handleZoomToSelected}
                  className="px-2 py-1 text-xs text-text-secondary hover:text-text-primary hover:bg-bg-tertiary rounded"
                  title={t('map.zoomToSelection')}
                >
                  {t('map.selection')}
                </button>
                <button
                  onClick={handleDeleteSelected}
                  className="p-1 text-text-tertiary hover:text-error hover:bg-bg-tertiary rounded"
                  title={t('map.deleteSelection')}
                >
                  <Trash2 size={14} />
                </button>
              </>
            )}
            <button
              onClick={handleFit}
              className="p-1 text-text-secondary hover:text-text-primary hover:bg-bg-tertiary rounded"
              title={t('map.fitAll')}
            >
              <Maximize2 size={14} />
            </button>
            <div className="w-px h-4 bg-border-default mx-1" />
            {geoElements.length === 0 ? (
              <button
                disabled
                className="p-1.5 text-text-secondary rounded opacity-50 cursor-not-allowed"
                title={t('map.export')}
                aria-label={t('map.export')}
              >
                <Upload size={16} />
              </button>
            ) : (
              <DropdownMenu
                trigger={
                  <button
                    className="p-1.5 text-text-secondary hover:bg-bg-tertiary rounded"
                    title={t('map.export')}
                    aria-label={t('map.export')}
                    data-testid="map-export"
                  >
                    <Upload size={16} />
                  </button>
                }
              >
                <DropdownItem onClick={() => exportMapToCSV(geoElements, `${mapExportBaseName()}.csv`)} data-testid="map-export-csv">
                  {t('map.exportCSV')}
                </DropdownItem>
                <DropdownItem onClick={handleExportSvg} data-testid="map-export-svg">
                  {t('map.exportSVG')}
                </DropdownItem>
              </DropdownMenu>
            )}
          </>
        }
      />

      {/* Temporal slider */}
      {temporalMode && timeRange && !lakeNavigator && (
        <TemporalNavigatorBar
          dates={eventDates}
          selectedDate={selectedDate}
          periodEnd={periodEnd}
          onChange={(start, end) => { setSelectedDate(start); setPeriodEnd(end); }}
          isPlaying={isPlaying}
          onTogglePlay={() => setIsPlaying(!isPlaying)}
          extraControls={
            <>
              <button
                onClick={() => setTemporalFollowCamera(!temporalFollowCamera)}
                className={`p-1 rounded ${temporalFollowCamera ? 'bg-accent text-white' : 'text-text-secondary hover:text-text-primary hover:bg-bg-tertiary'}`}
                title={t('map.followCamera')}
              >
                <Crosshair size={14} />
              </button>
              <button
                onClick={() => setTemporalTrace(!temporalTrace)}
                className={`p-1 rounded ${temporalTrace ? 'bg-accent text-white' : 'text-text-secondary hover:text-text-primary hover:bg-bg-tertiary'}`}
                title={t('map.temporalTrace', 'Afficher la trace (événements passés)')}
              >
                <Route size={14} />
              </button>
            </>
          }
        />
      )}

      {lakeNavigator ? <DataLakeTemporalBar dossierId={lakeId} /> : null}

      {/* Map container */}
      <div className="flex-1 relative min-h-0">
        <div ref={mapContainerRef} className="h-full w-full" style={{ isolation: 'isolate' }} data-report-capture="map" />
        <CanvasLegend />
        {/* Empty state: a discreet hint, the map stays usable (place search,
            right-click, drawing a zone); gone while a zone is being drawn */}
        {showEmptyState && !isDrawingZone && (
          <div className="absolute top-2 left-1/2 -translate-x-1/2 z-10 pointer-events-none flex items-center gap-1 px-2 py-0.5 bg-bg-primary/90 border border-border-default rounded text-xs text-text-tertiary whitespace-nowrap">
            <MapPin size={12} />
            {t('map.noGeoElements')}
          </div>
        )}
      </div>

      {/* Density legend: the colour scale, and the intensity when it saturates
          (or stays too faint) on a dossier */}
      {showDensity && (
        <div className="absolute bottom-8 left-2 z-10 w-44 px-2 py-1.5 bg-bg-primary border border-border-default rounded text-[10px] text-text-secondary">
          <div className="h-2 rounded" style={{ background: densityGradient(densityRampId) }} />
          <div className="flex justify-between mt-0.5">
            <span>{t('map.densityLow', 'Faible')}</span>
            <span>{t('map.densityHigh', 'Forte')}</span>
          </div>
          {/* The DataLake's colours are relative to the view: say so, with the count of its densest cell */}
          {massHeat && heatMax > 0 && (
            <div className="mt-0.5 text-text-tertiary" data-testid="map-density-scale">
              {t('map.densityRelative', { formatted: heatMax.toLocaleString(i18n.language) })}
            </div>
          )}
          {/* The colours: one that stands out on the map shown */}
          <div className="flex items-center gap-1.5 mt-1" role="radiogroup" aria-label={t('map.densityRamp', 'Couleurs')}>
            <span className="shrink-0">{t('map.densityRamp', 'Couleurs')}</span>
            {DENSITY_RAMP_IDS.map((id) => (
              <button
                key={id}
                type="button"
                role="radio"
                aria-checked={densityRampId === id}
                onClick={() => useUIStore.setState({ mapHeatmapRamp: id })}
                title={t(`map.densityRamp_${id}`)}
                aria-label={t(`map.densityRamp_${id}`)}
                className={`flex-1 h-2.5 rounded-sm border ${densityRampId === id ? 'border-text-primary' : 'border-transparent'}`}
                style={{ background: densityGradient(id) }}
                data-testid={`map-density-ramp-${id}`}
              />
            ))}
          </div>
          <label className="flex items-center gap-1.5 mt-1" title={t('map.densityIntensityHint', 'Baisser si tout sature, monter si tout est pâle')}>
            <span className="shrink-0">{t('map.densityIntensity', 'Intensité')}</span>
            <input
              type="range"
              min={-2}
              max={2}
              step={0.25}
              value={Math.log2(densityIntensity)}
              onChange={(e) => useUIStore.setState({ mapHeatmapIntensity: 2 ** Number(e.target.value) })}
              className="flex-1 min-w-0 w-full h-1 accent-accent cursor-pointer"
            />
          </label>
          {densitySource === 'events' && !massHeat && (
            <label className="flex items-center gap-1.5 mt-1 cursor-pointer" title={t('map.densityPerElementHint', "Un élément très actif (milliers de points GPS) ne domine plus la carte")}>
              <input
                type="checkbox"
                checked={densityPerElement}
                onChange={(e) => useUIStore.setState({ mapHeatmapPerElement: e.target.checked })}
                className="w-3 h-3 accent-accent"
              />
              <span>{t('map.densityPerElement', 'Pondérer par élément')}</span>
            </label>
          )}
        </div>
      )}

      {dataLake ? <DataLakePointMenu /> : null}

      {/* Zone polygon layers */}
      <ZoneLayers
        map={mapRef.current}
        elements={effectiveGeoElements as Element[]}
        selectedElementIds={selectedElementIds}
        dimmedElementIds={effectiveDimmedIds}
        editingElementId={editingZoneId as any}
        isDraggingRef={isDraggingRef}
        onZoneClick={handleZoneClick}
        onZoneDoubleClick={handleZoneDoubleClick}
      />

      {/* Temporal mode: dated event list of a marker */}
      {eventPopoverElementId && eventPopoverSummary && (
        <TemporalEventsPopover
          anchorRef={eventPopoverAnchorRef}
          isOpen={eventPopover.isOpen}
          elementId={eventPopoverElementId}
          events={eventPopoverSummary.events}
          onClose={eventPopover.close}
          onPointerEnter={eventPopover.cancelClose}
          onPointerLeave={eventPopover.scheduleClose}
        />
      )}

      {/* Zone drawing tool */}
      <ZoneDrawTool
        map={mapRef.current}
        isDrawing={isDrawingZone}
        shape={zoneShape}
        onFinish={handleZoneDrawFinish}
        onCancel={handleZoneDrawCancel}
      />
      <ZoneEditTool
        map={mapRef.current}
        elementId={editingZoneId as any}
        coordinates={(() => {
          if (!editingZoneId) return [];
          const el = elements.find(e => e.id === editingZoneId);
          if (el?.geo && isGeoPolygon(el.geo)) return el.geo.coordinates;
          return [];
        })()}
        color={elements.find(e => e.id === editingZoneId)?.visual.color || '#10b981'}
        borderColor={elements.find(e => e.id === editingZoneId)?.visual.borderColor || '#059669'}
        shapeOrigin={(() => {
          if (!editingZoneId) return undefined;
          const el = elements.find(e => e.id === editingZoneId);
          return el?.geo && isGeoPolygon(el.geo) ? el.geo.shapeOrigin : undefined;
        })()}
        onSave={handleZoneEditSave}
        onCancel={handleZoneEditCancel}
      />
      {/* Event zone edit tool */}
      {eventEditZoneGeo && (
        <ZoneEditTool
          map={mapRef.current}
          elementId={null as any}
          coordinates={eventEditZoneGeo.coordinates}
          onSave={handleEventZoneEditSave}
          onCancel={handleEventZoneEditCancel}
        />
      )}

      {/* Custom styles */}
      {linkMenu && (
        <MapLinkMenu key={linkMenu.key} x={linkMenu.x} y={linkMenu.y} linkId={linkMenu.linkId} onClose={closeLinkMenu} />
      )}
      {mapMenu && (
        <ContextMenuShell
          key={mapMenu.key}
          x={mapMenu.x}
          y={mapMenu.y}
          onClose={closeMapMenu}
          sections={[createHereItems(mapMenu.lng, mapMenu.lat)]}
        />
      )}
      {elementMenu && (
        <MapElementMenu
          key={elementMenu.key}
          x={elementMenu.x}
          y={elementMenu.y}
          elementId={elementMenu.elementId}
          onDelete={writable ? handleDeleteSelected : undefined}
          onEditZone={writable && !eventZoneIds.has(elementMenu.elementId) ? startZoneEdit : undefined}
          createHere={elementMenu.at ? createHereItems(elementMenu.at.lng, elementMenu.at.lat) : undefined}
          onClose={closeElementMenu}
        />
      )}
      <style>{`
        .map-marker-card,
        .map-marker-simple {
          cursor: pointer;
          transition: transform 0.15s ease;
        }
        .map-marker-card:hover,
        .map-marker-simple:hover {
          transform: scale(1.05);
        }
        .link-arrow-icon {
          background: transparent !important;
          border: none !important;
          z-index: 50 !important;
        }
        .link-arrow-icon svg {
          filter: drop-shadow(0 1px 2px rgba(0,0,0,0.4));
        }
        .custom-cluster-icon {
          background: transparent;
        }
        .cluster-icon {
          background: var(--color-accent, #e07a5f);
          border: 2px solid var(--color-bg-primary, #ffffff);
          border-radius: 50%;
          color: white;
          display: flex;
          align-items: center;
          justify-content: center;
          font-weight: 600;
          box-shadow: 0 2px 6px rgba(0,0,0,0.3);
          cursor: pointer;
          transition: transform 0.15s ease;
        }
        .cluster-icon:hover {
          transform: scale(1.1);
        }
        .cluster-small { font-size: 12px; }
        .cluster-medium { font-size: 13px; }
        .cluster-large { font-size: 14px; }
        .link-label-overlay.selected {
          border-color: var(--color-accent, #e07a5f);
          box-shadow: 0 0 0 1px var(--color-accent, #e07a5f);
        }
        .link-label-overlay {
          background: var(--color-bg-primary, #ffffff);
          border: 1px solid var(--color-border-strong, #d4cec4);
          border-radius: 3px;
          color: var(--color-text-primary, #3d3833);
          font-size: 10px;
          font-weight: 500;
          padding: 2px 6px;
          pointer-events: none;
          white-space: nowrap;
          box-shadow: 0 1px 3px rgba(0,0,0,0.15);
        }
        .maplibregl-canvas {
          outline: none;
        }
      `}</style>
    </div>
  );
}

function exportMapToCSV(geoElements: { label: string; type?: string; geo: GeoData; visual: { color: string }; tags: string[] }[], filename: string): void {
  const sorted = [...geoElements].sort((a, b) => a.label.localeCompare(b.label));
  const header = 'label,type,latitude,longitude,couleur,tags';
  const rows = sorted.map(el => {
    const c = getGeoCenter(el.geo);
    return [
    escapeCsvField(el.label),
    el.type || '',
    c.lat.toFixed(6),
    c.lng.toFixed(6),
    el.visual.color,
    escapeCsvField(el.tags.join('; ')),
  ].join(',');
  });
  const csv = [header, ...rows].join('\n');
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
  downloadBlob(blob, filename);
  emitExport('map-csv');
}
