import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import type { ModalType, Toast, SidePanelTab, DisplayMode, GeoData, GeoPolygon, Element, ElementEvent, Link, Property } from '../types';
import type { ExtractedMetadata } from '../services/metadataService';
import { useToastStore } from './toastStore';

/** Files added in one go: the user can apply one choice to the whole batch */
export interface MetadataImportBatch {
  id: string;
  /** Position of the file in the batch (0-based) */
  index: number;
  /** Number of files in the batch */
  size: number;
}

export interface MetadataImportItem {
  elementId: string;
  elementLabel: string;
  filename: string;
  metadata: ExtractedMetadata;
  batch?: MetadataImportBatch;
}

/** Data for import placement mode */
export interface ImportPlacementData {
  /** Bounding box of elements to import (min/max coordinates) */
  boundingBox: {
    minX: number;
    minY: number;
    maxX: number;
    maxY: number;
    width: number;
    height: number;
    elementCount: number;
  };
  /** The file to import (omitted for pre-built placements). */
  file?: File;
  /** The file the user chose, when `file` was derived from it (sheet of a
   *  workbook) or a pre-built placement came from it: its SHA-256 is kept */
  sourceFile?: File;
  /** Target dossier ID */
  dossierId: string;
  /** Callback after successful import */
  onComplete?: () => void;
  /** Pre-read file content for text-based formats (CSV, JSON, GraphML, etc.) */
  fileContent?: string;
  /** Import options (e.g. CSV createMissingElements) */
  importOptions?: {
    createMissingElements?: boolean;
    /** FEC aggregation options chosen in the options step. */
    fec?: import('../services/importFEC').FECImportOptions;
    /** GeoJSON label property and kept properties chosen in the options step. */
    geojson?: { labelField?: string; fields?: string[]; tag?: string };
    /** ZIP into the open dossier: the archive tabs kept */
    zipTabs?: import('../services/zipTabSelection').ZipTabSelection;
  };
  /** Pre-built elements/links to place directly (e.g. JSON mapping import).
      Positions are relative to boundingBox.min and shifted to the click point.
      `assets` lists media URLs to download and attach to each element after creation. */
  prebuilt?: {
    elements: Element[];
    links: Link[];
    assets?: { elementId: string; urls: string[] }[];
    /** Events, properties and notes for elements already in the dossier (the import named them) */
    attached?: { elementId: string; events: ElementEvent[]; properties?: Property[]; notes?: string }[];
  };
}

export type ThemeMode = 'light' | 'dark';
/** What the user picked: a fixed mode, or follow the OS setting. */
export type ThemePreference = ThemeMode | 'system';

const DARK_QUERY = '(prefers-color-scheme: dark)';

function systemThemeMode(): ThemeMode {
  try {
    return typeof window !== 'undefined' && window.matchMedia?.(DARK_QUERY).matches ? 'dark' : 'light';
  } catch {
    return 'light';
  }
}

function resolveThemeMode(pref: ThemePreference): ThemeMode {
  return pref === 'system' ? systemThemeMode() : pref;
}

function applyThemeMode(mode: ThemeMode): void {
  if (typeof document !== 'undefined') document.documentElement.setAttribute('data-theme', mode);
}

/**
 * Next preference for the theme button. From "system", go to the opposite
 * of the OS mode so the first click always changes what is shown; then to
 * the OS mode set explicitly; then back to "system".
 */
export function nextThemePreference(pref: ThemePreference, system: ThemeMode = systemThemeMode()): ThemePreference {
  if (pref === 'system') return system === 'dark' ? 'light' : 'dark';
  return pref === system ? 'system' : system;
}

/** A view captured for the synthesis: the graph as a PNG data URL, the map and timeline as SVG markup */
export interface CaptureResult {
  format: 'png' | 'svg';
  data: string;
}

// Capture handler type - each view registers a function that fits content and returns its capture
export type CaptureHandler = () => Promise<CaptureResult | null>;

interface UIState {
  // Modal
  activeModal: ModalType | null;
  modalData: unknown;

  // Side panel
  sidePanelOpen: boolean;
  /** Set when a shortcut asks for the legend section of the dossier detail (time of the request) */
  legendEditorRequestedAt: number;
  sidePanelTab: SidePanelTab;
  panelSide: 'left' | 'right' | 'bottom' | 'detached';

