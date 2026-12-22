/**
 * Type definitions for ZeroNeurone external plugin API.
 *
 * Use this file to type the `api` parameter in your plugin's `register()` function:
 *
 *   import type { PluginAPI } from 'zeroneurone/types/plugin-api';
 *   export function register(api: PluginAPI) { ... }
 *
 * Or copy this file into your plugin project and reference it directly.
 */

import type React from 'react';
import type { icons } from 'lucide-react';
import type { i18n as I18nInstance } from 'i18next';
import type {
  Element,
  Link,
  Dossier,
  Asset,
  ElementId,
  LinkId,
  DossierId,
  Property,
  PropertyType,
  Confidence,
  EvaluationModel,
  EvaluationScale,
  Evaluation,
  LinkDirection,
  Position,
  GeoCoordinates,
  DateRange,
  Report,
  ReportSection,
  View,
  Comment,
  TagSet,
  TagSetId,
  SuggestedProperty,
  CanvasTab,
  TabId,
  Toast,
} from './index';
import type {
  PluginSlots,
  MenuContext,
  ContextMenuExtension,
  KeyboardShortcut,
  ExportHook,
  ImportHook,
  ImportIdMaps,
  PanelPluginProps,
  PanelPluginRegistration,
  ReportToolbarPluginProps,
  ReportSectionPluginProps,
  HomeCardRegistration,
  DataLakeRowAction,
  DataLakeRowActionContext,
  SynthesisBlock,
  SynthesisPartContext,
  SynthesisPartExtension,
} from './plugins';

// ─── Re-export domain types for plugin consumers ──────────────

export type {
  Element,
  Link,
  Dossier,
  Asset,
  ElementId,
  LinkId,
  DossierId,
  Property,
  PropertyType,
  Confidence,
  EvaluationModel,
  EvaluationScale,
  Evaluation,
  LinkDirection,
  Position,
  GeoCoordinates,
  DateRange,
  Report,
  ReportSection,
  View,
  Comment,
  TagSet,
  TagSetId,
  SuggestedProperty,
  CanvasTab,
  TabId,
  Toast,
  PluginSlots,
  MenuContext,
  ContextMenuExtension,
  KeyboardShortcut,
  ExportHook,
  ImportHook,
  ImportIdMaps,
  PanelPluginProps,
  PanelPluginRegistration,
  ReportToolbarPluginProps,
  ReportSectionPluginProps,
  HomeCardRegistration,
  DataLakeRowAction,
  DataLakeRowActionContext,
  SynthesisBlock,
  SynthesisPartContext,
  SynthesisPartExtension,
};

// ─── Store types ──────────────────────────────────────────────

/** Subset of useDossierStore relevant to plugins */
export interface DossierStoreAPI {
  // State
  currentDossier: Dossier | null;
  elements: Element[];
  links: Link[];
  assets: Asset[];
  comments: Comment[];
  dossiers: Dossier[];
  isLoading: boolean;

  // Actions
  loadDossier: (id: DossierId) => Promise<void>;
  createElement: (label: string, position: Position, options?: Partial<Element>) => Promise<Element>;
  updateElement: (id: ElementId, changes: Partial<Element>) => Promise<void>;
  deleteElement: (id: ElementId) => Promise<void>;
  updateElements: (ids: ElementId[], changes: Partial<Element>) => Promise<void>;
  createLink: (fromId: ElementId, toId: ElementId, options?: Partial<Link>) => Promise<Link>;
  updateLink: (id: LinkId, changes: Partial<Link>) => Promise<void>;
  deleteLink: (id: LinkId) => Promise<void>;
  /** options.thumbnailDataUrl (data:image URL): thumbnail for a format the
   *  browser cannot draw (HEIC); used only when ZN cannot make one. */
  addAsset: (elementId: ElementId, file: File, options?: { thumbnailDataUrl?: string | null }) => Promise<void>;
}

/** Subset of useSelectionStore relevant to plugins */
export interface SelectionStoreAPI {
  selectedElementIds: Set<ElementId>;
  selectedLinkIds: Set<LinkId>;
  selectElements: (ids: ElementId[]) => void;
  clearSelection: () => void;
}

/** Subset of useViewStore relevant to plugins */
export interface ViewStoreAPI {
  dossierId: DossierId | null;
  viewport: { x: number; y: number; zoom: number };
}

/** Subset of useReportStore relevant to plugins */
export interface ReportStoreAPI {
  report: Report | null;
  sections: ReportSection[];
  loadReport: (dossierId: DossierId) => Promise<void>;
  addSection: (section: Partial<ReportSection>) => Promise<void>;
  updateSection: (id: string, changes: Partial<ReportSection>) => Promise<void>;
  deleteSection: (id: string) => Promise<void>;
}

/** Subset of useInsightsStore relevant to plugins */
export interface InsightsStoreAPI {
  clusters: Map<string, string[]> | null;
  bridges: string[];
  isolatedNodes: string[];
  degreeCentrality: Map<string, number> | null;
  betweennessCentrality: Map<string, number> | null;
}

/** Subset of useQueryStore relevant to plugins: the query filter applied on the canvas */
export interface QueryStoreAPI {
  /** True when a query result is applied as a filter on the canvas */
  isFilterActive: boolean;
  /** Elements found, plus the ends of the links found */
  matchingElementIds: Set<string>;
  /** Links found */
  matchingLinkIds: Set<string>;
}

/** Subset of useTagSetStore relevant to plugins */
export interface TagSetStoreAPI {
  tagSets: Map<TagSetId, TagSet>;
  getByName: (name: string) => TagSet | undefined;
  getAll: () => TagSet[];
  create: (data: Omit<TagSet, 'id' | 'createdAt' | 'updatedAt'>) => Promise<TagSet>;
  update: (id: TagSetId, changes: Partial<Omit<TagSet, 'id' | 'createdAt' | 'updatedAt'>>) => Promise<void>;
  getSuggestedProperties: (tagName: string) => SuggestedProperty[];
}

/** Subset of useTabStore relevant to plugins */
export interface TabStoreAPI {
  tabs: CanvasTab[];
  activeTabId: TabId | null;
  loadTabs: (dossierId: DossierId) => Promise<void>;
  createTab: (dossierId: DossierId, name: string) => Promise<CanvasTab>;
  renameTab: (tabId: TabId, name: string) => Promise<void>;
  deleteTab: (tabId: TabId) => Promise<void>;
  setActiveTab: (tabId: TabId | null) => void;
  addMembers: (tabId: TabId, elementIds: ElementId[]) => Promise<void>;
  removeMembers: (tabId: TabId, elementIds: ElementId[]) => Promise<void>;
}

/** Subset of useUIStore relevant to plugins */
export interface UIStoreAPI {
  /** @deprecated Always empty: toasts live in the toast store; use `showToast`. */
  toasts: Toast[];
  showToast: (type: Toast['type'], message: string, duration?: number) => string;
  dismissToast: (id: string) => void;
  /** @deprecated No effect: ZeroNeurone renders no modal from this state. Render your own in the `app:global` slot. */
  openModal: (type: string, data?: unknown) => void;
  /** @deprecated No effect, see `openModal`. */
  closeModal: () => void;
  /** Opens the side panel on a tab: a native one or a plugin tab id (`panel:right`). */
  setSidePanelTab: (tab: string) => void;
  closeSidePanel: () => void;
}

