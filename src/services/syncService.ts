/**
 * SyncService - Manages Y.Doc and sync providers
 *
 * Handles:
 * - Y.Doc lifecycle (create, open, close)
 * - y-indexeddb provider for local persistence
 * - y-websocket provider for collaboration through a relay server
 * - E2E encryption for data exchange
 * - Sync state management
 */

import { storage } from '../db/storage';
import type { DossierId } from '../types';
import * as Y from 'yjs';
import { WebsocketProvider } from 'y-websocket';
import { EncryptedIndexeddbPersistence } from './encryption/encryptedIndexeddbPersistence';
import * as encoding from 'lib0/encoding';
import type { SyncState } from '../types/yjs';
import { DEFAULT_SYNC_STATE } from '../types/yjs';
import { createEncryptedWebSocketClass, EncryptedWebSocket, type RelayTransport } from './encryptedWebSocket';
import { rememberedTransport, rememberTransport } from './relayTransport';
import { generateWriteAccess, isReadOnly, lockSeed, setRelayClockOffset, signedRoomId, type WriteAccess } from './writeAccess';
import { generateEncryptionKey, isValidKeyString, deriveRoomId, deriveAccessToken } from './cryptoService';
import { appUrl } from '../utils/basePath';
import { trimDecodedContent } from './yjs/trimDecoded';
import { relayCursors } from './relay/relayCursor';
import { handleRelayControl, postCheckpoint } from './relay/relayCheckpoint';
import { installChunkedSync, type ChunkedSync } from './yjs/chunkedSync';
import { sliceSupported } from './yjs/sliceState';
import { waitForInitialSync } from './yjs/waitForSync';
import type { RelayControl } from './relay/relayFrames';
import { toBase64Url } from '../utils/base64url';
import { ydocDatabaseName, deleteIdbDatabase, filesDatabaseName } from './yjs/ydocName';
import { filesRoomId, openFilesSync, type FilesSync } from './filesSync';
import type * as decoding from 'lib0/decoding';

// Y.js sync protocol message types (from y-protocols/sync)
const messageSync = 0;
const messageYjsSyncStep1 = 0;
const messageYjsUpdate = 2;

/**
 * Not connected after this long: WebSocket may be blocked on this network,
 * the HTTP fallback is tried when the relay offers it (sseSocket.ts). The
 * fallback's own wait is longer: its socket gives up opening after 10 s.
 */
const FALLBACK_AFTER_MS: Record<RelayTransport, number> = { ws: 10_000, sse: 25_000 };
/** ws → sse → ws at most per connection: never back and forth */
const MAX_TRANSPORT_SWITCHES = 2;

// Storage key for the relay server URL (historical name, kept for saved settings)
const STORAGE_KEY = 'zeroneurone-signaling-server';

/**
 * Resume cursor and checkpoints with the relay's log (relay/relayFrames.ts).
 * Off: the relay is the production one (ZN 2.95), which has no log and
 * ignores `since`. With the cursor on, a phone joining an async room counts
 * a computer that left as online (e2e mobile-companion, "presence replayed
 * from the relay buffer"); off, it does not, as in production. The log relay
 * (relay/roomlog.js) is kept on the feat/neuronedb branch.
 */
const RELAY_LOG_CURSOR = false;

const OLDER_PEER_BLOCKED ='Rien n\'a été reçu des collaborateurs connectés. L\'un d\'eux utilise peut-être une version ancienne de ZeroNeurone, qui ne peut pas envoyer un dossier de cette taille : il doit mettre à jour son application.';

type StateListener = (state: SyncState) => void;

const RELAY_SECRET_KEY = 'zeroneurone-relay-secret';

/**
 * Tag the relay keys its async buffer by: which buffered messages this
 * device already received, and which are its own (never sent back to it).
 * HMAC of the room id with a secret kept on this device: stable for a room,
 * different from one room to the next, so the relay cannot link the rooms of
 * one device. Undefined when it cannot be computed (the relay then treats
 * every connection as a new client).
 */
async function relayClientTag(roomId: string): Promise<string | undefined> {
  try {
    let secret = localStorage.getItem(RELAY_SECRET_KEY);
    if (!secret) {
      secret = toBase64Url(crypto.getRandomValues(new Uint8Array(32)));
      localStorage.setItem(RELAY_SECRET_KEY, secret);
    }
    const key = await crypto.subtle.importKey(
      'raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'],
    );
    const mac = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(roomId));
    return toBase64Url(mac).slice(0, 32);
  } catch {
    return undefined;
  }
}

/** The room of a share: named after its write key when signed, else from the dossier UUID and key */
export async function shareRoomId(dossierId: string, encryptionKey: string, access: WriteAccess | null): Promise<string> {
  return access ? signedRoomId(access.publicKey) : deriveRoomId(dossierId, encryptionKey);
}

class SyncService {
  private ydoc: Y.Doc | null = null;
  private indexeddbProvider: EncryptedIndexeddbPersistence | null = null;
  /** DEK for at-rest encryption of the y-indexeddb databases. Null = unencrypted mode. */
  private atRestDek: Uint8Array | null = null;
  private websocketProvider: WebsocketProvider | null = null;
  /** Answers sync requests in bounded chunks (see yjs/chunkedSync) */
  private chunkedSync: ChunkedSync | null = null;
  private dossierId: string | null = null;
  private encryptionKey: string | null = null;
  /** The open session asked the relay to buffer messages (async mode) */
  private asyncMode = false;
  /** How the relay is reached (WebSocket or its HTTP fallback) */
  private transport: RelayTransport = 'ws';
  /** Watches a connection that does not open, to try the other transport */
  private fallbackTimer: ReturnType<typeof setTimeout> | null = null;
  /** Deciding whether to switch transport (asking the relay's /health) */
  private switchingTransport = false;

