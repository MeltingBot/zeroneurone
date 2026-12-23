import React from 'react';
import ReactDOM from 'react-dom';
import * as jsxRuntime from 'react/jsx-runtime';
import Dexie from 'dexie';
import { icons } from 'lucide-react';
import { registerPlugin, registerPlugins, unregisterPlugin, isPluginDisabled } from './pluginRegistry';
import { provideService, getService, subscribeToServices, getServicesVersion, useService, scopedPluginServices, type ServiceHandle } from './pluginServices';
import { db } from '../db/database';
import { storage, TABLE_NAMES } from '../db/storage';
import i18n from '../i18n';

// Expose React, ReactDOM, JSX runtime, and Dexie globally for pre-compiled
// external plugins. Plugins loaded via Blob URL can't resolve bare specifiers
// like `import { useState } from 'react'`. Setting globals lets plugin
// bundlers use `external: ['react', 'react-dom', 'dexie']` with a globals shim.
Object.assign(globalThis, {
  React,
  ReactDOM,
  __ZN_JSX_RUNTIME: jsxRuntime,
  __ZN_DEXIE: Dexie,
});

// Shim process.env for plugins that reference process.env.NODE_ENV
// (common in bundles that didn't inline this at build time)
if (!Reflect.get(globalThis, 'process')) {
  Object.assign(globalThis, { process: { env: { NODE_ENV: 'production' } } });
}

// ─── Stores ────────────────────────────────────────────────────
import { useDossierStore as _useDossierStore } from '../stores/dossierStore';

// Wrap useDossierStore to add legacy aliases for plugins (investigation → dossier)
type DossierStoreState = ReturnType<typeof _useDossierStore.getState>;
type LegacyDossierState = DossierStoreState & { currentInvestigation: DossierStoreState['currentDossier'] };
interface LegacyDossierStore {
  (): LegacyDossierState;
  <U>(selector: (state: DossierStoreState) => U): U;
  getState: () => LegacyDossierState;
  setState: typeof _useDossierStore.setState;
  subscribe: typeof _useDossierStore.subscribe;
}
const withLegacyAlias = (state: DossierStoreState): LegacyDossierState => ({ ...state, currentInvestigation: state.currentDossier });
const useDossierStore = Object.assign(
  (selector?: (state: DossierStoreState) => unknown) => {
    const state = selector ? _useDossierStore(selector) : _useDossierStore();
    if (!selector && state && typeof state === 'object') {
      return withLegacyAlias(state as DossierStoreState);
    }
    return state;
  },
  {
    getState: () => withLegacyAlias(_useDossierStore.getState()),
    setState: _useDossierStore.setState,
    subscribe: _useDossierStore.subscribe,
  }
) as LegacyDossierStore;
import { useSelectionStore } from '../stores/selectionStore';
import { useViewStore } from '../stores/viewStore';
import { useReportStore } from '../stores/reportStore';
import { useInsightsStore } from '../stores/insightsStore';
import { useQueryStore } from '../stores/queryStore';
import { getFilterOutcome } from '../hooks/useFilterOutcome';
import { parseQueryText, evaluateQueryText, evaluateQueryTextAsync, queryVocabulary } from './queryEngine';
import { getLocalUser, getRemoteUsers, isShared, getPresence, onPresenceChange } from './presence';
import { useTagSetStore } from '../stores/tagSetStore';
import { useTabStore } from '../stores/tabStore';
import { useHistoryStore } from '../stores/historyStore';
import { useUIStore } from '../stores/uiStore';

// ─── Repositories ──────────────────────────────────────────────
import { pluginElementRepository, pluginLinkRepository } from './legacyRepositories';
import { pluginStorage } from './pluginStorage';
import { pluginDataLake, DATALAKE_CONTRACT } from './pluginDataLake';
import { dossierRepository } from '../db/repositories/dossierRepository';

// ─── Services & utils ──────────────────────────────────────────
import { fileService } from '../services/fileService';
import { exportService } from '../services/exportService';
import { importService } from '../services/importService';
import { loadDossierSnapshot } from '../services/dossierSnapshot';
import { generateUUID } from '../utils';

// ─── Encryption ────────────────────────────────────────────────
import { useEncryptionStore } from '../stores/encryptionStore';
import { createEncryptionMiddlewareForDexie, decryptObject } from '../services/encryption/dexieEncryptionMiddleware';
import { encryptOpfsBuffer, decryptOpfsBuffer } from '../services/encryption/opfsEncryption';