// ─── Repository types ─────────────────────────────────────────

export interface ElementRepositoryAPI {
  getByDossier: (id: DossierId) => Promise<Element[]>;
  getById: (id: ElementId) => Promise<Element | undefined>;
  create: (element: Element) => Promise<void>;
  update: (id: ElementId, changes: Partial<Element>) => Promise<void>;
  remove: (id: ElementId) => Promise<void>;
}

export interface LinkRepositoryAPI {
  getByDossier: (id: DossierId) => Promise<Link[]>;
  getById: (id: LinkId) => Promise<Link | undefined>;
  create: (link: Link) => Promise<void>;
  update: (id: LinkId, changes: Partial<Link>) => Promise<void>;
  remove: (id: LinkId) => Promise<void>;
}

export interface DossierRepositoryAPI {
  getAll: () => Promise<Dossier[]>;
  getById: (id: DossierId) => Promise<Dossier | undefined>;
}

// ─── Plugin data ──────────────────────────────────────────────

/** Raw pluginData API (requires explicit pluginId — internal use). */
export interface PluginDataAPI {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- public plugin API: plugins read the value as their own type
  get: (pluginId: string, dossierId: string, key: string) => Promise<any>;
  set: (pluginId: string, dossierId: string, key: string, value: unknown) => Promise<void>;
  remove: (pluginId: string, dossierId: string, key: string) => Promise<void>;

  /** Get global plugin data (not tied to any dossier). */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- public plugin API: plugins read the value as their own type
  getGlobal: (pluginId: string, key: string) => Promise<any>;
  /** Set global plugin data (not tied to any dossier). */
  setGlobal: (pluginId: string, key: string, value: unknown) => Promise<void>;
  /** Remove global plugin data (not tied to any dossier). */
  removeGlobal: (pluginId: string, key: string) => Promise<void>;

  /** Entries of a dossier whose key starts with `prefix`. */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- public plugin API: plugins read the value as their own type
  list: (pluginId: string, dossierId: string, prefix: string) => Promise<{ key: string; value: any }[]>;
  /** Declares key prefixes shared with collaborators through the dossier's Y.Doc (JSON values). ZN 2.63+ (`features.sharedPluginData`). */
  shareKeys: (pluginId: string, prefixes: string[]) => void;
  /** Called when a collaborator changed a shared key; Dexie is already updated. Returns an unsubscribe function. */
  onRemoteChange: (pluginId: string, cb: (change: PluginDataRemoteChange) => void) => () => void;
}

/** A shared pluginData key changed by a collaborator. */
export interface PluginDataRemoteChange {
  dossierId: string;
  key: string;
  deleted: boolean;
}

/**
 * Scoped pluginData API — pluginId is injected automatically.
 * This is what external plugins receive via `register(api)`.
 */
export interface ScopedPluginDataAPI {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- public plugin API: plugins read the value as their own type
  get: (dossierId: string, key: string) => Promise<any>;
  set: (dossierId: string, key: string, value: unknown) => Promise<void>;
  remove: (dossierId: string, key: string) => Promise<void>;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- public plugin API: plugins read the value as their own type
  getGlobal: (key: string) => Promise<any>;
  setGlobal: (key: string, value: unknown) => Promise<void>;
  removeGlobal: (key: string) => Promise<void>;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- public plugin API: plugins read the value as their own type
  list: (dossierId: string, prefix: string) => Promise<{ key: string; value: any }[]>;
  shareKeys: (prefixes: string[]) => void;
  onRemoteChange: (cb: (change: PluginDataRemoteChange) => void) => () => void;
}

// ─── Event bus ────────────────────────────────────────────────

/**
 * Core events. Each device emits the actions done on it: changes received
 * from a collaborator emit nothing (they were emitted on their device).
 * Deliberately not emitted: element moves, asset reordering, display
 * settings, selection, filters.
 */
export type PluginEventType =
  | 'dossier:created'
  /** `meta.fields` = changed fields; `meta.changes` = { field: { from, to } } for retention and closure fields */
  | 'dossier:updated'
  | 'dossier:deleted'
  /** After a dossier is deleted: `meta.receipt` lists each storage checked and what is left */
  | 'dossier:purged'
  /** The user closed the dossier (read-only until reopened), or reopened it */
  | 'dossier:caseClosed'
  | 'dossier:caseReopened'
  /** Loaded / unloaded in this window (not the case closure) */
  | 'dossier:opened'
  | 'dossier:closed'
  /** Import finished: `meta` = { format, into, elements, links, assets } */
  | 'dossier:imported'
  /**
   * The dossier's DataLake changed in this tab (not a referential's): `meta.change` = 'rows' (loaded,
   * written, deleted, emptied, recovered) or 'corrected' (rows corrected in place, undo/redo included);
   * `meta.at` (ms) = the dossier's `lakeChangedAt`, kept for a plugin that was not listening
   */
  | 'dossier:dataLakeChanged'
  /** Something left the app: `meta.format` (zip, json, csv, png, report-md, print, clipboard-mermaid, asset, backup…) */
  | 'dossier:exported'
  /** Collaboration: shared from this device, or joined from a link */
  | 'dossier:shared'
  | 'dossier:joined'
  /** `meta.via`: 'paste' when created by a paste; `meta.group`: true for a group */
  | 'element:created'
  /** `meta.fields` = changed fields (bulk edits emit one event per element) */
  | 'element:updated'
  | 'element:deleted'
  | 'element:tagAdded'
  | 'element:tagRemoved'
  /** `entityId` = kept element, `meta.mergedIds` = elements merged into it */
  | 'element:merged'
  | 'link:created'
  | 'link:updated'
  | 'link:deleted'
  | 'asset:created'
  | 'asset:deleted'
  /** `entityId` = comment id, `meta.targetId` = element or link */
  | 'comment:created'
  | 'comment:resolved'
  | 'comment:unresolved'
  | 'comment:deleted'
  /** `meta` = { from, to, elements, links } */
  | 'tag:renamed'
  /** Report edits, coalesced per section: `meta` = { action, sectionId? } */
  | 'report:updated'
  /** A query run by the user (not automatic re-runs). `meta.text` may contain names: log it or not */
  | 'query:executed';

/** Events emitted by a plugin: always `<pluginId>:<name>` */
export type PluginCustomEventType = `${string}:${string}`;

/** 'undo': replayed by undo/redo */
export type PluginEventOrigin = 'local' | 'undo';

export interface PluginEvent {
  type: PluginEventType | PluginCustomEventType;
  dossierId: string;
  entityId?: string;
  timestamp: number;
  origin: PluginEventOrigin;
  /** Event details: `tagName` on tag events, `receipt` on dossier:purged… */
  meta?: Record<string, unknown>;
}

export type PluginEventCallback = (event: PluginEvent) => void;

export interface EventsAPI {
  /** Subscribe to one event type (core or plugin). Returns an unsubscribe function. */
  on: (eventType: PluginEventType | PluginCustomEventType, cb: PluginEventCallback) => () => void;
  /** Subscribe to every event, core and plugin ones (audit trail). Returns an unsubscribe function. */
  onAny: (cb: PluginEventCallback) => () => void;
  /**
   * Emit an event of this plugin. `type` must be `<pluginId>:<name>`;
   * anything else is refused (warning in the console, nothing emitted).
   */
  emit: (type: PluginCustomEventType, dossierId: string, meta?: Record<string, unknown>, entityId?: string) => void;
}