  // Toasts
  toasts: Toast[];

  // Search
  searchOpen: boolean;

  // Theme (entire interface): themeMode is the mode shown, themePreference what the user picked
  themeMode: ThemeMode;
  themePreference: ThemePreference;

  // Hide media on elements
  hideMedia: boolean;

  // Anonymous mode (redact names)
  anonymousMode: boolean;

  // Show comment badges on elements
  showCommentBadges: boolean;

  // Minimap
  showMinimap: boolean;

  /** Canvas overview layer: zoomed far out on a large board, nodes and links drawn on one canvas.
   *  Not persisted (no setting in the UI): a change of default reaches everyone. */
  canvasOverviewLayer: boolean;

  /** Search (Ctrl+K): 'fuzzy' tolerates typos and matches any word, 'exact' needs every word */
  /** Ctrl+K: typos allowed, every word exact, or a regular expression */
  searchMode: 'fuzzy' | 'exact' | 'regex';

  /** Side panel tab ids in the order the user arranged them; tabs not listed follow */
  panelTabOrder: string[];

  // Snap-to-grid and alignment guides
  snapToGrid: boolean;
  showAlignGuides: boolean;
  gridSize: number;

  // Map preferences
  mapBaseLayer: string;
  /** OpenFreeMap style variant. 'auto' follows the light/dark theme. */
  mapOfmVariant: 'auto' | 'positron' | 'liberty' | 'dark' | 'fiord';
  map3D: boolean;
  map3DBuildings: boolean;
  /** Density overlay on the map, in place of markers and clusters */
  mapHeatmap: boolean;
  /** What feeds the density: the elements shown, or every located event */
  mapHeatmapSource: 'elements' | 'events';
  /** Multiplier on the density points' weight, set from the map legend */
  mapHeatmapIntensity: number;
  /** The density's colour ramp, chosen in the map legend (mapLayers.DENSITY_RAMPS) */
  mapHeatmapRamp: 'violet' | 'plasma' | 'orange';
  /** Events density: an element's events weigh 1/sqrt(n) each, so that one
   *  very active element (thousands of GPS points) does not swamp the map */
  mapHeatmapPerElement: boolean;
  /** Names under the markers (a selected marker keeps its name) */
  mapMarkerLabels: boolean;
  /** Link lines on the map */
  mapLinks: boolean;
  /** Link labels on the map */
  mapLinkLabels: boolean;
  /** Elements drawn as their icon on the map, in a larger shape */
  mapTagIcons: boolean;

  /** Elements outside the filters or the query: dimmed (default) or hidden in every view.
   *  Not persisted, so a new session never opens on a partial dossier. */
  hideFilteredOut: boolean;

  // Metadata import queue
  metadataImportQueue: MetadataImportItem[];

  // Import placement mode
  importPlacementMode: boolean;
  importPlacementData: ImportPlacementData | null;
  /** File chosen on the home page for an existing dossier: the dossier page
      hands it to its own import modal once loaded (options, then placement). */
  pendingDossierImport: { dossierId: string; file: File } | null;
  setPendingDossierImport: (pending: { dossierId: string; file: File } | null) => void;
  /** Dossier opened from the home page to map a JSON or CSV: its page opens
      the mapping assistant once loaded. */
  pendingJsonMapping: string | null;
  setPendingJsonMapping: (dossierId: string | null) => void;
  /** Dossier the home page created for an import still to be made: deleted
      if the import is given up while it is still empty. */
  provisionalDossierId: string | null;
  setProvisionalDossierId: (dossierId: string | null) => void;

  // Capture system for report screenshots
  captureHandlers: Map<DisplayMode, CaptureHandler>;

  // Actions - Capture
  registerCaptureHandler: (mode: DisplayMode, handler: CaptureHandler) => void;
  unregisterCaptureHandler: (mode: DisplayMode) => void;
  captureView: (mode: DisplayMode) => Promise<CaptureResult | null>;

  // Actions - Modal
  openModal: (type: ModalType, data?: unknown) => void;
  closeModal: () => void;

  // Actions - Side panel
  closeSidePanel: () => void;
  setSidePanelTab: (tab: SidePanelTab) => void;
  setPanelSide: (side: 'left' | 'right' | 'bottom' | 'detached') => void;

