import i18next from 'i18next';
import { create } from 'zustand';
import * as Y from 'yjs';
import { inCanonicalOrder } from '../utils/canonicalOrder';
import { canvasMoves, followedRoutes } from '../utils/routeFollow';
import { resolveAbsolutePosition } from '../utils/graphFormat';
import type {
  Dossier,
  DossierId,
  DossierSettings,
  Element,
  ElementId,
  ElementVisual,
  Link,
  LinkId,
  LinkVisual,
  Comment,
  CommentId,
  CommentTargetType,
  Asset,
  Position,
  Property,
  PropertyDefinition,
} from '../types';

/** Element changes with partial visual support for collab-safe updates */
type ElementChanges = Omit<Partial<Element>, 'visual'> & { visual?: Partial<ElementVisual> };
/** Link changes with partial visual support for collab-safe updates */
type LinkChanges = Omit<Partial<Link>, 'visual'> & { visual?: Partial<LinkVisual> };

/** Where elements added to a group go, and the group's size after */
export interface GroupAddLayout {
  /** Relative to the group, by element id */
  positions?: Record<string, Position>;
  size?: { width: number; height: number };
}
import { dossierRepository } from '../db/repositories';
// Repositories that name the dossier of each row (the barrel keeps the plugins' signatures)
import { elementRepository } from '../db/repositories/elementRepository';
import { linkRepository } from '../db/repositories/linkRepository';
import { fileService } from '../services/fileService';
import { imageDecoderFor, onImageDecoderAdded } from '../plugins/imageDecoders';
import { sameLinkContent } from '../utils/mergePreview';
import { isAssetInHistory, isAssetReferenced } from '../utils/assetReferences';
import { syncService } from '../services/syncService';
import { removeDossierLocalStorage, removeDossierOpfs, verifyDossierPurged, type PurgeReceipt } from '../services/dossierPurge';
import { assertNoPluginLock, refuseWrite, retentionExpiresAt, setOpenDossierLock, type DossierLockReason } from '../utils/dossierLock';
import { flattenSourceLines } from '../utils/sourceLinks';
import { shareRoomId } from '../services/syncService';
import { onPersistFailure } from '../utils/persistError';
import { storageErrorText } from '../utils/storageErrorText';
import { getEvaluationModel, isEvaluationModel } from '../utils/evaluation';
import { isDossierOptions } from '../utils/dossierOptions';
import { isLegend } from '../utils/legend';
import { useHistoryStore } from './historyStore';
import { getYMaps, yFields } from '../types/yjs';
import { attachPluginDataSync } from '../services/yjs/pluginDataSync';
import {
  elementToYMap,
  yMapToElement,
  MissingPositionError,
  updateElementYMap,
} from '../services/yjs/elementMapper';
import {
  linkToYMap,
  yMapToLink,
  updateLinkYMap,
} from '../services/yjs/linkMapper';
import {
  commentToYMap,
  yMapToComment,
  updateCommentYMap,
} from '../services/yjs/commentMapper';
import { buildNewElement, buildComment, buildNewLink } from '../services/yjs/factories';
import {
  tabToYMap,
  yMapToTab,
} from '../services/yjs/tabMapper';
import { useSyncStore } from './syncStore';
import { addTargetTabId, useTabStore } from './tabStore';
import { useSelectionStore } from './selectionStore';
import { toast } from './toastStore';
import { formatBytes } from '../utils/formatBytes';
import { useTagSetStore } from './tagSetStore';
import { dossierTagColor, renamedDossierTagColors, withDossierTagColor } from '../utils/tagColor';
import { tabRepository } from '../db/repositories/tabRepository';
import { storage, type OpeningStep } from '../db/storage';
import { applyPendingRows } from '../services/rowsToYDoc';
import { emit as emitPluginEvent, setCurrentDossierIdGetter } from '../plugins/pluginEventBus';
import {
  MAX_SHARED_ASSET_SIZE,
  ASSET_CHUNK_SIZE,
  ASSET_CHUNK_SEND_DELAY_MS,
  pushAssetChunked,
  pushAssetMeta,
  isOnDemand,
  readAssetMeta,
  getChunksArray,
  getReceivedBytes,
  isAssetComplete,
  assembleChunks,
  type AssetMeta,
} from '../services/assetSync';
import {
  MSG_ASSET_REQUEST, decodeRequest, encodeChunk, encodeMissing, isFresh, type AssetRequest,
} from '../services/assetRequests';

/**
 * State captured before a merge, so the operation can be undone.
 *
 * A merge deletes the source element, retargets its links, drops the ones that
 * became self-links or duplicates, and folds the dropped links' metadata into
 * the survivors. Reverting that needs the previous state of every entity it
 * touched, not just the two elements.
 */
export interface MergeSnapshot {
  targetId: ElementId;
  sourceId: ElementId;
  sourceElement: Element;
  targetBefore: Partial<Element>;
  /** Full previous state of every link the merge retargeted, deleted or rewrote. */
  linksBefore: Link[];
  deletedLinkIds: LinkId[];
  /** Tabs the source was in (it goes back to them on undo) */
  sourceTabIds?: string[];
  /** Tabs the kept element joined, taking the source's place (left on undo) */
  targetAddedTabIds?: string[];
  /** Tags and properties chosen for the kept element (absent: all of both) */
  keep?: MergeKeep;
}

/** Tags and properties the kept element ends with, as chosen before the merge */
export interface MergeKeep {
  tags: string[];
  properties: Property[];
}

interface DossierState {
  // Current dossier
  currentDossier: Dossier | null;
  elements: Element[];
  links: Link[];
  comments: Comment[];
  assets: Asset[];

  // All dossiers (for home page)
  dossiers: Dossier[];

  // Retention
  isReadOnly: boolean;
  /** Joined with a read link (read-only sharing): no change goes out */
  isShareReadOnly: boolean;
  setReadOnly: (readOnly: boolean) => void;

  // Loading states
  isLoading: boolean;
  loadingPhase: string;
  loadingDetail: string;
  loadingProgress: number;
  error: string | null;
  /** Code of the storage error that stopped the dossier's opening (CORRUPT: its base cannot be read), or null. */
  errorCode: string | null;
  /**
   * Set when the analyst asks, from the open dossier, for the recovery of its damaged DataLake: settles once
   * the dossier is closed (its base free), then the recovery starts on the "unreadable" screen. Null otherwise.
   */
  recoveryAfter: Promise<void> | null;
  /** Closes the open dossier, its base freed, for the recovery of its DataLake (recoveryAfter). */
  leaveForRecovery: () => void;

  // Actions - Dossiers
  loadDossiers: () => Promise<void>;
  loadDossier: (id: DossierId) => Promise<void>;
  createDossier: (name: string, description?: string) => Promise<Dossier>;
  createDossierWithId: (id: DossierId, name: string, description?: string, origin?: 'created' | 'joined') => Promise<Dossier>;
  updateDossier: (id: DossierId, changes: Partial<Dossier>) => Promise<void>;
  /** Local display preference (discreet mode): neither Y.Doc nor `updatedAt` nor the closure/plugin locks are involved */
  setDossierHiddenInDiscreet: (id: DossierId, hidden: boolean) => Promise<void>;
  /** Close the dossier: read-only until reopened */
  closeDossier: (id: DossierId) => Promise<void>;
  reopenDossier: (id: DossierId) => Promise<void>;
  /** Delete every trace of the dossier in this browser, then check: the receipt lists what is left */
  deleteDossier: (id: DossierId) => Promise<PurgeReceipt>;
  unloadDossier: () => void;

  // Actions - Elements
  createElement: (label: string, position: Position, options?: Partial<Element>) => Promise<Element>;
  updateElement: (id: ElementId, changes: ElementChanges) => Promise<void>;
  deleteElement: (id: ElementId) => Promise<void>;
  deleteElements: (ids: ElementId[]) => Promise<void>;
  updateElementPosition: (id: ElementId, position: Position) => Promise<void>;
  updateElementPositions: (updates: { id: ElementId; position: Position }[]) => Promise<void>;

  // Actions - Links
  createLink: (fromId: ElementId, toId: ElementId, options?: Partial<Link>) => Promise<Link>;
  /** Many links in one Y.Doc transaction (link:created emitted for each) */
  createLinks: (specs: { fromId: ElementId; toId: ElementId; options?: Partial<Link> }[]) => Link[];
  updateLink: (id: LinkId, changes: LinkChanges) => Promise<void>;
  deleteLink: (id: LinkId) => Promise<void>;
  deleteLinks: (ids: LinkId[]) => Promise<void>;

  // Actions - Bulk updates
  updateElements: (ids: ElementId[], changes: ElementChanges) => Promise<void>;
  updateLinks: (ids: LinkId[], changes: LinkChanges) => Promise<void>;
  /**
   * Different changes for many elements and links, in one Y.Doc transaction and one state update.
   * Items gone are skipped; returns the ids written. Fields are written as given: no first-tag visual,
   * no tag events (for text fields: labels, notes, properties).
   */
  updateEach: (
    elementUpdates: { id: ElementId; changes: ElementChanges }[],
    linkUpdates: { id: LinkId; changes: LinkChanges }[],
  ) => Promise<{ elementIds: ElementId[]; linkIds: LinkId[] }>;
  pasteElements: (elements: Element[], links: Link[]) => void;

  // Actions - Groups
  createGroup: (label: string, position: Position, size: { width: number; height: number }, childIds?: ElementId[]) => Promise<Element>;
  /**
   * Puts top-level, non-group elements in an existing group. `layout` gives
   * their positions relative to the group and the group's new size; without
   * it they join where they stand. Returns the ids added.
   */
  addToGroup: (elementIds: ElementId[], groupId: ElementId, layout?: GroupAddLayout) => ElementId[];
  removeFromGroup: (elementIds: ElementId[]) => Promise<void>;
  dissolveGroup: (groupId: ElementId) => Promise<void>;

  // Actions - Merge
  mergeElements: (targetId: ElementId, sourceId: ElementId, keep?: MergeKeep) => Promise<MergeSnapshot>;

  // Actions - Assets
  /** options.thumbnailDataUrl: a thumbnail the caller made, for a format ZN
   *  cannot draw (HEIC); ignored when ZN makes its own. */
  addAsset: (elementId: ElementId, file: File, options?: AddAssetOptions) => Promise<Asset>;
  /** Detaches the file; it leaves the dossier only when nothing else uses it. */
  removeAsset: (elementId: ElementId, assetId: string) => Promise<void>;
  /** Sends the open dossier's files to the Y.Doc; called when it starts being shared. */
  uploadAssetsForSharing: () => Promise<void>;
  reorderAssets: (elementId: ElementId, assetIds: string[]) => Promise<void>;
  /**
   * Erases the dossier's files nothing uses any more (those of deleted elements
   * and links, kept for an undo), on the user's request: all of them, or those
   * named. Returns how many.
   */
  eraseUnusedAssets: (assetIds?: string[]) => Promise<number>;
  addLinkAsset: (linkId: LinkId, file: File) => Promise<Asset>;
  removeLinkAsset: (linkId: LinkId, assetId: string) => Promise<void>;
  reorderLinkAssets: (linkId: LinkId, assetIds: string[]) => Promise<void>;
  clearAssetText: (assetId: string) => Promise<void>;
  extractAssetText: (assetId: string) => Promise<void>;

  // Actions - Comments
  createComment: (targetId: ElementId | LinkId, targetType: CommentTargetType, content: string) => Promise<Comment>;
  resolveComment: (id: CommentId, resolverName: string) => Promise<void>;
  unresolveComment: (id: CommentId) => Promise<void>;
  deleteComment: (id: CommentId) => Promise<void>;

  // Actions - Settings (for reusable tags/properties)
  addExistingTag: (tag: string) => Promise<void>;
  /** Rename a tag on every element/link of the CURRENT dossier only (no impact on other dossiers). */
  renameTag: (oldName: string, newName: string) => Promise<{ elements: number; links: number }>;
  addSuggestedProperty: (propertyDef: PropertyDefinition) => Promise<void>;
  updateSuggestedPropertyChoices: (key: string, choices: string[]) => Promise<void>;
  associatePropertyWithTags: (propertyDef: PropertyDefinition, tags: string[]) => Promise<void>;

  // Actions - Display settings
  toggleConfidenceIndicator: () => Promise<void>;
  togglePropertyDisplay: (propertyKey: string) => Promise<void>;
  clearDisplayedProperties: () => Promise<void>;
  setTagDisplayMode: (mode: 'none' | 'icons' | 'labels' | 'both') => Promise<void>;
  setTagDisplaySize: (size: 'small' | 'medium' | 'large') => Promise<void>;
  setLinkAnchorMode: (mode: 'auto' | 'manual') => Promise<void>;
  setLinkCurveMode: (mode: 'straight' | 'curved' | 'orthogonal') => Promise<void>;
  setSizeByDegree: (enabled: boolean) => Promise<void>;
  setShowTagIcons: (enabled: boolean) => Promise<void>;
  setLinkMultiplicity: (mode: 'multiple' | 'single' | 'directed') => Promise<void>;
  setLinkJumps: (enabled: boolean) => Promise<void>;
  /** Colour of a tag in this dossier only; null gives it back its family's */
  setDossierTagColor: (tag: string, color: string | null) => Promise<void>;
  setShowLinkDates: (enabled: boolean) => Promise<void>;
  setShowLinkFiles: (enabled: boolean) => Promise<void>;

  // Internal: sync Y.Doc state to Zustand
  _syncFromYDoc: () => void;
}

// ============================================================================
// Y.DOC OBSERVER SETUP
// ============================================================================

let ydocObserverCleanup: (() => void) | null = null;

/** The load just started, taken by a second load of the same dossier in the same task */
let inflightLoad: { id: DossierId; promise: Promise<void> } | null = null;
/**
 * Bumped by every load of another dossier. A load that sees another value was
 * superseded (the user opened another dossier while it awaited the network)
 * and stops: finishing it would show this dossier over the other one's Y.Doc.
 */
let loadSeq = 0;

// ============================================================================
// ASSET CHUNK SYNC
// ============================================================================

/**
 * Registry of active chunks-array observers, keyed by assetId.
 * Each entry is an unobserve function. Cleared on dossier unload.
 */
const assetChunkObservers = new Map<string, () => void>();

function clearAssetChunkObservers(): void {
  assetChunkObservers.forEach((unobserve) => {
    try { unobserve(); } catch { /* ignore */ }
  });
  assetChunkObservers.clear();
}

/**
 * Save a fully-received asset to OPFS and update sync progress.
 * Returns the saved Asset (or null if dedup/hash-mismatch/error).
 */
async function saveAssembledAsset(map: Y.Map<unknown>, meta: AssetMeta): Promise<Asset | null> {
  const syncStore = useSyncStore.getState();
  try {
    const data = assembleChunks(map);
    const saved = await fileService.saveAssetFromBinary(meta, data);
    syncStore.markMediaAssetDone(meta.id);
    return saved;
  } catch {
    syncStore.markMediaAssetFailed(meta.id);
    return null;
  }
}

/**
 * Pushes into the Y.Doc, as chunks, the binary of every asset it lacks.
 *
 * Only for a shared dossier: the Y.Doc is how peers fetch files, and a copy
 * there doubles the file's footprint on disk. A local dossier keeps its files
 * in OPFS alone; sharing it calls this to send them.
 */
/**
 * An attachment shared with the dossier's peers. With a files document
 * (shared dossier, filesSync.ts): bytes there, metadata and thumbnail in the
 * main document (the phone reads only that one and asks for the bytes on
 * demand). Otherwise, as before: everything in the main document.
 */
async function pushSharedAsset(
  ydoc: Y.Doc,
  asset: Asset,
  arrayBuffer: ArrayBuffer,
  onChunkSent?: (bytesSent: number) => void,
): Promise<void> {
  const { assets: mainAssets } = getYMaps(ydoc);
  const files = syncService.getFilesDoc();
  if (!files) {
    await pushAssetChunked(ydoc, mainAssets, asset, arrayBuffer, onChunkSent);
    return;
  }
  if (!mainAssets.has(asset.id)) pushAssetMeta(ydoc, mainAssets, asset);
  const filesAssets = getYMaps(files).assets;
  if (!filesAssets.has(asset.id)) await pushAssetChunked(files, filesAssets, asset, arrayBuffer, onChunkSent);
}

/** Whether a local attachment is missing from what peers can fetch */
function needsUpload(ydoc: Y.Doc, asset: Asset): boolean {
  const main = getYMaps(ydoc).assets.get(asset.id) as Y.Map<unknown> | undefined;
  if (!main) return true;
  // Bytes in the main document (attachments shared before the files document)
  if (!isOnDemand(main)) return false;
  const files = syncService.getFilesDoc();
  return !!files && !getYMaps(files).assets.has(asset.id);
}

async function uploadMissingAssets(ydoc: Y.Doc, assets: Asset[]): Promise<void> {
  const syncStore = useSyncStore.getState();
  const toUpload = assets.filter((a) => needsUpload(ydoc, a) && a.size <= MAX_SHARED_ASSET_SIZE);
  // Register them all first, so the badge shows the total upfront instead of
  // growing one by one.
  for (const a of toUpload) {
    syncStore.registerMediaAsset(a.id, a.filename, a.size);
  }

  for (const asset of toUpload) {
    // Removed meanwhile, or pushed by a concurrent call
    if (!needsUpload(ydoc, asset)) continue;
    try {
      const file = await fileService.getAssetFile(asset);
      const arrayBuffer = await file.arrayBuffer();
      await pushSharedAsset(
        ydoc,
        asset,
        arrayBuffer,
        (bytesSent) => syncStore.updateMediaAssetBytes(asset.id, bytesSent),
      );
      syncStore.markMediaAssetDone(asset.id);
    } catch (error) {
      console.warn('Failed to sync asset to Y.Doc:', asset.id, error);
      syncStore.markMediaAssetFailed(asset.id);
    }
  }
}