// ─── Toast API ────────────────────────────────────────────────

// ─── Write lock API ───────────────────────────────────────────

/**
 * Suspend every write (all dossiers, creation and deletion included) until the
 * plugin lifts it — e.g. an audit plugin whose server is unreachable. The user
 * sees the reason. Needs the `writeLock` permission (trusted plugins have it).
 */
export interface WriteLockAPI {
  /** Suspend writes, with the reason shown to the user */
  set: (reason: string) => void;
  /** Lift this plugin's lock */
  clear: () => void;
  /** Reason of the current lock (any plugin), or null */
  current: () => string | null;
}

export interface ToastAPI {
  success: (message: string, options?: { duration?: number; id?: string }) => string;
  error: (message: string, options?: { duration?: number; id?: string }) => string;
  warning: (message: string, options?: { duration?: number; id?: string }) => string;
  info: (message: string, options?: { duration?: number; id?: string }) => string;
  dismiss: (id: string) => void;
}

// ─── History API ──────────────────────────────────────────────

export interface HistoryAPI {
  /**
   * Records as one undoable step what the plugin just created on the graph:
   * the elements (with their files) and links, read from the dossier now.
   * Ctrl+Z removes them, Ctrl+Y puts them back, as for an element made on
   * the canvas. Call it once the creation is complete (files attached).
   */
  recordCreation: (elementIds: readonly string[], linkIds?: readonly string[]) => void;
  /**
   * Records as one undoable step a change the plugin just made to an element
   * (events, properties…): Ctrl+Z writes `before` back, Ctrl+Y `after`.
   * ZN 3.0+ (after recordCreation): test for it.
   */
  recordUpdate?: (elementId: string, before: Record<string, unknown>, after: Record<string, unknown>) => void;
}

// ─── UI API ───────────────────────────────────────────────────

export interface UiAPI {
  /**
   * Opens ZN's map picker. Map tiles and address search are ZN's own
   * network calls. `options.query` pre-fills the search field; the search
   * still waits for the user. Resolves with the chosen point, or null when cancelled.
   */
  openGeoPicker: (
    initial?: { lat: number; lng: number },
    options?: { query?: string },
  ) => Promise<{ lat: number; lng: number } | null>;
  /**
   * Shows one point on ZN's map, read only, with ZN's own map tiles.
   * `options.title` heads the dialog (the coordinates when absent);
   * `options.subtitle` goes before the coordinates. Resolves when the dialog
   * closes; rejects coordinates outside the WGS 84 ranges. Opening it closes
   * a picker still open, which then resolves with null.
   */
  showLocation: (
    point: { lat: number; lng: number },
    options?: { title?: string; subtitle?: string },
  ) => Promise<void>;
  /**
   * Shows a PDF in ZN's viewer (pdf.js on canvases: pages, zoom, text
   * search), as ZN previews its own attachments. The file's bytes are read;
   * no URL, frame or browser plugin is involved, so the page's CSP needs
   * nothing more. `options.title` heads the dialog. Resolves when the dialog
   * closes; rejects what is not a Blob. Opening it closes a picker or
   * preview still open. ZN 3.0+: absent before.
   */
  showPdf?: (file: Blob, options?: { title?: string; subtitle?: string }) => Promise<void>;
  /**
   * Lends ZN's file preview a decoder for images the browser cannot draw
   * (HEIC…): opened, such a file is decoded from its stored bytes and shown
   * at full size instead of its thumbnail. `accepts` sees the stored mime
   * type and name; `decode` gets the file and returns an image the browser
   * draws (JPEG, PNG, WebP…). The stored file is not changed. ZN also uses
   * it for the thumbnail of a file it cannot draw when no caller gave one
   * (a dossier archive imported, an undone removal). Returns a
   * function that removes the decoder. Community plugins also need
   * `stores:dossier:read`. ZN 3.0+: absent before.
   */
  registerImageDecoder?: (decoder: {
    accepts: (file: { mimeType: string; filename: string }) => boolean;
    decode: (file: Blob) => Promise<Blob>;
  }) => () => void;
}

// ─── Services API ─────────────────────────────────────────────

export interface ServicesAPI {
  /**
   * Produce a complete ZIP snapshot of a dossier (same as manual export).
   */
  exportDossier: (dossierId: string) => Promise<Blob>;

  /**
   * Import a ZIP blob into a dossier.
   */
  importDossier: (
    blob: Blob,
    options?: {
      targetDossierId?: string;
      positionOffset?: { x: number; y: number };
      suffix?: string;
      /**
       * With targetDossierId: the archive replaces the dossier's content (graph, DataLake, media,
       * pluginData, files noted as imported), the dossier shell kept (same ID). Emptied once
       * dossier.json, sizes, counts and the DataLake manifest are checked: an archive refused there
       * leaves the dossier as it was. Media too large or a DataLake that fails to load are found
       * after. A DataLake archive alone is refused. The DataLake is replaced from ZN 3.0
       * (`features.importReplacesDataLake`).
       */
      replace?: boolean;
      /**
       * The archive has a DataLake and the dossier is in the former storage (an installation from v2,
       * before the user agreed to NeuroneDB): asked whether to move the dossier first. Absent: ZN asks
       * with the question of its own import window (3.0+). False: the DataLake is left out, with the
       * warning archive.massNotMoved.
       */
      askMove?: () => Promise<boolean>;
    },
  ) => Promise<{
    success: boolean;
    elementsImported: number;
    linksImported: number;
    assetsImported: number;
    errors: string[];
    warnings: string[];
    dossierId: string;
  }>;

  /**
   * Navigate to a route within ZeroNeurone.
   * Common routes: '/' (home), '/dossier/:id' (open dossier).
   */
  navigateTo: (path: string) => void;
}

// ─── Services between plugins ─────────────────────────────────

/** Returned by `provide`. */
export interface ServiceHandle {
  /** Withdraws the service. */
  revoke(): void;
  /** Tells consumers that what the service offers changed (e.g. a license). */
  changed(): void;
}

/**
 * Services a plugin offers to the others (ZN 2.64+, `features.pluginServices`).
 * Requires the `pluginServices` permission for community plugins.
 */
export interface PluginServicesAPI {
  /** Raw form: `provide(owner, name, impl)`. `name` must start with "<owner>:". */
  provide: (owner: string, name: string, impl: { version: number }) => ServiceHandle;
  /** The service, or undefined when it is not provided or its plugin is disabled. */
  get: <T>(name: string) => T | undefined;
  subscribe: (cb: () => void) => () => void;
  getVersion: () => number;
  /** React hook: re-renders when a service is provided, withdrawn or changed. */
  use: <T>(name: string) => T | undefined;
}

/** Scoped form: the provider is the calling plugin. */
export interface ScopedPluginServicesAPI extends Omit<PluginServicesAPI, 'provide'> {
  /** `name` must start with "<pluginId>:". */
  provide: (name: string, impl: { version: number }) => ServiceHandle;
}