// ─── Event bus ─────────────────────────────────────────────────
import { onPluginEvent, onAnyPluginEvent, emitFromPlugin, emitImported } from './pluginEventBus';
import { assertNoPluginLock, refuseWrite, setPluginWriteLock, getPluginWriteLock } from '../utils/dossierLock';
import { askImportMove, openGeoPicker, showLocation, showPdf } from './pluginUi';
import { registerImageDecoder } from './imageDecoders';

// ─── Shared plugin data (Y.js) ─────────────────────────────────
import {
  shareKeys,
  isSharedKey,
  onRemoteChange,
  setSharedValue,
  removeSharedValue,
  type PluginDataRemoteChange,
} from '../services/yjs/pluginDataSync';
import { appPath } from '../utils/basePath';

// ─── Navigation ────────────────────────────────────────────────
// react-router navigate function is set at runtime by NavigateRef in App.tsx
type NavigateFn = (path: string) => void;
let _navigate: NavigateFn | null = null;

/** Called from App.tsx to inject the react-router navigate function. */
export function setPluginNavigate(fn: NavigateFn): void {
  _navigate = fn;
}

// ─── Before-disable callbacks ──────────────────────────────────
// Registre des callbacks "avant désactivation du chiffrement".
// Fermé — non exposé dans pluginAPI, consommé uniquement par migrationService.
const _beforeDisableCallbacks = new Set<(dek: Uint8Array | null) => Promise<void>>();

/**
 * Exécute tous les hooks onBeforeDisable enregistrés par les plugins.
 * Appelé par disableEncryption() avant window.location.reload().
 * La DEK est passée explicitement pour éviter une race condition avec le store.
 * Promise.allSettled garantit qu'un plugin qui plante ne bloque pas les autres.
 */
export async function runBeforeDisableHooks(dek: Uint8Array | null): Promise<void> {
  await Promise.allSettled([..._beforeDisableCallbacks].map(cb => cb(dek)));
}

// ─── Global pluginData sentinel ────────────────────────────────
const GLOBAL_DOSSIER_ID = '__global__';

// ─── Replacing a dossier's content (importDossier, replace) ───
/**
 * Empties a dossier but keeps its shell (same ID): graph, DataLake, media,
 * plugin data and the files noted as imported. Its base first: held by
 * another tab, this throws before anything is deleted.
 */
async function emptyDossierContent(dossierId: string): Promise<void> {
  await storage().dossier(dossierId).clear();
  // Its DataLake too: a replacing import restores the archive's, not a mix
  // (restoreMassFromZip skips the collections already present)
  const [{ dropDossierMass }, { forgetDossierLake }, { clearImportedFiles }] = await Promise.all([
    import('../services/massArchive'), import('../services/dataLakeForget'), import('../services/importedFiles'),
  ]);
  if ((await dropDossierMass(dossierId)) > 0) forgetDossierLake(dossierId);
  await fileService.deleteDossierAssets(dossierId);
  await db.pluginData.where({ dossierId }).delete();
  await clearImportedFiles(dossierId);
}

// ─── Dexie for plugins ─────────────────────────────────────────
const dossierTables = new Set<string>(TABLE_NAMES);
const warnedTables = new Set<string>();

/**
 * The Dexie instance plugins receive. A dossier moved to NeuroneDB keeps its
 * own rows in its base: read here, its tables hold nothing of it, without
 * error. The first read of each says so in the console. Everything else is
 * Dexie's own (its methods called on the proxy reach the instance).
 */
const pluginDb: typeof db = new Proxy(db, {
  get(target, prop, receiver) {
    if (typeof prop === 'string' && dossierTables.has(prop) && !warnedTables.has(prop)) {
      warnedTables.add(prop);
      console.warn(`[ZN] api.db.${prop}: the rows of a dossier moved to NeuroneDB are in its base, not in this table; read them through api.storage`);
    }
    return Reflect.get(target, prop, receiver);
  },
});

/**
 * API surface exposed to external plugins loaded from /plugins/.
 *
 * External plugins are ES modules that export a `register(api)` function.
 * The `api` argument is this object — it provides everything a plugin
 * needs without importing from ZN source code.
 */
