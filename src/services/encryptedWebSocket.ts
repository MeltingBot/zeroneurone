/**
 * EncryptedWebSocket - WebSocket wrapper with E2E encryption
 *
 * Wraps a native WebSocket to encrypt outgoing messages and decrypt incoming ones.
 * Sends and receptions each go through a serialized queue: messages leave and
 * reach y-websocket in the order they were sent and received, whatever the
 * time each encryption or decryption takes.
 * Used with y-websocket's WebSocketPolyfill parameter.
 *
 * With `relay` options (async rooms), the socket also keeps the relay's resume
 * cursor: it asks for what follows it (`since`), reads the relay's frames
 * (sequence numbers, control) and can post checkpoints (see relay/relayFrames).
 */

import { encrypt, decrypt, importEncryptionKey } from './cryptoService';
import {
  parseRelayFrame, buildCheckpointFrame, isLiveOnlyMessage, formatSince,
  type RelayFrame, type RelayControl, type CheckpointMeta,
} from './relay/relayFrames';
import type { RelayCursorStore } from './relay/relayCursor';
import { categoryOf, readCategory, withCategory } from './messageCategory';
import { isSignedRoom, withAccess, type WriteAccess } from './writeAccess';
import { SseSocket } from './sseSocket';

/** How a connection reaches the relay: WebSocket, or its HTTP fallback (sseSocket.ts) */
export type RelayTransport = 'ws' | 'sse';

function socketClass(transport: RelayTransport): typeof WebSocket {
  return transport === 'sse' ? (SseSocket as unknown as typeof WebSocket) : WebSocket;
}

// Message type prefix to identify encrypted messages
const ENCRYPTED_PREFIX = new Uint8Array([0xE2, 0xE2]); // "EE" marker
/** Async room: wait this long for the relay's hello before telling y-websocket the socket is open */
const HELLO_WAIT_MS = 2000;
/** Backlog download with no progress for this long: open anyway */
const BACKLOG_IDLE_MS = 30_000;

export interface RelayOptions {
  roomId: string;
  cursors: RelayCursorStore;
  /** Control message from the relay; runs in the receive queue, between two messages */
  onControl?: (control: RelayControl, socket: EncryptedWebSocket) => void;
}

/** What the socket knows of the relay's log for this connection */
export interface RelayInfo {
  epoch: string;
  /** Last message of the log received and handed to y-websocket */
  cursor: number;
  /** Last message of the log when we connected: up to it, the log is a backlog */
  backlogHead: number;
  maxMessage: number;
  caughtUp: boolean;
}

/** The relay's "for one client" header (relay/forward.js): `ZNT`, tag length, tag */
const TARGET_MAGIC = [0xff, 0x5a, 0x4e, 0x54];

/** The room a connection URL opens (its last path segment) */
function roomOf(url: string): string {
  try {
    return decodeURIComponent(new URL(url).pathname.split('/').filter(Boolean).pop() ?? '');
  } catch {
    return '';
  }
}

function withTarget(tag: string, payload: Uint8Array): ArrayBuffer {
  const tagBytes = new TextEncoder().encode(tag);
  const out = new Uint8Array(TARGET_MAGIC.length + 1 + tagBytes.length + payload.length);
  out.set(TARGET_MAGIC, 0);
  out[TARGET_MAGIC.length] = tagBytes.length;
  out.set(tagBytes, TARGET_MAGIC.length + 1);
  out.set(payload, TARGET_MAGIC.length + 1 + tagBytes.length);
  return out.buffer;
}

export class EncryptedWebSocket {
  private ws: WebSocket;
  private key: CryptoKey | null = null;
  private pendingOutgoing: ArrayBuffer[] = [];
  private keyReady = false;
  private keyFailed = false;
  private resolveKeyWait!: () => void;
  private keyWait = new Promise<void>((resolve) => { this.resolveKeyWait = resolve; });
  // Serialized send chain — each send awaits the previous one to preserve ordering
  private sendChain: Promise<void> = Promise.resolve();
  // Serialized receive chain — a message reaches y-websocket only after the previous one
  private recvChain: Promise<void> = Promise.resolve();
  private relay: RelayOptions | null;
  private relayState: { epoch: string; cursor: number; backlogHead: number; maxMessage: number } | null = null;
  private openEvent: Event | null = null;
  private openReleased = false;
  private openTimer: ReturnType<typeof setTimeout> | null = null;
  /** A signed room (read-only sharing): every message carries its category */
  private readonly categorized: boolean;