/** Capabilities a plugin can test before relying on them. */
export interface PluginFeatures {
  /** Source fields render `[label](https://…)` and `[label](asset:…)` as links (2.62+) */
  sourceLinks?: boolean;
  /** Slot `source:scheme` (2.62+) */
  sourceSchemes?: boolean;
  /** `locate` of a `source:scheme` registration, used by the Obsidian export (2.89+) */
  sourceSchemeLocate?: boolean;
  /** pluginData.shareKeys / list / onRemoteChange (2.63+) */
  sharedPluginData?: boolean;
  /** pluginServices (2.64+) */
  pluginServices?: boolean;
  /** filterOutcome() (2.71+) */
  filterOutcome?: boolean;
  /** query.parse / evaluate / vocabulary (2.88.2+) */
  queryEngine?: boolean;
  /** query.evaluateAsync (2.97+); with NeuroneDB, MATCHES runs in linear time: back references and lookaround are a parse error ({ error }) */
  queryRegexGuard?: boolean;
  /** collab.getLocalUser / getRemoteUsers / isShared / getPresence / onPresenceChange (2.90+) */
  presence?: boolean;
  /** Slot `synthesis:parts`: parts a plugin adds to the synthesis */
  synthesisParts?: boolean;
  /**
   * `api.datalake`: the version of its contract (4: `locate`; 3: an element's `of`, a
   * link's `geo`; 2: the links' `label`, `promote` grouping links, the rows
   * read back with their `scope`; 1 before), on a ZN whose dossiers
   * live in NeuroneDB. Absent: no DataLake, keep the former behaviour.
   */
  datalake?: number;
  /** services.importDossier({ replace: true }) replaces the dossier's DataLake too, with the archive's (3.0+) */
  importReplacesDataLake?: boolean;
}

// ─── Dossier data (NeuroneDB): read only ──────────────────────

/** Reading methods of one table of a dossier */
export interface StorageRowsAPI<T> {
  get(id: string): Promise<T | undefined>;
  getMany(ids: string[]): Promise<(T | undefined)[]>;
  all(): Promise<T[]>;
  ids(): Promise<string[]>;
  count(): Promise<number>;
}

/**
 * `api.storage`: what a plugin reads of each dossier, from its NeuroneDB
 * base. Read only: a plugin changes a dossier through `api.stores`, which
 * write its Y.Doc (the reference, shared with collaborators).
 */
export interface StorageAPI {
  dossier(dossierId: DossierId): {
    elements: StorageRowsAPI<Element>;
    links: StorageRowsAPI<Link>;
    views: StorageRowsAPI<View>;
    reports: StorageRowsAPI<Report>;
    canvasTabs: StorageRowsAPI<CanvasTab>;
    savedQueries: StorageRowsAPI<{ id: string; [k: string]: unknown }>;
    comments: StorageRowsAPI<Comment>;
  };
  queries(dossierId: DossierId): {
    /** Elements reached by following links, up to `depth` (1 by default), the start left out */
    neighbors(elementId: ElementId, opts?: { depth?: number; limit?: number }): Promise<ElementId[]>;
    /** A shortest chain of elements from one to the other (both ends included), or null */
    path(fromId: ElementId, toId: ElementId, opts?: { maxDepth?: number }): Promise<ElementId[] | null>;
    /** Elements whose label or notes hold every word (the last one as a word start), no ranking */
    search(text: string, opts?: { limit?: number }): Promise<Element[]>;
  };
}

// ─── DataLake (contract version 5, `features.datalake`) ───────
//
// The DataLake is the mass of a dossier's NeuroneDB base: rows read by query
// (map, timeline, search, DataLake canvas), never loaded whole, copied into
// the graph on demand (promotion). A plugin writes rows already structured:
// elements, and links between them. Generic: a scope names the writer's
// origin (one of its imports), shared rows belong to no scope.

/** An element row of the DataLake. */
export interface DataLakeElementRow {
  /** Given by the writer: writing the same id again replaces the row (upsert). */
  id: string;
  label: string;
  /** Its tag in ZN (the DataLake's tag filter, the tag of its copy in the graph). */
  kind?: string;
  /** Place on the map (WGS 84 degrees). */
  geo?: { lat: number; lng: number };
  /** Date in ms (timeline). */
  t?: number;
  /** Short provenance text. */
  source?: string;
  notes?: string;
  properties?: Record<string, unknown>;
  /**
   * Shared with other writers: written outside the write's scope, so neither
   * `replaceScope` nor `remove(scope)` drops it; `remove(…, { pruneOrphans:
   * true })` does, once no link touches it.
   */
  shared?: boolean;
  /** `false`: never placed on the canvas (read on the map and the timeline). */
  canvas?: false;
  /**
   * Contract 3 (`features.datalake >= 3`): the element this one is a position
   * of, by its id (a GPS fix of a device). The DataLake's link queries read a
   * link as near a place when a position of one of its ends is, within the
   * margin of time of NEAR.
   */
  of?: string;
  /** Read back only (contract 2): the scope it was written in; absent on a shared row. Ignored on a write. */
  scope?: string;
}

/** A link row of the DataLake, between two element rows. */
export interface DataLakeLinkRow {
  /** Given by the writer, as an element's. */
  id: string;
  fromId: string;
  toId: string;
  /** Date in ms, whole (rounded otherwise); beyond the dates of JavaScript: undated. */
  at?: number;
  /**
   * Contract 12 (`features.datalake >= 12`): when it ended, in ms (a stay, a passage on a cell), with `at` an
   * instant; ignored before `at` or with a day alone. Read back; the DataLake panel opens the other end over
   * the period from `at` to `end`.
   */
  end?: number;
  type?: string;
  /**
   * Contract 2 (`features.datalake >= 2`): a short text the writer chose to
   * name this link, shown in place of its type (the panel's list of links,
   * the DataLake's timeline, the link copied into the graph) and always in
   * the links' text index once one is declared (`searchable.links`). A row
   * without it reads as in contract 1. Write it only when the version is 2
   * or more: a ZN of contract 1 keeps the field in the row but shows the type.
   */
  label?: string;
  /** Contract 3 (`features.datalake >= 3`): where it took place (WGS 84 degrees), when known; read by NEAR on the links. */
  geo?: { lat: number; lng: number };
  source?: string;
  notes?: string;
  properties?: Record<string, unknown>;
  /** Read back only (contract 2): the scope it was written in. Ignored on a write. */
  scope?: string;
}

/** Where a dossier's DataLake stands. */
export type DataLakeAvailability =
  /** The dossier has its base and rows in it. */
  | 'ready'
  /** Rows can be written, none is there yet (the base is made at the first write). */
  | 'empty'
  /**
   * The dossier is still in the former storage (an installation from before; until the user agrees to the new
   * storage, a new dossier too): ZN proposes the move, a plugin never forces it (a write is refused).
   */
  | 'not-moved'
  /** Reserved: this ZN has no DataLake (then `api.datalake` is absent anyway). */
  | 'unsupported';

export interface DataLakeWriteProgress {
  phase: 'index' | 'elements' | 'links' | 'finishing' | 'cleanup' | 'done';
  done: number;
  /** Rows announced by `counts`; 0 when unknown. */
  total: number;
}