export const pluginAPI = {
  // ─── Plugin registration ────────────────────────────────────
  registerPlugin,
  registerPlugins,
  unregisterPlugin,
  isPluginDisabled,

  // ─── Host version and capabilities ──────────────────────────
  /** ZeroNeurone version (semver) */
  version: __APP_VERSION__,
  /** Path the app is served under ('/' or e.g. '/Zeroneurone/'), with trailing slash.
   *  Prefix it to any URL of the app's own files (plugins/, ...). */
  basePath: import.meta.env.BASE_URL,
  /** Capabilities a plugin can test before relying on them */
  features: {
    /** Source fields render `[label](https://…)` and `[label](asset:<sha256 prefix>)` as links */
    sourceLinks: true,
    /** Slot `source:scheme`: a plugin makes its own `[label](scheme:value)` links clickable */
    sourceSchemes: true,
    /** `locate` of a `source:scheme` registration: exports link to the file and page */
    sourceSchemeLocate: true,
    /** pluginData.shareKeys / list / onRemoteChange: keys shared with collaborators through the dossier's Y.Doc */
    sharedPluginData: true,
    /** pluginServices: a plugin offers a named service, another one uses it when it is there */
    pluginServices: true,
    /** filterOutcome(): what the views show, kept by the filters and the query */
    filterOutcome: true,
    /** query.parse / evaluate / vocabulary: ZNQuery without touching the query panel or the canvas */
    queryEngine: true,
    /** query.evaluateAsync (ZN 2.97+); MATCHES runs in linear time: a pattern with back references or lookaround is a parse error */
    queryRegexGuard: true,
    /** collab.*: who is in the shared dossier, read-only */
    presence: true,
    /** Slot `synthesis:parts`: a plugin adds its own parts to the synthesis */
    synthesisParts: true,
    /** api.datalake: rows written into and read from a dossier's DataLake; the number is the contract version */
    datalake: DATALAKE_CONTRACT,
    /** services.importDossier({ replace: true }) replaces the dossier's DataLake too, with the archive's (ZN 3.0+) */
    importReplacesDataLake: true,
  },

  // ─── What the views show (filters + query) ──────────────────
  /**
   * Elements the views show: kept by the filters panel and by the query
   * applied on the canvas, counted as the filters and query panels count
   * them. `shownIds.length < total` when something narrows the views; an
   * open canvas tab does too: `total` counts the whole dossier (elements not
   * hidden by hand), `shownIds` the tab members kept.
   */
  filterOutcome(): { total: number; shownIds: string[]; filterCount: number; queryCount: number | null } {
    const { shownIds, filterCount, queryCount } = getFilterOutcome();
    const { hiddenElementIds } = useViewStore.getState();
    let total = 0;
    for (const el of _useDossierStore.getState().elements) if (!hiddenElementIds.has(el.id)) total++;
    return { total, shownIds, filterCount, queryCount };
  },

  // ─── ZNQuery engine (read-only) ──────────────────────────────
  /**
   * Parse and evaluate a ZNQuery text on the open dossier. Nothing changes:
   * not the query panel, the canvas, the query history, nor `query:executed`.
   */
  query: {
    parse: (text: string) => parseQueryText(text),
    /** `within`: keep those elements and the links between two of them */
    evaluate(text: string, options?: { within?: Iterable<string> }) {
      const { elements, links } = _useDossierStore.getState();
      return evaluateQueryText(text, elements, links, options);
    },
    /** As evaluate (MATCHES in linear time; an unsupported pattern returns { error }) */
    evaluateAsync(text: string, options?: { within?: Iterable<string> }) {
      return evaluateQueryTextAsync(text, () => {
        const { elements, links, currentDossier } = _useDossierStore.getState();
        return { elements, links, dossierId: currentDossier?.id ?? '' };
      }, options);
    },
    vocabulary: () => queryVocabulary(),
  },

  // ─── Presence (read-only) ────────────────────────────────────
  /** Who is in the shared dossier. Nothing is written nor sent to collaborators. */
  collab: {
    getLocalUser,
    getRemoteUsers,
    isShared,
    getPresence,
    onPresenceChange,
  },

  // ─── Services between plugins ───────────────────────────────
  // Raw form: the provider's id comes first. Plugins receive the scoped form
  // (createScopedPluginAPI), where it is their own id.
  pluginServices: {
    provide(owner: string, name: string, impl: { version: number }): ServiceHandle {
      return provideService(owner, name, impl);
    },
    get<T>(name: string): T | undefined {
      return getService<T>(name);
    },
    subscribe(cb: () => void): () => void {
      return subscribeToServices(cb);
    },
    getVersion(): number {
      return getServicesVersion();
    },
    /** React hook: re-renders when a service is provided, withdrawn or changed */
    use<T>(name: string): T | undefined {
      return useService<T>(name);
    },
  },

  // ─── React (same instance as the app — hooks work) ──────────
  React,

  // ─── Icons (full lucide-react icon set) ─────────────────────
  icons,

  // ─── i18n (add resource bundles, translate) ─────────────────
  i18n,

  // ─── Zustand stores ─────────────────────────────────────────
  stores: {
    useDossierStore,
    useInvestigationStore: useDossierStore, // legacy alias for plugins
    useSelectionStore,
    useViewStore,
    useReportStore,
    useInsightsStore,
    useQueryStore,
    useTagSetStore,
    useTabStore,
    useUIStore,
  },

  // ─── Database repositories ──────────────────────────────────
  // Element and link methods as plugins know them (id without its dossier: the open one)
  repositories: {
    elementRepository: pluginElementRepository,
    linkRepository: pluginLinkRepository,
    dossierRepository,
    investigationRepository: dossierRepository, // legacy alias for plugins
  },

  // ─── Dossier data (NeuroneDB, one base per dossier): read and queries ─
  storage: pluginStorage,

  // ─── DataLake (the mass of a dossier's base, read by query): rows written and read ─
  datalake: pluginDataLake,

  // ─── Dexie database instance ────────────────────────────────
  // Shared tables (dossiers, tag sets, icons…), assets and pluginData. The
  // dossiers' own tables (elements, links, views, reports, tabs, queries,
  // comments) of a dossier moved to NeuroneDB are in its base: read them
  // through `storage`; read here, they hold nothing of it (pluginDb warns).
  db: pluginDb,

  // ─── File service (OPFS asset management) ───────────────────
  fileService,

  // ─── Utilities ──────────────────────────────────────────────
  generateUUID,

  // ─── Services (export, import, navigation) ──────────────────
  services: {
    /**
     * Produce a complete ZIP snapshot of a dossier (same as manual export).
     * Resolves all data from Dexie + OPFS, calls export:hooks plugins.
     */
    async exportDossier(dossierId: string): Promise<Blob> {
      const state = _useDossierStore.getState();
      const dossier = state.dossiers.find((d) => d.id === dossierId) ?? await dossierRepository.getById(dossierId);
      if (!dossier) throw new Error(`Dossier ${dossierId} not found`);

      // The same content as the dossier export: comments, queries and views
      // included, read from the Y.Doc when the dossier is closed
      const s = await loadDossierSnapshot(dossierId);
      return exportService.exportToZip(
        dossier, s.elements, s.links, s.assets, s.report, s.tabs, s.views, s.queries, s.queryHistory, s.comments,
      );
    },

    /**
     * Import a ZIP blob into a dossier.
     * @param blob  ZIP blob (same format as manual export)
     * @param options  Import options
     * @returns  Import result with counts and errors
     */
    async importDossier(
      blob: Blob,
      options?: {
        targetDossierId?: string;
        positionOffset?: { x: number; y: number };
        suffix?: string;
        replace?: boolean;
        /**
         * The archive has a DataLake and the dossier is in the former storage: asked whether to move it
         * first. Absent: ZN asks with the question of its import window. False: the DataLake is left out
         * (warning archive.massNotMoved).
         */
        askMove?: () => Promise<boolean>;
      },
    ): Promise<{
      success: boolean;
      elementsImported: number;
      linksImported: number;
      assetsImported: number;
      errors: string[];
      warnings: string[];
      dossierId: string;
    }> {
      // If no target, create a new dossier
      assertNoPluginLock();
      let dossierId = options?.targetDossierId;
      if (dossierId && (await db.dossiers.get(dossierId))?.closedAt) refuseWrite('closed');
      if (!dossierId) {
        const newDossier = await dossierRepository.create(
          `Import${options?.suffix ?? ''}`,
        );
        dossierId = newDossier.id;
      }
      const target = dossierId;
      // Replacing: the content goes, the dossier shell (same ID) stays, once the archive is checked
      const emptyFirst = options?.targetDossierId && options.replace ? () => emptyDossierContent(target) : undefined;
      const file = new File([blob], 'import.zip', { type: 'application/zip' });
      // As an import from ZN's window: the move asked, unless the plugin asks itself
      const askMove = options?.askMove ?? askImportMove;
      const result = await importService.importFromZip(file, dossierId, options?.positionOffset, undefined, undefined, askMove, emptyFirst);
      if (result.success) {
        emitImported(dossierId, 'zip', !!options?.targetDossierId,
          { elements: result.elementsImported, links: result.linksImported, assets: result.assetsImported }, 'plugin');
      }
      return { ...result, dossierId };
    },

    /**
     * Import JSON content into a dossier.
     * Accepts ZeroNeurone native format and auto-detects other supported
     * formats (OSINT Industries, PredicaGraph, Excalidraw, STIX2, etc.).
     *
     * @param jsonString  Raw JSON string to import
     * @param targetDossierId  Dossier to import into
     * @param positionOffset  Optional offset for imported element positions
     */
    async importJSON(
      jsonString: string,
      targetDossierId: string,
    ): Promise<{
      success: boolean;
      elementsImported: number;
      linksImported: number;
      assetsImported: number;
      errors: string[];
      warnings: string[];
    }> {
      assertNoPluginLock();
      if ((await db.dossiers.get(targetDossierId))?.closedAt) refuseWrite('closed');
      const result = await importService.importFromJSON(jsonString, targetDossierId);
      if (result.success) {
        emitImported(targetDossierId, 'json', true,
          { elements: result.elementsImported, links: result.linksImported, assets: result.assetsImported }, 'plugin');
      }
      return result;
    },

    /**
     * Navigate to a route within ZeroNeurone.
     * Common routes: '/' (home), '/dossier/:id' (open dossier).
     */
    navigateTo(path: string): void {
      if (!path.startsWith('/')) {
        console.warn(`[Plugin] navigateTo refused non-relative path: "${path}"`);
        return;
      }
      if (_navigate) {
        _navigate(path);
      } else {
        window.location.href = appPath(path);
      }
    },
  },

  // ─── Write lock (suspend every write until lifted) ──────────
  writeLock: {
    /** Replaced in the scoped API, which knows the plugin id */
    set: (_reason: string): void => {
      console.warn('[Plugin] writeLock.set needs the scoped plugin API');
    },
    clear: (): void => {
      console.warn('[Plugin] writeLock.clear needs the scoped plugin API');
    },
    /** Reason of the current lock (any plugin), or null */
    current: getPluginWriteLock,
  },

  // ─── Event bus (subscribe to data changes) ──────────────────
  events: {
    /** Subscribe to one event type (see PluginEventType). Returns an unsubscribe function. */
    on: onPluginEvent,
    /** Subscribe to every event, core and plugin ones. */
    onAny: onAnyPluginEvent,
    /** Replaced in the scoped API, which knows the plugin id */
    emit: (type: string, _dossierId: string, _meta?: Record<string, unknown>, _entityId?: string): void => {
      console.warn(`[Plugin event bus] events.emit("${type}") needs the scoped plugin API`);
    },
  },

  // ─── Toast / Notifications ──────────────────────────────────
  toast: {
    success(message: string, options?: { duration?: number; id?: string }): string {
      return useUIStore.getState().showToast('success', message, options?.duration);
    },
    error(message: string, options?: { duration?: number; id?: string }): string {
      return useUIStore.getState().showToast('error', message, options?.duration ?? 0);
    },
    warning(message: string, options?: { duration?: number; id?: string }): string {
      return useUIStore.getState().showToast('warning', message, options?.duration);
    },
    info(message: string, options?: { duration?: number; id?: string }): string {
      return useUIStore.getState().showToast('info', message, options?.duration);
    },
    dismiss(id: string): void {
      useUIStore.getState().dismissToast(id);
    },
  },

  // ─── Undo history ───────────────────────────────────────────
  history: {
    /**
     * Records as one undoable step what a plugin just created on the graph
     * (elements with their files, links): Ctrl+Z removes them, Ctrl+Y puts
     * them back, as for an element made on the canvas. Ids not found are
     * left out; nothing found, nothing recorded.
     */
    recordCreation(elementIds: readonly string[], linkIds: readonly string[] = []): void {
      const s = _useDossierStore.getState();
      const wanted = new Set(elementIds);
      const wantedLinks = new Set(linkIds);
      const elements = s.elements.filter((e) => wanted.has(e.id));
      const links = s.links.filter((l) => wantedLinks.has(l.id));
      if (elements.length === 0 && links.length === 0) return;
      useHistoryStore.getState().pushAction({
        type: 'create-elements',
        undo: {},
        redo: {
          elements,
          links,
          ...(elements.length > 0 ? { elementIds: elements.map((e) => e.id) } : {}),
          linkIds: links.map((l) => l.id),
        },
      });
    },
    /**
     * Records as one undoable step a change a plugin just made to an element
     * (events, properties…): Ctrl+Z writes `before` back, Ctrl+Y `after`.
     * Unknown element, nothing recorded.
     */
    recordUpdate(elementId: string, before: Record<string, unknown>, after: Record<string, unknown>): void {
      if (!_useDossierStore.getState().elements.some((e) => e.id === elementId)) return;
      useHistoryStore.getState().pushAction({
        type: 'update-element',
        undo: { elementId, changes: before as never },
        redo: { elementId, changes: after as never },
      });
    },
  },

  // ─── ZN components opened by plugins ────────────────────────
  ui: {
    /**
     * Opens ZN's map picker (map tiles and address search are ZN's own).
     * Resolves with the chosen point, or null when cancelled.
     */
    openGeoPicker,
    /** Shows one point on ZN's map, read only. Resolves when the dialog closes. */
    showLocation,
    /** Shows a PDF in ZN's pdf.js viewer. Resolves when the dialog closes. */
    showPdf,
    /** Lends a decoder for images the browser cannot draw (HEIC…) to ZN's file preview. */
    registerImageDecoder,
  },

  // ─── Chiffrement at-rest (partage de la DEK avec les plugins) ──
  encryption: {
    /**
     * Applique le middleware de chiffrement ZN sur une instance Dexie externe.
     * Si le chiffrement n'est pas actif ou la DEK absente (session verrouillée),
     * l'appel est un no-op.
     *
     * La DEK ne transite pas : elle est encapsulée dans la closure du middleware.
     *
     * @param dexieInstance  Instance Dexie du plugin
     * @param tables         Noms des tables à chiffrer
     */
    applyToDatabase(dexieInstance: Dexie, tables: string[]): void {
      const dek = useEncryptionStore.getState().dek;
      if (!dek) return;
      dexieInstance.close({ disableAutoOpen: false });
      dexieInstance.use(createEncryptionMiddlewareForDexie(dek, new Set(tables)));
    },

    /**
     * S'abonne à l'événement "chiffrement prêt" (DEK disponible après unlock,
     * ou démarrage sans chiffrement).
     * Le callback est appelé immédiatement si la DEK est déjà disponible.
     *
     * @returns  Fonction de désinscription
     */
    onReady(cb: () => void): () => void {
      const state = useEncryptionStore.getState();
      // Déjà prêt : DEK présente ou chiffrement désactivé
      if (state.dek !== null || !state.isEnabled) {
        cb();
      }
      let prevDek = state.dek;
      let prevEnabled = state.isEnabled;
      return useEncryptionStore.subscribe((s) => {
        // Transition vers "prêt" : DEK vient d'être définie, ou chiffrement désactivé
        const nowReady = s.dek !== null || !s.isEnabled;
        const wasReady = prevDek !== null || !prevEnabled;
        if (nowReady && !wasReady) cb();
        prevDek = s.dek;
        prevEnabled = s.isEnabled;
      });
    },

    /**
     * S'abonne à l'événement "session verrouillée" (DEK effacée).
     *
     * @returns  Fonction de désinscription
     */
    onLock(cb: () => void): () => void {
      let prevDek = useEncryptionStore.getState().dek;
      return useEncryptionStore.subscribe((s) => {
        if (prevDek !== null && s.dek === null) cb();
        prevDek = s.dek;
      });
    },

    /** Vrai si le chiffrement at-rest est activé dans ZeroNeurone. */
    isEnabled(): boolean {
      return useEncryptionStore.getState().isEnabled;
    },

    /** Vrai si la DEK est déverrouillée (disponible en mémoire). */
    isUnlocked(): boolean {
      return useEncryptionStore.getState().dek !== null;
    },

    /**
     * Chiffre un ArrayBuffer avec la DEK de ZN (AES-256-GCM).
     * Format de sortie : [magic 0xE3E3] [iv 12 bytes] [ciphertext].
     * Rejette si la session est verrouillée.
     */
    async encrypt(plaintext: ArrayBuffer): Promise<ArrayBuffer> {
      const dek = useEncryptionStore.getState().dek;
      if (!dek) throw new Error('Encryption session is locked — DEK not available');
      return encryptOpfsBuffer(dek, plaintext);
    },

    /**
     * Déchiffre un ArrayBuffer produit par encrypt().
     * Rejette si la session est verrouillée.
     */
    async decrypt(ciphertext: ArrayBuffer): Promise<ArrayBuffer> {
      const dek = useEncryptionStore.getState().dek;
      if (!dek) throw new Error('Encryption session is locked — DEK not available');
      return decryptOpfsBuffer(dek, ciphertext);
    },

    /**
     * Returns encryption metadata needed for offline backup recovery.
     * All fields are already encrypted or non-secret:
     *   - salt: not secret (needed for PBKDF2 derivation)
     *   - encryptedDEK: encrypted with KEK (requires master password to decrypt)
     *   - dekIV: not secret (nonce for AES-GCM)
     *   - version: determines PBKDF2 iteration count
     *
     * Returns null if encryption is not enabled or metadata is unavailable.
     */
    async getRecoveryMeta(): Promise<{
      salt: string;
      encryptedDEK: string;
      dekIV: string;
      version: number;
    } | null> {
      if (!useEncryptionStore.getState().isEnabled) return null;
      try {
        const meta = await db._encryptionMeta.get('main');
        if (!meta) return null;

        const toBase64 = (buf: ArrayBuffer) => {
          const bytes = new Uint8Array(buf);
          let binary = '';
          for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
          return btoa(binary);
        };

        return {
          salt: toBase64(meta.salt),
          encryptedDEK: toBase64(meta.encryptedDEK),
          dekIV: toBase64(meta.dekIV),
          version: meta.version,
        };
      } catch {
        return null;
      }
    },

    /**
     * S'abonne à l'événement "désactivation imminente du chiffrement".
     * Le callback est awaité par ZN avant window.location.reload().
     * Permet aux plugins de déchiffrer leurs données avant redémarrage.
     *
     * @param cb  Callback async — doit se terminer raisonnablement vite
     * @returns   Fonction de désinscription
     */
    onBeforeDisable(cb: (decryptRecord: (record: unknown) => unknown) => Promise<void>): () => void {
      const wrappedCb = async (dek: Uint8Array | null) => {
        const decryptFn = dek
          ? (record: unknown) => decryptObject(record as Record<string, unknown>, dek)
          : (record: unknown) => record;
        await cb(decryptFn);
      };
      _beforeDisableCallbacks.add(wrappedCb);
      return () => { _beforeDisableCallbacks.delete(wrappedCb); };
    },
  },

  // ─── Plugin data persistence (IndexedDB) ────────────────────
  pluginData: {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- public plugin API: plugins read the value as their own type
    async get(pluginId: string, dossierId: string, key: string): Promise<any> {
      // PK uses investigationId (legacy), so query with it
      const row = await db.pluginData.get({ pluginId, investigationId: dossierId, key });
      return row?.deleted ? undefined : row?.value;
    },

    async set(pluginId: string, dossierId: string, key: string, value: unknown): Promise<void> {
      if (isSharedKey(pluginId, key)) return setSharedValue(pluginId, dossierId, key, value);
      // Must include investigationId for compound PK + dossierId for index
      await db.pluginData.put({ pluginId, investigationId: dossierId, dossierId, key, value });
    },

    async remove(pluginId: string, dossierId: string, key: string): Promise<void> {
      if (isSharedKey(pluginId, key)) return removeSharedValue(pluginId, dossierId, key);
      await db.pluginData
        .where({ pluginId, investigationId: dossierId, key })
        .delete();
    },

    /** Entries of a dossier whose key starts with `prefix`. */
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- public plugin API: plugins read the value as their own type
    async list(pluginId: string, dossierId: string, prefix: string): Promise<{ key: string; value: any }[]> {
      const rows = await db.pluginData
        .where('[pluginId+investigationId+key]')
        .between([pluginId, dossierId, prefix], [pluginId, dossierId, prefix + '\uffff'], true, true)
        .toArray();
      return rows.filter((row) => !row.deleted).map((row) => ({ key: row.key, value: row.value }));
    },

    /**
     * Declares key prefixes shared with the dossier's collaborators: `set` and
     * `remove` on those keys also go through the Y.Doc. Values must be JSON.
     * Call it at registration. Other keys stay on this workstation.
     */
    shareKeys(pluginId: string, prefixes: string[]): void {
      shareKeys(pluginId, prefixes);
    },

    /** Called when a collaborator changed one of the plugin's shared keys (Dexie is already updated). */
    onRemoteChange(pluginId: string, cb: (change: PluginDataRemoteChange) => void): () => void {
      return onRemoteChange(pluginId, cb);
    },

    // ─── Global data (not tied to any dossier) ────────────────
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- public plugin API: plugins read the value as their own type
    async getGlobal(pluginId: string, key: string): Promise<any> {
      const row = await db.pluginData.get({ pluginId, investigationId: GLOBAL_DOSSIER_ID, key });
      return row?.value;
    },

    async setGlobal(pluginId: string, key: string, value: unknown): Promise<void> {
      await db.pluginData.put({
        pluginId,
        investigationId: GLOBAL_DOSSIER_ID,
        dossierId: GLOBAL_DOSSIER_ID,
        key,
        value,
      });
    },

    async removeGlobal(pluginId: string, key: string): Promise<void> {
      await db.pluginData
        .where({ pluginId, investigationId: GLOBAL_DOSSIER_ID, key })
        .delete();
    },
  },
};