  // WebSocket-like interface
  public binaryType: BinaryType = 'arraybuffer';
  public onopen: ((event: Event) => void) | null = null;
  public onclose: ((event: CloseEvent) => void) | null = null;
  public onerror: ((event: Event) => void) | null = null;
  public onmessage: ((event: MessageEvent) => void) | null = null;

  constructor(
    url: string | URL,
    protocols?: string | string[],
    access?: WriteAccess | null,
    transport: RelayTransport = 'ws',
    relay?: RelayOptions,
  ) {
    this.relay = relay ?? null;
    // The write proof is valid a few minutes: made again on every (re)connection
    const signed = access ? withAccess(String(url), access) : String(url);
    this.categorized = isSignedRoom(roomOf(signed));
    const target = relay ? withSince(signed, relay) : signed;
    const Socket = socketClass(transport);
    this.ws = new Socket(target, protocols);
    this.ws.binaryType = 'arraybuffer';

    this.ws.onopen = (event) => {
      this.processPendingMessages();
      if (!this.relay) {
        this.onopen?.(event);
        return;
      }
      // Async room: y-websocket learns that the socket is open, and sends its
      // sync request, once the relay's backlog is in. Asked earlier, with the
      // state from before the backlog, peers would answer with the whole
      // dossier again (and the relay would keep that copy too).
      this.openEvent = event;
      void this.keyWait.then(() => this.armOpen(HELLO_WAIT_MS));
    };

    this.ws.onclose = (event) => {
      if (this.openTimer) clearTimeout(this.openTimer);
      this.relay?.cursors.flush();
      this.onclose?.(event);
    };

    this.ws.onerror = (event) => {
      this.onerror?.(event);
    };

    this.ws.onmessage = (event) => {
      if (this.keyFailed) return;
      // Decryptions are async and take varying time: without this queue a
      // short message could overtake a long one. Messages that arrive before
      // the key is ready wait in the same queue.
      this.recvChain = this.recvChain
        .then(() => this.handleIncoming(event))
        .catch((err) => console.error('[EncryptedWS] Incoming message failed:', err));
    };
  }

  private async handleIncoming(event: MessageEvent): Promise<void> {
    if (!this.keyReady) await this.keyWait;
    if (this.keyFailed) return;
    if (!this.relay) {
      await this.processIncomingMessage(event);
      return;
    }
    const data = new Uint8Array(event.data as ArrayBuffer);
    const frame = parseRelayFrame(data);
    // An older relay sends plain messages: handled as before
    if (!frame) {
      this.releaseOpen();
      await this.processIncomingMessage(event);
      return;
    }
    await this.handleFrame(frame);
  }

  private async handleFrame(frame: RelayFrame): Promise<void> {
    const relay = this.relay!;
    switch (frame.type) {
      case 'hello': {
        const { epoch, head, maxMessage } = frame.hello;
        const stored = relay.cursors.get(relay.roomId);
        // Same rule as the relay: a cursor of another epoch starts over
        const cursor = stored && stored.epoch === epoch ? Math.min(stored.seq, head) : 0;
        this.relayState = { epoch, cursor, backlogHead: head, maxMessage };
        relay.cursors.set(relay.roomId, { epoch, seq: cursor });
        if (cursor >= head) this.releaseOpen();
        else this.armOpen(BACKLOG_IDLE_MS);
        return;
      }
      case 'msg': {
        const backlog = this.relayState !== null && frame.seq <= this.relayState.backlogHead;
        await this.processIncomingMessage(frame.payload, backlog);
        this.advance(frame.seq);
        return;
      }
      case 'skip':
        this.advance(frame.seq);
        return;
      case 'live':
        await this.processIncomingMessage(frame.payload);
        if (!this.openReleased) this.armOpen(BACKLOG_IDLE_MS);
        return;
      case 'control':
        try {
          relay.onControl?.(frame.control, this);
        } catch (err) {
          console.error('[EncryptedWS] Relay control handler failed:', err);
        }
        return;
      default:
        return;
    }
  }

  private advance(seq: number): void {
    const state = this.relayState;
    if (!state || seq <= state.cursor) return;
    state.cursor = seq;
    this.relay!.cursors.set(this.relay!.roomId, { epoch: state.epoch, seq });
    if (this.openReleased) return;
    if (state.cursor >= state.backlogHead) this.releaseOpen();
    else this.armOpen(BACKLOG_IDLE_MS);
  }

  /** (Re)starts the delay after which y-websocket is told the socket is open */
  private armOpen(ms: number): void {
    if (this.openReleased || !this.openEvent) return;
    if (this.openTimer) clearTimeout(this.openTimer);
    this.openTimer = setTimeout(() => this.releaseOpen(), ms);
  }