export interface DataLakeWriteOptions {
  /** Rows of this write belong to this scope (except `shared` elements). */
  scope?: string;
  /** After the write, the scope's rows this write did not write again are removed (nothing without `scope`). */
  replaceScope?: boolean;
  /**
   * An element already in the DataLake: `replace` (default) rewrites it,
   * `mergeProperties` too with its properties merged (shallow, the new ones
   * win), `keep` leaves it as it is. A rewritten element keeps its place on
   * the canvas, and the fields the analyst corrected by hand keep their
   * correction (the value written becomes their value of origin). A link
   * already there is always rewritten.
   */
  onExisting?: 'keep' | 'replace' | 'mergeProperties';
  /** `none`: no row of this write is placed on the canvas. Default `grid`: new rows on a near square grid under what the canvas shows, whatever their number. */
  canvas?: 'grid' | 'none';
  /** `properties.<name>` paths added to the text index of the elements and of the links. */
  searchable?: { elements?: string[]; links?: string[] };
  /** A link whose end the DataLake lacks: `skip` (default, counted in `skippedLinks`) or `create` (the end made, labelled by its id). */
  missingEnds?: 'skip' | 'create';
  /** Checked between two batches: the write rejects with an AbortError; a bulk load (into an empty DataLake) then leaves nothing. */
  signal?: AbortSignal;
  onProgress?: (p: DataLakeWriteProgress) => void;
}

export interface DataLakeWriteResult {
  /** Elements written that were not there */
  elements: number;
  /** Links written that were not there */
  links: number;
  /** Elements already there (kept, replaced or merged) */
  existing: number;
  /** Elements and links already there, written again */
  replaced: number;
  /** Links not written: an end missing */
  skippedLinks: number;
  /** Rows repeating an id this write already wrote: the first kept */
  duplicateIds: number;
  /** Rows of the scope removed by `replaceScope` */
  removed: { elements: number; links: number };
}

/** Batches of rows: an array of arrays, or an async generator yielding arrays (read lazily, never held whole). */
export type DataLakeBatches<T> = AsyncIterable<T[]> | Iterable<T[]>;
/** A period in ms, both ends included. */
export type DataLakePeriod = [number, number];
/** Where a page of `linksBetween` stopped (contract 5): the date of its last link (null: undated) and its id. */
export interface DataLakeLinkCursor {
  at: number | null;
  id: string;
}

/** Links of one direction between an element and a contact (contract 6): their number, first and last date (ms; null when none is dated). */
export interface DataLakeContactSide {
  count: number;
  first: number | null;
  last: number | null;
}

/** An element linked to another (contract 6): both directions together, then `out` (from the element) and `in` (to it). */
export interface DataLakeContact extends DataLakeContactSide {
  id: string;
  label: string;
  kind?: string;
  out: DataLakeContactSide;
  in: DataLakeContactSide;
}

/** Why a condition of `query` has no meaning on the DataLake (contract 6). */
export type DataLakeQueryRefusalReason = 'absent' | 'links' | 'within' | 'via';

/** The answer of `query` (contract 6). */
export type DataLakeQueryResult =
  /** Elements found: a page of rows, every one counted; `next` back as `after` */
  | { status: 'done'; kind: 'elements'; rows: DataLakeElementRow[]; total: number; next: string | null }
  /** Links found (`type = "link"`), by date; `partial`: with neither place, end nor period, the latest only */
  | { status: 'done'; kind: 'links'; rows: DataLakeLinkRow[]; total: number; partial: boolean; next: string | null }
  /** Not a ZNQuery text (the parser's message, in English) */
  | { status: 'invalid'; message: string; position?: number }
  /** Conditions without meaning on the DataLake; a graph predicate reaching too many elements (`reached`); a link query reading too many links (`linksOver`) */
  | { status: 'refused'; refused: Array<{ field: string; reason: DataLakeQueryRefusalReason }>; reached?: { what: string; reached: number; max: number; unit: 'reached' | 'pairs' | 'starts' }; linksOver?: true }
  /** Indexes the DataLake lacks for it: built when the analyst runs it from the query panel */
  | { status: 'needsIndex'; missing: Array<{ kind: 'field' | 'ngram' | 'words' | 'geo'; path: string }> }
  /** Conditions only a reading of the whole DataLake answers (the query panel's scan) */
  | { status: 'scanOnly'; fields: Array<{ field: string; reason: 'unknownKey' | 'dottedKey' | 'dateText' }> }
  /** No index can serve it: only the query panel's scan */
  | { status: 'noIndex' };

/** A referential the dossier reads (contract 7): a DataLake shared by the dossiers, attached to it (a row copied into its graph) or shown in its DataLake view. */
export interface DataLakeReferential {
  id: string;
  name: string;
  elements: number;
  links: number;
}

/**
 * The reads of a referential (contract 7, `referential`): those of `api.datalake` on the dossier's own
 * DataLake, without the dossier. Each rejects once the dossier neither is attached to it nor shows it.
 */
export interface DataLakeReads {
  count(sel?: { scope?: string; kind?: string }): Promise<{ elements: number; links: number }>;
  linksBetween(a: string, b: string, o: { period?: DataLakePeriod; limit: number; types?: string[]; after?: DataLakeLinkCursor }): Promise<{ links: DataLakeLinkRow[]; truncated: boolean; next: DataLakeLinkCursor | null }>;
  histogram(id: string, buckets: number, period?: DataLakePeriod): Promise<{ counts: number[]; span: DataLakePeriod } | null>;
  inPeriod(coll: 'elements' | 'links', span: DataLakePeriod, o: { limit: number; after?: string | null }): Promise<{ docs: Array<DataLakeElementRow | DataLakeLinkRow>; truncated: boolean; next: string | null }>;
  inArea(bbox: { minLng: number; minLat: number; maxLng: number; maxLat: number }, o: { limit: number; period?: DataLakePeriod; kind?: string }): Promise<{ docs: DataLakeElementRow[]; truncated: boolean }>;
  search(text: string, o?: { limit?: number; after?: string | null; in?: 'elements' | 'links' }): Promise<{ hits: Array<DataLakeElementRow | DataLakeLinkRow>; next: string | null }>;
  get(ids: string[], o?: { in?: 'elements' | 'links' }): Promise<Array<DataLakeElementRow | DataLakeLinkRow | null>>;
  contacts(id: string, o: { limit: number; period?: DataLakePeriod }): Promise<{ contacts: DataLakeContact[]; total: number }>;
  /** Contract 9: `build`, the indexes it lacks built first (each reads the DataLake once), as the query panel builds them, instead of `needsIndex` */
  query(text: string, o?: { limit?: number; after?: string | null; build?: boolean }): Promise<DataLakeQueryResult>;
  /** Contract 8: the links between the elements `ids` (5 000 at most; both ends among them), `limit` at most */
  linksAmong?(ids: string[], o: { limit: number }): Promise<{ links: DataLakeLinkRow[]; truncated: boolean }>;
  /** Contract 11: the elements per value of a field (DataLakeAPI.groupBy) */
  groupBy?(field: string, o?: DataLakeGroupByOptions): Promise<DataLakeGroupsResult>;
  /** Contract 11: the links per element at one end (DataLakeAPI.linkEnds) */
  linkEnds?(o: DataLakeLinkEndsOptions): Promise<DataLakeEndsResult>;
}

/** Contract 11: `query` (ZNQuery on elements) restricts the elements counted; `limit` 20 by default, 1000 at most */
export interface DataLakeGroupByOptions { query?: string; order?: 'desc' | 'asc'; limit?: number }
/** Contract 11: links of `type` only (written exactly) when given; `limit` 20 by default, 1000 at most */
export interface DataLakeLinkEndsOptions { end: 'from' | 'to'; type?: string; order?: 'desc' | 'asc'; limit?: number }