  // Guards to suppress event handlers during teardown / page unload
  private isClosing = false;
  /** The close under way: a second close (the Home page's, while the dossier page's still compacts) waits for it */
  private closingRun: Promise<void> | null = null;
  /** The share key could not be imported: reconnecting would fail the same way */
  private keyFailed = false;
  /** Clears `relayNotKeeping` once the relay stops warning */
  private notKeptTimer: ReturnType<typeof setTimeout> | null = null;

  private state: SyncState = { ...DEFAULT_SYNC_STATE };
  private stateListeners: Set<StateListener> = new Set();

  // Load server URL from localStorage (empty string if not configured)
  private serverUrl: string = '';

  // Bound handlers for cleanup
  private boundBeforeUnload = () => this.handleBeforeUnload();
  private boundVisibilityChange = () => this.handleVisibilityChange();

  constructor() {
    // Load server URL from localStorage on initialization
    if (typeof localStorage !== 'undefined') {
      this.serverUrl = localStorage.getItem(STORAGE_KEY) || '';
    }

    // Gracefully close WebSocket on page unload to avoid browser "connection interrupted" errors
    if (typeof window !== 'undefined') {
      window.addEventListener('beforeunload', this.boundBeforeUnload);
      document.addEventListener('visibilitychange', this.boundVisibilityChange);
    }
  }

  /** Graceful disconnect before page unload — prevents browser console errors */
  private handleBeforeUnload(): void {
    if (this.websocketProvider) {
      this.isClosing = true;
      this.websocketProvider.disconnect();
    }
  }

  /** Reconnect proactively when tab becomes visible again */
  private handleVisibilityChange(): void {
    if (document.visibilityState !== 'visible') return;
    if (!this.websocketProvider || this.isClosing || this.keyFailed) return;
    if (this.state.mode !== 'shared') return;

    // If disconnected, force reconnect instead of waiting for backoff timer
    if (!this.state.connected) {
      this.websocketProvider.connect();
    }
  }

  // ============================================================================
  // CONFIGURATION
  // ============================================================================

  /**
   * Set the relay server URL
   */
  setServerUrl(url: string): void {
    this.serverUrl = url;
  }

  /**
   * Check if a relay server is configured
   */
  isServerConfigured(): boolean {
    return this.serverUrl.trim() !== '';
  }

  // ============================================================================
  // STATE MANAGEMENT
  // ============================================================================

  /**
   * Get the current sync state
   */
  getState(): SyncState {
    return { ...this.state };
  }

  /**
   * Subscribe to state changes
   */
  onStateChange(listener: StateListener): () => void {
    this.stateListeners.add(listener);
    // Immediately call with current state
    listener(this.getState());
    return () => this.stateListeners.delete(listener);
  }

  private setState(changes: Partial<SyncState>): void {
    this.state = { ...this.state, ...changes };
    this.stateListeners.forEach(listener => listener(this.getState()));
  }

  // ============================================================================
  // Y.DOC ACCESS
  // ============================================================================

  /**
   * Get the current Y.Doc (null if no dossier open)
   */
  getYDoc(): Y.Doc | null {
    return this.ydoc;
  }

  /**
   * The Y.Doc if it is the given dossier's, else null. Writers use this:
   * between two dossiers (a load in progress, a switch) the open Y.Doc may
   * belong to another dossier, and writing into it mixes the two.
   */
  getYDocFor(dossierId: string | null | undefined): Y.Doc | null {
    return this.ydoc && dossierId && this.dossierId === dossierId ? this.ydoc : null;
  }

  /**
   * Get the current dossier ID
   */
  getDossierId(): string | null {
    return this.dossierId;
  }

  /**
   * Get the current encryption key (if sharing/connected)
   */
  getEncryptionKey(): string | null {
    return this.encryptionKey;
  }

  /**
   * Check if a dossier is currently open
   */
  /** Updates of the open dossier that could not be decrypted (wrong or missing key). */
  getUndecryptableCount(): number {
    return this.indexeddbProvider?._undecryptableCount ?? 0;
  }

  isOpen(): boolean {
    return this.ydoc !== null;
  }

  /**
   * Wait for the WebSocket provider to complete initial Y.js sync.
   * Resolves at once without a provider. While sync data keeps arriving
   * (chunks of a big dossier, messages kept by the relay), it keeps waiting
   * past the timeout, so that a joiner does not open an empty dossier.
   * Never rejects.
   */
  async waitForSync(timeoutMs: number = 5000): Promise<void> {
    const provider = this.websocketProvider;
    if (!provider) return;
    // eslint-disable-next-line @typescript-eslint/no-this-alias
    const self = this;
    const result = await waitForInitialSync({
      get synced() { return provider.synced; },
      get lastDataAt() { return self.chunkedSync?.lastDataAt ?? 0; },
      get peerCount() { return self.state.peerCount; },
      get gone() { return self.websocketProvider !== provider || self.isClosing; },
    }, { timeoutMs });
    if (result === 'blocked' && !this.state.error) this.setState({ error: OLDER_PEER_BLOCKED });
  }

  // ============================================================================
  // LOCAL MODE
  // ============================================================================