  private releaseOpen(): void {
    if (this.openReleased || !this.openEvent || this.keyFailed) return;
    this.openReleased = true;
    if (this.openTimer) clearTimeout(this.openTimer);
    this.openTimer = null;
    this.onopen?.(this.openEvent);
  }

  /** The relay's log for this connection, or null (no log, or an older relay) */
  get relayInfo(): RelayInfo | null {
    const s = this.relayState;
    if (!s) return null;
    return { ...s, caughtUp: s.cursor >= s.backlogHead };
  }

  /**
   * Process a single incoming message (decrypt if needed). `backlog`: the
   * message comes from the relay's log, sent before we connected.
   */
  private async processIncomingMessage(input: MessageEvent | Uint8Array, backlog = false): Promise<void> {
    if (!this.key) {
      // No encryption configured, pass through
      const event = input instanceof Uint8Array ? new MessageEvent('message', { data: toArrayBuffer(input) }) : input;
      this.onmessage?.(event);
      return;
    }

    try {
      const t0 = performance.now();
      const raw = input instanceof Uint8Array ? input : new Uint8Array(input.data as ArrayBuffer);
      let dataArray: Uint8Array = raw;
      let category: number | null = null;
      if (this.categorized) {
        const read = readCategory(dataArray);
        if (!read) {
          console.warn('[EncryptedWS] Message without category in a signed room, dropping');
          return;
        }
        category = read.category;
        dataArray = read.body;
      }

      // Check if message is encrypted (has our prefix)
      if (this.hasEncryptedPrefix(dataArray)) {
        // Remove prefix and decrypt
        const encrypted = dataArray.slice(ENCRYPTED_PREFIX.length);
        const decrypted = await decrypt(this.key, encrypted);
        // A reader's changes passed off as presence or a request: not applied
        if (category !== null && categoryOf(decrypted) !== category) {
          console.warn('[EncryptedWS] Message of another category than announced, dropping');
          return;
        }

        const elapsed = performance.now() - t0;
        if (elapsed > 500) {
          console.warn(`[EncryptedWS] recv SLOW: ${elapsed.toFixed(0)}ms (${dataArray.byteLength}B)`);
        }

        // From the backlog, a request or a presence comes from a peer long gone
        if (backlog && isLiveOnlyMessage(decrypted)) return;

        const decryptedEvent = new MessageEvent('message', {
          data: toArrayBuffer(decrypted),
        });
        this.onmessage?.(decryptedEvent);
      } else {
        // Message without encryption prefix when we expect encryption
        // This could be from a client with wrong/no key - drop it silently
        // to avoid y-websocket trying to decode garbage
        console.warn('[EncryptedWS] Received unencrypted message when encryption expected, dropping');
        return;
      }
    } catch (err) {
      // Decryption failed, likely a key mismatch: drop the message so that
      // y-websocket does not try to decode garbage
      console.error('[EncryptedWS] Decryption failed:', err);
      return;
    }
  }

  /**
   * Called when the key cannot be imported: nothing could ever be sent or
   * read, so the queues are dropped and the socket closed instead of
   * buffering forever.
   */
  failEncryption(err: unknown): void {
    console.error('[EncryptedWS] Encryption key import failed, closing connection:', err);
    this.keyFailed = true;
    this.pendingOutgoing = [];
    this.resolveKeyWait();
    this.ws.close(4001, 'encryption key error');
  }

  async setEncryptionKey(keyString: string): Promise<void> {
    this.key = await importEncryptionKey(keyString);

    // Warm up Web Crypto BEFORE processing any real messages.
    // First use of a CryptoKey triggers lazy initialization in Firefox (~3s).
    // By warming up here, all pending and future messages will be fast.
    // This is async (doesn't block the main thread), just delays keyReady.
    const dummy = new Uint8Array(16);
    const enc = await encrypt(this.key, dummy);
    await decrypt(this.key, enc);

    this.keyReady = true;
    // Process any messages that were waiting for the key
    this.processPendingMessages();
    // Incoming messages that arrived before the key wait in the receive queue
    this.resolveKeyWait();
  }

  /**
   * Check if data has our encrypted prefix
   */
  private hasEncryptedPrefix(data: Uint8Array): boolean {
    if (data.length < ENCRYPTED_PREFIX.length) return false;
    for (let i = 0; i < ENCRYPTED_PREFIX.length; i++) {
      if (data[i] !== ENCRYPTED_PREFIX[i]) return false;
    }
    return true;
  }