/**
 * Contract 11: groups, the most frequent first (`order: 'asc'`: the fewest; equal counts in the order of
 * their values). `distinct`: values counted; `total`: rows counted, all groups. `tied`: groups sharing the
 * first group's count among those read; `tiesMore`: maybe more past them.
 */
export type DataLakeGroupsResult =
  | { status: 'done'; groups: Array<{ value: string | number | boolean | null; count: number }>; distinct: number; total: number; tied: number; tiesMore: boolean }
  /** Too many distinct values to count (an identifier) */
  | { status: 'tooMany'; distinct: number }
  /** A query on links: groupBy counts elements */
  | { status: 'links' }
  | Exclude<DataLakeQueryResult, { status: 'done' }>;

/** Contract 11: the elements at that end, with their label; an element with no link at that end is in no group */
export type DataLakeEndsResult =
  | { status: 'done'; groups: Array<{ id: string; label: string | null; count: number }>; distinct: number; total: number; tied: number; tiesMore: boolean }
  | { status: 'tooMany'; distinct: number };

/**
 * Contract 8: the rows to work on in the DataLake shown. `source`: `picked` (rows picked by the analyst),
 * `shown` (those its views put forward: a query's answer, the temporal window), `all` (the whole DataLake,
 * when it holds `limit` elements at most) or `none` (more than that, nothing picked nor put forward).
 */
export interface DataLakeScope {
  /** The DataLake shown: null for the dossier's own, else the referential's id */
  referential: string | null;
  source: 'picked' | 'shown' | 'all' | 'none';
  /** Element ids, `limit` at most (20 000 at most) */
  ids: string[];
  /** How many in the source (the DataLake's elements for `none`) */
  total: number;
  /** With `none` and no row: what the views put forward is still read (`reading`), or the referential shown is not read by the dossier (`unattached`, no longer given: the one shown is read) */
  reason?: 'reading' | 'unattached';
}

/**
 * `api.datalake` (contract version 11, `features.datalake >= 1`, the links' `label` from 2, `of` and a
 * link's `geo` from 3, `locate` from 4, the cursors of `linksBetween` and `inPeriod` from 5, `get`,
 * `contacts` and `query` from 6, `referentials`, `referential`, `copyOrigin` and `show` from 7, `linksAmong`, `scope` and `onScopeChange` from 8, `query`'s `build` from 9, `select` from 10, `groupBy` and `linkEnds` from 11; ZN with NeuroneDB). Community plugins need `datalake:read` (reads) or
 * `datalake:write` (everything).
 */