  // Actions - Toasts
  showToast: (
    type: Toast['type'],
    message: string,
    duration?: number
  ) => string;
  dismissToast: (id: string) => void;
  clearToasts: () => void;

  // Actions - Search
  openSearch: () => void;
  closeSearch: () => void;
  toggleSearch: () => void;

  // Actions - Theme mode
  /** Show a mode without changing the preference (temporary, e.g. screenshots). */
  setThemeMode: (mode: ThemeMode) => void;
  setThemePreference: (pref: ThemePreference) => void;
  /** Cycle the preference (see nextThemePreference). */
  toggleThemeMode: () => void;

  // Actions - Hide media
  toggleHideMedia: () => void;

  // Actions - Anonymous mode
  toggleAnonymousMode: () => void;

  // Actions - Comment badges
  toggleShowCommentBadges: () => void;

  // Actions - Minimap
  toggleMinimap: () => void;
  setCanvasOverviewLayer: (enabled: boolean) => void;
  setSearchMode: (mode: 'fuzzy' | 'exact' | 'regex') => void;
  setPanelTabOrder: (order: string[]) => void;

  // Actions - Snap-to-grid and alignment guides
  toggleSnapToGrid: () => void;
  toggleAlignGuides: () => void;

  // Actions - Metadata import queue
  pushMetadataImport: (item: MetadataImportItem) => void;
  shiftMetadataImport: () => void;

  // Actions - Import placement mode
  enterImportPlacementMode: (data: ImportPlacementData) => void;
  exitImportPlacementMode: () => void;
  /** File just imported into the open dossier, its SHA-256 shown until closed */
  importFingerprint: { filename: string; sha256: string } | null;
  setImportFingerprint: (file: { filename: string; sha256: string } | null) => void;

  // Zone shape selection
  zoneShape: 'polygon' | 'circle' | 'square';
  setZoneShape: (shape: 'polygon' | 'circle' | 'square') => void;

  // Zone draw/edit request (from EventsEditor → MapView)
  pendingZoneDrawCallback: ((geo: GeoData) => void) | null;
  pendingZoneEditGeo: GeoPolygon | null; // If set, edit existing polygon instead of drawing new
  pendingZoneRequestId: number; // Incremented on each request to guarantee change detection
  requestZoneDraw: (callback: (geo: GeoData) => void, existingGeo?: GeoPolygon) => void;
  clearZoneDraw: () => void;

  // Actions - Reset dossier-specific state
  resetDossierState: () => void;
}

/** Canvas overview layer on unless a test or a bench turns it off (see canvasOverviewLayer). */
const CANVAS_OVERVIEW_DEFAULT = true;