  /**
   * Process pending outgoing messages (called when key is ready or connection opens)
   */
  private processPendingMessages(): void {
    if (!this.keyReady || this.ws.readyState !== WebSocket.OPEN) return;

    while (this.pendingOutgoing.length > 0) {
      const data = this.pendingOutgoing.shift()!;
      // Chain each pending message onto the send queue for ordered delivery
      this.sendChain = this.sendChain.then(() => this.sendEncrypted(data));
    }
  }

  /**
   * Send data with encryption
   */
  private async sendEncrypted(data: ArrayBuffer, target?: string): Promise<void> {
    if (!this.key) {
      // No encryption, send as-is
      this.ws.send(target ? withTarget(target, new Uint8Array(data)) : data);
      return;
    }

    try {
      const t0 = performance.now();
      const dataArray = new Uint8Array(data);
      const encrypted = await encrypt(this.key, dataArray);

      // Add prefix to mark as encrypted
      const withPrefix = new Uint8Array(ENCRYPTED_PREFIX.length + encrypted.length);
      withPrefix.set(ENCRYPTED_PREFIX, 0);
      withPrefix.set(encrypted, ENCRYPTED_PREFIX.length);

      const frame = this.categorized ? withCategory(categoryOf(dataArray), withPrefix) : withPrefix;
      this.ws.send(target ? withTarget(target, frame) : (frame.buffer as ArrayBuffer));
      const elapsed = performance.now() - t0;
      if (elapsed > 500) {
        console.warn(`[EncryptedWS] send SLOW: ${elapsed.toFixed(0)}ms (${data.byteLength}B)`);
      }
    } catch (err) {
      console.error('[EncryptedWS] Encryption failed, dropping message:', err);
    }
  }

  // WebSocket interface methods
  send(data: string | ArrayBuffer | Blob | ArrayBufferView): void {
    if (this.keyFailed) return;
    let buffer: ArrayBuffer;
    if (data instanceof ArrayBuffer) {
      buffer = data;
    } else if (ArrayBuffer.isView(data)) {
      buffer = (data.buffer as ArrayBuffer).slice(data.byteOffset, data.byteOffset + data.byteLength);
    } else if (data instanceof Blob) {
      // A Blob cannot be encrypted synchronously; y-websocket never sends one.
      // Refuse it rather than let it leave in clear text.
      console.error('[EncryptedWS] Blob payload refused: it cannot be encrypted');
      return;
    } else {
      // String data - convert to ArrayBuffer
      const encoder = new TextEncoder();
      buffer = encoder.encode(data).buffer;
    }

    // If not ready, queue the message
    if (!this.keyReady || this.ws.readyState !== WebSocket.OPEN) {
      this.pendingOutgoing.push(buffer);
      console.warn(`[EncryptedWS] send queued (keyReady=${this.keyReady}, wsState=${this.ws.readyState}) ${buffer.byteLength}B`);
      return;
    }

    // Chain onto send queue — ensures ordering despite async encryption
    this.sendChain = this.sendChain.then(() => this.sendEncrypted(buffer));
  }

  /**
   * Posts one part of a checkpoint to the relay: the message is encrypted
   * like any other, then prefixed with the clear checkpoint header. Goes
   * through the send queue, after everything sent before. false when it
   * cannot be sent (no key, socket not open, no relay log, or a signed
   * room: the relay log does not carry message categories).
   */
  sendCheckpoint(plain: Uint8Array, meta: CheckpointMeta): boolean {
    const key = this.key;
    if (!key || !this.keyReady || this.keyFailed || !this.relayState || this.categorized) return false;
    if (this.ws.readyState !== WebSocket.OPEN) return false;
    this.sendChain = this.sendChain.then(async () => {
      try {
        const encrypted = await encrypt(key, plain);
        const withPrefix = new Uint8Array(ENCRYPTED_PREFIX.length + encrypted.length);
        withPrefix.set(ENCRYPTED_PREFIX, 0);
        withPrefix.set(encrypted, ENCRYPTED_PREFIX.length);
        if (this.ws.readyState !== WebSocket.OPEN) return;
        this.ws.send(buildCheckpointFrame(meta, withPrefix));
      } catch (err) {
        console.error('[EncryptedWS] Checkpoint encryption failed, dropping it:', err);
      }
    });
    return true;
  }

  /**
   * Sends to one client of the room (its relay client tag): encrypted as any
   * message, with the relay's "for one client" header in front (relay/
   * forward.js). Only to a relay announcing it (syncService.relaySupportsTargets);
   * dropped when not connected.
   */
  sendTo(target: string, data: Uint8Array): void {
    if (this.keyFailed || !this.keyReady || this.ws.readyState !== WebSocket.OPEN) return;
    const buffer = (data.buffer as ArrayBuffer).slice(data.byteOffset, data.byteOffset + data.byteLength);
    this.sendChain = this.sendChain.then(() => this.sendEncrypted(buffer, target));
  }