export interface DataLakeAPI {
  /** Contract version */
  version: number;
  /** Property of a graph element copied from a DataLake row: the row's id (`'DataLake'`) */
  originProperty: string;
  /** The DataLake row a graph element was copied from, or null */
  originOf(element: Pick<Element, 'properties'>): string | null;
  /** Where the dossier's DataLake stands; never moves nor creates anything. Rejects for an unknown dossier. */
  available(dossierId: string): Promise<DataLakeAvailability>;
  /**
   * Writes element rows, then link rows (elements first: a link never names
   * an element the DataLake lacks). Refused for a dossier `not-moved` or
   * closed. The DataLake's views are told (`onChange`).
   */
  write(
    dossierId: string,
    input: { elements?: DataLakeBatches<DataLakeElementRow>; links?: DataLakeBatches<DataLakeLinkRow>; counts?: { elements?: number; links?: number } },
    opts?: DataLakeWriteOptions,
  ): Promise<DataLakeWriteResult>;
  /**
   * Removes a scope's rows, and the links of other scopes touching its
   * elements; with `pruneOrphans`, then the `shared` elements no link
   * touches any more.
   */
  remove(
    dossierId: string,
    sel: { scope: string; pruneOrphans?: boolean },
    opts?: { signal?: AbortSignal; onProgress?: (p: DataLakeWriteProgress) => void },
  ): Promise<{ elements: number; links: number }>;
  /** Rows of a scope, and elements of a kind */
  count(dossierId: string, sel?: { scope?: string; kind?: string }): Promise<{ elements: number; links: number }>;
  /**
   * The links between `a` and `b` (either direction, loops left out): the
   * `limit` oldest, by date then id; `truncated` when there are more.
   * Without `period`, undated links come after the dated ones. Contract 5
   * (`features.datalake >= 5`): `next`, the cursor of the next page, given
   * back as `after`; none is skipped however many share a millisecond.
   */
  linksBetween(
    dossierId: string,
    a: string,
    b: string,
    o: { period?: DataLakePeriod; limit: number; types?: string[]; after?: DataLakeLinkCursor },
  ): Promise<{ links: DataLakeLinkRow[]; truncated: boolean; next?: DataLakeLinkCursor | null }>;
  /** Dated links of an element per `buckets` equal slices of `period` (or of its first to last), both directions; null when none */
  histogram(dossierId: string, id: string, buckets: number, period?: DataLakePeriod): Promise<{ counts: number[]; span: DataLakePeriod } | null>;
  /**
   * Elements or links dated in `span`, `limit` at most. Contract 5: the
   * oldest first, by date then id, and `next`, the cursor of the next page,
   * given back as `after` (before 5: an unordered sample when truncated).
   */
  inPeriod(
    dossierId: string,
    coll: 'elements' | 'links',
    span: DataLakePeriod,
    o: { limit: number; after?: string | null },
  ): Promise<{ docs: Array<DataLakeElementRow | DataLakeLinkRow>; truncated: boolean; next?: string | null }>;
  /** Elements on the map in `bbox`, `limit` at most; `truncated`: there may be more */
  inArea(
    dossierId: string,
    bbox: { minLng: number; minLat: number; maxLng: number; maxLat: number },
    o: { limit: number; period?: DataLakePeriod; kind?: string },
  ): Promise<{ docs: DataLakeElementRow[]; truncated: boolean }>;
  /** Text search, most relevant first, by pages (`next` back as `after`); links only on what writers made `searchable` */
  search(dossierId: string, text: string, o?: { limit?: number; after?: string | null; in?: 'elements' | 'links' }): Promise<{ hits: Array<DataLakeElementRow | DataLakeLinkRow>; next: string | null }>;
  /** Contract 6 (`features.datalake >= 6`, read): rows by id, elements or links (`in: 'links'`), in the order of `ids`; null for an id not there */
  get?(dossierId: string, ids: string[], o?: { in?: 'elements' | 'links' }): Promise<Array<DataLakeElementRow | DataLakeLinkRow | null>>;
  /**
   * Contract 6 (read): the elements linked to `id` (links of `period` only,
   * both directions; a loop makes it its own contact), most links first,
   * then by id: the `limit` first, and `total`, how many there are. As the
   * DataLake panel lists them.
   */
  contacts?(dossierId: string, id: string, o: { limit: number; period?: DataLakePeriod }): Promise<{ contacts: DataLakeContact[]; total: number }>;
  /**
   * Contract 6 (read): a ZNQuery text run on the DataLake, as the query
   * panel aimed at it (elements; links with `type = "link"`; WITHIN, PATH,
   * SHARES CONTACT; INSIDE), through the indexes the DataLake already has
   * only (contract 9, `build`: those it lacks built first, as the query panel
   * builds them), the DataLake never read in full. A page of rows
   * (`limit`: 100 by default, 1000 at most; `next` back as `after`), every
   * one counted (`total`), or why it is not answered. Nothing changes: not
   * the query panel, nor `query:executed`.
   */
  query?(dossierId: string, text: string, o?: { limit?: number; after?: string | null; build?: boolean }): Promise<DataLakeQueryResult>;
  /** Contract 7 (read): the referentials the dossier is attached to (a row of theirs copied into its graph) and the one its DataLake view shows, by name, with their size. Reading one never attaches it. */
  referentials?(dossierId: string): Promise<DataLakeReferential[]>;
  /** Contract 7 (read): the reads of a referential the dossier is attached to or shows; nothing is written into a referential through the API. */
  referential?(dossierId: string, referentialId: string): DataLakeReads;
  /** Contract 7: where a graph element or link was copied from, the row's id and its referential (null: the dossier's own DataLake); null when it is no copy. */
  copyOrigin?(element: Pick<Element, 'properties'>): { id: string; referential: string | null } | null;
  /**
   * Contract 7 (read): shows an element row in its DataLake's views, the dossier's own or a referential it is
   * attached to or shows: the view switched to that DataLake, the row brought into view and ringed (ready in
   * the DataLake panel when it is opened), the side panel left as it is. Only in the open dossier; false,
   * nothing done, when the row is not there or the referential neither attached nor shown.
   */
  show?(dossierId: string, target: { element: string; referential?: string | null }): Promise<boolean>;
  /**
   * Contract 10: on the analyst's click (never on its own), rows selected in a DataLake of this open
   * dossier: those of `ids` and those `query` (ZNQuery) finds. Up to 500 rows: the DataLake's selection,
   * the view switched to it (`picked`). Past that, or a query on links: the query opened in the query
   * panel, aimed at that DataLake (`query`, `total` its rows when known).
   */
  select?(dossierId: string, target: { referential?: string | null; ids?: string[]; query?: string }): Promise<
    | { status: 'picked'; count: number }
    | { status: 'query'; total: number | null }
    | { status: 'invalid'; message: string }
    | { status: 'refused' }
  >;
  /**
   * Contract 11 (read): the elements of the dossier's DataLake per value of `field` (tag, label, source or a
   * property), those `query` finds or all, counted through the indexes (built first when lacking, none
   * dropped), the rows never read.
   */
  groupBy?(dossierId: string, field: string, o?: DataLakeGroupByOptions): Promise<DataLakeGroupsResult>;
  /** Contract 11 (read): the links of the dossier's DataLake per element at their end `end`, with the element's label */
  linkEnds?(dossierId: string, o: DataLakeLinkEndsOptions): Promise<DataLakeEndsResult>;
  /** Contract 8 (read): the links between the elements `ids` of the dossier's DataLake (5 000 at most), `limit` at most */
  linksAmong?(dossierId: string, ids: string[], o: { limit: number }): Promise<{ links: DataLakeLinkRow[]; truncated: boolean }>;
  /**
   * Contract 8 (read): the rows to work on in the DataLake shown in this open dossier (its own, or a
   * referential it is attached to): picked, else put forward, else all of a small one. null when no
   * DataLake is shown.
   */
  scope?(dossierId: string, o: { limit: number }): Promise<DataLakeScope | null>;
  /** Contract 8 (read): called when the scope may have changed (several changes of one tick: one call); returns the unsubscribe */
  onScopeChange?(dossierId: string, cb: () => void): () => void;
  /** Called after each change of the dossier's DataLake (write, removal, ZN import); returns the unsubscribe */
  onChange(dossierId: string, cb: () => void): () => void;
  /**
   * Contract 4 (`features.datalake >= 4`, read): shows a row or a place in
   * the DataLake's views when the DataLake is the view shown of this open
   * dossier, without changing the side panel (yours stays open) — an
   * element brought into view and ringed (ready in the DataLake panel when
   * it is opened); a link, its first end so, with this link unfolded there;
   * a place, the map (or the geographic canvas) centred on it. False,
   * nothing done, when the DataLake is not shown or the row is not there:
   * show it your own way.
   */
  locate(dossierId: string, target: { element: string } | { link: string } | { point: { lat: number; lng: number } }): Promise<boolean>;
  /**
   * Copies rows into the open dossier's graph, as the DataLake panel does:
   * `originId` at `at` (the canvas centre by default), `contactIds` around
   * it, then the DataLake links between copied rows. Contract 2: one graph
   * link per pair, direction and type, labelled « label or type (N) », dated
   * from the first to the last, its notes one line per DataLake link (200 at
   * most), its origin (`originProperty`) the group's id; a second promote
   * brings it up to date instead of adding another, when the DataLake holds
   * more or fewer of its links (its number in the `DataLake N` property; a
   * label or notes the analyst changed are kept; a second undo step)
   * (contract 1: one graph link per DataLake link). 10 000 graph links at
   * most, oldest first. Rows already copied are reused; what is created is
   * one undo step. Write permission.
   */
  promote?(dossierId: string, originId: string, contactIds?: string[], opts?: { at?: Position }): Promise<{ elements: Element[]; links: Link[]; linksTotal: number }>;
}

/** The user of this browser, as collaborators see them */
export interface CollabLocalUser {
  userId: string;
  name: string;
  color: string;
}

/** Another user connected to the shared dossier */
export interface CollabUser extends CollabLocalUser {
  /** Last heartbeat received (ms since epoch), null when unknown */
  lastSeen: number | null;
  /** Element ids selected */
  selection: string[];
  /** View open */
  viewMode: 'canvas' | 'map' | 'timeline';
}

export interface PresenceSnapshot {
  /** The open dossier is shared (collaboration on) */
  shared: boolean;
  localUser: CollabLocalUser;
  /** One entry per user (several tabs of one user count once); empty when not shared */
  remoteUsers: CollabUser[];
}

/** Who is in the shared dossier, read-only: nothing is written to the dossier nor sent to collaborators */
export interface CollabAPI {
  getLocalUser(): CollabLocalUser;
  /** Empty when the dossier is not shared */
  getRemoteUsers(): CollabUser[];
  isShared(): boolean;
  getPresence(): PresenceSnapshot;
  /**
   * Called on each change: sharing on or off, a user joining or leaving, a name, color,
   * selection or view changing (not cursor moves nor heartbeats). Returns the unsubscribe function.
   */
  onPresenceChange(cb: (presence: PresenceSnapshot) => void): () => void;
}

/** Where a ZNQuery text fails to parse */
export interface QueryEngineError {
  message: string;
  /** Character offset in the text given */
  position: number;
  /** Token the parser expected, when known */
  expected?: string;
}

/** ZNQuery on the open dossier, without touching the query panel, the canvas, the history or `query:executed` */
export interface QueryEngineAPI {
  /** Parse a ZNQuery text. No side effect. */
  parse(text: string): { ok: true } | { ok: false; error: QueryEngineError };
  /**
   * Evaluate a ZNQuery text on the open dossier (elements and links of useDossierStore),
   * as the query panel does. `within` keeps those elements and the links between two of
   * them; conditions that follow links (WITHIN, from.*, to.*) still see the whole dossier.
   */
  evaluate(
    text: string,
    options?: { within?: Iterable<string> },
  ): { elementIds: string[]; linkIds: string[] } | { error: QueryEngineError };
  /**
   * As evaluate (2.97+, `features.queryRegexGuard`). In ZN, the MATCHES regexes
   * are tried first off the page and one too slow gives an error; with
   * NeuroneDB, MATCHES runs in linear time and the answer is evaluate's; a
   * pattern with back references or lookaround, or an invalid one, gives { error }.
   */
  evaluateAsync?(
    text: string,
    options?: { within?: Iterable<string> },
  ): Promise<{ elementIds: string[]; linkIds: string[] } | { error: QueryEngineError }>;
  /** Reserved fields and recognized operators */
  vocabulary(): { fields: string[]; operators: string[] };
}