  /**
   * Sets the DEK for at-rest encryption of the y-indexeddb databases.
   * Must be called before openLocal/openShared when encryption is enabled.
   */
  setAtRestDek(dek: Uint8Array | null): void {
    this.atRestDek = dek;
  }

  /** Custom message types of the dossier's room (assetRequests.ts) */
  private messageHandlers = new Map<number, (decoder: decoding.Decoder) => void>();
  /** This device's relay client tag in the room: messages for it alone carry it */
  private clientTag: string | null = null;
  private relayInfos = new Map<string, Promise<{ features: string[]; clockOffsetS: number | null }>>();
  private writeRefusals = 0;

  /** Handles a custom message type of the dossier's room (read after the type) */
  setMessageHandler(type: number, handle: (decoder: decoding.Decoder) => void): void {
    this.messageHandlers.set(type, handle);
    if (this.websocketProvider) {
      this.websocketProvider.messageHandlers[type] = (_encoder, decoder) => {
        try { handle(decoder); } catch (err) { console.warn('[SyncService] message not handled:', err); }
      };
    }
  }

  /** This device's tag in the room, for answers meant for it alone */
  getClientTag(): string | null {
    return this.clientTag;
  }

  /** Sends a message to everyone in the room (encrypted). False when not connected. */
  sendToRoom(message: Uint8Array): boolean {
    const ws = this.websocketProvider?.ws;
    if (!ws || ws.readyState !== WebSocket.OPEN) return false;
    ws.send(message);
    return true;
  }

  /**
   * Sends a message to one client of the room, by its tag; to everyone when
   * the relay cannot address one (an older relay). False when not connected.
   */
  async sendToClient(tag: string, message: Uint8Array): Promise<boolean> {
    const ws = this.websocketProvider?.ws as (WebSocket & { sendTo?: (t: string, d: Uint8Array) => void }) | null | undefined;
    if (!ws || ws.readyState !== WebSocket.OPEN) return false;
    if (tag && ws.sendTo && await this.relaySupportsTargets()) ws.sendTo(tag, message);
    else ws.send(message);
    return true;
  }

  /** Bytes waiting in the room's socket: large sends wait for it to drain */
  sendQueueBytes(): number {
    return this.websocketProvider?.ws?.bufferedAmount ?? 0;
  }