  /**
   * Wait for all queued encrypted sends to complete.
   * Call before close/disconnect to ensure no messages are lost.
   */
  async flush(): Promise<void> {
    await this.sendChain;
  }

  close(code?: number, reason?: string): void {
    this.ws.close(code, reason);
  }

  get readyState(): number {
    return this.ws.readyState;
  }

  get bufferedAmount(): number {
    return this.ws.bufferedAmount;
  }

  get extensions(): string {
    return this.ws.extensions;
  }

  get protocol(): string {
    return this.ws.protocol;
  }

  get url(): string {
    return this.ws.url;
  }

  // Static constants
  static readonly CONNECTING = WebSocket.CONNECTING;
  static readonly OPEN = WebSocket.OPEN;
  static readonly CLOSING = WebSocket.CLOSING;
  static readonly CLOSED = WebSocket.CLOSED;

  // Instance constants (for compatibility)
  readonly CONNECTING = WebSocket.CONNECTING;
  readonly OPEN = WebSocket.OPEN;
  readonly CLOSING = WebSocket.CLOSING;
  readonly CLOSED = WebSocket.CLOSED;

  // Event listener methods (for compatibility)
  addEventListener(
    type: string,
    listener: EventListenerOrEventListenerObject,
    _options?: boolean | AddEventListenerOptions
  ): void {
    if (type === 'open') {
      const prev = this.onopen;
      this.onopen = (e) => {
        prev?.(e);
        if (typeof listener === 'function') listener(e);
        else listener.handleEvent(e);
      };
    } else if (type === 'close') {
      const prev = this.onclose;
      this.onclose = (e) => {
        prev?.(e);
        if (typeof listener === 'function') listener(e);
        else listener.handleEvent(e);
      };
    } else if (type === 'error') {
      const prev = this.onerror;
      this.onerror = (e) => {
        prev?.(e);
        if (typeof listener === 'function') listener(e);
        else listener.handleEvent(e);
      };
    } else if (type === 'message') {
      const prev = this.onmessage;
      this.onmessage = (e) => {
        prev?.(e);
        if (typeof listener === 'function') listener(e);
        else listener.handleEvent(e);
      };
    }
  }

  removeEventListener(
    type: string,
    _listener: EventListenerOrEventListenerObject,
    _options?: boolean | EventListenerOptions
  ): void {
    // Simplified - just clear the handler
    if (type === 'open') this.onopen = null;
    else if (type === 'close') this.onclose = null;
    else if (type === 'error') this.onerror = null;
    else if (type === 'message') this.onmessage = null;
  }

  dispatchEvent(event: Event): boolean {
    return this.ws.dispatchEvent(event);
  }
}

function toArrayBuffer(data: Uint8Array): ArrayBuffer {
  if (data.byteOffset === 0 && data.byteLength === data.buffer.byteLength) return data.buffer as ArrayBuffer;
  return (data.buffer as ArrayBuffer).slice(data.byteOffset, data.byteOffset + data.byteLength);
}

/** Adds the resume cursor to the URL (read again at each reconnection). */
function withSince(url: string | URL, relay: RelayOptions): string {
  const u = new URL(String(url));
  u.searchParams.set('since', formatSince(relay.cursors.get(relay.roomId)));
  return u.toString();
}

/**
 * Create an EncryptedWebSocket factory for use with y-websocket.
 * `onKeyError` runs when the key cannot be imported: the same key would fail
 * on every reconnection, so the caller should stop reconnecting.
 * `relay`: keep the relay's resume cursor for this room (async rooms).
 */
export function createEncryptedWebSocketClass(
  encryptionKey: string | null,
  onKeyError?: (err: unknown) => void,
  /** Write key of a signed room (read-only sharing, writeAccess.ts) */
  access?: WriteAccess | null,
  transport: RelayTransport = 'ws',
  /** Keep the relay's resume cursor for this room (async rooms) */
  relay?: RelayOptions,
): typeof WebSocket {
  if (!encryptionKey) {
    // No encryption: the transport itself
    return socketClass(transport);
  }

  // Capture key for closure
  const key = encryptionKey;

  // Return a class that creates encrypted WebSockets
  return class extends EncryptedWebSocket {
    constructor(url: string | URL, protocols?: string | string[]) {
      super(url, protocols, access, transport, relay);
      this.setEncryptionKey(key).catch((err: unknown) => {
        this.failEncryption(err);
        onKeyError?.(err);
      });
    }
  } as unknown as typeof WebSocket;
}