/** What the views show, kept by the filters panel and the query applied on the canvas */
export interface FilterOutcomeAPI {
  /** Elements not hidden by hand */
  total: number;
  /** Elements the views show; fewer than `total` when something narrows them */
  shownIds: string[];
  /** Elements kept by the filters alone */
  filterCount: number;
  /** Elements kept by the query alone (link ends included); null without a query filter */
  queryCount: number | null;
}

// ─── Main API type ────────────────────────────────────────────

export interface PluginAPI {
  // Plugin registration
  registerPlugin: <K extends keyof PluginSlots>(
    slot: K,
    extension: PluginSlots[K][number],
    pluginId?: string
  ) => void;
  registerPlugins: <K extends keyof PluginSlots>(
    slot: K,
    extensions: PluginSlots[K][number][],
    pluginId?: string
  ) => void;
  isPluginDisabled: (id: string) => boolean;

  // React & UI
  React: typeof React;
  icons: typeof icons;
  i18n: I18nInstance;

  // Zustand stores
  stores: {
    useDossierStore: () => DossierStoreAPI;
    useSelectionStore: () => SelectionStoreAPI;
    useViewStore: () => ViewStoreAPI;
    useReportStore: () => ReportStoreAPI;
    useInsightsStore: () => InsightsStoreAPI;
    useQueryStore: () => QueryStoreAPI;
    useTagSetStore: () => TagSetStoreAPI;
    useTabStore: () => TabStoreAPI;
    useUIStore: () => UIStoreAPI;
  };

  // Database repositories
  repositories: {
    elementRepository: ElementRepositoryAPI;
    linkRepository: LinkRepositoryAPI;
    dossierRepository: DossierRepositoryAPI;
  };

  /** Dossier data (NeuroneDB, one base per dossier): read and queries. Absent before ZN with NeuroneDB */
  storage?: StorageAPI;

  /** DataLake of a dossier (`features.datalake`); community plugins need `datalake:read` or `datalake:write` */
  datalake?: DataLakeAPI;

  /**
   * Dexie database instance: shared tables (dossiers, tag sets, icons…),
   * `assets` and `pluginData`. The rows of a dossier moved to NeuroneDB
   * (elements, links, views, reports, canvasTabs, savedQueries, comments) are
   * in its base: read them through `storage`. Read here, its tables hold
   * nothing of it, and the console warns once per table.
   */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- public plugin API: plugins reach their tables untyped
  db: any;

  // File service
  fileService: {
    getAssetFile: (hash: string) => Promise<File | null>;
    getAssetUrl: (hash: string) => Promise<string | null>;
    extractAssetText: (asset: Asset) => Promise<string>;
  };

  // Utilities
  generateUUID: () => string;

  /** ZeroNeurone version (semver) */
  version: string;
  /** Path the app is served under ('/' or e.g. '/Zeroneurone/'), with trailing slash.
   *  Prefix it to any URL of the app's own files (plugins/, ...). Absent before ZN 2.66.2. */
  basePath?: string;
  /** Capabilities of this ZeroNeurone */
  features: PluginFeatures;

  /** What the views show (filters + query), counted as the filters panel does (2.71+, `features.filterOutcome`) */
  filterOutcome?: () => FilterOutcomeAPI;

  /** ZNQuery engine (2.88.2+, `features.queryEngine`); community plugins need `stores:dossier:read` */
  query?: QueryEngineAPI;

  /** Presence in the shared dossier (2.90+, `features.presence`); community plugins need `collab:read` */
  collab?: CollabAPI;

  // Services (export, import, navigation)
  services: ServicesAPI;

  // Services between plugins (raw — the provider's id comes first)
  pluginServices: PluginServicesAPI;

  // Event bus (subscribe to data changes)
  events: EventsAPI;
  /** ZN 2.84+ */
  writeLock?: WriteLockAPI;

  // Toast / Notifications
  toast: ToastAPI;

  /** Undo history (requires 'stores:dossier:write'). ZN 3.0+: absent before. */
  history?: HistoryAPI;

  // ZN components opened by plugins (requires the 'ui' permission)
  ui: UiAPI;

  // Plugin data persistence (raw — requires pluginId in each call)
  pluginData: PluginDataAPI;

  // At-rest encryption sharing
  encryption: EncryptionPluginAPI;
}

/**
 * Scoped version of PluginAPI passed to external plugins.
 * pluginData methods auto-inject the plugin's ID, preventing
 * cross-plugin data access.
 */
export interface ScopedPluginAPI extends Omit<PluginAPI, 'pluginData' | 'pluginServices'> {
  /** The ID of this plugin (from manifest). */
  pluginId: string;
  /** Scoped data API — pluginId is injected automatically. */
  pluginData: ScopedPluginDataAPI;
  /** Scoped services API — the provider is this plugin. */
  pluginServices: ScopedPluginServicesAPI;
}

/**
 * API de chiffrement exposée aux plugins.
 * Permet à un plugin d'appliquer le même chiffrement at-rest que ZeroNeurone
 * sur sa propre base Dexie, sans accéder à la DEK brute.
 */
export interface EncryptionPluginAPI {
  /**
   * Applique le middleware de chiffrement ZN sur une instance Dexie externe.
   * No-op si le chiffrement est inactif ou la session verrouillée.
   */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- plugin's own Dexie, possibly another copy of the library
  applyToDatabase(dexieInstance: any, tables: string[]): void;

  /**
   * S'abonne à l'événement "prêt" (DEK disponible ou chiffrement absent).
   * Appelé immédiatement si déjà prêt.
   * @returns Fonction de désinscription
   */
  onReady(cb: () => void): () => void;

  /**
   * S'abonne à l'événement "verrouillé" (DEK effacée).
   * @returns Fonction de désinscription
   */
  onLock(cb: () => void): () => void;

  /** Vrai si le chiffrement at-rest est activé dans ZeroNeurone. */
  isEnabled(): boolean;

  /** Vrai si la DEK est déverrouillée (disponible en mémoire). */
  isUnlocked(): boolean;

  /**
   * Chiffre un ArrayBuffer avec la DEK de ZN (AES-256-GCM).
   * Rejette si la session est verrouillée.
   */
  encrypt(plaintext: ArrayBuffer): Promise<ArrayBuffer>;

  /**
   * Déchiffre un ArrayBuffer produit par encrypt().
   * Rejette si la session est verrouillée.
   */
  decrypt(ciphertext: ArrayBuffer): Promise<ArrayBuffer>;

  /**
   * S'abonne à l'événement "désactivation imminente du chiffrement".
   * Appelé (et awaité) par ZN avant window.location.reload().
   * Le plugin doit déchiffrer ses données dans ce callback.
   * @returns Fonction de désinscription
   */
  onBeforeDisable(cb: (decryptRecord: (record: unknown) => unknown) => Promise<void>): () => void;
}