export const useUIStore = create<UIState>()(
  persist(
    (set, get) => ({
  activeModal: null,
  modalData: null,
  sidePanelOpen: true,
  legendEditorRequestedAt: 0,
  sidePanelTab: 'detail',
  panelSide: 'right' as 'left' | 'right' | 'bottom' | 'detached',
  toasts: [],
  searchOpen: false,
  themeMode: resolveThemeMode('system'),
  themePreference: 'system' as ThemePreference,
  hideMedia: false,
  anonymousMode: false,
  showCommentBadges: true,
  showMinimap: true,
  canvasOverviewLayer: CANVAS_OVERVIEW_DEFAULT,
  searchMode: 'fuzzy',
  panelTabOrder: [],
  snapToGrid: false,
  showAlignGuides: true,
  gridSize: 20,
  mapBaseLayer: 'ofm',
  mapOfmVariant: 'auto',
  map3D: false,
  map3DBuildings: false,
  mapHeatmap: false,
  mapHeatmapSource: 'elements',
  mapHeatmapIntensity: 1,
  mapHeatmapRamp: 'violet',
  mapHeatmapPerElement: false,
  mapMarkerLabels: true,
  mapTagIcons: false,
  mapLinks: true,
  mapLinkLabels: true,
  hideFilteredOut: false,
  metadataImportQueue: [],
  importFingerprint: null,
  setImportFingerprint: (file) => set({ importFingerprint: file }),
  importPlacementMode: false,
  importPlacementData: null,
  pendingDossierImport: null,
  setPendingDossierImport: (pending) => set({ pendingDossierImport: pending }),
  pendingJsonMapping: null,
  setPendingJsonMapping: (dossierId) => set({ pendingJsonMapping: dossierId }),
  provisionalDossierId: null,
  setProvisionalDossierId: (dossierId) => set({ provisionalDossierId: dossierId }),
  captureHandlers: new Map(),

  // Capture system
  registerCaptureHandler: (mode, handler) => {
    set((state) => {
      const newHandlers = new Map(state.captureHandlers);
      newHandlers.set(mode, handler);
      return { captureHandlers: newHandlers };
    });
  },

  unregisterCaptureHandler: (mode) => {
    set((state) => {
      const newHandlers = new Map(state.captureHandlers);
      newHandlers.delete(mode);
      return { captureHandlers: newHandlers };
    });
  },

  captureView: async (mode) => {
    const handler = get().captureHandlers.get(mode);
    if (handler) {
      return await handler();
    }
    return null;
  },

  // Modal
  openModal: (type, data) => {
    set({ activeModal: type, modalData: data });
  },

  closeModal: () => {
    set({ activeModal: null, modalData: null });
  },

  // Side panel
  closeSidePanel: () => {
    set({ sidePanelOpen: false });
  },

  setSidePanelTab: (tab) => {
    set({ sidePanelTab: tab, sidePanelOpen: true });
  },

  setPanelSide: (side) => {
    set({ panelSide: side });
  },

  // Toasts — delegated to toastStore, the store ToastContainer renders, so
  // every showToast caller (plugins through pluginAPI.toast included) shows.
  // uiStore.toasts stays in the state for the plugin typings but is never filled.
  showToast: (type, message, duration = 3000) => {
    return useToastStore.getState().addToast(type, message, duration);
  },

  dismissToast: (id) => {
    useToastStore.getState().removeToast(id);
  },

  clearToasts: () => {
    useToastStore.getState().clearToasts();
  },

  // Search
  openSearch: () => {
    set({ searchOpen: true });
  },

  closeSearch: () => {
    set({ searchOpen: false });
  },

  toggleSearch: () => {
    set((state) => ({ searchOpen: !state.searchOpen }));
  },

  // Theme mode (applies to entire interface via CSS)
  setThemeMode: (mode) => {
    set({ themeMode: mode });
    applyThemeMode(mode);
  },

  setThemePreference: (pref) => {
    const mode = resolveThemeMode(pref);
    set({ themePreference: pref, themeMode: mode });
    applyThemeMode(mode);
  },

  toggleThemeMode: () => {
    get().setThemePreference(nextThemePreference(get().themePreference));
  },

  // Hide media
  toggleHideMedia: () => {
    set((state) => ({ hideMedia: !state.hideMedia }));
  },

  // Anonymous mode
  toggleAnonymousMode: () => {
    set((state) => ({ anonymousMode: !state.anonymousMode }));
  },

  // Comment badges
  toggleShowCommentBadges: () => {
    set((state) => ({ showCommentBadges: !state.showCommentBadges }));
  },

  // Minimap
  setSearchMode: (mode) => set({ searchMode: mode }),
  setPanelTabOrder: (order) => set({ panelTabOrder: order }),

  toggleMinimap: () => {
    set((state) => ({ showMinimap: !state.showMinimap }));
  },
  setCanvasOverviewLayer: (enabled) => set({ canvasOverviewLayer: enabled }),

  // Snap-to-grid and alignment guides
  toggleSnapToGrid: () => {
    set((state) => ({ snapToGrid: !state.snapToGrid }));
  },

  toggleAlignGuides: () => {
    set((state) => ({ showAlignGuides: !state.showAlignGuides }));
  },

  // Metadata import queue
  pushMetadataImport: (item) => {
    set((state) => ({
      metadataImportQueue: [...state.metadataImportQueue, item],
    }));
  },

  shiftMetadataImport: () => {
    set((state) => ({
      metadataImportQueue: state.metadataImportQueue.slice(1),
    }));
  },

  // Import placement mode
  enterImportPlacementMode: (data) => {
    set({
      importPlacementMode: true,
      importPlacementData: data,
      activeModal: null, // Close any open modal
    });
  },

  exitImportPlacementMode: () => {
    set({
      importPlacementMode: false,
      importPlacementData: null,
    });
  },

  // Zone shape
  zoneShape: 'polygon' as 'polygon' | 'circle' | 'square',
  setZoneShape: (shape: 'polygon' | 'circle' | 'square') => set({ zoneShape: shape }),

  // Zone draw request
  pendingZoneDrawCallback: null,
  pendingZoneEditGeo: null,
  pendingZoneRequestId: 0,
  requestZoneDraw: (callback, existingGeo) => set((s) => ({ pendingZoneDrawCallback: callback, pendingZoneEditGeo: existingGeo ?? null, pendingZoneRequestId: s.pendingZoneRequestId + 1 })),
  clearZoneDraw: () => set({ pendingZoneDrawCallback: null, pendingZoneEditGeo: null }),

  // Reset dossier-specific state (called when closing a dossier)
  resetDossierState: () => {
    set({
      hideMedia: false,
      anonymousMode: false,
      importPlacementMode: false,
      importPlacementData: null,
      pendingZoneDrawCallback: null,
      pendingZoneEditGeo: null,
    });
  },
}),
    {
      name: 'zeroneurone-ui-settings',
      version: 1,
      // v0 stored the mode shown (default light). Dark was a choice: keep it.
      // Light was mostly the default: follow the system from now on.
      migrate: (persisted, version) => {
        const p = (persisted ?? {}) as Record<string, unknown>;
        if (version < 1) {
          p.themePreference = p.themeMode === 'dark' ? 'dark' : 'system';
          delete p.themeMode;
        }
        return p as never;
      },
      // Only persist global preferences, NOT dossier-specific settings (hideMedia, anonymousMode)
      partialize: (state) => ({ themePreference: state.themePreference, sidePanelTab: state.sidePanelTab, showCommentBadges: state.showCommentBadges, showMinimap: state.showMinimap, searchMode: state.searchMode, panelTabOrder: state.panelTabOrder, snapToGrid: state.snapToGrid, showAlignGuides: state.showAlignGuides, gridSize: state.gridSize, panelSide: state.panelSide === 'detached' ? 'right' : state.panelSide, mapBaseLayer: state.mapBaseLayer, mapOfmVariant: state.mapOfmVariant, map3D: state.map3D, map3DBuildings: state.map3DBuildings, mapHeatmap: state.mapHeatmap, mapHeatmapSource: state.mapHeatmapSource, mapHeatmapIntensity: state.mapHeatmapIntensity, mapHeatmapRamp: state.mapHeatmapRamp, mapHeatmapPerElement: state.mapHeatmapPerElement, mapMarkerLabels: state.mapMarkerLabels, mapLinks: state.mapLinks, mapLinkLabels: state.mapLinkLabels, mapTagIcons: state.mapTagIcons }),
      onRehydrateStorage: () => (state) => {
        // v2.76.2 saved this flag: drop what it stored, the default applies
        if (state) state.canvasOverviewLayer = CANVAS_OVERVIEW_DEFAULT;
        // Apply theme on rehydration
        if (state) state.setThemePreference(state.themePreference ?? 'system');
        // Migrate old osmLatin → osmLocalized
        if (state && state.mapBaseLayer === 'osmLatin') {
          state.mapBaseLayer = 'osmLocalized';
        }
        // CartoDB basemaps were removed (they now require an API key).
        // OpenFreeMap fills the same role, with a light and a dark style.
        if (state && (state.mapBaseLayer === 'carto' || state.mapBaseLayer === 'cartoLight' || state.mapBaseLayer === 'cartoDark')) {
          state.mapBaseLayer = 'ofm';
        }
        // The localized OSM raster entry was dropped: OpenFreeMap renders the
        // same names more legibly, so send that preference to plain OSM, which
        // remains available as a fallback provider.
        if (state && (state.mapBaseLayer === 'osmLocalized' || state.mapBaseLayer === 'osmFr' || state.mapBaseLayer === 'osmDe')) {
          state.mapBaseLayer = 'osm';
        }
      },
    }
  )
);

applyThemeMode(useUIStore.getState().themeMode);

// Follow OS changes while the preference is "system"
try {
  window.matchMedia?.(DARK_QUERY).addEventListener('change', () => {
    const { themePreference, setThemePreference } = useUIStore.getState();
    if (themePreference === 'system') setThemePreference('system');
  });
} catch {
  // No matchMedia (tests, old browsers): the theme stays as set
}