/**
 * Create a scoped version of pluginAPI where pluginData methods
 * automatically inject the pluginId. This prevents a plugin from
 * reading/writing another plugin's data.
 *
 * Backward-compatible: if a plugin still passes pluginId as the first
 * argument (old 3-arg signature), the wrapper detects it and strips it,
 * enforcing the scoped pluginId regardless.
 */
export function createScopedPluginAPI(pluginId: string): typeof pluginAPI & { pluginId: string } {
  return {
    ...pluginAPI,
    pluginId,
    pluginServices: scopedPluginServices(pluginId),
    writeLock: {
      set: (reason: string) => setPluginWriteLock(pluginId, reason || pluginId),
      clear: () => setPluginWriteLock(pluginId, null),
      current: getPluginWriteLock,
    },
    events: {
      ...pluginAPI.events,
      emit: (type: string, dossierId: string, meta?: Record<string, unknown>, entityId?: string) =>
        emitFromPlugin(pluginId, type, dossierId, meta, entityId),
    },
    pluginData: {
      // get: new(dossierId, key) or legacy(pluginId, dossierId, key)
      async get(...args: unknown[]) {
        const [dossierId, key] = (args.length >= 3 ? args.slice(1) : args) as [string, string];
        return pluginAPI.pluginData.get(pluginId, dossierId, key);
      },
      // set: new(dossierId, key, value) or legacy(pluginId, dossierId, key, value)
      async set(...args: unknown[]): Promise<void> {
        const [dossierId, key, value] = (args.length >= 4 ? args.slice(1) : args) as [string, string, unknown];
        return pluginAPI.pluginData.set(pluginId, dossierId, key, value);
      },
      // remove: new(dossierId, key) or legacy(pluginId, dossierId, key)
      async remove(...args: unknown[]): Promise<void> {
        const [dossierId, key] = (args.length >= 3 ? args.slice(1) : args) as [string, string];
        return pluginAPI.pluginData.remove(pluginId, dossierId, key);
      },
      // list: new(dossierId, prefix) or legacy(pluginId, dossierId, prefix)
      async list(...args: unknown[]) {
        const [dossierId, prefix] = (args.length >= 3 ? args.slice(1) : args) as [string, string];
        return pluginAPI.pluginData.list(pluginId, dossierId, prefix);
      },
      // shareKeys: new(prefixes) or legacy(pluginId, prefixes)
      shareKeys(...args: unknown[]): void {
        const prefixes = args.length >= 2 ? args[1] : args[0];
        pluginAPI.pluginData.shareKeys(pluginId, Array.isArray(prefixes) ? prefixes : []);
      },
      // onRemoteChange: new(cb) or legacy(pluginId, cb)
      onRemoteChange(...args: unknown[]): () => void {
        const cb = (args.length >= 2 ? args[1] : args[0]) as (change: PluginDataRemoteChange) => void;
        return pluginAPI.pluginData.onRemoteChange(pluginId, cb);
      },
      // getGlobal: new(key) or legacy(pluginId, key)
      async getGlobal(...args: unknown[]) {
        const key = (args.length >= 2 ? args[1] : args[0]) as string;
        return pluginAPI.pluginData.getGlobal(pluginId, key);
      },
      // setGlobal: new(key, value) or legacy(pluginId, key, value)
      async setGlobal(...args: unknown[]): Promise<void> {
        const [key, value] = (args.length >= 3 ? args.slice(1) : args) as [string, unknown];
        return pluginAPI.pluginData.setGlobal(pluginId, key, value);
      },
      // removeGlobal: new(key) or legacy(pluginId, key)
      async removeGlobal(...args: unknown[]): Promise<void> {
        const key = (args.length >= 2 ? args[1] : args[0]) as string;
        return pluginAPI.pluginData.removeGlobal(pluginId, key);
      },
    },
  };
}