  /** What the relay announces on /health (features, clock), asked once per relay unless `fresh` */
  relayInfo(fresh = false): Promise<{ features: string[]; clockOffsetS: number | null }> {
    const server = this.serverUrl;
    let known = fresh ? undefined : this.relayInfos.get(server);
    if (!known) {
      const http = server.replace(/^ws(s?):\/\//, 'http$1://').replace(/\/+$/, '');
      const asked = Date.now();
      known = fetch(`${http}/health`, { cache: 'no-store' })
        .then((res) => {
          const time = Number(res.headers.get('X-Relay-Time'));
          return {
            features: (res.headers.get('X-Relay-Features') ?? '').split(/[ ,]+/).filter(Boolean),
            // Halfway through the round trip
            clockOffsetS: Number.isFinite(time) && time > 0 ? time - (asked + Date.now()) / 2000 : null,
          };
        })
        .catch(() => ({ features: [], clockOffsetS: null }));
      this.relayInfos.set(server, known);
    }
    return known;
  }

  /** Whether the relay delivers messages to one client (X-Relay-Features) */
  async relaySupportsTargets(): Promise<boolean> {
    return (await this.relayInfo()).features.includes('targeted');
  }

  /** Whether the relay keeps readers from changing a dossier (read-only sharing) */
  async relaySupportsReadOnly(): Promise<boolean> {
    return (await this.relayInfo()).features.includes('readonly');
  }

  /** A writer signs with the relay's clock (writeAccess.ts) */
  private async syncRelayClock(fresh = false): Promise<void> {
    const { clockOffsetS } = await this.relayInfo(fresh);
    if (clockOffsetS !== null) setRelayClockOffset(clockOffsetS);
  }

  /** The files document of the open shared dossier (filesSync.ts) */
  private files: FilesSync | null = null;
  /** Whether shared dossiers open their files document: the phone does not */
  private filesSyncEnabled = true;
  /** Write key of a signed room (read-only sharing, writeAccess.ts), or null */
  private writeAccess: WriteAccess | null = null;

  /** The write key of the open shared dossier (signed rooms only) */
  getWriteAccess(): WriteAccess | null {
    return this.writeAccess;
  }

  /** Whether the open shared dossier was joined with a read link */
  isReadOnly(): boolean {
    return isReadOnly(this.writeAccess);
  }

  setFilesSync(enabled: boolean): void {
    this.filesSyncEnabled = enabled;
  }

  /** The files document of the open shared dossier, or null */
  getFilesDoc(): Y.Doc | null {
    return this.files?.doc ?? null;
  }

  /** Opens the files document next to the dossier's room (computers only) */
  private async openFiles(roomId: string, encryptionKey: string): Promise<void> {
    await this.closeFiles();
    if (!this.filesSyncEnabled || !this.dossierId) return;
    const dossierId = this.dossierId;
    const files = await openFilesSync({
      serverUrl: this.serverUrl,
      dossierId,
      roomId,
      encryptionKey,
      asyncEnabled: this.asyncMode,
      dek: this.atRestDek,
      clientTag: await relayClientTag(filesRoomId(roomId)),
      access: this.writeAccess,
      transport: this.transport,
    });
    // Another dossier opened meanwhile: this one is not wanted any more
    if (this.dossierId !== dossierId) {
      await files.close();
      return;
    }
    this.files = files;
    this.emitFilesChange();
  }

  private async closeFiles(): Promise<void> {
    const files = this.files;
    this.files = null;
    if (files) {
      this.emitFilesChange();
      await files.close().catch((err) => console.warn('[SyncService] files document not closed:', err));
    }
  }

  private filesListeners = new Set<() => void>();

  /** Called when the files document opens or closes */
  onFilesChange(listener: () => void): () => void {
    this.filesListeners.add(listener);
    return () => this.filesListeners.delete(listener);
  }

  private emitFilesChange(): void {
    for (const listener of this.filesListeners) listener();
  }

  /** Name of a dossier's local Y.js database: the desktop's by default */
  private localStoreName: (dossierId: string) => string = ydocDatabaseName;

  /**
   * Sets where dossiers are kept locally. The mobile companion keeps its own
   * copies, apart from the desktop's in the same browser.
   */
  setLocalStoreName(name: (dossierId: string) => string): void {
    this.localStoreName = name;
  }

  /**
   * Open a dossier in local mode (no sync)
   * Creates/loads Y.Doc with IndexedDB persistence (encrypted when a DEK is available)
   */
  async openLocal(dossierId: string): Promise<Y.Doc> {
    await this.close();

    this.dossierId = dossierId;
    this.ydoc = new Y.Doc();

    // Set up IndexedDB persistence (encrypted or not, depending on the DEK)
    const dbName = this.localStoreName(dossierId);
    this.indexeddbProvider = new EncryptedIndexeddbPersistence(
      dbName, this.ydoc, this.atRestDek || undefined
    );

    // Wait for local data to be loaded
    await this.indexeddbProvider.whenSynced;
    trimDecodedContent(this.ydoc);

    this.setState({
      mode: 'local',
      connected: false,
      syncing: false,
      error: null,
      roomId: null,
      peerCount: 0,
    });

    return this.ydoc;
  }

  // ============================================================================
  // SHARED MODE
  // ============================================================================

  /**
   * Open a dossier in shared mode (sync with peers through the relay server)
   * If the dossier has local data, it will be synced with peers
   *
   * @param dossierId - The dossier UUID (used for local storage)
   * @param encryptionKey - The AES-256-GCM key for E2E encryption (optional)
   * @param roomId - The room ID for WebSocket (optional, defaults to dossierId for legacy support)
   * @param asyncEnabled - Whether async buffering is enabled (default: false)
   */
  async openShared(
    dossierId: string,
    encryptionKey?: string,
    roomId?: string,
    asyncEnabled: boolean = false,
    /** Write key of a signed room (read-only sharing): with its seed to write */
    access: WriteAccess | null = null,
  ): Promise<Y.Doc> {
    if (!this.isServerConfigured()) {
      throw new Error('Serveur de synchronisation non configuré');
    }

    if (encryptionKey && !isValidKeyString(encryptionKey)) {
      throw new Error('Clé de chiffrement invalide');
    }

    await this.close();

    this.dossierId = dossierId;
    this.encryptionKey = encryptionKey || null;
    this.writeAccess = access;
    this.ydoc = new Y.Doc();

    // Set up IndexedDB persistence (for offline support, encrypted when a DEK is available)
    // Uses dossierId (UUID) for local storage
    const dbName = this.localStoreName(dossierId);
    this.indexeddbProvider = new EncryptedIndexeddbPersistence(
      dbName, this.ydoc, this.atRestDek || undefined
    );

    // Wait for local data to be loaded first
    await this.indexeddbProvider.whenSynced;
    trimDecodedContent(this.ydoc);

    // Derive access token if we have encryption key and roomId
    const effectiveRoomId = roomId || dossierId;
    let accessToken: string | undefined;
    if (encryptionKey && roomId) {
      accessToken = await deriveAccessToken(encryptionKey, roomId);
    }

    if (access?.seed) await this.syncRelayClock();

    // Connect to the relay server
    // Uses roomId if provided (hashed), otherwise dossierId (legacy)
    this.connectWebSocket(effectiveRoomId, encryptionKey, {
      async: asyncEnabled,
      token: accessToken,
      clientTag: await relayClientTag(effectiveRoomId),
    });
    if (encryptionKey && roomId) await this.openFiles(roomId, encryptionKey);

    return this.ydoc;
  }

  /**
   * Share the currently open dossier
   * Generates a new encryption key and derives a hashed roomId
   *
   * @param asyncEnabled - Whether to enable async buffering (default: false)
   * @returns The generated encryption key for sharing
   */
  async share(asyncEnabled: boolean = false): Promise<string> {
    if (!this.isServerConfigured()) {
      throw new Error('Serveur de synchronisation non configuré');
    }

    if (!this.ydoc || !this.dossierId) {
      throw new Error('No dossier open');
    }

    // Always generate a new encryption key when sharing
    // This invalidates previous share links (security measure)
    const newKey = await generateEncryptionKey();
    this.encryptionKey = newKey;
    // A relay that keeps readers from writing: a signed room, so that a read
    // link can be given (writeAccess.ts); otherwise a room as before
    const access = (await this.relaySupportsReadOnly()) ? generateWriteAccess() : null;
    this.writeAccess = access;
    if (access) await this.syncRelayClock();

    // Room named after the write key, or derived from dossier UUID + key
    // Server cannot correlate sessions, and re-sharing creates new room
    const hashedRoomId = await shareRoomId(this.dossierId, newKey, access);

    // Derive access token for room authentication
    const accessToken = await deriveAccessToken(newKey, hashedRoomId);

    // If already shared, disconnect first to reconnect with new key
    if (this.websocketProvider) {
      this.websocketProvider.disconnect();
      this.destroyProvider();
    }

    // Connect using hashed roomId (not UUID) with optional async buffering
    this.connectWebSocket(hashedRoomId, newKey, {
      async: asyncEnabled,
      token: accessToken,
      clientTag: await relayClientTag(hashedRoomId),
    });
    await this.openFiles(hashedRoomId, newKey);

    return newKey;
  }

  /**
   * Stop sharing (disconnect from the relay server)
   */
  async unshare(): Promise<void> {
    if (this.websocketProvider) {
      // CRITICAL: Before disconnecting, send a full state snapshot
      // This enables async collaboration - new clients can sync from buffered state
      // Y.js sync protocol is bidirectional (sync step 1 <-> sync step 2),
      // but a full state update can be applied by any client, even with empty Y.Doc
      if (this.ydoc && this.websocketProvider.ws?.readyState === WebSocket.OPEN) {
        try {
          const ws = this.websocketProvider.ws;
          // With a relay that keeps the room's log, a checkpoint replaces
          // everything it covers; otherwise a plain full-state update
          const posted = ws instanceof EncryptedWebSocket && postCheckpoint(ws, this.ydoc) === 'posted';
          if (!posted && this.chunkedSync && sliceSupported()) {
            // Bounded chunks: one message could exceed what the relay accepts
            await this.chunkedSync.sendFullState();
          } else if (!posted) {
            const fullState = Y.encodeStateAsUpdate(this.ydoc);

            // Encode as y-websocket sync update message
            // Format: [messageSync(0), messageYjsUpdate(2), update data]
            const encoder = encoding.createEncoder();
            encoding.writeVarUint(encoder, messageSync);
            encoding.writeVarUint(encoder, messageYjsUpdate);
            encoding.writeVarUint8Array(encoder, fullState);

            ws.send(encoding.toUint8Array(encoder));
          }

          // Wait for the encrypted send queue to drain before disconnecting.
          // Without this, large messages (base64 assets) could be lost if
          // encryption hasn't completed before the WebSocket is closed.
          if (ws instanceof EncryptedWebSocket) {
            await ws.flush();
          }
        } catch (err) {
          console.error('[SyncService] Failed to send state snapshot:', err);
        }
      }

      // Clear awareness state to notify peers immediately of our departure
      if (this.websocketProvider.awareness) {
        this.websocketProvider.awareness.setLocalState(null);
      }

      // Small delay to let the awareness update propagate before disconnecting
      await new Promise(resolve => setTimeout(resolve, 100));

      // Disconnect first to prevent auto-reconnect, then destroy
      this.websocketProvider.disconnect();
      this.destroyProvider();
    }

    // The dossier is local again: its files are in OPFS, the files document goes
    await this.closeFiles();

    // Clear encryption key when stopping sharing
    this.encryptionKey = null;
    this.writeAccess = null;

    this.setState({
      mode: 'local',
      connected: false,
      syncing: false,
      roomId: null,
      peerCount: 0,
    });
  }

  /**
   * Sends our state vector (sync step 1) to the room: peers answer, through
   * the y-websocket protocol, with exactly the updates we do not have.
   */
  /**
   * Sends an update to the room as a sync "update" message, like y-websocket
   * does for local edits. Used by the mobile companion to resend what it wrote
   * while offline: y-websocket only sends edits made while connected, and the
   * relay keeps no copy of the dossier. Returns false when not connected.
   */
  broadcastUpdate(update: Uint8Array): boolean {
    const ws = this.websocketProvider?.ws;
    if (!ws || ws.readyState !== WebSocket.OPEN) return false;
    const encoder = encoding.createEncoder();
    encoding.writeVarUint(encoder, messageSync);
    encoding.writeVarUint(encoder, messageYjsUpdate);
    encoding.writeVarUint8Array(encoder, update);
    ws.send(encoding.toUint8Array(encoder));
    return true;
  }

  private requestMissingUpdates(): void {
    const ws = this.websocketProvider?.ws;
    // Not before y-websocket knows the socket is open: in an async room, that
    // waits for the relay's backlog (our state vector would be out of date)
    if (!this.ydoc || !ws || ws.readyState !== WebSocket.OPEN || !this.websocketProvider?.wsconnected) return;
    const encoder = encoding.createEncoder();
    encoding.writeVarUint(encoder, messageSync);
    encoding.writeVarUint(encoder, messageYjsSyncStep1);
    encoding.writeVarUint8Array(encoder, Y.encodeStateVector(this.ydoc));
    ws.send(encoding.toUint8Array(encoder));
  }

  // ============================================================================
  // WEBSOCKET CONNECTION
  // ============================================================================

  private connectWebSocket(
    roomId: string,
    encryptionKey?: string,
    options?: { async?: boolean; token?: string; clientTag?: string },
    /** Set when switching transport (fallback): how many switches already */
    switched?: { transport: RelayTransport; count: number },
  ): void {
    if (!this.ydoc) {
      throw new Error('No Y.Doc available');
    }
    this.clearFallbackTimer();
    this.transport = switched?.transport ?? rememberedTransport(this.serverUrl);
    const switches = switched?.count ?? 0;

    // Destroy existing provider if any
    if (this.websocketProvider) {
      this.websocketProvider.disconnect();
      this.destroyProvider();
    }

    // Async room with encryption: keep the relay's resume cursor for this
    // room. An empty document never resumes: its data was deleted (or never
    // received), it must get everything the relay kept. Off while the relay
    // has no log (RELAY_LOG_CURSOR).
    const relay = RELAY_LOG_CURSOR && options?.async && encryptionKey
      ? { roomId, cursors: relayCursors, onControl: (control: RelayControl, ws: EncryptedWebSocket) => this.onRelayControl(control, ws) }
      : undefined;
    if (relay && this.ydoc.store.clients.size === 0) relayCursors.clear(roomId);
    this.asyncMode = !!options?.async;

    // Create encrypted WebSocket class if encryption key is provided
    this.keyFailed = false;
    const WebSocketClass = createEncryptedWebSocketClass(encryptionKey || null, () => {
      if (this.isClosing) return;
      // y-websocket would reconnect forever with a key that never works
      this.keyFailed = true;
      this.websocketProvider?.disconnect();
      this.setState({
        connected: false,
        reconnecting: false,
        syncing: false,
        error: 'Clé de chiffrement invalide : vérifier le lien de partage',
      });
    }, this.writeAccess, this.transport, relay);

    // Build query params for async mode and token
    const urlParams: string[] = [];
    if (options?.async) {
      urlParams.push('async=1');
    }
    if (options?.token) {
      urlParams.push(`token=${encodeURIComponent(options.token)}`);
    }
    if (options?.clientTag) {
      urlParams.push(`client=${encodeURIComponent(options.clientTag)}`);
    }

    // Create WebSocket provider with reconnection options
    // y-websocket handles automatic reconnection with exponential backoff
    // y-websocket constructs URL as: serverUrl/roomId
    // So we append params to roomId to get: serverUrl/roomId?params
    const roomIdWithParams = urlParams.length > 0
      ? `${roomId}?${urlParams.join('&')}`
      : roomId;

    this.websocketProvider = new WebsocketProvider(
      this.serverUrl,
      roomIdWithParams,
      this.ydoc,
      {
        WebSocketPolyfill: WebSocketClass,
        // Max time between reconnection attempts (30 seconds)
        maxBackoffTime: 30000,
        // Disable periodic resync - it causes glitches during drag operations
        // Y.js CRDT handles consistency without forced resyncs
        resyncInterval: -1,
      }
    );
    // Big answers to a peer's sync request leave in bounded chunks with
    // acknowledgements, instead of one message the relay would refuse or drop
    this.chunkedSync = installChunkedSync(this.websocketProvider);

    // Custom message types (assetRequests.ts) on every new connection
    for (const [type, handle] of this.messageHandlers) {
      this.websocketProvider.messageHandlers[type] = (_encoder, decoder) => {
        try { handle(decoder); } catch (err) { console.warn('[SyncService] message not handled:', err); }
      };
    }
    this.clientTag = options?.clientTag ?? null;

    // Track connection lifecycle
    let wasConnected = false;
    this.isClosing = false;

    // Grace period: suppress errors during initial connection (y-websocket will retry)
    let initialGrace = true;
    setTimeout(() => { initialGrace = false; }, 5000);

    // Set syncing to true while waiting for initial sync
    this.setState({ syncing: true, transport: this.transport });

    // Not connected for a while (at the start, or after losing the
    // connection): the other transport is tried, if the relay answers
    // over HTTP and offers the fallback
    const provider = this.websocketProvider;
    let refused = false;
    const watch = () => {
      this.clearFallbackTimer();
      if (switches >= MAX_TRANSPORT_SWITCHES) return;
      this.fallbackTimer = setTimeout(() => {
        this.fallbackTimer = null;
        this.switchingTransport = true;
        // Not switched (relay down, refused): watched again only after a later disconnection
        void this.tryOtherTransport(provider, () => refused, roomId, encryptionKey, options, switches)
          .finally(() => { this.switchingTransport = false; });
      }, FALLBACK_AFTER_MS[this.transport]);
    };
    watch();

    // Listen to connection status
    this.websocketProvider.on('status', (event: { status: string }) => {
      // After a key error the socket's own close must not overwrite that error
      if (this.isClosing || this.keyFailed) return;
      const connected = event.status === 'connected';

      if (connected) {
        initialGrace = false;
        refused = false;
        this.clearFallbackTimer();
        this.setState({
          connected: true,
          reconnecting: false,
          error: null,
        });
        wasConnected = true;

        // After connection, check sync state after a short delay
        // This handles the case where 'sync' event isn't emitted (no peers, already synced)
        setTimeout(() => {
          if (this.isClosing) return;
          const currentState = this.getState();
          if (this.websocketProvider?.synced || currentState.peerCount === 0) {
            this.setState({ syncing: false });
          }
        }, 500);
      } else {
        // Disconnected
        if (!this.fallbackTimer) watch();
        if (wasConnected) {
          // We were connected before — enter reconnection mode (silent, y-websocket retries)
          this.setState({
            connected: false,
            reconnecting: true,
            syncing: true,
            error: null,
          });
        } else {
          // Still in initial connection phase
          this.setState({ connected: false });
        }
      }
    });

    // Listen to sync status
    this.websocketProvider.on('sync', (synced: boolean) => {
      if (this.isClosing) return;
      // When alone (no peers), there's no one to sync with — never set syncing to true
      if (!synced && this.getState().peerCount === 0) return;
      this.setState({ syncing: !synced });
    });

    // Listen to awareness for peer count and trigger re-broadcast on change
    if (this.websocketProvider.awareness) {
      let previousPeerCount = 0;

      const updatePeerCount = () => {
        if (this.isClosing) return;
        const awareness = this.websocketProvider?.awareness;
        if (!awareness) return;

        const states = awareness.getStates();
        // Subtract 1 for self
        const peerCount = states ? Math.max(0, states.size - 1) : 0;
        this.setState({ peerCount });

        // When peer count drops to 0 (we're alone), mark sync as complete
        if (peerCount === 0 && previousPeerCount > 0) {
          this.setState({ syncing: false });
        }

        // Someone joined: ask for what they have and we lack. The relay only
        // forwards messages, so the newcomer's own sync request reaches us
        // but nobody asks for theirs: edits made before connecting (offline,
        // or during a reload) would never arrive, and every later edit of
        // theirs would wait forever on them.
        if (peerCount > previousPeerCount) {
          this.requestMissingUpdates();
        }

        // When peer count increases (someone joined), re-broadcast our state
        if (peerCount > previousPeerCount && awareness.getLocalState()) {
          setTimeout(() => {
            if (this.isClosing) return;
            const currentAwareness = this.websocketProvider?.awareness;
            if (currentAwareness) {
              const state = currentAwareness.getLocalState();
              if (state) {
                currentAwareness.setLocalState({ ...state });
              }
            }
          }, 200);
        }
        previousPeerCount = peerCount;
      };

      this.websocketProvider.awareness.on('change', updatePeerCount);
      updatePeerCount();
    }

    this.websocketProvider.on('connection-error', (event: Event | { message?: string }) => {
      // After a key error the socket's own close must not overwrite that error
      if (this.isClosing || this.keyFailed) return;
      // During initial grace period or reconnection, suppress errors — y-websocket retries automatically
      // Nor while the other transport may still be tried
      if (initialGrace || this.state.reconnecting || this.isTryingFallback()) return;
      const message = (event && typeof event === 'object' && 'message' in event)
        ? (event as { message?: string }).message
        : 'Erreur de connexion au serveur';
      this.setState({ error: message || 'Erreur de connexion au serveur' });
    });

    this.writeRefusals = 0;
    this.websocketProvider.on('connection-close', (event: CloseEvent | null) => {
      // After a key error the socket's own close must not overwrite that error
      if (this.isClosing || this.keyFailed) return;
      // Refused by the relay (token, room full, write proof): the transport works
      if (event?.code === 1008) refused = true;
      // Write proof refused (relay/access.js): the relay's clock asked again
      // once, as the device's may have moved; refused again, it is said
      if (event?.reason === 'Write proof refused') {
        this.writeRefusals++;
        if (this.writeRefusals === 1) {
          void this.syncRelayClock(true);
        } else {
          this.keyFailed = true;
          this.websocketProvider?.disconnect();
          this.setState({
            connected: false,
            reconnecting: false,
            syncing: false,
            error: 'Écriture refusée par le relais : vérifier le lien de partage et l\'heure de cet appareil',
          });
          return;
        }
      }
      if (wasConnected && this.state.mode === 'shared') {
        this.setState({
          connected: false,
          reconnecting: true,
        });
      }
    });

    this.setState({
      mode: 'shared',
      roomId,
      error: null,
      reconnecting: false,
    });
  }

  /** Control message from the relay of an async room */
  private onRelayControl(control: RelayControl, ws: EncryptedWebSocket): void {
    if (this.isClosing || ws !== this.websocketProvider?.ws) return;
    handleRelayControl(control, ws, this.ydoc, {
      onNotKept: () => {
        this.setState({ relayNotKeeping: true });
        // The relay repeats the warning while it refuses (every 30 s at most)
        if (this.notKeptTimer) clearTimeout(this.notKeptTimer);
        this.notKeptTimer = setTimeout(() => {
          this.notKeptTimer = null;
          this.setState({ relayNotKeeping: false });
        }, 90_000);
      },
    });
  }

  private destroyProvider(): void {
    this.chunkedSync?.destroy();
    this.chunkedSync = null;
    this.websocketProvider?.destroy();
    this.websocketProvider = null;
  }

  /**
   * A connection not open yet may still switch transport: its errors wait,
   * and so does JoinPage. Bounded: MAX_TRANSPORT_SWITCHES.
   */
  isTryingFallback(): boolean {
    return this.fallbackTimer !== null || this.switchingTransport;
  }

  private clearFallbackTimer(): void {
    if (this.fallbackTimer) clearTimeout(this.fallbackTimer);
    this.fallbackTimer = null;
  }

  /**
   * The connection did not open: the other transport, when the relay is
   * reachable over HTTP and offers the fallback. Relay down, or refusing
   * this client: nothing changes, y-websocket keeps retrying.
   */
  private async tryOtherTransport(
    provider: WebsocketProvider | null,
    wasRefused: () => boolean,
    roomId: string,
    encryptionKey: string | undefined,
    options: { async?: boolean; token?: string; clientTag?: string } | undefined,
    switches: number,
  ): Promise<boolean> {
    const current = () => !this.isClosing && !this.keyFailed && this.websocketProvider === provider && !this.state.connected;
    if (!current() || wasRefused()) return false;
    const from = this.transport;
    const to: RelayTransport = from === 'ws' ? 'sse' : 'ws';
    if (to === 'sse') {
      const { features } = await this.relayInfo(true);
      if (!features.includes('sse') || !current()) return false;
    }
    console.warn(`[SyncService] relay not reached by ${from} for ${FALLBACK_AFTER_MS[from] / 1000} s: trying ${to}`);
    rememberTransport(this.serverUrl, to);
    this.connectWebSocket(roomId, encryptionKey, options, { transport: to, count: switches + 1 });
    // The files room follows
    if (this.files && encryptionKey) await this.openFiles(roomId, encryptionKey);
    return true;
  }

  // ============================================================================
  // AWARENESS (Presence)
  // ============================================================================

  /**
   * Get the WebSocket provider's awareness instance
   * Used for presence features (cursors, selection, etc.)
   */
  getAwareness() {
    return this.websocketProvider?.awareness || null;
  }

  // ============================================================================
  // CLEANUP
  // ============================================================================

  /**
   * Close the current dossier and clean up resources
   */
  close(): Promise<void> {
    this.closingRun ??= this.closeNow().finally(() => { this.closingRun = null; });
    return this.closingRun;
  }

  private async closeNow(): Promise<void> {
    // Suppress event handlers during teardown
    this.isClosing = true;
    const closing = this.dossierId;
    this.clearFallbackTimer();
    await this.closeFiles();

    // Disconnect and destroy WebSocket provider
    if (this.websocketProvider) {
      this.websocketProvider.disconnect();
      this.destroyProvider();
    }

    // Compact Y.js data (replace all updates with single snapshot) then
    // destroy. A failed compaction only costs disk space: the teardown must
    // still complete, or every later open would inherit a half-closed state.
    try {
      if (this.indexeddbProvider) {
        try {
          await this.indexeddbProvider.compact();
        } catch (err) {
          console.warn('[SyncService] Compaction failed on close:', err);
        }
        await this.indexeddbProvider.destroy();
      }
    } finally {
      this.indexeddbProvider = null;

      if (this.ydoc) {
        this.ydoc.destroy();
        this.ydoc = null;
      }

      this.dossierId = null;
      this.encryptionKey = null;
      if (this.notKeptTimer) {
        clearTimeout(this.notKeptTimer);
        this.notKeptTimer = null;
      }
      relayCursors.flush();
      this.writeAccess = null;

      this.setState({ ...DEFAULT_SYNC_STATE });
    }
    // The dossier's storage closes once its last copy write is done
    if (closing) await storage().unpin(closing as DossierId).catch((err) => console.warn('[SyncService] Storage close failed:', err));
  }

  // ============================================================================
  // UTILITIES
  // ============================================================================

  /** Whether the open shared session is in async mode (relay buffering) */
  isAsync(): boolean {
    return this.websocketProvider !== null && this.asyncMode;
  }

  /**
   * Check if E2E encryption is active
   */
  isEncrypted(): boolean {
    return this.encryptionKey !== null;
  }

  /**
   * Build a share URL for the current dossier
   *
   * NEW FORMAT (v2):
   * /join/{hashedRoomId}?server=wss://...&async=1#key=xxx&name=xxx&id=uuid
   *
   * Security improvements:
   * - roomId is hashed (server cannot see real UUID)
   * - name is in fragment (never sent to server)
   * - id (UUID) is in fragment (never sent to server)
   * - key is in fragment (never sent to server)
   * - async flag enables server-side buffering for asynchronous collaboration
   *
   * @param dossierId - The dossier UUID
   * @param encryptionKey - The E2E encryption key
   * @param dossierName - Optional display name
   * @param asyncEnabled - Whether async buffering is enabled (default: false)
   * @param route - `join` for the desktop app, `m` for the mobile companion
   * @param access - Write key of a signed room: with its seed for a write
   *   link, without for a read link (default: the open dossier's)
   */
  async buildShareUrl(
    dossierId: string,
    encryptionKey: string,
    dossierName?: string,
    asyncEnabled?: boolean,
    route: 'join' | 'm' = 'join',
    access?: WriteAccess | null,
    /** Private key in clear, no code to enter: the QR code shown on this computer */
    writeInClear = false,
  ): Promise<string> {
    const base = appUrl('/').replace(/\/$/, '');
    const writeAccess = access === undefined
      ? (dossierId === this.dossierId ? this.writeAccess : null)
      : access;

    // Room from the write key, or from UUID + key (server cannot correlate)
    const hashedRoomId = await shareRoomId(dossierId, encryptionKey, writeAccess);

    const url = new URL(`${base}/${route}/${hashedRoomId}`);

    if (this.serverUrl) {
      url.searchParams.set('server', this.serverUrl);
    }

    // Add async flag to query params (visible to server, needed for buffering)
    if (asyncEnabled) {
      url.searchParams.set('async', '1');
    }

    // All sensitive data in fragment (never sent to server)
    const fragmentParams = new URLSearchParams();
    fragmentParams.set('key', encryptionKey);
    fragmentParams.set('id', dossierId);
    if (writeAccess) {
      fragmentParams.set('wpub', writeAccess.publicKey);
      // The private key travels locked by the write code: without it, the link reads
      if (writeAccess.seed && writeInClear) fragmentParams.set('wseed', writeAccess.seed);
      else if (writeAccess.seed) fragmentParams.set('wlock', await lockSeed({ publicKey: writeAccess.publicKey, seed: writeAccess.seed }));
    }
    if (dossierName) {
      fragmentParams.set('name', dossierName);
    }

    return `${url.toString()}#${fragmentParams.toString()}`;
  }

  /**
   * Delete local data for a dossier
   */
  async deleteLocalData(dossierId: string): Promise<void> {
    if (this.dossierId === dossierId) await this.close();
    await deleteIdbDatabase(this.localStoreName(dossierId));
    await deleteIdbDatabase(filesDatabaseName(dossierId));
  }
}

// Export singleton instance
export const syncService = new SyncService();