/** Decode a base64 string to bytes (charCode loop — atob handles the decoding). */
function base64ToUint8Array(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

/**
 * Save an asset stored in the legacy pre-v2.40 format: the binary lives in a
 * single base64 `data` field instead of a chunked Y.Array. The chunking
 * refactor dropped this read path, so peers/dossiers still carrying old-format
 * asset maps left the media unreadable (stuck loading spinner). This restores
 * backward compatibility.
 */
async function saveLegacyBase64Asset(map: Y.Map<unknown>, meta: AssetMeta): Promise<Asset | null> {
  const syncStore = useSyncStore.getState();
  try {
    const base64 = map.get('data') as string;
    if (!base64) return null;
    const data = base64ToUint8Array(base64);
    const saved = await fileService.saveAssetFromBinary(meta, data);
    syncStore.markMediaAssetDone(meta.id);
    return saved;
  } catch {
    syncStore.markMediaAssetFailed(meta.id);
    return null;
  }
}

/**
 * Process an asset Y.Map. If complete, save and return the asset. If incomplete,
 * register a chunks observer that will save once all chunks have arrived.
 * Idempotent — calling twice for the same asset is a no-op.
 *
 * @param onLateSave  Called asynchronously when an incomplete asset finishes
 *                    transferring and is saved to OPFS. Use this to push the
 *                    saved Asset into the dossierStore state.
 * @returns the saved Asset if it could be saved synchronously, else null.
 */
async function processAssetMap(
  map: Y.Map<unknown>,
  fallbackDossierId: string,
  onLateSave: (asset: Asset) => void,
): Promise<Asset | null> {
  const meta = readAssetMeta(map, fallbackDossierId);
  if (!meta.id) return null;
  if (assetChunkObservers.has(meta.id)) return null;

  const chunksArray = getChunksArray(map);
  if (!chunksArray) {
    // Legacy pre-v2.40 format: binary in a single base64 'data' field.
    const legacyData = map.get('data');
    if (typeof legacyData === 'string' && legacyData.length > 0) {
      const syncStore = useSyncStore.getState();
      syncStore.registerMediaAsset(meta.id, meta.filename, meta.size);
      syncStore.updateMediaAssetBytes(meta.id, meta.size);
      return await saveLegacyBase64Asset(map, meta);
    }
    return null; // Unknown/empty asset structure
  }

  const syncStore = useSyncStore.getState();
  syncStore.registerMediaAsset(meta.id, meta.filename, meta.size);
  syncStore.updateMediaAssetBytes(meta.id, getReceivedBytes(map));

  if (isAssetComplete(map)) {
    return await saveAssembledAsset(map, meta);
  }

  // Incomplete — observe chunk arrivals
  const handler = () => {
    const received = getReceivedBytes(map);
    syncStore.updateMediaAssetBytes(meta.id, received);
    if (isAssetComplete(map)) {
      const unobserve = assetChunkObservers.get(meta.id);
      if (unobserve) {
        unobserve();
        assetChunkObservers.delete(meta.id);
      }
      saveAssembledAsset(map, meta).then((saved) => {
        if (saved) onLateSave(saved);
      });
    }
  };
  chunksArray.observe(handler);
  assetChunkObservers.set(meta.id, () => chunksArray.unobserve(handler));
  return null;
}

// Skip mechanism for local operations that already updated Zustand
// When a local delete/update updates Zustand first, the next _syncFromYDoc
// can be skipped since state is already correct. A safety re-sync is scheduled
// to catch any concurrent remote changes that arrived during the same debounce window.
let localOpPending = false;
let safetySyncTimer: ReturnType<typeof setTimeout> | null = null;

/** Exported for tabStore to set localOpPending without circular import */
export function setLocalOpPending() { localOpPending = true; }

// Incremental sync: track which elements/links changed between debounced syncs.
// Instead of parsing ALL 3000+ Y.Maps every time, we only re-parse the ones
// that actually changed. This reduces collaborative sync from O(n) to O(changed).
let changedElementIds = new Set<string>();
let changedLinkIds = new Set<string>();
let structuralElementChange = false; // element added/removed
let structuralLinkChange = false;    // link added/removed
let metaChangedFlag = false;
let commentsChangedFlag = false;
let assetsChangedFlag = false;
let changedTabIds = new Set<string>();
let structuralTabChange = false;
let tabsChangedFlag = false;
// Forces the next _syncFromYDoc to (re)process every asset map regardless of
// observer flags. Set by the shared-mode safety re-syncs so assets that landed
// before the observer was attached (or were missed) get their chunk observer
// registered — otherwise their media never assembles and the node keeps
// spinning until a manual reload.
let forceAssetResync = false;
/** Exported so loadDossier's safety re-syncs can force asset reprocessing. */
export function setForceAssetResync() { forceAssetResync = true; }

/**
 * Full re-read of the elements map into `target`, used only when incremental
 * sync detects drift. An element that fails to parse (partial-sync window)
 * keeps its last-known state rather than vanishing from the canvas.
 */
function rebuildElementsFromYDoc(elementsMap: Y.Map<Y.Map<unknown>>, target: Map<string, Element>): void {
  const previous = new Map(target);
  target.clear();
  elementsMap.forEach((ymap, key) => {
    try {
      const element = yMapToElement(ymap);
      if (element.id) target.set(element.id, element);
    } catch {
      const fallback = previous.get(key);
      if (fallback) target.set(key, fallback);
    }
  });
}

/**
 * Sources are one-line (several separated by " ; "). Fields written before,
 * or brought in by an import, may still hold line breaks: rewrite them once
 * the dossier is open, through the ordinary updates (Y.Doc, Dexie, peers).
 * Skipped when the dossier cannot be written: closed, retention expired
 * (DossierPage sets read-only only after the load), locked by a plugin.
 */
async function flattenMultilineSources(get: () => DossierState): Promise<void> {
  const { currentDossier: dossier } = get();
  if (!dossier || lockReasonOf(get())) return;
  if (dossier.retentionDays && (dossier.retentionPolicy ?? 'warn') !== 'warn') {
    const expiresAt = retentionExpiresAt(dossier, dossier.retentionDays);
    if (expiresAt && expiresAt.getTime() < Date.now()) return;
  }
  const flat = (source: string | undefined) => (source ? flattenSourceLines(source) : source);
  try {
    for (const el of get().elements) {
      const changes: ElementChanges = {};
      if (flat(el.source) !== el.source) changes.source = flat(el.source);
      if (el.events?.some((ev) => flat(ev.source) !== ev.source)) {
        changes.events = el.events.map((ev) => ({ ...ev, source: flat(ev.source) }));
      }
      if (Object.keys(changes).length > 0) await get().updateElement(el.id, changes);
    }
    for (const link of get().links) {
      if (flat(link.source) !== link.source) await get().updateLink(link.id, { source: flat(link.source) });
    }
  } catch (err) {
    // A lock set meanwhile, or the dossier closed: the next opening finishes
    console.warn('Source line conversion stopped:', err);
  }
}

/** Dossiers whose copy of elements and links is rewritten whole at their next opening, whatever its counts. */
const rewriteMirror = new Set<string>();

/**
 * At the next opening of the dossier, its elements and links are rewritten from the Y.Doc into its
 * base, even with the same counts: a base recovered from a broken one (docs/corrupt-recuperation-v1.md
 * §7) may hold older versions of its rows.
 */
export function rewriteMirrorAtNextOpening(dossierId: string): void {
  rewriteMirror.add(dossierId);
}

/**
 * Rewrites the Dexie copy of a dossier's elements and links from the store
 * when its row counts differ (cheap check: count() reads no row). Not an
 * integrity check: an add and a delete both missed leave the counts equal.
 * The store is read right before each write: IndexedDB runs transactions in
 * order, so a newer write from the incremental sync, queued after, wins.
 */
export async function reconcileDexieMirror(
  dossierId: string,
  get: () => { currentDossier: Dossier | null; elements: Element[]; links: Link[] },
  force = false,
): Promise<boolean> {
  const [elementRows, linkRows] = await Promise.all([
    storage().dossier(dossierId as DossierId).elements.count(),
    storage().dossier(dossierId as DossierId).links.count(),
  ]);
  const state = get();
  if (state.currentDossier?.id !== dossierId) return false;
  if (!force && elementRows === state.elements.length && linkRows === state.links.length) return false;

  await elementRepository.bulkUpsert(get().elements.map((el) => ({ ...el, dossierId })));
  await linkRepository.bulkUpsert(get().links.map((lk) => ({ ...lk, dossierId })));
  // Rows the Y.Doc no longer has: found by key alone, nothing decrypted
  const [elementKeys, linkKeys] = await Promise.all([
    storage().dossier(dossierId as DossierId).elements.ids(),
    storage().dossier(dossierId as DossierId).links.ids(),
  ]);
  const liveElements = new Set(get().elements.map((el) => el.id));
  const liveLinks = new Set(get().links.map((lk) => lk.id));
  const staleElements = elementKeys.filter((k) => !liveElements.has(k));
  const staleLinks = linkKeys.filter((k) => !liveLinks.has(k));
  await storage().dossier(dossierId as DossierId).elements.delete(staleElements);
  await storage().dossier(dossierId as DossierId).links.delete(staleLinks);
  return true;
}

/**
 * Runs a write to the copy of the open dossier (StorageAdapter), which an
 * action makes after writing its Y.Doc. No dossier open any more: nothing to
 * write, the Y.Doc stays the reference and the copy is checked at next opening.
 */
function persist(get: () => { currentDossier: Dossier | null }, write: (dossierId: DossierId) => Promise<unknown>): Promise<unknown> {
  const id = get().currentDossier?.id;
  return id ? write(id) : Promise.resolve();
}

/** Exported for tests only. */
export function setupYDocObserver(
  ydoc: Y.Doc,
  syncToZustand: () => void
): () => void {
  const { meta: metaMap, elements: elementsMap, links: linksMap, comments: commentsMap, assets: assetsMap, tabs: tabsMap } = getYMaps(ydoc);

  // Batch Y.Doc observer events using requestAnimationFrame.
  // When the main thread is blocked by React rendering (3.5s on Firefox),
  // multiple Y.js updates accumulate their changedElementIds/changedLinkIds.
  // On thread release, rAF fires ONE _syncFromYDoc that processes ALL accumulated
  // changes at once → fewer renders, better batching.
  // Local operations are protected by localOpPending (set before Y.doc transact).
  let syncRafId: number | null = null;

  const debouncedSync = () => {
    if (syncRafId) return; // Already scheduled — accumulated changes will be included
    syncRafId = requestAnimationFrame(() => {
      syncRafId = null;
      syncToZustand();
    });
  };

  // Observe meta changes (dossier name, description)
  const metaObserver = () => {
    metaChangedFlag = true;
    debouncedSync();
  };
  metaMap.observe(metaObserver);

  // Observe elements changes — extract changed IDs for incremental sync
  const elementsObserver = (events: Y.YEvent<Y.Map<unknown>>[]) => {
    for (const event of events) {
      if (event.path.length === 0) {
        // Top-level: element added or removed from the map
        event.changes.keys.forEach((_change, key) => {
          changedElementIds.add(key);
          structuralElementChange = true;
        });
      } else {
        // Deep change: field modified in an element — path[0] is the element key/id
        const elementKey = event.path[0] as string;
        if (elementKey) changedElementIds.add(elementKey);
      }
    }
    debouncedSync();
  };
  elementsMap.observeDeep(elementsObserver);

  // Observe links changes — extract changed IDs for incremental sync
  const linksObserver = (events: Y.YEvent<Y.Map<unknown>>[]) => {
    for (const event of events) {
      if (event.path.length === 0) {
        event.changes.keys.forEach((_change, key) => {
          changedLinkIds.add(key);
          structuralLinkChange = true;
        });
      } else {
        const linkKey = event.path[0] as string;
        if (linkKey) changedLinkIds.add(linkKey);
      }
    }
    debouncedSync();
  };
  linksMap.observeDeep(linksObserver);

  // Observe comments changes
  const commentsObserver = () => {
    commentsChangedFlag = true;
    debouncedSync();
  };
  commentsMap.observeDeep(commentsObserver);

  // Observe assets changes
  const assetsObserver = () => {
    assetsChangedFlag = true;
    debouncedSync();
  };
  assetsMap.observeDeep(assetsObserver);

  // Observe tabs changes — extract changed IDs for incremental sync
  const tabsObserver = (events: Y.YEvent<Y.Map<unknown>>[]) => {
    tabsChangedFlag = true;
    for (const event of events) {
      if (event.path.length === 0) {
        event.changes.keys.forEach((_change, key) => {
          changedTabIds.add(key);
          structuralTabChange = true;
        });
      } else {
        const tabKey = event.path[0] as string;
        if (tabKey) changedTabIds.add(tabKey);
      }
    }
    debouncedSync();
  };
  tabsMap.observeDeep(tabsObserver);

  return () => {
    if (syncRafId) {
      cancelAnimationFrame(syncRafId);
    }
    metaMap.unobserve(metaObserver);
    elementsMap.unobserveDeep(elementsObserver);
    linksMap.unobserveDeep(linksObserver);
    commentsMap.unobserveDeep(commentsObserver);
    assetsMap.unobserveDeep(assetsObserver);
    tabsMap.unobserveDeep(tabsObserver);
  };
}

/** Throws if the open dossier refuses writes (closed, or retention expired) */
function assertWritable(get: () => DossierState) {
  assertNoPluginLock();
  const reason = lockReasonOf(get());
  if (reason) refuseWrite(reason);
}

/** The Y.Doc of the open dossier, to write to: throws when writing is refused or no Y.Doc is open */
function writableYDoc(get: () => DossierState): Y.Doc {
  const ydoc = dossierYDoc(get().currentDossier?.id);
  assertWritable(get);
  if (!ydoc) throw new Error('Y.Doc not available');
  return ydoc;
}

function lockReasonOf(state: Pick<DossierState, 'currentDossier' | 'isReadOnly' | 'isShareReadOnly'>): DossierLockReason | null {
  if (state.isShareReadOnly) return 'readOnlyLink';
  if (state.currentDossier?.closedAt) return 'closed';
  return state.isReadOnly ? 'retention' : null;
}

/** Closure history as stored in the Y.Doc meta map (ISO dates) */
function serializeClosureHistory(history: NonNullable<Dossier['closureHistory']>): { closedAt: string; reopenedAt: string }[] {
  return history.map((h) => ({ closedAt: new Date(h.closedAt).toISOString(), reopenedAt: new Date(h.reopenedAt).toISOString() }));
}

function parseClosureHistory(raw: unknown): Dossier['closureHistory'] | undefined {
  if (!Array.isArray(raw)) return undefined;
  return raw
    .filter((h): h is { closedAt: string; reopenedAt: string } =>
      !!h && typeof h.closedAt === 'string' && typeof h.reopenedAt === 'string')
    .map((h) => ({ closedAt: new Date(h.closedAt), reopenedAt: new Date(h.reopenedAt) }));
}

/** Fields whose old and new values go into dossier:updated (lifecycle: what an audit must see) */
const TRACKED_DOSSIER_FIELDS: (keyof Dossier)[] = ['retentionDays', 'retentionPolicy', 'retentionFrom', 'closedAt'];

function describeDossierChanges(before: Dossier | null | undefined, changes: Partial<Dossier>): Record<string, unknown> {
  const fields = Object.keys(changes).filter((key) => key !== 'updatedAt');
  const tracked: Record<string, { from: unknown; to: unknown }> = {};
  for (const field of TRACKED_DOSSIER_FIELDS) {
    if (changes[field] === undefined) continue;
    tracked[field] = { from: before?.[field] ?? null, to: changes[field] ?? null };
  }
  return Object.keys(tracked).length > 0 ? { fields, changes: tracked } : { fields };
}

function emitCommentEvent(type: 'comment:resolved' | 'comment:unresolved' | 'comment:deleted', id: string): void {
  const state = useDossierStore.getState();
  const dossierId = state.currentDossier?.id;
  if (!dossierId) return;
  const targetId = state.comments.find((c) => c.id === id)?.targetId ?? null;
  emitPluginEvent(type, dossierId, id, { targetId });
}

/** Dossier fields frozen while the dossier is closed (its lifecycle fields stay editable) */
const CLOSED_FROZEN_FIELDS: (keyof Dossier)[] = [
  'name', 'description', 'creator', 'startDate', 'tags', 'properties',
  'evaluationModel', 'dismissedSuggestions', 'legend',
];

/**
 * Force-reconcile canvas tabs from the Y.Doc into the tab store.
 *
 * The incremental tab sync in `_syncFromYDoc` only runs when the Y.js observer
 * flagged a change. Tabs that land in the Y.Doc *before* the observer is
 * attached (the window between `waitForSync` and observer setup), or that were
 * missed by a timed-out initial sync, are otherwise never applied — leaving a
 * joiner with empty tabs until a manual reload (F5). The safety re-syncs call
 * this to read the current tabs unconditionally and push them if they differ.
 */
async function reconcileSharedTabs(ydoc: Y.Doc): Promise<void> {
  try {
    const tabsMap = getYMaps(ydoc).tabs;
    if (tabsMap.size === 0) return;

    const remoteTabs: import('../types').CanvasTab[] = [];
    tabsMap.forEach((ymap) => {
      try {
        const tab = yMapToTab(ymap as Y.Map<unknown>);
        if (tab.id) remoteTabs.push(tab);
      } catch { /* skip malformed */ }
    });
    if (remoteTabs.length === 0) return;

    // Only touch the store when the remote tabs actually differ from what we
    // already have, to avoid needless re-renders during collaboration.
    const current = useTabStore.getState().tabs;
    const currentById = new Map(current.map((t) => [t.id, t]));
    const differs =
      current.length !== remoteTabs.length ||
      remoteTabs.some((rt) => {
        const c = currentById.get(rt.id);
        return (
          !c ||
          c.memberElementIds.length !== rt.memberElementIds.length ||
          c.excludedElementIds.length !== rt.excludedElementIds.length ||
          new Date(c.updatedAt).getTime() !== new Date(rt.updatedAt).getTime()
        );
      });

    if (differs) {
      await tabRepository.bulkUpsert(remoteTabs);
      useTabStore.getState()._syncTabsFromYDoc(remoteTabs);
    }
  } catch { /* best-effort */ }
}

/**
 * When an element transitions from "no tags" to "at least one tag", inherit
 * the first-added tag's TagSet `defaultVisual` (color / shape / icon).
 *
 * Rules:
 *  - Only triggers when `prevTags` is empty AND new tag list is non-empty
 *    (i.e. truly the first tag) — subsequent tag additions never alter visual.
 *  - Skips fields the TagSet leaves null (e.g. tag with no shape preference).
 *  - Visual fields already present in `changes.visual` take precedence — if the
 *    caller is editing color in the same transaction, the user's intent wins.
 *  - Returns `changes` unchanged when no TagSet matches or nothing to overlay.
 */
export function applyFirstTagVisual(
  changes: ElementChanges,
  prevTags: string[],
): ElementChanges {
  if (changes.tags === undefined) return changes;
  if (prevTags.length !== 0) return changes;
  if (changes.tags.length === 0) return changes;

  const firstTagName = changes.tags[0];
  if (!firstTagName) return changes;

  const tagDef = useTagSetStore.getState().getByName(firstTagName);
  const dossierColor = dossierTagColor(useDossierStore.getState().currentDossier?.settings, firstTagName);
  const dv = dossierColor
    ? { shape: null, icon: null, ...tagDef?.defaultVisual, color: dossierColor }
    : tagDef?.defaultVisual;
  if (!dv) return changes;

  const explicitVisual = changes.visual ?? {};
  const overlay: Partial<ElementVisual> = {};
  if (dv.color !== null && explicitVisual.color === undefined) {
    overlay.color = dv.color;
  }
  if (dv.shape !== null && explicitVisual.shape === undefined) {
    overlay.shape = dv.shape;
  }
  if (dv.icon !== null && explicitVisual.icon === undefined) {
    overlay.icon = dv.icon;
    if (explicitVisual.iconColor === undefined) overlay.iconColor = dv.iconColor ?? null;
  }

  if (Object.keys(overlay).length === 0) return changes;

  return {
    ...changes,
    // overlay sits behind explicitVisual so user-supplied visual fields win
    visual: { ...overlay, ...explicitVisual },
  };
}

// ============================================================================
// STORE IMPLEMENTATION
// ============================================================================

/** A new link with the default fields, `options` overriding them */
// Deletions still finishing: the state drops the elements at once, their
// removal from the tabs follows. An undo started in between would have its
// tab restore undone by that removal, so undo/redo wait for them.
const pendingDeletions = new Set<Promise<unknown>>();
function trackDeletion<T>(run: Promise<T>): Promise<T> {
  pendingDeletions.add(run);
  run.then(() => pendingDeletions.delete(run), () => pendingDeletions.delete(run));
  return run;
}
export function whenDeletionsSettled(): Promise<void> {
  return Promise.allSettled([...pendingDeletions]).then(() => undefined);
}

// A Y.Doc entry that cannot be read (malformed, or sent by a newer or broken
// peer) is skipped by the sync below. Said once per entry, not on every sync.
const warnedSkippedEntries = new Set<string>();

/** The elements (or links) selected, edited or last clicked, no longer in `present`. */
function selectedGone(kind: 'element' | 'link', present: ReadonlyMap<string, unknown>): string[] {
  const s = useSelectionStore.getState();
  const held = kind === 'element'
    ? [...s.selectedElementIds, s.editingElementId, s.lastClickedElementId]
    : [...s.selectedLinkIds, s.editingLinkId];
  return [...new Set(held.filter((id): id is string => id !== null && !present.has(id)))];
}

function warnSkippedEntry(kind: string, id: string, err: unknown): void {
  const key = `${kind}:${id}`;
  if (warnedSkippedEntries.has(key)) return;
  warnedSkippedEntries.add(key);
  console.warn(`[_syncFromYDoc] Unreadable ${kind} skipped:`, id, err);
}

/**
 * The Y.Doc of the dossier the store shows, or null when the sync service
 * holds another dossier's (a load in progress or superseded, a switch between
 * dossiers). Every read and write of the store goes through this: writing the
 * shown dossier's changes into another dossier's Y.Doc mixed the two, and the
 * mix reached every collaborator of that other dossier.
 */
function dossierYDoc(dossierId: string | null | undefined): Y.Doc | null {
  return syncService.getYDocFor(dossierId);
}

// ============================================================================
// ASSET OWNERS - elements and links carry files the same way
// ============================================================================

type AssetOwner = { kind: 'element'; id: ElementId } | { kind: 'link'; id: LinkId };
export type AddAssetOptions = { thumbnailDataUrl?: string | null };
type StoreGet = () => DossierState;
type StoreSet = (fn: (state: DossierState) => Partial<DossierState>) => void;

function ownerYMap(ydoc: Y.Doc, owner: AssetOwner): Y.Map<unknown> | undefined {
  const maps = getYMaps(ydoc);
  return (owner.kind === 'element' ? maps.elements : maps.links).get(owner.id) as Y.Map<unknown> | undefined;
}

/** The owner's files as the Y.Doc holds them (a plain array) */
function ownerYAssetIds(ymap: Y.Map<unknown>): string[] {
  const current = ymap.get('assetIds');
  return Array.isArray(current) ? current : [];
}

/** Writes the owner's file list in Zustand, so the panel follows at once */
function setOwnerAssetIdsInState(set: StoreSet, owner: AssetOwner, assetIds: string[]): void {
  set((state) => owner.kind === 'element'
    ? { elements: state.elements.map((el) => (el.id === owner.id ? { ...el, assetIds } : el)) }
    : { links: state.links.map((lk) => (lk.id === owner.id ? { ...lk, assetIds } : lk)) });
}

async function attachAsset(get: StoreGet, set: StoreSet, owner: AssetOwner, file: File, options?: AddAssetOptions): Promise<Asset> {
  const { currentDossier } = get();
  assertWritable(get);
  if (!currentDossier) {
    throw new Error('No dossier loaded');
  }

  // Shared-mode size policies:
  //  - Hard cap at 50 MB: the file is saved locally but NOT broadcast to peers.
  //  - Warning at 10 MB: file syncs but the user is told it may be slow.
  const syncState = syncService.getState();
  const isShared = syncState.mode === 'shared';
  const exceedsSharedCap = isShared && file.size > MAX_SHARED_ASSET_SIZE;
  if (exceedsSharedCap) {
    toast.warning(
      i18next.t('pages:dossier.toast.assetTooLargeToShare', {
        size: formatBytes(file.size, i18next.language),
        max: formatBytes(MAX_SHARED_ASSET_SIZE, i18next.language),
      }),
      10000,
    );
  } else if (isShared && file.size > 10 * 1024 * 1024) {
    toast.warning(
      i18next.t('pages:dossier.toast.assetLargeToShare', { size: formatBytes(file.size, i18next.language) }),
      6000,
    );
  }

  const asset = await fileService.saveAsset(currentDossier.id, file, options);

  // Owner's assetIds in the Y.Doc
  const ydoc = dossierYDoc(get().currentDossier?.id);
  let ownerAssetIds: string[] | null = null;
  if (ydoc) {
    const ymap = ownerYMap(ydoc, owner);
    if (ymap) {
      const current = ownerYAssetIds(ymap);
      ownerAssetIds = current.includes(asset.id) ? current : [...current, asset.id];
      if (ownerAssetIds !== current) ymap.set('assetIds', ownerAssetIds);
    }
  }

  // Update Zustand + Dexie immediately so the UI shows the thumbnail
  localOpPending = true;
  set((state) => ({
    assets: state.assets.some((a) => a.id === asset.id)
      ? state.assets.map((a) => (a.id === asset.id ? asset : a))
      : [...state.assets, asset],
  }));
  if (ownerAssetIds) setOwnerAssetIdsInState(set, owner, ownerAssetIds);
  const persisted = persist(get, (d) => (owner.kind === 'element'
    ? elementRepository.addAsset(d, owner.id, asset.id)
    : linkRepository.addAsset(d, owner.id, asset.id)));
  persisted.catch((err) => onPersistFailure(err, `${owner.kind}.addAsset`));

  // Push the asset binary to the Y.Doc as chunks so peers receive it
  // progressively (one WS message per chunk). Only when shared: a local
  // dossier keeps the file in OPFS alone, and sharing it sends the files
  // then (uploadMissingAssets). Skip when over the shared-mode hard cap —
  // the file stays local but other peers won't see it.
  if (ydoc && isShared && !exceedsSharedCap) {
    const syncStore = useSyncStore.getState();
    // Pre-register so the progress badge appears immediately
    syncStore.registerMediaAsset(asset.id, asset.filename, asset.size);
    file.arrayBuffer().then(async (arrayBuffer) => {
      try {
        await pushSharedAsset(
          ydoc,
          asset,
          arrayBuffer,
          (bytesSent) => syncStore.updateMediaAssetBytes(asset.id, bytesSent),
        );
        syncStore.markMediaAssetDone(asset.id);
      } catch {
        syncStore.markMediaAssetFailed(asset.id);
      }
    }).catch(() => {
      syncStore.markMediaAssetFailed(asset.id);
    });
  }

  emitPluginEvent('asset:created', currentDossier.id, asset.id);
  return asset;
}

/**
 * Detaches a file from its owner. The file itself leaves the dossier, and this
 * device, only when nothing else uses it: the same file (same hash) is stored
 * once, and may sit on other elements and links, be an element's image or be
 * cited by a source. Nor while an undo may bring back what held it: this
 * device's history, and in a shared dossier those of the collaborators.
 */
async function detachAsset(get: StoreGet, set: StoreSet, owner: AssetOwner, assetId: string): Promise<void> {
  assertWritable(get);
  const ydoc = dossierYDoc(get().currentDossier?.id);
  let ownerAssetIds: string[] | null = null;
  if (ydoc) {
    const ymap = ownerYMap(ydoc, owner);
    if (ymap) {
      ownerAssetIds = ownerYAssetIds(ymap).filter((id) => id !== assetId);
      ymap.set('assetIds', ownerAssetIds);
    }
  }
  if (!ownerAssetIds) {
    const inState = owner.kind === 'element'
      ? get().elements.find((el) => el.id === owner.id)?.assetIds
      : get().links.find((lk) => lk.id === owner.id)?.assetIds;
    ownerAssetIds = (inState ?? []).filter((id) => id !== assetId);
  }
  setOwnerAssetIdsInState(set, owner, ownerAssetIds);

  const persisted = persist(get, (d) => (owner.kind === 'element'
    ? elementRepository.removeAsset(d, owner.id, assetId)
    : linkRepository.removeAsset(d, owner.id, assetId)));
  await persisted.catch((err) => onPersistFailure(err, `${owner.kind}.removeAsset`));

  const { elements, links } = get();
  const asset = get().assets.find((a) => a.id === assetId);
  if (isAssetReferenced(asset ?? { id: assetId }, elements, links)) return;
  // A deleted element or link that an undo can bring back still holds it: kept
  // (stored, not exported) so it comes back with them
  const { past, future } = useHistoryStore.getState();
  if (isAssetInHistory(assetId, [...past, ...future])) return;
  // Shared dossier: a collaborator's undo, which this device cannot see, may
  // still need it. Kept (out of exports) until erased on request (eraseUnusedAssets).
  if (syncService.getState().mode === 'shared') return;

  await eraseAsset(get, set, asset ?? { id: assetId });
}

/**
 * Erases a file nothing uses any more: from the Y.Doc (and so from the other
 * devices of a shared dossier), from Zustand, and from this device (its record
 * and its bytes), else a reload would bring it back and an export would carry it.
 */
async function eraseAsset(get: StoreGet, set: StoreSet, asset: Pick<Asset, 'id'> & Partial<Asset>): Promise<void> {
  const ydoc = dossierYDoc(get().currentDossier?.id);
  if (ydoc) {
    getYMaps(ydoc).assets.delete(asset.id);
    // Its bytes in the files document too
    const files = syncService.getFilesDoc();
    if (files) files.transact(() => getYMaps(files).assets.delete(asset.id));
  }
  set((state) => ({
    assets: state.assets.filter((a) => a.id !== asset.id),
  }));
  // Its record is read again when Zustand did not hold it (still loading)
  const stored = asset.opfsPath ? asset as Asset : await fileService.getAssetById(asset.id).catch(() => undefined);
  if (stored) await fileService.deleteAsset(stored).catch((err) => onPersistFailure(err, 'asset.delete'));

  const dossierId = get().currentDossier?.id;
  // Its record is gone by now: the event carries what a plugin needs to recognise it
  if (dossierId) emitPluginEvent('asset:deleted', dossierId, asset.id, asset.filename ? { filename: asset.filename, hash: asset.hash } : undefined);
}

/** Sets the owner's file list as is (reordering) */
async function setOwnerAssetIds(get: StoreGet, set: StoreSet, owner: AssetOwner, assetIds: string[]): Promise<void> {
  assertWritable(get);
  const ydoc = dossierYDoc(get().currentDossier?.id);
  if (ydoc) {
    ownerYMap(ydoc, owner)?.set('assetIds', assetIds);
  }

  const persisted = persist(get, (d) => (owner.kind === 'element'
    ? elementRepository.update(d, owner.id, { assetIds })
    : linkRepository.update(d, owner.id, { assetIds })));
  await persisted.catch((err) => onPersistFailure(err, `${owner.kind}.update(assets)`));

  setOwnerAssetIdsInState(set, owner, assetIds);
}

/** The shown dossier's Y.Doc (see dossierYDoc), for stores that write into it */
export function currentDossierYDoc(): Y.Doc | null {
  return dossierYDoc(useDossierStore.getState().currentDossier?.id);
}

/**
 * Saves one setting of the open dossier, then shows it: in the state only
 * while that dossier is still the one open (the save is awaited).
 */
async function saveDossierSetting<K extends keyof DossierSettings>(
  get: StoreGet,
  set: StoreSet,
  key: K,
  value: DossierSettings[K],
): Promise<void> {
  const { currentDossier } = get();
  if (!currentDossier) return;
  await dossierRepository.update(currentDossier.id, { settings: { ...currentDossier.settings, [key]: value } });
  set((state) => (state.currentDossier?.id === currentDossier.id
    ? { currentDossier: { ...state.currentDossier, settings: { ...state.currentDossier.settings, [key]: value } } }
    : state));
}

export const useDossierStore = create<DossierState>((set, get) => ({
  currentDossier: null,
  elements: [],
  links: [],
  comments: [],
  assets: [],
  dossiers: [],
  isReadOnly: false,
  isShareReadOnly: false,
  setReadOnly: (readOnly: boolean) => set({ isReadOnly: readOnly }),
  isLoading: false,
  loadingPhase: '',
  loadingDetail: '',
  loadingProgress: 0,
  error: null,
  errorCode: null,
  recoveryAfter: null,

  // ============================================================================
  // DOSSIER LIFECYCLE
  // ============================================================================

  loadDossiers: async () => {
    set({ isLoading: true, error: null });
    try {
      const dossiers = await dossierRepository.getAll();
      set({ dossiers, isLoading: false });
    } catch (error) {
      set({ error: storageErrorText(error), isLoading: false });
    }
  },

  loadDossier: (id: DossierId) => {
    // React StrictMode (dev) mounts the dossier page twice: load, unload,
    // load again, in the same task. That second load takes the first one: two
    // loads would read and decrypt the Y.Doc twice, or read it half-loaded.
    // Only within the same task: a later load (dossier reopened) always runs,
    // even when an earlier one never ended.
    if (inflightLoad?.id === id) return inflightLoad.promise;
    const seq = ++loadSeq;
    /** Another load started, or the sync service now holds another Y.Doc */
    const superseded = (doc?: Y.Doc) =>
      seq !== loadSeq || (doc !== undefined && (syncService.getYDoc() !== doc || syncService.getDossierId() !== id));
    /** What the loading does now, on the loading screen (never for a load already replaced). */
    const showStep = (step: string, progress: number, values?: Record<string, number>) => {
      if (seq !== loadSeq) return;
      set({ loadingDetail: i18next.t(`pages:dossier.loading.steps.${step}`, values), loadingProgress: progress });
    };
    /** The opening of the dossier's base, between 10 and 30. */
    const showOpeningStep = (s: OpeningStep) => {
      if (s.step === 'indexes') showStep('indexes', 18 + Math.round((s.done / Math.max(1, s.total)) * 12), { done: s.done + 1, total: s.total });
      else showStep(s.step, { closing: 11, base: 12, upgrade: 14, adopt: 16, rows: 18 }[s.step]);
    };
    const promise = (async () => {
    // Undo entries reference elements by id, so replaying one recorded against
    // another dossier would apply it here. Only drop the stack when the dossier
    // actually changes: loadDossier is also re-run on the current one after an
    // import, and that history is still valid.
    if (get().currentDossier?.id !== id) {
      useHistoryStore.getState().clear();
    }

    // Drop any chunk observers from a previously-open dossier; they hold
    // references to the old Y.Doc which is about to be replaced.
    clearAssetChunkObservers();
    useSyncStore.getState().resetMediaSync();
    set({ isLoading: true, loadingPhase: 'opening', loadingDetail: '', loadingProgress: 10, error: null, errorCode: null, recoveryAfter: null });
    try {
      // Load dossier metadata from Dexie
      let [dossier, assets] = await Promise.all([
        dossierRepository.getById(id),
        fileService.getAssetsByDossier(id),
      ]);

      if (!dossier) {
        throw new Error('Dossier not found');
      }
      // The dossier's storage stays open while it is open; failing here (its
      // base taken by another tab: BUSY) fails the opening, with the cause
      showStep('base', 12);
      await storage().pin(id, showOpeningStep);

      set({ loadingPhase: 'syncing', loadingDetail: '', loadingProgress: 30 });
      await new Promise(resolve => setTimeout(resolve, 0));
      // Never open or close the sync session for a load already replaced
      if (superseded()) return;

      // Check if Y.Doc is already open for this dossier (e.g., from JoinPage)
      let ydoc = syncService.getYDoc();
      const currentDossierId = syncService.getDossierId();

      if (!ydoc || currentDossierId !== id) {
        showStep('ydoc', 32);
        // Auto-resume shared session if we have credentials persisted on
        // the dossier (set by JoinPage or by `Share` in syncStore). Without
        // this, opening `/dossier/{uuid}` directly falls into local-only
        // mode and the user sees their IndexedDB Y.Doc — which may be stale
        // or incomplete relative to the live shared session — instead of
        // re-syncing with peers. The keys are local-only (Dexie at-rest
        // encrypted via DEK), never broadcast.
        const canAutoResume =
          dossier.lastSharedKey &&
          syncService.isServerConfigured();
        if (canAutoResume) {
          try {
            const access = dossier.lastSharedWriteKey
              ? { publicKey: dossier.lastSharedWriteKey, seed: dossier.lastSharedWriteSeed }
              : null;
            const roomId = await shareRoomId(id, dossier.lastSharedKey!, access);
            ydoc = await syncService.openShared(
              id,
              dossier.lastSharedKey!,
              roomId,
              dossier.lastSharedAsync ?? false,
              access,
            );
          } catch (err) {
            console.warn(
              '[loadDossier] Auto-resume of shared session failed, falling back to local mode:',
              err,
            );
            ydoc = await syncService.openLocal(id);
          }
        } else {
          // Open Y.Doc in local mode (creates or loads from IndexedDB)
          ydoc = await syncService.openLocal(id);
        }
      }

      // Joined with a read link: locked before anything below could write
      set({ isShareReadOnly: syncService.getDossierId() === id && syncService.isReadOnly() });

      // Kept rather than compacted away (see EncryptedIndexeddbPersistence):
      // the user decides in Storage > Maintenance
      const undecryptable = syncService.getUndecryptableCount();
      if (undecryptable > 0) {
        toast.warning(i18next.t('pages:dossier.undecryptableUpdates', { count: undecryptable }), 10000);
      }

      // If in shared mode, wait for initial WebSocket sync before reading Y.Doc.
      // Without this, the joiner may read stale IndexedDB data (old positions/labels)
      // and never receive a safety re-sync if WebSocket isn't connected yet.
      const initialSyncState = syncService.getState();
      if (initialSyncState.mode === 'shared') {
        showStep('server', 40);
        await syncService.waitForSync(5000);
      }

      if (superseded(ydoc)) return;

      // Check if Y.Doc has existing data
      const { meta: metaMap, elements: elementsMap, links: linksMap } = getYMaps(ydoc);

      // Check if we have meta from Y.Doc (from a shared session)
      const metaName = metaMap.get('name') as string | undefined;
      const metaDescription = metaMap.get('description') as string | undefined;

      // Capture joiner status BEFORE updating description (used later for
      // deciding whether to broadcast meta/assets or receive them, AND
      // whether to push local Dexie into the shared Y.Doc).
      //
      // Authoritative signal: `dossier.origin === 'joined'`. This field is
      // set explicitly by JoinPage at the moment the local dossier is
      // created. It is i18n- and edit-proof.
      //
      // Legacy fallback: dossiers created before this field existed have
      // `origin === undefined`. For those we look at the description prefix
      // that JoinPage used to set ("Session partagée rejointe …"). This is
      // best-effort — if the user has localised the string or edited the
      // description, the fallback misses and the dossier is treated as
      // 'created'. To self-heal, when we DO detect the prefix on a dossier
      // with no `origin`, we backfill `origin = 'joined'` so subsequent
      // loads use the robust path.
      const descriptionLooksLikeJoin =
        dossier.description?.startsWith('Session partagée rejointe') ?? false;
      const isJoiner =
        dossier.origin === 'joined' ||
        (dossier.origin === undefined && descriptionLooksLikeJoin);

      if (isJoiner && dossier.origin === undefined) {
        // Backfill the durable flag so future loads don't depend on the
        // description string (which we're about to overwrite below).
        await dossierRepository.update(id, { origin: 'joined' });
        dossier = { ...dossier, origin: 'joined' };
      }

      // If Y.Doc has meta but local dossier has default values, update local
      if (metaName && isJoiner) {
        const metaRetDays = metaMap.get('retentionDays') as number | null | undefined;
        const metaRetPolicy = metaMap.get('retentionPolicy') as string | undefined;
        const joinerChanges: Partial<Dossier> = {
          name: metaName,
          description: metaDescription || '',
        };
        if (metaRetDays !== undefined) joinerChanges.retentionDays = metaRetDays;
        if (metaRetPolicy !== undefined) joinerChanges.retentionPolicy = metaRetPolicy as Dossier['retentionPolicy'];
        const metaRetFrom = metaMap.get('retentionFrom') as Dossier['retentionFrom'] | undefined;
        if (metaRetFrom !== undefined) joinerChanges.retentionFrom = metaRetFrom;
        const metaClosedAt = metaMap.get('closedAt') as string | null | undefined;
        if (metaClosedAt !== undefined) joinerChanges.closedAt = metaClosedAt ? new Date(metaClosedAt) : null;
        const metaHistory = parseClosureHistory(metaMap.get('closureHistory'));
        if (metaHistory) joinerChanges.closureHistory = metaHistory;
        const metaEvalModel = metaMap.get('evaluationModel');
        if (isEvaluationModel(metaEvalModel)) joinerChanges.evaluationModel = metaEvalModel;
        const metaDismissed = metaMap.get('dismissedSuggestions');
        if (Array.isArray(metaDismissed)) joinerChanges.dismissedSuggestions = metaDismissed as string[];
        const metaOptions = metaMap.get('options');
        if (isDossierOptions(metaOptions)) joinerChanges.options = metaOptions;
        const metaLegend = metaMap.get('legend');
        if (isLegend(metaLegend)) joinerChanges.legend = metaLegend;
        dossier = { ...dossier, ...joinerChanges };
        await dossierRepository.update(id, joinerChanges);
      }

      // Migrate Dexie → Y.Doc only when safe.
      //
      // The original collab bug ("elements pile up at (0,0)") came from a
      // *joiner* whose local Dexie held stale or default-position rows for
      // the dossier being joined: the joiner pushed those rows into the
      // shared Y.Doc, and CRDT last-writer-wins on positionX/Y propagated
      // (0,0) to every peer, overwriting the originator's correct
      // positions.
      //
      // Safeguards:
      //  1. Joiners NEVER migrate from Dexie. A joiner is identified by the
      //     durable `dossier.origin === 'joined'` flag set by JoinPage at
      //     dossier creation time (with a description-prefix fallback for
      //     dossiers created before that field existed; that fallback also
      //     backfills the flag above so it self-heals).
      //  2. The originator (local mode, OR shared mode if they own the
      //     dossier) keeps the ability to migrate, so a dossier created in
      //     local mode and immediately shared still pushes its Dexie
      //     content to the Y.Doc. v2.41.2 broke this by blocking migration
      //     in shared mode for everyone — including the originator, whose
      //     Y.Doc could be empty (e.g. fresh IndexedDB on a new device) and
      //     who was the only peer with the data.
      //  3. A `_dexieMigrated` flag is recorded inside metaMap after a
      //     successful migration so it never re-runs. The flag rides with
      //     the Y.Doc via CRDT, so even if a joiner is misidentified as an
      //     originator (e.g. fallback misses), they still see the flag set
      //     by the real originator and skip the migration.
      const alreadyMigrated = metaMap.get('_dexieMigrated') === true;
      const shouldMigrateElements =
        !isJoiner && !alreadyMigrated && elementsMap.size === 0;

      if (shouldMigrateElements) {
        showStep('migrate', 45);
        const [dexieElements, dexieLinks] = await Promise.all([
          elementRepository.getByDossier(id),
          linkRepository.getByDossier(id),
        ]);

        if (superseded(ydoc)) return;
        ydoc.transact(() => {
          dexieElements.forEach(element => {
            const ymap = elementToYMap(element);
            elementsMap.set(element.id, ymap);
          });

          dexieLinks.forEach(link => {
            const ymap = linkToYMap(link);
            linksMap.set(link.id, ymap);
          });

          metaMap.set('_dexieMigrated', true);
        });
      }

      // Same guard for the tabs migration: joiners never push their local
      // tabs into the shared Y.Doc, originators can.
      const { tabs: tabsYMap } = getYMaps(ydoc);
      const tabsAlreadyMigrated = metaMap.get('_tabsMigrated') === true;
      const shouldMigrateTabs =
        !isJoiner && !tabsAlreadyMigrated && tabsYMap.size === 0;

      if (shouldMigrateTabs) {
        const dexieTabs = await tabRepository.getByDossier(id);
        if (superseded(ydoc)) return;
        if (dexieTabs.length > 0) {
          ydoc.transact(() => {
            dexieTabs.forEach(tab => {
              tabsYMap.set(tab.id, tabToYMap(tab));
            });
            metaMap.set('_tabsMigrated', true);
          });
        } else {
          ydoc.transact(() => {
            metaMap.set('_tabsMigrated', true);
          });
        }
      }

      // Comments migration: comments are normally Y.Doc-only, but imports stage
      // them in Dexie (db.comments). Migrate them into the Y.Doc once, like tabs.
      const { comments: commentsYMap } = getYMaps(ydoc);
      const commentsAlreadyMigrated = metaMap.get('_commentsMigrated') === true;
      const shouldMigrateComments =
        !isJoiner && !commentsAlreadyMigrated && commentsYMap.size === 0;

      if (shouldMigrateComments) {
        const dexieComments = await storage().dossier(id).comments.all();
        if (superseded(ydoc)) return;
        ydoc.transact(() => {
          dexieComments.forEach((comment) => {
            commentsYMap.set(comment.id, commentToYMap(comment));
          });
          metaMap.set('_commentsMigrated', true);
        });
      }

      // Rows a plugin wrote while the dossier was closed reach its Y.Doc now,
      // before the copy is checked against it (reconcileDexieMirror)
      showStep('pending', 50);
      await applyPendingRows(ydoc, id).catch((err) => console.warn('[loadDossier] Pending rows not applied:', err));

      // Joiner: download assets from Y.Doc before canvas renders.
      // Source path (meta broadcast + asset upload) deferred to after
      // initial render to avoid blocking during main thread contention.
      if (isJoiner) {
        // Sync assets from Y.Doc to local storage.
        // Assets transit as chunked binary in Y.Arrays. We:
        //  - Save complete assets immediately (await)
        //  - Register observers on incomplete assets so they save in background
        // The canvas can render without all assets present; the progress badge
        // shows ongoing transfers.
        const { assets: assetsMap } = getYMaps(ydoc);
        const assetsFromYDoc: Asset[] = [];
        const existingIds = new Set(assets.map((a) => a.id));

        const assetEntries: Y.Map<unknown>[] = [];
        assetsMap.forEach((ymap) => {
          assetEntries.push(ymap as Y.Map<unknown>);
        });

        const totalAssets = assetEntries.length;
        set({ loadingPhase: 'files', loadingDetail: totalAssets > 0 ? `0 / ${totalAssets}` : '', loadingProgress: 55 });

        let assetsDone = 0;
        // Reset progress tracking before re-registering
        useSyncStore.getState().resetMediaSync();
        for (const map of assetEntries) {
          try {
            const assetId = map.get('id') as string;
            if (assetId && !existingIds.has(assetId)) {
              const saved = await processAssetMap(map, dossier.id, (lateSaved) => {
                set((state) => ({
                  assets: state.assets.some((a) => a.id === lateSaved.id)
                    ? state.assets
                    : [...state.assets, lateSaved],
                }));
              });
              if (saved) assetsFromYDoc.push(saved);
            }
          } catch (error) {
            console.warn('Failed to process asset from Y.Doc:', error);
          }
          assetsDone++;
          if (totalAssets > 3) {
            set({ loadingDetail: `${assetsDone} / ${totalAssets}`, loadingProgress: 55 + Math.round((assetsDone / totalAssets) * 15) });
          }
        }

        // Add synchronously-saved assets to local assets list. Late-arriving
        // ones (still transferring) will be pushed by the onLateSave callback.
        assets = [...assets, ...assetsFromYDoc];

        // Sync tabs from Y.Doc to local Dexie (joiner gets shared tabs)
        const joinerTabsMap = getYMaps(ydoc).tabs;
        if (joinerTabsMap.size > 0) {
          const remoteTabs: import('../types').CanvasTab[] = [];
          joinerTabsMap.forEach((ymap, key) => {
            try {
              const tab = yMapToTab(ymap as Y.Map<unknown>);
              if (tab.id) remoteTabs.push(tab);
            } catch (err) { warnSkippedEntry('tab', key, err); }
          });
          if (remoteTabs.length > 0) {
            await tabRepository.bulkUpsert(remoteTabs);
            // Update tab store immediately — loadTabs(id) in DossierPage
            // runs before loadDossier completes (not awaited), so Dexie is
            // still empty when loadTabs reads it. Push directly to store.
            useTabStore.getState()._syncTabsFromYDoc(remoteTabs);
          }
        }
      }

      // Past this point the load replaces whatever the store shows: a
      // superseded one must not swap the current dossier's observers for its own
      if (superseded(ydoc)) return;

      // Setup Y.Doc observer to sync to Zustand
      if (ydocObserverCleanup) {
        ydocObserverCleanup();
      }
      const cleanupObserver = setupYDocObserver(ydoc, () => get()._syncFromYDoc());
      const detachPluginData = attachPluginDataSync(ydoc, id);
      ydocObserverCleanup = () => { cleanupObserver(); detachPluginData(); };

      set({ loadingPhase: 'elements', loadingDetail: `${elementsMap.size}|${linksMap.size}`, loadingProgress: 75 });

      // Yield to event loop so the browser paints the loading detail before heavy sync
      await new Promise(resolve => setTimeout(resolve, 0));

      // Initial sync from Y.Doc to Zustand (with deduplication)
      const elementsById = new Map<string, Element>();
      elementsMap.forEach((ymap, key) => {
        try {
          const element = yMapToElement(ymap as Y.Map<unknown>);
          if (element.id) {
            elementsById.set(element.id, element);
          }
        } catch (err) {
          if (err instanceof MissingPositionError) {
            // Element has no valid position in Y.Doc. We have no prior local
            // state on initial load, so we can't preserve a known-good value.
            // Log loudly so the issue is visible, and skip the element rather
            // than fabricating (0,0) which would silently corrupt the canvas.
            console.warn(
              '[loadDossier] Skipping element',
              key.slice(0, 8),
              '— no valid position in Y.Doc. This usually means an upstream',
              'sync race wrote undefined positionX/Y.',
            );
          }
        }
      });

      const linksById = new Map<string, Link>();
      linksMap.forEach((ymap) => {
        try {
          const link = yMapToLink(ymap as Y.Map<unknown>);
          if (link.id) {
            linksById.set(link.id, link);
          }
        } catch {
          // Skip invalid links
        }
      });

      const loadedComments: Comment[] = [];
      commentsYMap.forEach((ymap) => {
        try {
          const comment = yMapToComment(ymap as Y.Map<unknown>);
          if (comment.id) loadedComments.push(comment);
        } catch {
          // Skip invalid comments
        }
      });

      // Canonical order (creation date, id): the same on every peer
      const loadedElements = inCanonicalOrder(Array.from(elementsById.values()));
      const loadedLinks = inCanonicalOrder(Array.from(linksById.values()));

      if (superseded(ydoc)) {
        // Replaced during the yield above: drop the observers set for it
        cleanupObserver();
        detachPluginData();
        return;
      }

      set({
        currentDossier: dossier,
        elements: loadedElements,
        links: loadedLinks,
        comments: loadedComments,
        assets,
        isLoading: false,
        loadingPhase: '',
        loadingDetail: '',
        loadingProgress: 100,
      });

      emitPluginEvent('dossier:opened', id);

      // The Dexie copy is written incrementally from Y.Doc changes. Content
      // already in the Y.Doc when the observer was attached (a dossier joined
      // through a share link, a rebuilt Y.Doc) never went through it: rewrite
      // the copy once when its row counts differ from the Y.Doc.
      void reconcileDexieMirror(id, get, rewriteMirror.delete(id)).catch((err) => onPersistFailure(err, 'dexie.reconcile'));

      void flattenMultilineSources(get);

      // In shared mode, schedule safety re-syncs to catch data that arrives
      // after the initial Y.Doc read. This covers:
      // - Async buffer delivery (data arrives after initial connection)
      // - Reconnection scenarios (stale local data before peer re-syncs)
      // - Late WebSocket sync (initial read happened before sync completed)
      const syncState = syncService.getState();
      if (syncState.mode === 'shared') {
        // Catch tabs + assets that landed in the Y.Doc before the observer was
        // attached (or were missed): force asset reprocessing so their chunk
        // observers get registered, and reconcile tabs directly.
        reconcileSharedTabs(ydoc);
        setForceAssetResync();
        get()._syncFromYDoc();
        // Immediate safety re-sync if already connected
        if (syncState.connected) {
          setTimeout(() => {
            if (superseded(ydoc)) return;
            setForceAssetResync(); get()._syncFromYDoc(); reconcileSharedTabs(ydoc);
          }, 2500);
        }
        // Also listen for future connection/sync events to trigger re-sync.
        // This handles the case where WebSocket connects AFTER initial load.
        let unsubSyncWatch: (() => void) | null = null;
        unsubSyncWatch = syncService.onStateChange((state) => {
          if (state.mode !== 'shared' || superseded(ydoc)) {
            unsubSyncWatch?.();
            return;
          }
          if (state.connected && !state.syncing) {
            // Connection established and sync complete — re-sync from Y.Doc
            unsubSyncWatch?.();
            setTimeout(() => {
              if (superseded(ydoc)) return;
              setForceAssetResync(); get()._syncFromYDoc(); reconcileSharedTabs(ydoc);
            }, 500);
          }
        });
      }

      // Source: broadcast meta + upload assets to Y.Doc in background.
      // Deferred from initial load to let React render first, avoiding
      // send SLOW caused by main thread contention during rendering.
      if (!isJoiner) {
        const srcDossier = dossier;
        const srcAssets = assets;
        setTimeout(async () => {
          // This dossier's Y.Doc, and only while it is still the open one: the
          // sync service may hold another dossier by now (it once received
          // this dossier's name, options and files)
          if (superseded(ydoc)) return;
          const deferredYdoc = ydoc;
          const { meta: deferredMeta } = getYMaps(deferredYdoc);

          deferredYdoc.transact(() => {
            deferredMeta.set('name', srcDossier.name);
            deferredMeta.set('description', srcDossier.description || '');
            // Never overwrite a model already chosen in the shared session
            if (!deferredMeta.has('evaluationModel')) {
              deferredMeta.set('evaluationModel', getEvaluationModel(srcDossier));
            }
            if (!deferredMeta.has('dismissedSuggestions') && srcDossier.dismissedSuggestions?.length) {
              deferredMeta.set('dismissedSuggestions', srcDossier.dismissedSuggestions);
            }
            if (!deferredMeta.has('options') && srcDossier.options) {
              deferredMeta.set('options', srcDossier.options);
            }
            if (!deferredMeta.has('legend') && srcDossier.legend?.length) {
              deferredMeta.set('legend', srcDossier.legend);
            }
          });

          // File binaries only go into the Y.Doc for peers to fetch: a local
          // dossier keeps them in OPFS alone (see uploadMissingAssets).
          if (syncService.getState().mode === 'shared') {
            await uploadMissingAssets(deferredYdoc, srcAssets);
          }
        }, 200);
      }
    } catch (error) {
      // An error of the dossier's storage said in the analyst's language (BUSY: taken by another tab,
      // one tab per NeuroneDB base), with what to do; any other keeps its message
      const code = (error as { code?: unknown } | null)?.code;
      set({ error: storageErrorText(error), errorCode: typeof code === 'string' ? code : null, isLoading: false, loadingPhase: '', loadingDetail: '', loadingProgress: 0 });
    }
    })();
    inflightLoad = { id, promise };
    setTimeout(() => {
      if (inflightLoad?.promise === promise) inflightLoad = null;
    }, 0);
    return promise;
  },

  createDossier: async (name: string, description?: string) => {
    assertNoPluginLock();
    const dossier = await dossierRepository.create(name, description);
    set((state) => ({
      dossiers: [dossier, ...state.dossiers],
    }));
    emitPluginEvent('dossier:created', dossier.id);
    return dossier;
  },

  createDossierWithId: async (id: DossierId, name: string, description?: string, origin: 'created' | 'joined' = 'joined') => {
    const dossier = await dossierRepository.createWithId(id, name, description, origin);
    // Only add to list if it's not already there
    set((state) => {
      const exists = state.dossiers.some(inv => inv.id === id);
      if (exists) {
        return state;
      }
      return {
        dossiers: [dossier, ...state.dossiers],
      };
    });
    emitPluginEvent('dossier:created', dossier.id);
    return dossier;
  },

  setDossierHiddenInDiscreet: async (id: DossierId, hidden: boolean) => {
    set((state) => ({
      dossiers: state.dossiers.map((inv) => (inv.id === id ? { ...inv, hiddenInDiscreet: hidden } : inv)),
      currentDossier: state.currentDossier?.id === id ? { ...state.currentDossier, hiddenInDiscreet: hidden } : state.currentDossier,
    }));
    await dossierRepository.setHiddenInDiscreet(id, hidden);
  },

  updateDossier: async (id: DossierId, changes: Partial<Dossier>) => {
    assertNoPluginLock();
    const target = get().currentDossier?.id === id
      ? get().currentDossier
      : get().dossiers.find((d) => d.id === id);
    if (target?.closedAt && changes.closedAt === undefined
        && CLOSED_FROZEN_FIELDS.some((field) => changes[field] !== undefined)) {
      refuseWrite('closed');
    }
    // Update Zustand FIRST (synchronous) for instant UI response
    // _syncFromYDoc will skip heavy parsing and schedule safety re-sync
    localOpPending = true;
    set((state) => ({
      dossiers: state.dossiers.map((inv) =>
        inv.id === id ? { ...inv, ...changes, updatedAt: new Date() } : inv
      ),
      currentDossier:
        state.currentDossier?.id === id
          ? { ...state.currentDossier, ...changes, updatedAt: new Date() }
          : state.currentDossier,
    }));

    // Then update Y.Doc for collaborative sync
    // The observer will trigger _syncFromYDoc, but since Zustand already has the new value,
    // no change will be detected (Y.Doc value == Zustand value)
    const ydoc = dossierYDoc(get().currentDossier?.id);
    if (ydoc) {
      const { meta: metaMap } = getYMaps(ydoc);
      ydoc.transact(() => {
        if (changes.name !== undefined) metaMap.set('name', changes.name);
        if (changes.description !== undefined) metaMap.set('description', changes.description);
        if (changes.creator !== undefined) metaMap.set('creator', changes.creator);
        if (changes.startDate !== undefined) metaMap.set('startDate', changes.startDate ? changes.startDate.toISOString() : null);
        if (changes.tags !== undefined) metaMap.set('tags', changes.tags);
        if (changes.properties !== undefined) metaMap.set('properties', changes.properties);
        if (changes.retentionDays !== undefined) metaMap.set('retentionDays', changes.retentionDays);
        if (changes.retentionPolicy !== undefined) metaMap.set('retentionPolicy', changes.retentionPolicy);
        if (changes.retentionFrom !== undefined) metaMap.set('retentionFrom', changes.retentionFrom);
        if (changes.closedAt !== undefined) metaMap.set('closedAt', changes.closedAt ? new Date(changes.closedAt).toISOString() : null);
        if (changes.closureHistory !== undefined) metaMap.set('closureHistory', serializeClosureHistory(changes.closureHistory));
        if (changes.evaluationModel !== undefined) metaMap.set('evaluationModel', changes.evaluationModel);
        if (changes.dismissedSuggestions !== undefined) metaMap.set('dismissedSuggestions', changes.dismissedSuggestions);
        if (changes.options !== undefined) metaMap.set('options', changes.options);
        if (changes.legend !== undefined) metaMap.set('legend', changes.legend);
      });
    }

    // Persist to IndexedDB (async, can happen after UI is updated)
    await dossierRepository.update(id, changes);
    emitPluginEvent('dossier:updated', id, undefined, describeDossierChanges(target, changes));
  },

  closeDossier: async (id: DossierId) => {
    await get().updateDossier(id, { closedAt: new Date() });
    emitPluginEvent('dossier:caseClosed', id);
  },

  reopenDossier: async (id: DossierId) => {
    const dossier = get().currentDossier?.id === id ? get().currentDossier : get().dossiers.find((d) => d.id === id);
    if (!dossier?.closedAt) return;
    const closureHistory = [
      ...(dossier.closureHistory ?? []),
      { closedAt: new Date(dossier.closedAt), reopenedAt: new Date() },
    ];
    await get().updateDossier(id, { closedAt: null, closureHistory });
    emitPluginEvent('dossier:caseReopened', id);
  },

  deleteDossier: async (id: DossierId) => {
    assertNoPluginLock();
    // An open connection to the dossier's Y.js database would block its deletion
    if (syncService.getDossierId() === id) await syncService.close();
    // Its storage first: held by another tab (BUSY), the deletion stops before anything is gone, plugins
    // not told yet (they clean up their own data on dossier:deleted). Deleted again by
    // dossierRepository.delete, after the dossier's record, in case a late read made it anew.
    await storage().deleteDossier(id);
    emitPluginEvent('dossier:deleted', id);
    await fileService.deleteDossierAssets(id);
    await removeDossierOpfs(id).catch((error) => console.warn('[purge] OPFS:', error));
    await syncService.deleteLocalData(id).catch((error) => console.warn('[purge] Y.js:', error));
    await dossierRepository.delete(id);
    removeDossierLocalStorage(id);
    set((state) => ({
      dossiers: state.dossiers.filter((inv) => inv.id !== id),
      currentDossier:
        state.currentDossier?.id === id ? null : state.currentDossier,
    }));
    const receipt = await verifyDossierPurged(id);
    if (!receipt.ok) console.warn('[purge] dossier not fully deleted:', receipt.checks.filter((c) => c.remaining !== 0));
    emitPluginEvent('dossier:purged', id, undefined, { receipt });
    return receipt;
  },

  leaveForRecovery: () => {
    if (!get().currentDossier) return;
    get().unloadDossier();
    // The base unpinned once the dossier's last writes are done (syncService.close)
    const closed = syncService.close().catch((err) => console.warn('[ZN] Dossier not closed for its recovery', err));
    set({ error: i18next.t('pages:dossier.recovery.lakeUnreadable'), errorCode: 'CORRUPT', recoveryAfter: closed });
  },

  unloadDossier: () => {
    const closingId = get().currentDossier?.id;

    // Cleanup Y.Doc observer
    if (ydocObserverCleanup) {
      ydocObserverCleanup();
      ydocObserverCleanup = null;
    }

    // Cleanup chunk observers and reset progress badge
    clearAssetChunkObservers();
    useSyncStore.getState().resetMediaSync();

    // Don't close sync connection here - it breaks React StrictMode
    // and shared mode. The connection is closed explicitly via:
    // - handleGoHome in DossierPage
    // - syncService.close() when opening a different dossier

    set({
      currentDossier: null,
      elements: [],
      links: [],
      comments: [],
      assets: [],
      isReadOnly: false,
      isShareReadOnly: false,
    });

    if (closingId) emitPluginEvent('dossier:closed', closingId);
  },

  // ============================================================================
  // ELEMENTS - Via Y.Doc
  // ============================================================================

  createElement: async (label: string, position: Position, options?: Partial<Element>) => {
    const { currentDossier } = get();
    assertWritable(get);
    if (!currentDossier) {
      throw new Error('No dossier loaded');
    }

    const ydoc = dossierYDoc(get().currentDossier?.id);
    if (!ydoc) {
      throw new Error('Y.Doc not available');
    }

    const element = buildNewElement(currentDossier.id, label, position, options);

    // First-tag visual: if the element is created with tags but no explicit
    // visual override for a given field, inherit the first tag's TagSet
    // defaultVisual. Same semantics as updateElement's first-tag handling.
    if (element.tags.length > 0) {
      const tagDef = useTagSetStore.getState().getByName(element.tags[0]);
      // The dossier's colour for the tag wins over its family's
      const dossierColor = dossierTagColor(currentDossier.settings, element.tags[0]);
      const dv = dossierColor
        ? { shape: null, icon: null, ...tagDef?.defaultVisual, color: dossierColor }
        : tagDef?.defaultVisual;
      const explicitVisual: Partial<ElementVisual> = options?.visual ?? {};
      if (dv) {
        if (dv.color !== null && explicitVisual.color === undefined) {
          element.visual.color = dv.color;
        }
        if (dv.shape !== null && explicitVisual.shape === undefined) {
          element.visual.shape = dv.shape;
        }
        if (dv.icon !== null && explicitVisual.icon === undefined) {
          element.visual.icon = dv.icon;
          if (explicitVisual.iconColor === undefined) element.visual.iconColor = dv.iconColor ?? null;
        }
      }
    }

    const { elements: elementsMap } = getYMaps(ydoc);
    ydoc.transact(() => {
      const ymap = elementToYMap(element);
      elementsMap.set(element.id, ymap);
    });

    // Auto-assign to active tab (if any; with the DataLake shown, the one it
    // was opened from), before the write: in a tab, the element shows only once a member
    const tabId = addTargetTabId();
    if (tabId) {
      void useTabStore.getState().addMembers(tabId, [element.id]);
    }

    // The dossier's storage (same id): Y.Doc stays the source of truth, a failed write is told
    await elementRepository.create(
      currentDossier.id,
      label,
      position,
      { ...options, id: element.id }
    ).catch((err) => onPersistFailure(err, 'element.create'));

    emitPluginEvent('element:created', currentDossier.id, element.id);
    return element;
  },

  updateElement: async (id: ElementId, changes: ElementChanges) => {
    const ydoc = writableYDoc(get);

    const { elements: elementsMap } = getYMaps(ydoc);
    const ymap = elementsMap.get(id) as Y.Map<unknown> | undefined;

    if (!ymap) {
      throw new Error('Element not found');
    }

    // Snapshot tags before mutation for granular tag change events
    const prevTags = changes.tags !== undefined
      ? (get().elements.find(el => el.id === id)?.tags ?? [])
      : [];

    // First-tag visual: when an element goes from "no tags" to "at least one
    // tag", inherit the TagSet's defaultVisual (color / shape / icon) from the
    // first tag added. Subsequent tags do NOT mutate visual.
    // The visual fields explicitly set in `changes.visual` always win.
    const effectiveChanges = applyFirstTagVisual(changes, prevTags);

    // Update Zustand FIRST (synchronous) for instant UI response
    // _syncFromYDoc will skip heavy parsing and schedule safety re-sync
    localOpPending = true;
    set((state) => ({
      elements: state.elements.map((el) => {
        if (el.id !== id) return el;
        // Merge partial visual with existing visual to avoid overwriting concurrent remote changes
        const mergedVisual = effectiveChanges.visual !== undefined
          ? { ...el.visual, ...effectiveChanges.visual }
          : el.visual;
        return { ...el, ...effectiveChanges, visual: mergedVisual, updatedAt: new Date() };
      }),
    }));

    // Update Y.Doc for collaborative sync
    updateElementYMap(ymap, effectiveChanges, ydoc);

    // The dossier's storage: Y.Doc stays the source of truth, but a failed write is told (quota,
    // storage gone), as for every other change, instead of leaving the copy stale unseen
    await persist(get, (d) => elementRepository.update(d, id, effectiveChanges)).catch((err) => onPersistFailure(err, 'element.update'));

    const dossierId = get().currentDossier?.id;
    if (dossierId) {
      emitPluginEvent('element:updated', dossierId, id);

      // Emit granular tag events so plugins can react to tag changes
      if (changes.tags !== undefined) {
        const oldTags = new Set(prevTags);
        const newTags = new Set(changes.tags);
        for (const tag of changes.tags) {
          if (!oldTags.has(tag)) {
            emitPluginEvent('element:tagAdded', dossierId, id, { tagName: tag });
          }
        }
        for (const tag of prevTags) {
          if (!newTags.has(tag)) {
            emitPluginEvent('element:tagRemoved', dossierId, id, { tagName: tag });
          }
        }
      }
    }
  },

  // One element is a deletion of one: same tab cleanup, same undo safety
  deleteElement: (id: ElementId) => get().deleteElements([id]),

  deleteElements: (ids: ElementId[]) => trackDeletion((async () => {
    const ydoc = writableYDoc(get);

    const { elements: elementsMap, links: linksMap } = getYMaps(ydoc);

    // Use Set for O(1) lookups
    const idsSet = new Set(ids);

    const linksToDelete: string[] = [];
    linksMap.forEach((ymap, linkId) => {
      const map = yFields<Pick<Link, 'fromId' | 'toId'>>(ymap);
      if (idsSet.has(map.get('fromId') ?? '') || idsSet.has(map.get('toId') ?? '')) {
        linksToDelete.push(linkId);
      }
    });

    // Update Zustand FIRST (synchronous) for instant UI response
    // _syncFromYDoc will skip heavy parsing and schedule safety re-sync
    localOpPending = true;
    const linksToDeleteSet = new Set(linksToDelete);
    set((state) => ({
      elements: state.elements.filter(el => !idsSet.has(el.id)),
      links: state.links.filter(lk => !linksToDeleteSet.has(lk.id)),
    }));
    // Nothing deleted stays selected (an undo of an addition, among others)
    useSelectionStore.getState().forget(ids, linksToDelete);

    ydoc.transact(() => {
      linksToDelete.forEach(linkId => linksMap.delete(linkId));
      ids.forEach(id => elementsMap.delete(id));
    });

    // Also delete from Dexie for backwards compatibility
    await persist(get, (d) => elementRepository.deleteMany(d, ids)).catch((err) => onPersistFailure(err, 'element.deleteMany'));

    // Cascade: remove from all canvas tabs, in one pass, awaited: an undo
    // right after must not be overtaken by removals still running.
    const invId = get().currentDossier?.id;
    if (invId) {
      await useTabStore.getState().removeElementsFromAllTabs(invId, ids)
        .catch((err) => onPersistFailure(err, 'tab.removeElements'));
      ids.forEach(id => emitPluginEvent('element:deleted', invId, id));
    }
  })()),

  updateElementPosition: async (id: ElementId, position: Position) => {
    const ydoc = writableYDoc(get);

    const { elements: elementsMap } = getYMaps(ydoc);
    const ymap = elementsMap.get(id) as Y.Map<unknown> | undefined;

    if (!ymap) {
      throw new Error('Element not found');
    }

    // Update Zustand FIRST
    localOpPending = true;
    set((state) => ({
      elements: state.elements.map(el =>
        el.id === id ? { ...el, position } : el
      ),
    }));

    updateElementYMap(ymap, { position }, ydoc);

    // Also update Dexie
    await persist(get, (d) => elementRepository.updatePosition(d, id, position)).catch((err) => onPersistFailure(err, 'element.updatePosition'));
  },

  updateElementPositions: async (updates: { id: ElementId; position: Position }[]) => {
    const ydoc = writableYDoc(get);

    const { elements: elementsMap } = getYMaps(ydoc);

    // Update Zustand FIRST for instant local response
    // _syncFromYDoc will skip heavy parsing via localOpPending
    localOpPending = true;
    const updatesMap = new Map(updates.map(u => [u.id, u.position]));
    // Hand-drawn routes stay on the canvas, unless both ends of the link move together
    const followed = followedRoutes(get().links, canvasMoves(get().elements, updatesMap));
    const followedById = new Map(followed.map((f) => [f.id, f.changes]));
    set((state) => ({
      elements: state.elements.map(el => {
        const pos = updatesMap.get(el.id);
        return pos ? { ...el, position: pos } : el;
      }),
      ...(followed.length > 0
        ? { links: state.links.map((lk) => { const c = followedById.get(lk.id); return c ? { ...lk, ...c } : lk; }) }
        : {}),
    }));

    const { links: linksMap } = getYMaps(ydoc);
    ydoc.transact(() => {
      for (const { id, changes } of followed) {
        const ymap = linksMap.get(id) as Y.Map<unknown> | undefined;
        if (ymap) updateLinkYMap(ymap, changes, ydoc);
      }
      updates.forEach(({ id, position }) => {
        const ymap = elementsMap.get(id) as Y.Map<unknown> | undefined;
        if (ymap) {
          // Position stored as separate fields for better CRDT conflict resolution
          ymap.set('positionX', position.x);
          ymap.set('positionY', position.y);
          // Update timestamp - _meta is also stored as plain object
          const currentMeta = ymap.get('_meta') || {};
          ymap.set('_meta', { ...currentMeta, updatedAt: new Date().toISOString() });
        } else {
          console.warn('[updateElementPositions] ymap not found for', id.slice(0, 8));
        }
      });
    });

    // Also update Dexie
    await persist(get, (d) => elementRepository.updatePositions(d, updates)).catch((err) => onPersistFailure(err, 'element.updatePositions'));
    for (const { id, changes } of followed) {
      await persist(get, (d) => linkRepository.update(d, id, changes)).catch((err) => onPersistFailure(err, 'link.update'));
    }
  },

  // ============================================================================
  // LINKS - Via Y.Doc
  // ============================================================================

  createLink: async (fromId: ElementId, toId: ElementId, options?: Partial<Link>) => {
    const { currentDossier } = get();
    assertWritable(get);
    if (!currentDossier) {
      throw new Error('No dossier loaded');
    }

    const ydoc = dossierYDoc(get().currentDossier?.id);
    if (!ydoc) {
      throw new Error('Y.Doc not available');
    }

    const link = buildNewLink(currentDossier.id, fromId, toId, options);

    const { links: linksMap } = getYMaps(ydoc);
    ydoc.transact(() => {
      const ymap = linkToYMap(link);
      linksMap.set(link.id, ymap);
    });

    // Also persist in Dexie for backwards compatibility (with same ID!)
    await linkRepository.create(
      currentDossier.id,
      fromId,
      toId,
      { ...options, id: link.id }
    ).catch((err) => onPersistFailure(err, 'link.create'));

    emitPluginEvent('link:created', currentDossier.id, link.id);
    return link;
  },

  createLinks: (specs) => {
    const { currentDossier, pasteElements } = get();
    assertWritable(get);
    if (!currentDossier) {
      throw new Error('No dossier loaded');
    }
    const links = specs.map(({ fromId, toId, options }) => buildNewLink(currentDossier.id, fromId, toId, options));
    pasteElements([], links);
    for (const link of links) emitPluginEvent('link:created', currentDossier.id, link.id);
    return links;
  },

  updateLink: async (id: LinkId, changes: LinkChanges) => {
    const ydoc = writableYDoc(get);

    const { links: linksMap } = getYMaps(ydoc);
    const ymap = linksMap.get(id) as Y.Map<unknown> | undefined;

    if (!ymap) {
      throw new Error('Link not found');
    }

    // Update Zustand FIRST (synchronous) for instant UI response
    // _syncFromYDoc will skip heavy parsing and schedule safety re-sync
    localOpPending = true;
    set((state) => ({
      links: state.links.map((lk) => {
        if (lk.id !== id) return lk;
        // Merge partial visual with existing visual to avoid overwriting concurrent remote changes
        const mergedVisual = changes.visual !== undefined
          ? { ...lk.visual, ...changes.visual }
          : lk.visual;
        return { ...lk, ...changes, visual: mergedVisual, updatedAt: new Date() };
      }),
    }));

    // Update Y.Doc for collaborative sync
    updateLinkYMap(ymap, changes, ydoc);

    // Also update Dexie
    await persist(get, (d) => linkRepository.update(d, id, changes)).catch((err) => onPersistFailure(err, 'link.update'));

    const dossierId = get().currentDossier?.id;
    if (dossierId) emitPluginEvent('link:updated', dossierId, id);
  },

  deleteLink: async (id: LinkId) => {
    const ydoc = writableYDoc(get);

    // Update Zustand FIRST (synchronous) for instant UI response
    set((state) => ({
      links: state.links.filter(lk => lk.id !== id),
    }));
    useSelectionStore.getState().forget([], [id]);

    const { links: linksMap } = getYMaps(ydoc);
    ydoc.transact(() => {
      linksMap.delete(id);
    });

    // Also delete from Dexie
    await persist(get, (d) => linkRepository.delete(d, id)).catch((err) => onPersistFailure(err, 'link.delete'));

    const dossierId = get().currentDossier?.id;
    if (dossierId) emitPluginEvent('link:deleted', dossierId, id);
  },

  deleteLinks: async (ids: LinkId[]) => {
    const ydoc = writableYDoc(get);

    // Update Zustand FIRST (synchronous) for instant UI response
    const idsSet = new Set(ids);
    set((state) => ({
      links: state.links.filter(lk => !idsSet.has(lk.id)),
    }));
    useSelectionStore.getState().forget([], ids);

    const { links: linksMap } = getYMaps(ydoc);
    ydoc.transact(() => {
      ids.forEach(id => linksMap.delete(id));
    });

    // Also delete from Dexie
    await persist(get, (d) => linkRepository.deleteMany(d, ids)).catch((err) => onPersistFailure(err, 'link.deleteMany'));

    const dossierId = get().currentDossier?.id;
    if (dossierId) ids.forEach(id => emitPluginEvent('link:deleted', dossierId, id));
  },

  // ============================================================================
  // BULK UPDATES
  // ============================================================================

  updateElements: async (ids: ElementId[], changes: ElementChanges) => {
    const ydoc = writableYDoc(get);

    const { elements: elementsMap } = getYMaps(ydoc);

    ydoc.transact(() => {
      ids.forEach(id => {
        const ymap = elementsMap.get(id) as Y.Map<unknown> | undefined;
        if (ymap) {
          updateElementYMap(ymap, changes, ydoc);
        }
      });
    });

    // The dossier's storage in one write for all of them
    await persist(get, (d) => elementRepository.updateMany(d, ids, changes)).catch((err) => onPersistFailure(err, 'element.updateMany'));
    const invId = get().currentDossier?.id;
    if (invId) {
      const fields = Object.keys(changes);
      for (const id of ids) emitPluginEvent('element:updated', invId, id, { fields, bulk: true });
    }
  },

  updateEach: async (elementUpdates, linkUpdates) => {
    const ydoc = writableYDoc(get);
    const { elements: elementsMap, links: linksMap } = getYMaps(ydoc);
    const els = elementUpdates.filter((u) => elementsMap.has(u.id));
    const lks = linkUpdates.filter((u) => linksMap.has(u.id));
    const written = { elementIds: els.map((u) => u.id), linkIds: lks.map((u) => u.id) };
    if (els.length === 0 && lks.length === 0) return written;

    const elChanges = new Map(els.map((u) => [u.id, u.changes]));
    const lkChanges = new Map(lks.map((u) => [u.id, u.changes]));
    const now = new Date();
    // Zustand first, as updateElement does; _syncFromYDoc skips the heavy parsing
    localOpPending = true;
    set((state) => ({
      ...(elChanges.size > 0 ? {
        elements: state.elements.map((el) => {
          const c = elChanges.get(el.id);
          if (!c) return el;
          return { ...el, ...c, visual: c.visual !== undefined ? { ...el.visual, ...c.visual } : el.visual, updatedAt: now };
        }),
      } : {}),
      ...(lkChanges.size > 0 ? {
        links: state.links.map((lk) => {
          const c = lkChanges.get(lk.id);
          if (!c) return lk;
          return { ...lk, ...c, visual: c.visual !== undefined ? { ...lk.visual, ...c.visual } : lk.visual, updatedAt: now };
        }),
      } : {}),
    }));

    ydoc.transact(() => {
      for (const { id, changes } of els) updateElementYMap(elementsMap.get(id) as Y.Map<unknown>, changes, ydoc);
      for (const { id, changes } of lks) updateLinkYMap(linksMap.get(id) as Y.Map<unknown>, changes, ydoc);
    });

    // The dossier's storage in one write per kind
    await persist(get, async (d) => {
      await elementRepository.updateEach(d, els);
      await linkRepository.updateEach(d, lks);
    }).catch((err) => onPersistFailure(err, 'element.updateEach'));

    const invId = get().currentDossier?.id;
    if (invId) {
      for (const { id, changes } of els) emitPluginEvent('element:updated', invId, id, { fields: Object.keys(changes), bulk: true });
      for (const { id, changes } of lks) emitPluginEvent('link:updated', invId, id, { fields: Object.keys(changes), bulk: true });
    }
    return written;
  },

  updateLinks: async (ids: LinkId[], changes: LinkChanges) => {
    const ydoc = writableYDoc(get);

    const { links: linksMap } = getYMaps(ydoc);

    ydoc.transact(() => {
      ids.forEach(id => {
        const ymap = linksMap.get(id) as Y.Map<unknown> | undefined;
        if (ymap) {
          updateLinkYMap(ymap, changes, ydoc);
        }
      });
    });

    // The dossier's storage in one write for all of them
    await persist(get, (d) => linkRepository.updateMany(d, ids, changes)).catch((err) => onPersistFailure(err, 'link.updateMany'));
    const invId = get().currentDossier?.id;
    if (invId) {
      const fields = Object.keys(changes);
      for (const id of ids) emitPluginEvent('link:updated', invId, id, { fields, bulk: true });
    }
  },

  // Batch paste: create all elements and links in a single Y.js transaction
  pasteElements: (newElements: Element[], newLinks: Link[]) => {
    const ydoc = dossierYDoc(get().currentDossier?.id);
    assertWritable(get);
    if (!ydoc) return;

    const { elements: elementsMap, links: linksMap } = getYMaps(ydoc);

    // Update Zustand FIRST (synchronous), as other local operations do: what
    // comes right after (a redo after an undo) finds these elements. Waiting
    // for the Y.Doc observer is not enough: a local operation in between makes
    // _syncFromYDoc skip parsing and re-sync only 500 ms later.
    // An element or link already there (same id) is replaced, not doubled.
    localOpPending = true;
    const pastedElementIds = new Set(newElements.map((el) => el.id));
    const pastedLinkIds = new Set(newLinks.map((link) => link.id));
    set((state) => ({
      elements: [...state.elements.filter((el) => !pastedElementIds.has(el.id)), ...newElements],
      links: [...state.links.filter((link) => !pastedLinkIds.has(link.id)), ...newLinks],
    }));

    ydoc.transact(() => {
      for (const element of newElements) {
        const ymap = elementToYMap(element);
        elementsMap.set(element.id, ymap);
      }
      for (const link of newLinks) {
        const ymap = linkToYMap(link);
        linksMap.set(link.id, ymap);
      }
    });

    // Persist to Dexie in background (fire-and-forget), one write per table:
    // a paste or an undo can bring back hundreds of rows.
    const invId = get().currentDossier?.id;
    if (invId) {
      if (newElements.length > 0) {
        elementRepository.bulkUpsert(newElements.map((el) => ({ ...el, dossierId: invId })))
          .catch((err) => onPersistFailure(err, 'element.bulkUpsert'));
      }
      if (newLinks.length > 0) {
        linkRepository.bulkUpsert(newLinks.map((link) => ({ ...link, dossierId: invId })))
          .catch((err) => onPersistFailure(err, 'link.bulkUpsert'));
      }
      if (newElements.length > 0 || newLinks.length > 0) {
        dossierRepository.update(invId, {}).catch((err) => onPersistFailure(err, 'dossier.update'));
      }
      for (const element of newElements) emitPluginEvent('element:created', invId, element.id, { via: 'paste' });
      for (const link of newLinks) emitPluginEvent('link:created', invId, link.id, { via: 'paste' });
    }

  },

  // ============================================================================
  // GROUPS
  // ============================================================================

  createGroup: async (label: string, position: Position, size: { width: number; height: number }, childIds?: ElementId[]) => {
    const { createElement, elements } = get();
    assertWritable(get);

    const group = await createElement(label, position, {
      isGroup: true,
      childIds: childIds || [],
      visual: {
        color: '#ffffff',
        borderColor: '#e5e7eb',
        borderStyle: 'dashed',
        shape: 'rectangle',
        size: 'medium',
        icon: null,
        image: null,
        customWidth: size.width,
        customHeight: size.height,
      },
    });

    // Batch all child updates in a single Y.js transaction for instant visual update
    if (childIds && childIds.length > 0) {
      const ydoc = dossierYDoc(get().currentDossier?.id);
      if (ydoc) {
        const { elements: elementsMap } = getYMaps(ydoc);

        // The store catches up with the Y.Doc on the next animation frame: an
        // element created just before is not there yet, its position is read
        // from the Y.Doc.
        const moved: { id: ElementId; x: number; y: number }[] = [];
        ydoc.transact(() => {
          for (const childId of childIds) {
            const ymap = elementsMap.get(childId);
            if (!ymap) continue;
            const child = elements.find(el => el.id === childId);
            const x = child?.position.x ?? (ymap.get('positionX') as number | undefined);
            const y = child?.position.y ?? (ymap.get('positionY') as number | undefined);
            if (typeof x !== 'number' || typeof y !== 'number') continue;
            const rel = { id: childId, x: x - position.x, y: y - position.y };
            ymap.set('parentGroupId', group.id);
            ymap.set('positionX', rel.x);
            ymap.set('positionY', rel.y);
            moved.push(rel);
          }
        });

        // Persist to Dexie in background
        for (const { id, x, y } of moved) {
          persist(get, (d) => elementRepository.update(d, id, {
            parentGroupId: group.id,
            position: { x, y },
          })).catch((err) => onPersistFailure(err, 'element.update(group)'));
        }
      }
    }

    return group;
  },

  addToGroup: (elementIds: ElementId[], groupId: ElementId, layout?: GroupAddLayout) => {
    const { elements } = get();
    assertWritable(get);
    const group = elements.find(el => el.id === groupId && el.isGroup);
    if (!group) return [];
    const ydoc = dossierYDoc(get().currentDossier?.id);
    if (!ydoc) return [];

    // Top-level, non-group elements only: groups are a single level
    const wanted = new Set(elementIds);
    const added = elements.filter(el => wanted.has(el.id) && !el.isGroup && !el.parentGroupId);
    if (added.length === 0) return [];

    const visual = layout?.size
      ? { ...group.visual, customWidth: layout.size.width, customHeight: layout.size.height }
      : group.visual;
    const childIds = [...group.childIds, ...added.map(el => el.id).filter(id => !group.childIds.includes(id))];

    // Member positions are relative to the group; without a layout, the
    // elements join where they stand
    const groupPos = resolveAbsolutePosition(group, new Map(elements.map(el => [el.id, el])));
    const childChanges = new Map<ElementId, { position: Position; parentGroupId: ElementId }>();
    for (const el of added) {
      const position = layout?.positions?.[el.id]
        ?? { x: el.position.x - groupPos.x, y: el.position.y - groupPos.y };
      childChanges.set(el.id, { position, parentGroupId: groupId });
    }

    // Zustand first for an instant update, then Y.Doc in one transaction
    localOpPending = true;
    const now = new Date();
    set((state) => ({
      elements: state.elements.map(el => {
        if (el.id === groupId) return { ...el, visual, childIds, updatedAt: now };
        const changes = childChanges.get(el.id);
        return changes ? { ...el, ...changes, updatedAt: now } : el;
      }),
    }));

    const { elements: elementsMap } = getYMaps(ydoc);
    ydoc.transact(() => {
      const groupMap = elementsMap.get(groupId) as Y.Map<unknown> | undefined;
      if (groupMap) updateElementYMap(groupMap, { visual, childIds }, ydoc);
      for (const [id, changes] of childChanges) {
        const ymap = elementsMap.get(id) as Y.Map<unknown> | undefined;
        if (ymap) updateElementYMap(ymap, changes, ydoc);
      }
    });

    persist(get, (d) => elementRepository.update(d, groupId, { visual, childIds }))
      .catch((err) => onPersistFailure(err, 'element.update(addToGroup)'));
    for (const [id, changes] of childChanges) {
      persist(get, (d) => elementRepository.update(d, id, changes)).catch((err) => onPersistFailure(err, 'element.update(addToGroup)'));
    }
    const dossierId = get().currentDossier?.id;
    if (dossierId) {
      emitPluginEvent('element:updated', dossierId, groupId, { fields: ['visual', 'childIds'] });
      for (const id of childChanges.keys()) {
        emitPluginEvent('element:updated', dossierId, id, { fields: ['position', 'parentGroupId'] });
      }
    }
    return added.map(el => el.id);
  },

  removeFromGroup: async (elementIds: ElementId[]) => {
    const { elements, updateElement } = get();
    assertWritable(get);

    const byId = new Map(elements.map(el => [el.id, el]));

    // Group children by their parent group to batch childIds updates
    const byGroup = new Map<string, { childUpdates: { id: string; absPos: Position }[]; group: Element }>();

    for (const elementId of elementIds) {
      const child = elements.find(el => el.id === elementId);
      if (!child || !child.parentGroupId) continue;

      const group = elements.find(el => el.id === child.parentGroupId);
      if (group) {
        if (!byGroup.has(group.id)) {
          byGroup.set(group.id, { childUpdates: [], group });
        }
        byGroup.get(group.id)!.childUpdates.push({
          id: elementId,
          absPos: resolveAbsolutePosition(child, byId),
        });
      } else {
        // Group not found, just clear parentGroupId
        await updateElement(elementId, { parentGroupId: null });
      }
    }

    // Process each group: update all children, then update group's childIds once
    for (const [groupId, { childUpdates, group }] of byGroup) {
      const removedIds = new Set(childUpdates.map(c => c.id));

      for (const { id, absPos } of childUpdates) {
        await updateElement(id, {
          parentGroupId: null,
          position: absPos,
        });
      }

      // Update group's childIds once with all removals
      await updateElement(groupId, {
        childIds: group.childIds.filter(id => !removedIds.has(id)),
      });
    }
  },

  dissolveGroup: async (groupId: ElementId) => {
    const { elements } = get();
    assertWritable(get);
    const group = elements.find(el => el.id === groupId);
    if (!group || !group.isGroup) return;

    const ydoc = dossierYDoc(get().currentDossier?.id);
    if (!ydoc) return;

    const { elements: elementsMap } = getYMaps(ydoc);

    // Precompute absolute positions for all children
    const byId = new Map(elements.map(el => [el.id, el]));
    const childAbsPositions = new Map<string, Position>();
    for (const childId of group.childIds) {
      const child = byId.get(childId);
      if (child) childAbsPositions.set(childId, resolveAbsolutePosition(child, byId));
    }

    // Update Zustand FIRST for instant visual update (prevents frame gap
    // where children still have parentId pointing to a deleted group)
    localOpPending = true;
    set((state) => ({
      elements: state.elements
        .filter(el => el.id !== groupId)
        .map(el => {
          const absPos = childAbsPositions.get(el.id);
          if (absPos) {
            return { ...el, parentGroupId: null, position: absPos };
          }
          return el;
        }),
    }));

    // Then update Y.Doc
    ydoc.transact(() => {
      for (const [childId, absPos] of childAbsPositions) {
        const ymap = elementsMap.get(childId);
        if (ymap) {
          ymap.set('parentGroupId', null);
          ymap.set('positionX', absPos.x);
          ymap.set('positionY', absPos.y);
        }
      }
      elementsMap.delete(groupId);
    });

    // Persist to Dexie in background
    for (const [childId, absPos] of childAbsPositions) {
      persist(get, (d) => elementRepository.update(d, childId, {
        parentGroupId: null,
        position: absPos,
      })).catch((err) => onPersistFailure(err, 'element.update(ungroup)'));
    }
    persist(get, (d) => elementRepository.delete(d, groupId)).catch((err) => onPersistFailure(err, 'element.delete(group)'));
    const invId = get().currentDossier?.id;
    if (invId) emitPluginEvent('element:deleted', invId, groupId, { group: true, dissolved: true });
  },

  // ============================================================================
  // MERGE ELEMENTS
  // ============================================================================

  mergeElements: async (targetId: ElementId, sourceId: ElementId, keep?: MergeKeep) => {
    const { elements, links } = get();
    assertWritable(get);
    const ydoc = dossierYDoc(get().currentDossier?.id);
    if (!ydoc) throw new Error('Y.Doc not available');

    const target = elements.find(el => el.id === targetId);
    const source = elements.find(el => el.id === sourceId);
    if (!target || !source) throw new Error('Element not found');

    const { elements: elementsMap, links: linksMap } = getYMaps(ydoc);

    // --- Compute merged element fields ---
    const mergedNotes = target.notes && source.notes
      ? `${target.notes}\n---\n${source.notes}`
      : target.notes || source.notes;

    // Tags and properties: those chosen, else the union (both kept for the same key)
    const mergedTags = keep ? [...keep.tags] : [...new Set([...target.tags, ...source.tags])];
    const mergedProperties = keep ? [...keep.properties] : [...target.properties];
    if (!keep) {
      for (const prop of source.properties) {
        const exists = mergedProperties.some(p => p.key === prop.key && p.value === prop.value);
        if (!exists) mergedProperties.push(prop);
      }
    }

    // Union events (deduplicate by id)
    const existingEventIds = new Set(target.events.map(e => e.id));
    const mergedEvents = [...target.events, ...source.events.filter(e => !existingEventIds.has(e.id))];

    // Union assetIds
    const mergedAssetIds = [...new Set([...target.assetIds, ...source.assetIds])];

    // Confidence: max
    const mergedConfidence = target.confidence !== null && source.confidence !== null
      ? (Math.max(target.confidence, source.confidence) as import('../types').Confidence)
      : target.confidence ?? source.confidence;

    // Grading: target wins, fallback to source (gradings are not comparable across scales)
    const mergedEvaluation = target.evaluation ?? source.evaluation ?? null;

    // Source: combine if different, one source per line
    const mergedSource = target.source && source.source && target.source !== source.source
      ? `${target.source}\n${source.source}`
      : target.source || source.source;

    // Geo: target wins, fallback to source
    const mergedGeo = target.geo ?? source.geo;

    // Date range: expand to cover both
    const mergedDate = target.date ?? source.date;
    let mergedDateRange = target.dateRange;
    if (target.dateRange && source.dateRange) {
      const start = target.dateRange.start && source.dateRange.start
        ? new Date(Math.min(target.dateRange.start.getTime(), source.dateRange.start.getTime()))
        : target.dateRange.start ?? source.dateRange.start;
      const end = target.dateRange.end && source.dateRange.end
        ? new Date(Math.max(target.dateRange.end.getTime(), source.dateRange.end.getTime()))
        : target.dateRange.end ?? source.dateRange.end;
      mergedDateRange = { ...target.dateRange, start, end };
    } else {
      mergedDateRange = target.dateRange ?? source.dateRange;
    }

    // ChildIds union if groups
    const mergedChildIds = [...new Set([...target.childIds, ...source.childIds])];

    // CreatedAt: earliest
    const mergedCreatedAt = target.createdAt < source.createdAt ? target.createdAt : source.createdAt;

    // --- Compute link retargeting ---
    const linksToRetarget: { id: string; newFromId: string; newToId: string }[] = [];
    const selfLinkIds: string[] = []; // links between target and source → delete

    for (const link of links) {
      let newFromId = link.fromId;
      let newToId = link.toId;

      if (link.fromId === sourceId) newFromId = targetId;
      if (link.toId === sourceId) newToId = targetId;

      // Self-link after retarget (was a link between target and source)
      if (newFromId === targetId && newToId === targetId) {
        selfLinkIds.push(link.id);
        continue;
      }

      if (newFromId !== link.fromId || newToId !== link.toId) {
        linksToRetarget.push({ id: link.id, newFromId, newToId });
      }
    }

    // Exact duplicates only: a link the source brings that says the same as
    // one the target already has (same ends and direction, label, dates,
    // properties) is folded into it, one for one. Every other link is kept:
    // links in parallel may be distinct facts (one transfer, one call each).
    const linksToDelete: string[] = [...selfLinkIds];
    const linksToMergeInto = new Map<string, string[]>(); // keepId → [deleteIds]
    const movedIds = new Set(linksToRetarget.map(r => r.id));
    const targetOwn = links.filter(l => !movedIds.has(l.id) && !selfLinkIds.includes(l.id)
      && (l.fromId === targetId || l.toId === targetId));
    const twinTaken = new Set<string>();
    for (const r of linksToRetarget) {
      const link = links.find(l => l.id === r.id);
      if (!link) continue;
      const moved = { ...link, fromId: r.newFromId, toId: r.newToId };
      const twin = targetOwn.find(o => !twinTaken.has(o.id) && sameLinkContent(o, moved));
      if (!twin) continue;
      twinTaken.add(twin.id);
      linksToMergeInto.set(twin.id, [r.id]);
      linksToDelete.push(r.id);
    }

    // What a kept link ends with: the tags and files of both, the notes of both when
    // they differ (label, dates and properties are the same by definition)
    const mergedLinkFields = new Map<string, Pick<Link, 'notes' | 'tags' | 'assetIds'>>();
    for (const [keepId, dupeIds] of linksToMergeInto) {
      const keep = links.find(l => l.id === keepId);
      if (!keep) continue;
      let notes = keep.notes;
      let tags = keep.tags;
      let assetIds = keep.assetIds ?? [];
      for (const dupeId of dupeIds) {
        const dupe = links.find(l => l.id === dupeId);
        if (!dupe) continue;
        if (dupe.notes && dupe.notes !== notes) notes = notes ? `${notes}\n---\n${dupe.notes}` : dupe.notes;
        tags = [...new Set([...tags, ...dupe.tags])];
        assetIds = [...new Set([...assetIds, ...(dupe.assetIds ?? [])])];
      }
      mergedLinkFields.set(keepId, { notes, tags, assetIds });
    }

    // Snapshot everything the merge is about to change, so the caller can make
    // it undoable. Taken before any mutation, and covering every touched link:
    // retargeted, deleted, and those absorbing a duplicate's metadata.
    const touchedLinkIds = new Set<string>([
      ...linksToRetarget.map(r => r.id),
      ...linksToDelete,
      ...linksToMergeInto.keys(),
    ]);
    const mergeSnapshot: MergeSnapshot = {
      targetId,
      sourceId,
      sourceElement: source,
      targetBefore: {
        notes: target.notes,
        tags: target.tags,
        properties: target.properties,
        events: target.events,
        assetIds: target.assetIds,
        confidence: target.confidence,
        evaluation: target.evaluation ?? null,
        source: target.source,
        geo: target.geo,
        date: target.date,
        dateRange: target.dateRange,
        childIds: target.childIds,
      },
      linksBefore: links.filter(l => touchedLinkIds.has(l.id)),
      deletedLinkIds: [...linksToDelete],
      ...(keep ? { keep } : {}),
    };

    // --- Apply everything in one Y.Doc transaction ---
    localOpPending = true;

    // Update Zustand first
    const linksToDeleteSet = new Set(linksToDelete);
    const retargetMap = new Map(linksToRetarget.map(r => [r.id, r]));

    set((state) => {
      // Kept links take the tags and notes of their exact duplicates
      const linkMap = new Map(state.links.map(l => [l.id, l]));
      for (const [keepId, fields] of mergedLinkFields) {
        const keepLink = linkMap.get(keepId);
        if (keepLink) linkMap.set(keepId, { ...keepLink, ...fields });
      }

      return {
        elements: state.elements
          .filter(el => el.id !== sourceId)
          .map(el => el.id === targetId ? {
            ...el,
            notes: mergedNotes,
            tags: mergedTags,
            properties: mergedProperties,
            events: mergedEvents,
            assetIds: mergedAssetIds,
            confidence: mergedConfidence,
            evaluation: mergedEvaluation,
            source: mergedSource,
            geo: mergedGeo,
            date: mergedDate,
            dateRange: mergedDateRange,
            childIds: mergedChildIds,
            createdAt: mergedCreatedAt,
            updatedAt: new Date(),
          } : el),
        links: Array.from(linkMap.values())
          .filter(lk => !linksToDeleteSet.has(lk.id))
          .map(lk => {
            const r = retargetMap.get(lk.id);
            return r ? { ...lk, fromId: r.newFromId, toId: r.newToId, updatedAt: new Date() } : lk;
          }),
      };
    });

    // Y.Doc transaction
    ydoc.transact(() => {
      const targetYMap = elementsMap.get(targetId) as Y.Map<unknown>;
      if (targetYMap) {
        updateElementYMap(targetYMap, {
          notes: mergedNotes,
          tags: mergedTags,
          properties: mergedProperties,
          events: mergedEvents,
          assetIds: mergedAssetIds,
          confidence: mergedConfidence,
          evaluation: mergedEvaluation,
          source: mergedSource,
          geo: mergedGeo,
          date: mergedDate,
          dateRange: mergedDateRange,
          childIds: mergedChildIds,
        }, ydoc);
      }

      // Retarget links
      for (const { id, newFromId, newToId } of linksToRetarget) {
        const linkYMap = linksMap.get(id) as Y.Map<unknown> | undefined;
        if (linkYMap) {
          updateLinkYMap(linkYMap, { fromId: newFromId, toId: newToId }, ydoc);
        }
      }

      // Merge duplicate link metadata in Y.Doc
      for (const [keepId, fields] of mergedLinkFields) {
        const keepYMap = linksMap.get(keepId) as Y.Map<unknown> | undefined;
        if (keepYMap) updateLinkYMap(keepYMap, fields, ydoc);
      }

      // Delete duplicate and self links
      for (const linkId of linksToDelete) {
        linksMap.delete(linkId);
      }

      elementsMap.delete(sourceId);
    });

    // Dexie cleanup
    await persist(get, (d) => elementRepository.delete(d, sourceId)).catch((err) => onPersistFailure(err, 'element.delete(merge)'));
    for (const linkId of linksToDelete) {
      await persist(get, (d) => linkRepository.delete(d, linkId)).catch((err) => onPersistFailure(err, 'link.delete(merge)'));
    }

    // Tabs: the kept element takes the source's place in its tabs (else it
    // would show as a ghost there, linked to the members), then the source
    // leaves them
    const invId = get().currentDossier?.id;
    if (invId) {
      const tabs = useTabStore.getState();
      const sourceTabIds = tabs.getTabsForElement(sourceId).map((t) => t.id);
      const targetTabIds = new Set(tabs.getTabsForElement(targetId).map((t) => t.id));
      const targetAddedTabIds = sourceTabIds.filter((id) => !targetTabIds.has(id));
      for (const tabId of targetAddedTabIds) await tabs.addMembers(tabId, [targetId]);
      await useTabStore.getState().removeElementFromAllTabs(invId, sourceId);
      mergeSnapshot.sourceTabIds = sourceTabIds;
      mergeSnapshot.targetAddedTabIds = targetAddedTabIds;
    }

    if (invId) emitPluginEvent('element:merged', invId, targetId, { mergedIds: [sourceId] });
    return mergeSnapshot;
  },

  // ============================================================================
  // ASSETS - Via OPFS (unchanged)
  // ============================================================================

  addAsset: (elementId: ElementId, file: File, options?: AddAssetOptions) => attachAsset(get, set, { kind: 'element', id: elementId }, file, options),

  addLinkAsset: (linkId: LinkId, file: File) => attachAsset(get, set, { kind: 'link', id: linkId }, file),

  uploadAssetsForSharing: async () => {
    const ydoc = dossierYDoc(get().currentDossier?.id);
    if (!ydoc || !get().currentDossier) return;
    await uploadMissingAssets(ydoc, get().assets);
  },

  removeAsset: (elementId: ElementId, assetId: string) => detachAsset(get, set, { kind: 'element', id: elementId }, assetId),

  removeLinkAsset: (linkId: LinkId, assetId: string) => detachAsset(get, set, { kind: 'link', id: linkId }, assetId),

  clearAssetText: async (assetId: string) => {
    await fileService.clearAssetText(assetId);
    assertWritable(get);
    set((state) => ({
      assets: state.assets.map((a) =>
        a.id === assetId ? { ...a, extractedText: null } : a
      ),
    }));
  },

  extractAssetText: async (assetId: string) => {
    assertWritable(get);
    const asset = get().assets.find((a) => a.id === assetId);
    if (!asset) return;
    const extractedText = await fileService.extractAssetText(asset);
    set((state) => ({
      assets: state.assets.map((a) =>
        a.id === assetId ? { ...a, extractedText } : a
      ),
    }));
  },

  reorderAssets: (elementId: ElementId, assetIds: string[]) => setOwnerAssetIds(get, set, { kind: 'element', id: elementId }, assetIds),

  reorderLinkAssets: (linkId: LinkId, assetIds: string[]) => setOwnerAssetIds(get, set, { kind: 'link', id: linkId }, assetIds),

  eraseUnusedAssets: async (assetIds?: string[]) => {
    assertWritable(get);
    const { assets, elements, links } = get();
    const only = assetIds ? new Set(assetIds) : null;
    // Checked again here: a file may have been attached again since it was listed
    const unused = assets.filter((a) => (!only || only.has(a.id)) && !isAssetReferenced(a, elements, links));
    for (const asset of unused) await eraseAsset(get, set, asset);
    return unused.length;
  },

  // ============================================================================
  // COMMENTS - Via Y.Doc
  // ============================================================================

  createComment: async (targetId, targetType, content) => {
    assertWritable(get);
    const { currentDossier } = get();
    if (!currentDossier) {
      throw new Error('No dossier loaded');
    }

    const ydoc = dossierYDoc(get().currentDossier?.id);
    if (!ydoc) {
      throw new Error('Y.Doc not available');
    }

    // Get user info from syncStore (always available, even offline)
    const { localUser } = useSyncStore.getState();
    const authorName = localUser.name;
    const authorColor = localUser.color;

    const comment = buildComment(currentDossier.id, targetId, targetType, content, { name: authorName, color: authorColor });

    const { comments: commentsMap } = getYMaps(ydoc);
    ydoc.transact(() => {
      const ymap = commentToYMap(comment);
      commentsMap.set(comment.id, ymap);
    });

    emitPluginEvent('comment:created', comment.dossierId, comment.id, { targetId: comment.targetId });
    return comment;
  },

  resolveComment: async (id, resolverName) => {
    assertWritable(get);
    const ydoc = dossierYDoc(get().currentDossier?.id);
    if (!ydoc) {
      throw new Error('Y.Doc not available');
    }

    const { comments: commentsMap } = getYMaps(ydoc);
    const ymap = commentsMap.get(id) as Y.Map<unknown> | undefined;

    if (!ymap) {
      throw new Error('Comment not found');
    }

    updateCommentYMap(ymap, {
      resolved: true,
      resolvedBy: resolverName,
      resolvedAt: new Date(),
    }, ydoc);
    emitCommentEvent('comment:resolved', id);
  },

  unresolveComment: async (id) => {
    assertWritable(get);
    const ydoc = dossierYDoc(get().currentDossier?.id);
    if (!ydoc) {
      throw new Error('Y.Doc not available');
    }

    const { comments: commentsMap } = getYMaps(ydoc);
    const ymap = commentsMap.get(id) as Y.Map<unknown> | undefined;

    if (!ymap) {
      throw new Error('Comment not found');
    }

    updateCommentYMap(ymap, {
      resolved: false,
      resolvedBy: null,
      resolvedAt: null,
    }, ydoc);
    emitCommentEvent('comment:unresolved', id);
  },

  deleteComment: async (id) => {
    assertWritable(get);
    const ydoc = dossierYDoc(get().currentDossier?.id);
    if (!ydoc) {
      throw new Error('Y.Doc not available');
    }

    const { comments: commentsMap } = getYMaps(ydoc);
    emitCommentEvent('comment:deleted', id);
    ydoc.transact(() => {
      commentsMap.delete(id);
    });
  },

  // ============================================================================
  // SETTINGS - Via Dexie (unchanged)
  // ============================================================================

  renameTag: async (oldName: string, newName: string) => {
    assertWritable(get);
    const trimmed = newName.trim();
    const { currentDossier, elements, links, updateElement, updateLink } = get();
    const counts = { elements: 0, links: 0 };
    if (!currentDossier || !trimmed || trimmed === oldName) return counts;

    // Copy the tag family (visuals, icon, suggested properties) under the new
    // name so the association follows the rename. Additive only: the original
    // family is left untouched for other dossiers that may use it.
    try {
      const tagSetStore = useTagSetStore.getState();
      const oldSet = tagSetStore.getByName(oldName);
      if (oldSet && !tagSetStore.getByName(trimmed)) {
        await tagSetStore.create({
          name: trimmed,
          description: oldSet.description,
          defaultVisual: oldSet.defaultVisual,
          suggestedProperties: oldSet.suggestedProperties,
          isBuiltIn: false,
        });
      }
    } catch (e) {
      console.warn('renameTag: TagSet copy failed', e);
    }
    // The dossier's colour for the tag follows it
    const renamedColors = renamedDossierTagColors(currentDossier.settings.tagColors, oldName, trimmed);
    if (renamedColors !== currentDossier.settings.tagColors) {
      await saveDossierSetting(get, set, 'tagColors', renamedColors);
    }

    // Rewrite the tag on every element/link of the current dossier (dedup in
    // case the new name was already present alongside the old one)
    for (const el of elements) {
      if (el.tags?.includes(oldName)) {
        const newTags = Array.from(new Set(el.tags.map(t => (t === oldName ? trimmed : t))));
        await updateElement(el.id, { tags: newTags });
        counts.elements++;
      }
    }
    for (const lk of links) {
      if (lk.tags?.includes(oldName)) {
        const newTags = Array.from(new Set(lk.tags.map(t => (t === oldName ? trimmed : t))));
        await updateLink(lk.id, { tags: newTags });
        counts.links++;
      }
    }

    // Update the dossier's tag suggestion list
    const existing = get().currentDossier?.settings.existingTags ?? [];
    if (existing.includes(oldName)) {
      const updated = Array.from(new Set(existing.map(t => (t === oldName ? trimmed : t))));
      const settings = { ...get().currentDossier!.settings, existingTags: updated };
      await dossierRepository.update(currentDossier.id, { settings });
      set((state) => ({
        currentDossier: state.currentDossier
          ? { ...state.currentDossier, settings }
          : null,
      }));
    }

    emitPluginEvent('tag:renamed', currentDossier.id, undefined, { from: oldName, to: trimmed, ...counts });
    return counts;
  },

  addExistingTag: async (tag: string) => {
    assertWritable(get);
    const { currentDossier } = get();
    if (!currentDossier) return;

    const existingTags = currentDossier.settings.existingTags;
    if (existingTags.includes(tag)) return;

    await dossierRepository.addTag(currentDossier.id, tag);

    set((state) => ({
      currentDossier: state.currentDossier
        ? {
            ...state.currentDossier,
            settings: {
              ...state.currentDossier.settings,
              existingTags: [...state.currentDossier.settings.existingTags, tag],
            },
          }
        : null,
    }));
  },

  addSuggestedProperty: async (propertyDef: PropertyDefinition) => {
    const { currentDossier } = get();
    if (!currentDossier) return;

    const suggestedProperties = currentDossier.settings.suggestedProperties;
    if (suggestedProperties.some(p => p.key === propertyDef.key)) return;

    await dossierRepository.addSuggestedProperty(currentDossier.id, propertyDef);

    set((state) => ({
      currentDossier: state.currentDossier
        ? {
            ...state.currentDossier,
            settings: {
              ...state.currentDossier.settings,
              suggestedProperties: [
                ...state.currentDossier.settings.suggestedProperties,
                propertyDef,
              ],
            },
          }
        : null,
    }));
  },

  updateSuggestedPropertyChoices: async (key: string, choices: string[]) => {
    const { currentDossier } = get();
    if (!currentDossier) return;

    await dossierRepository.updateSuggestedPropertyChoices(currentDossier.id, key, choices);

    set((state) => ({
      currentDossier: state.currentDossier
        ? {
            ...state.currentDossier,
            settings: {
              ...state.currentDossier.settings,
              suggestedProperties: state.currentDossier.settings.suggestedProperties.map(p =>
                p.key === key ? { ...p, choices } : p
              ),
            },
          }
        : null,
    }));
  },

  associatePropertyWithTags: async (propertyDef: PropertyDefinition, tags: string[]) => {
    const { currentDossier } = get();
    if (!currentDossier || tags.length === 0) return;

    await dossierRepository.associatePropertyWithTags(
      currentDossier.id,
      propertyDef,
      tags
    );

    set((state) => {
      if (!state.currentDossier) return state;

      const associations = { ...state.currentDossier.settings.tagPropertyAssociations };

      for (const tag of tags) {
        if (!associations[tag]) {
          associations[tag] = [];
        }
        const existingIndex = associations[tag].findIndex(p => p.key === propertyDef.key);
        if (existingIndex === -1) {
          associations[tag] = [...associations[tag], propertyDef];
        } else if (associations[tag][existingIndex].type !== propertyDef.type) {
          associations[tag] = associations[tag].map((p, i) =>
            i === existingIndex ? propertyDef : p
          );
        }
      }

      return {
        currentDossier: {
          ...state.currentDossier,
          settings: {
            ...state.currentDossier.settings,
            tagPropertyAssociations: associations,
          },
        },
      };
    });
  },

  // ============================================================================
  // DISPLAY SETTINGS
  // ============================================================================

  toggleConfidenceIndicator: () =>
    saveDossierSetting(get, set, 'showConfidenceIndicator', !get().currentDossier?.settings.showConfidenceIndicator),

  togglePropertyDisplay: (propertyKey: string) => {
    const displayed = get().currentDossier?.settings.displayedProperties || [];
    return saveDossierSetting(get, set, 'displayedProperties', displayed.includes(propertyKey)
      ? displayed.filter(k => k !== propertyKey)
      : [...displayed, propertyKey]);
  },

  clearDisplayedProperties: () => saveDossierSetting(get, set, 'displayedProperties', []),

  setTagDisplayMode: (mode: 'none' | 'icons' | 'labels' | 'both') => saveDossierSetting(get, set, 'tagDisplayMode', mode),

  setTagDisplaySize: (size: 'small' | 'medium' | 'large') => saveDossierSetting(get, set, 'tagDisplaySize', size),

  setLinkAnchorMode: async (mode: 'auto' | 'manual') => {
    const { currentDossier } = get();
    if (!currentDossier) return;

    // Switching the dossier-wide mode clears per-link overrides (set by dragging
    // an endpoint), so the setting acts as a reset for the whole graph.
    const pinnedLinks = get().links.filter((lk) => lk.anchorMode != null);
    for (const lk of pinnedLinks) {
      try {
        await get().updateLink(lk.id, { anchorMode: null });
      } catch {
        // Read-only dossier or missing Y.Map — setting still applies globally
      }
    }

    await saveDossierSetting(get, set, 'linkAnchorMode', mode);
  },

  setLinkMultiplicity: (mode: 'multiple' | 'single' | 'directed') => saveDossierSetting(get, set, 'linkMultiplicity', mode),

  setLinkJumps: (enabled: boolean) => saveDossierSetting(get, set, 'linkJumps', enabled),
  setDossierTagColor: (tag: string, color: string | null) =>
    saveDossierSetting(get, set, 'tagColors', withDossierTagColor(get().currentDossier?.settings.tagColors, tag, color)),

  setShowLinkDates: (enabled: boolean) => saveDossierSetting(get, set, 'showLinkDates', enabled),

  setShowLinkFiles: (enabled: boolean) => saveDossierSetting(get, set, 'showLinkFiles', enabled),

  setSizeByDegree: (enabled: boolean) => saveDossierSetting(get, set, 'sizeByDegree', enabled),

  setShowTagIcons: (enabled: boolean) => saveDossierSetting(get, set, 'showTagIcons', enabled),

  setLinkCurveMode: (mode: 'straight' | 'curved' | 'orthogonal') => saveDossierSetting(get, set, 'linkCurveMode', mode),

  // ============================================================================
  // INTERNAL: SYNC FROM Y.DOC
  // ============================================================================

  _syncFromYDoc: () => {
    const ydoc = dossierYDoc(get().currentDossier?.id);
    const { currentDossier, elements: stateElements, links: stateLinks, comments: stateComments, assets: currentAssets } = get();
    if (!ydoc || !currentDossier) {
      return;
    }

    // Fast path: if a local operation already updated Zustand, skip heavy parsing.
    // Schedule a safety re-sync to catch any concurrent remote changes.
    // Don't clear change tracking flags — safety re-sync will process them.
    if (localOpPending) {
      localOpPending = false;
      if (!safetySyncTimer) {
        safetySyncTimer = setTimeout(() => {
          safetySyncTimer = null;
          get()._syncFromYDoc();
        }, 500);
      }
      return;
    }

    // Capture and reset change tracking flags atomically.
    // If no flags are set (safety re-sync with no new observer events),
    // all sections are skipped → function returns early with no state change.
    const elIdsChanged = changedElementIds;
    const lkIdsChanged = changedLinkIds;
    const structuralElChange = structuralElementChange;
    const structuralLkChange = structuralLinkChange;
    const metaChanged = metaChangedFlag;
    const commentsNeedSync = commentsChangedFlag;
    const assetsNeedSync = assetsChangedFlag || forceAssetResync;
    const tabIdsChanged = changedTabIds;
    const structuralTbChange = structuralTabChange;
    const tabsNeedSync = tabsChangedFlag;

    changedElementIds = new Set<string>();
    changedLinkIds = new Set<string>();
    structuralElementChange = false;
    structuralLinkChange = false;
    metaChangedFlag = false;
    commentsChangedFlag = false;
    assetsChangedFlag = false;
    forceAssetResync = false;
    changedTabIds = new Set<string>();
    structuralTabChange = false;
    tabsChangedFlag = false;

    const { meta: metaMap, elements: elementsMap, links: linksMap, comments: commentsMap, assets: assetsMap, tabs: tabsMap } = getYMaps(ydoc);

    // --- META: only process when observer detected changes ---
    let updatedDossier = currentDossier;
    if (metaChanged) {
      const metaName = metaMap.get('name') as string | undefined;
      const metaDescription = metaMap.get('description') as string | undefined;
      const metaCreator = metaMap.get('creator') as string | undefined;
      const metaStartDate = metaMap.get('startDate') as string | null | undefined;
      const metaTags = metaMap.get('tags') as string[] | undefined;
      const metaProperties = metaMap.get('properties') as Property[] | undefined;
      const metaRetentionDays = metaMap.get('retentionDays') as number | null | undefined;
      const metaRetentionPolicy = metaMap.get('retentionPolicy') as string | undefined;
      const metaRetentionFrom = metaMap.get('retentionFrom') as Dossier['retentionFrom'] | undefined;
      const metaClosedAt = metaMap.get('closedAt') as string | null | undefined;
      const metaClosureHistory = parseClosureHistory(metaMap.get('closureHistory'));
      const rawEvalModel = metaMap.get('evaluationModel');
      const metaEvaluationModel = isEvaluationModel(rawEvalModel) ? rawEvalModel : undefined;
      const rawDismissed = metaMap.get('dismissedSuggestions');
      const metaDismissed = Array.isArray(rawDismissed) ? rawDismissed as string[] : undefined;
      const rawOptions = metaMap.get('options');
      const metaOptions = isDossierOptions(rawOptions) ? rawOptions : undefined;
      const rawLegend = metaMap.get('legend');
      const metaLegend = isLegend(rawLegend) ? rawLegend : undefined;

      const hasMetaChanges =
        (metaName !== undefined && metaName !== currentDossier.name) ||
        (metaDescription !== undefined && metaDescription !== currentDossier.description) ||
        (metaCreator !== undefined && metaCreator !== (currentDossier.creator || '')) ||
        (metaStartDate !== undefined && metaStartDate !== (currentDossier.startDate?.toISOString() || null)) ||
        (metaTags !== undefined && JSON.stringify(metaTags) !== JSON.stringify(currentDossier.tags || [])) ||
        (metaProperties !== undefined && JSON.stringify(metaProperties) !== JSON.stringify(currentDossier.properties || [])) ||
        (metaRetentionDays !== undefined && metaRetentionDays !== (currentDossier.retentionDays ?? null)) ||
        (metaRetentionPolicy !== undefined && metaRetentionPolicy !== (currentDossier.retentionPolicy || 'warn')) ||
        (metaRetentionFrom !== undefined && metaRetentionFrom !== (currentDossier.retentionFrom || 'created')) ||
        (metaClosedAt !== undefined && metaClosedAt !== (currentDossier.closedAt ? new Date(currentDossier.closedAt).toISOString() : null)) ||
        (metaClosureHistory !== undefined && JSON.stringify(serializeClosureHistory(metaClosureHistory)) !== JSON.stringify(serializeClosureHistory(currentDossier.closureHistory ?? []))) ||
        (metaEvaluationModel !== undefined && metaEvaluationModel !== getEvaluationModel(currentDossier)) ||
        (metaDismissed !== undefined && JSON.stringify(metaDismissed) !== JSON.stringify(currentDossier.dismissedSuggestions || [])) ||
        (metaOptions !== undefined && JSON.stringify(metaOptions) !== JSON.stringify(currentDossier.options || {})) ||
        (metaLegend !== undefined && JSON.stringify(metaLegend) !== JSON.stringify(currentDossier.legend || []));

      if (hasMetaChanges) {
        const changes: Partial<Dossier> = {};
        if (metaName !== undefined) changes.name = metaName;
        if (metaDescription !== undefined) changes.description = metaDescription;
        if (metaCreator !== undefined) changes.creator = metaCreator;
        if (metaStartDate !== undefined) changes.startDate = metaStartDate ? new Date(metaStartDate) : null;
        if (metaTags !== undefined) changes.tags = metaTags;
        if (metaProperties !== undefined) changes.properties = metaProperties;
        if (metaRetentionDays !== undefined) changes.retentionDays = metaRetentionDays;
        if (metaRetentionPolicy !== undefined) changes.retentionPolicy = metaRetentionPolicy as Dossier['retentionPolicy'];
        if (metaRetentionFrom !== undefined) changes.retentionFrom = metaRetentionFrom;
        if (metaClosedAt !== undefined) changes.closedAt = metaClosedAt ? new Date(metaClosedAt) : null;
        if (metaClosureHistory !== undefined) changes.closureHistory = metaClosureHistory;
        if (metaEvaluationModel !== undefined) changes.evaluationModel = metaEvaluationModel;
        if (metaDismissed !== undefined) changes.dismissedSuggestions = metaDismissed;
        if (metaOptions !== undefined) changes.options = metaOptions;
        if (metaLegend !== undefined) changes.legend = metaLegend;

        updatedDossier = {
          ...currentDossier,
          ...changes,
        };
        dossierRepository.update(currentDossier.id, changes).catch((err) => onPersistFailure(err, 'dossier.update'));
      }
    }

    // --- ELEMENTS: incremental sync ---
    // Only the ids the observer reported are re-read: present in the Y.Doc →
    // parsed and set, absent → removed. Untouched elements keep their object
    // identity, so a single add or delete in a 10k dossier costs one parse
    // instead of 10k, and Canvas memos stay valid.
    let elements = stateElements;
    let elementsDidChange = false;
    let goneElementIds: string[] = [];
    let goneLinkIds: string[] = [];

    if (elIdsChanged.size > 0) {
      const stateMap = new Map(stateElements.map((e) => [e.id, e]));
      let changed = false;
      for (const id of elIdsChanged) {
        const ymap = elementsMap.get(id) as Y.Map<unknown> | undefined;
        if (!ymap) {
          // Counts as a change even when a local delete already removed it
          // from state: the Dexie row still has to go (see persistence below).
          stateMap.delete(id);
          changed = true;
          continue;
        }
        try {
          const updated = yMapToElement(ymap);
          if (updated.id) {
            stateMap.set(updated.id, updated);
            changed = true;
          }
        } catch (err) {
          // MissingPositionError during a partial-sync window: keep the
          // last-known element (if any) on the canvas with its valid position.
          // A new element whose position has not arrived yet is picked up by
          // the deep change that brings it.
          if (err instanceof MissingPositionError) {
            console.warn(
              '[_syncFromYDoc] Skipped position-less update for',
              id.slice(0, 8),
              '— keeping local state',
            );
          }
        }
      }
      if (structuralElChange && stateMap.size !== elementsMap.size) {
        // State drifted from the Y.Doc (an event missed before the observer
        // was attached, or a parse failure): rebuild once from the Y.Doc.
        rebuildElementsFromYDoc(elementsMap, stateMap);
        changed = true;
      }
      if (changed) {
        // New ids land at the end of the map: put them back in canonical order
        elements = inCanonicalOrder(Array.from(stateMap.values()));
        elementsDidChange = true;
        goneElementIds = selectedGone('element', stateMap);
      }
    }

    // --- LINKS: incremental sync (same rules as elements) ---
    let links = stateLinks;
    let linksDidChange = false;

    if (lkIdsChanged.size > 0) {
      const stateMap = new Map(stateLinks.map((l) => [l.id, l]));
      let changed = false;
      for (const id of lkIdsChanged) {
        const ymap = linksMap.get(id) as Y.Map<unknown> | undefined;
        if (!ymap) {
          // Counts as a change even when a local delete already removed it
          // from state: the Dexie row still has to go (see persistence below).
          stateMap.delete(id);
          changed = true;
          continue;
        }
        try {
          const updated = yMapToLink(ymap);
          if (updated.id) {
            stateMap.set(updated.id, updated);
            changed = true;
          }
        } catch (err) { warnSkippedEntry('link', id, err); }
      }
      if (structuralLkChange && stateMap.size !== linksMap.size) {
        stateMap.clear();
        linksMap.forEach((ymap, key) => {
          try {
            const link = yMapToLink(ymap as Y.Map<unknown>);
            if (link.id) stateMap.set(link.id, link);
          } catch (err) { warnSkippedEntry('link', key, err); }
        });
        changed = true;
      }
      if (changed) {
        links = inCanonicalOrder(Array.from(stateMap.values()));
        linksDidChange = true;
        goneLinkIds = selectedGone('link', stateMap);
      }
    }
    // Deleted by a collaborator (or a rebuild): nothing gone stays selected
    if (goneElementIds.length > 0 || goneLinkIds.length > 0) useSelectionStore.getState().forget(goneElementIds, goneLinkIds);

    // --- COMMENTS: only process when observer detected changes ---
    let comments = stateComments;
    let commentsDidChange = false;

    if (commentsNeedSync) {
      const commentsById = new Map<string, Comment>();
      commentsMap.forEach((ymap, key) => {
        try {
          const comment = yMapToComment(ymap as Y.Map<unknown>);
          if (comment.id) commentsById.set(comment.id, comment);
        } catch (err) { warnSkippedEntry('comment', key, err); }
      });
      const newComments = Array.from(commentsById.values());
      commentsDidChange = newComments.length !== stateComments.length ||
        newComments.some((c) => {
          const sc = stateComments.find(sc => sc.id === c.id);
          return !sc || sc.content !== c.content || sc.resolved !== c.resolved;
        });
      if (commentsDidChange) {
        comments = newComments;
      }
    }

    // --- TABS: incremental sync ---
    // Tabs sync goes directly to tabStore (separate Zustand store)
    if (tabsNeedSync) {
      const remoteTabs: import('../types').CanvasTab[] = [];
      if (structuralTbChange) {
        // Structural change (tab added/removed) → full rebuild
        tabsMap.forEach((ymap, key) => {
          try {
            const tab = yMapToTab(ymap as Y.Map<unknown>);
            if (tab.id) remoteTabs.push(tab);
          } catch (err) { warnSkippedEntry('tab', key, err); }
        });
      } else if (tabIdsChanged.size > 0) {
        // Incremental: re-parse only changed tabs, merge with existing
        const existingTabs = useTabStore.getState().tabs;
        const tabMap = new Map(existingTabs.map(t => [t.id, t]));
        for (const id of tabIdsChanged) {
          const ymap = tabsMap.get(id) as Y.Map<unknown> | undefined;
          if (ymap) {
            try {
              const updated = yMapToTab(ymap);
              if (updated.id) tabMap.set(updated.id, updated);
            } catch (err) { warnSkippedEntry('tab', id, err); }
          }
        }
        remoteTabs.push(...tabMap.values());
      }
      if (remoteTabs.length > 0 || structuralTbChange) {
        useTabStore.getState()._syncTabsFromYDoc(remoteTabs);
        // Persist to Dexie
        tabRepository.bulkUpsert(remoteTabs).catch((err) => onPersistFailure(err, 'tab.bulkUpsert'));
      }
    }

    // Skip state update entirely if nothing changed
    if (!elementsDidChange && !linksDidChange && !commentsDidChange &&
        updatedDossier === currentDossier && !assetsNeedSync) {
      return;
    }

    // --- ASSETS: register/observe newly-appeared asset maps ---
    // processAssetMap is idempotent: it will skip assets already being observed
    // or already saved. Chunks that arrive later are picked up by the observer
    // registered here.
    if (assetsNeedSync) {
      const currentAssetIds = new Set(currentAssets.map((a) => a.id));
      assetsMap.forEach((ymap, key) => {
        try {
          const map = ymap as Y.Map<unknown>;
          const assetId = map.get('id') as string;
          if (!assetId || currentAssetIds.has(assetId)) return;
          const addSaved = (saved: Asset) => {
            set((state) => ({
              assets: state.assets.some((a) => a.id === saved.id)
                ? state.assets
                : [...state.assets, saved],
            }));
          };
          // An asset already complete when first seen (a single chunk: any file
          // under 512 KB) is saved right away and returned, not passed to the
          // late-save callback: it must reach the state too.
          processAssetMap(map, currentDossier.id, addSaved)
            .then((saved) => { if (saved) addSaved(saved); })
            .catch((err) => onPersistFailure(err, 'asset.process'));
        } catch (err) { warnSkippedEntry('asset', key, err); }
      });
    }

    set({
      currentDossier: updatedDossier,
      elements,
      links,
      comments,
    });

    // Persist to IndexedDB — only the rows that changed. Rows that left the
    // Y.Doc are deleted too: left in Dexie, they would resurrect on the next
    // loadDossier if the Y.Doc happened to be empty (e.g. last element
    // deleted via collab) and migration kicked in.
    const dossierId = currentDossier.id;
    const dbPromises: Promise<unknown>[] = [];
    if (elementsDidChange) {
      const changedEls = elements.filter((el) => elIdsChanged.has(el.id));
      if (changedEls.length > 0) {
        dbPromises.push(elementRepository.bulkUpsert(changedEls.map((el) => ({ ...el, dossierId }))));
      }
      if (structuralElChange) {
        const deletedIds = Array.from(elIdsChanged).filter((id) => !elementsMap.has(id));
        if (deletedIds.length > 0) {
          dbPromises.push(elementRepository.deleteMany(dossierId as DossierId, deletedIds));
        }
      }
    }
    if (linksDidChange) {
      const changedLks = links.filter((lk) => lkIdsChanged.has(lk.id));
      if (changedLks.length > 0) {
        dbPromises.push(linkRepository.bulkUpsert(changedLks.map((lk) => ({ ...lk, dossierId }))));
      }
      if (structuralLkChange) {
        const deletedIds = Array.from(lkIdsChanged).filter((id) => !linksMap.has(id));
        if (deletedIds.length > 0) {
          dbPromises.push(linkRepository.deleteMany(dossierId as DossierId, deletedIds));
        }
      }
    }
    if (dbPromises.length > 0) {
      Promise.all(dbPromises).catch((err) => onPersistFailure(err, 'sync.bulkUpsert'));
    }
  },
}));

// Keep the shared write lock (checked by the other stores) in step with the open dossier
useDossierStore.subscribe((state) => setOpenDossierLock(lockReasonOf(state)));

// Events emitted outside this store (exports…) are attached to the open dossier
setCurrentDossierIdGetter(() => useDossierStore.getState().currentDossier?.id ?? null);

// ============================================================================
// FILES DOCUMENT AND REQUESTS FROM THE PHONE (filesSync.ts, assetRequests.ts)
// ============================================================================

function addSavedAsset(saved: Asset): void {
  useDossierStore.setState((state) => ({
    assets: state.assets.some((a) => a.id === saved.id) ? state.assets : [...state.assets, saved],
  }));
}

let unwatchFiles: (() => void) | null = null;

/**
 * Files reach this computer through the files document as they did through
 * the main one: each entry is saved to OPFS once all its chunks are there.
 */
function watchFilesDocument(): void {
  unwatchFiles?.();
  unwatchFiles = null;
  const files = syncService.getFilesDoc();
  if (!files) return;
  const assetsMap = getYMaps(files).assets;
  const take = (map: Y.Map<unknown> | undefined) => {
    const dossier = useDossierStore.getState().currentDossier;
    const id = map?.get('id');
    if (!map || !dossier || typeof id !== 'string') return;
    if (useDossierStore.getState().assets.some((a) => a.id === id)) return;
    processAssetMap(map, dossier.id, addSavedAsset)
      .then((saved) => { if (saved) addSavedAsset(saved); })
      .catch((err) => onPersistFailure(err, 'asset.process'));
  };
  assetsMap.forEach((map) => take(map as Y.Map<unknown>));
  const observer = (event: Y.YMapEvent<Y.Map<unknown>>) => {
    for (const key of event.keysChanged) take(assetsMap.get(key) as Y.Map<unknown> | undefined);
  };
  assetsMap.observe(observer);
  unwatchFiles = () => assetsMap.unobserve(observer);
}
syncService.onFilesChange(watchFilesDocument);
// The files document can open before the dossier is in the store: watched again once it is
useDossierStore.subscribe((state, previous) => {
  if (state.currentDossier?.id !== previous.currentDossier?.id) watchFilesDocument();
});

/** Files whose missing thumbnail was tried (made, or that failed: not tried again) */
const thumbnailTried = new Set<string>();
let thumbnailRepairing = false;
/**
 * The thumbnails a decoder lent by a plugin can make (a HEIC imported with a
 * dossier, or added before the plugin gave one): made once the dossier is
 * open and the decoder lent, one file at a time, and shown at once.
 */
async function repairThumbnails(): Promise<void> {
  if (thumbnailRepairing) return;
  thumbnailRepairing = true;
  try {
    for (;;) {
      const asset = useDossierStore.getState().assets.find((a) =>
        !a.thumbnailDataUrl && !thumbnailTried.has(a.id) && imageDecoderFor(a.mimeType, a.filename));
      if (!asset) return;
      thumbnailTried.add(asset.id);
      try {
        const thumbnailDataUrl = await fileService.makeMissingThumbnail(asset);
        if (thumbnailDataUrl) {
          useDossierStore.setState((state) => ({
            assets: state.assets.map((a) => (a.id === asset.id ? { ...a, thumbnailDataUrl } : a)),
          }));
        }
      } catch (error) {
        console.warn('[thumbnails] could not make the missing thumbnail:', error);
      }
    }
  } finally {
    thumbnailRepairing = false;
  }
}
useDossierStore.subscribe((state, previous) => {
  if (state.assets !== previous.assets) void repairThumbnails();
});
onImageDecoderAdded(() => { void repairThumbnails(); });

/** Requests being answered, so a repeated one is not sent twice at once */
const answering = new Set<string>();
/** Data waiting in the socket past which sending pauses */
const ANSWER_QUEUE_LIMIT = 4 * 1024 * 1024;

/** Sends an attachment's bytes to the phone that asked, in chunks, paced */
async function answerAssetRequest(request: AssetRequest): Promise<void> {
  const key = `${request.replyTo}:${request.assetId}`;
  if (answering.has(key)) return;
  answering.add(key);
  try {
    const asset = useDossierStore.getState().assets.find((a) => a.id === request.assetId);
    if (!asset) {
      await syncService.sendToClient(request.replyTo, encodeMissing(request.assetId));
      return;
    }
    const bytes = new Uint8Array(await (await fileService.getAssetFile(asset)).arrayBuffer());
    const total = Math.max(1, Math.ceil(bytes.length / ASSET_CHUNK_SIZE));
    for (let index = 0; index < total; index++) {
      while (syncService.sendQueueBytes() > ANSWER_QUEUE_LIMIT) await new Promise((r) => setTimeout(r, 50));
      const chunk = bytes.subarray(index * ASSET_CHUNK_SIZE, (index + 1) * ASSET_CHUNK_SIZE);
      if (!(await syncService.sendToClient(request.replyTo, encodeChunk({ assetId: asset.id, index, total, bytes: chunk })))) return;
      await new Promise((r) => setTimeout(r, ASSET_CHUNK_SEND_DELAY_MS));
    }
  } catch (err) {
    console.warn('[Sync] attachment not sent to the phone:', err);
  } finally {
    answering.delete(key);
  }
}

syncService.setMessageHandler(MSG_ASSET_REQUEST, (decoder) => {
  const request = decodeRequest(decoder);
  if (isFresh(request)) void answerAssetRequest(request);
});
