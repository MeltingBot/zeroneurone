import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// Vrai chiffrement, déchiffrement ralenti à la demande (pour mélanger les fins)
const delays: number[] = [];
vi.mock('./cryptoService', async (importOriginal) => {
  const real = await importOriginal<typeof import('./cryptoService')>();
  return {
    ...real,
    decrypt: vi.fn(async (key: CryptoKey, data: Uint8Array) => {
      const ms = delays.shift() ?? 0;
      if (ms > 0) await new Promise((r) => setTimeout(r, ms));
      return real.decrypt(key, data);
    }),
  };
});

import { createEncryptedWebSocketClass, EncryptedWebSocket } from './encryptedWebSocket';
import { encrypt, importEncryptionKey, generateEncryptionKey } from './cryptoService';
import { RelayCursorStore } from './relay/relayCursor';
import { MARK0, MARK1, FRAME, type RelayControl } from './relay/relayFrames';

class FakeSocket {
  static CONNECTING = 0;
  static OPEN = 1;
  static CLOSING = 2;
  static CLOSED = 3;
  static last: FakeSocket | null = null;
  readyState = 1;
  binaryType = 'blob';
  url: string;
  onopen: ((e: Event) => void) | null = null;
  onclose: ((e: CloseEvent) => void) | null = null;
  onerror: ((e: Event) => void) | null = null;
  onmessage: ((e: MessageEvent) => void) | null = null;
  sent: Uint8Array[] = [];
  send = vi.fn((d: ArrayBuffer | Uint8Array) => { this.sent.push(new Uint8Array(d instanceof Uint8Array ? d : d)); });
  close = vi.fn();
  constructor(url: string) {
    this.url = url;
    FakeSocket.last = this;
  }
  receive(data: Uint8Array) {
    this.onmessage?.(new MessageEvent('message', { data: data.slice().buffer }));
  }
}

function frame(type: number, body: Uint8Array): Uint8Array {
  const out = new Uint8Array(3 + body.length);
  out.set([MARK0, MARK1, type]);
  out.set(body, 3);
  return out;
}
function seqFrame(type: number, seq: number, payload = new Uint8Array()): Uint8Array {
  const body = new Uint8Array(8 + payload.length);
  new DataView(body.buffer).setBigUint64(0, BigInt(seq));
  body.set(payload, 8);
  return frame(type, body);
}
const hello = (epoch: string, head: number) =>
  frame(FRAME.HELLO, new TextEncoder().encode(JSON.stringify({ v: 1, epoch, head, maxMessage: 1 << 20 })));

async function sealed(keyString: string, plain: number[]): Promise<Uint8Array<ArrayBuffer>> {
  const key = await importEncryptionKey(keyString);
  const enc = await encrypt(key, new Uint8Array(plain));
  const out = new Uint8Array(2 + enc.length);
  out.set([0xe2, 0xe2]);
  out.set(enc, 2);
  return out;
}

function memoryStore() {
  const map = new Map<string, string>();
  return new RelayCursorStore({ getItem: (k) => map.get(k) ?? null, setItem: (k, v) => { map.set(k, v); }, removeItem: (k) => { map.delete(k); } }, 0);
}

describe('EncryptedWebSocket with the relay log', () => {
  const original = globalThis.WebSocket;
  beforeEach(() => {
    (globalThis as { WebSocket: unknown }).WebSocket = FakeSocket;
    delays.length = 0;
  });
  afterEach(() => {
    (globalThis as { WebSocket: unknown }).WebSocket = original;
  });

  it('hands messages to y-websocket in their order of arrival, whatever the decryption time', async () => {
    const key = await generateEncryptionKey();
    const Socket = createEncryptedWebSocketClass(key);
    const ws = new Socket('ws://relay/room?async=1') as unknown as EncryptedWebSocket;
    const got: number[] = [];
    ws.onmessage = (e) => got.push(new Uint8Array(e.data as ArrayBuffer)[1]);
    const sock = FakeSocket.last!;
    const msgs = await Promise.all([1, 2, 3, 4, 5].map((n) => sealed(key, [0, n])));
    // Clé prête : sans file de réception, les déchiffrements se chevaucheraient
    await vi.waitFor(() => expect((ws as unknown as { keyReady: boolean }).keyReady).toBe(true));
    delays.push(60, 0, 30, 0, 0);
    for (const m of msgs) sock.receive(m);
    await vi.waitFor(() => expect(got).toEqual([1, 2, 3, 4, 5]), { timeout: 2000 });
  });

  it('asks for what follows its cursor and keeps the cursor up to date', async () => {
    const key = await generateEncryptionKey();
    const cursors = memoryStore();
    cursors.set('room', { epoch: 'e1', seq: 4 });
    const Socket = createEncryptedWebSocketClass(key, undefined, null, 'ws', { roomId: 'room', cursors });
    const ws = new Socket('ws://relay/room?async=1&token=t') as unknown as EncryptedWebSocket;
    const sock = FakeSocket.last!;
    expect(new URL(sock.url).searchParams.get('since')).toBe('e1:4');
    expect(new URL(sock.url).searchParams.get('token')).toBe('t');
    const got: number[][] = [];
    ws.onmessage = (e) => got.push(Array.from(new Uint8Array(e.data as ArrayBuffer)));

    sock.receive(hello('e1', 6));
    sock.receive(seqFrame(FRAME.MSG, 5, await sealed(key, [0, 2, 5])));
    sock.receive(seqFrame(FRAME.SKIP, 6));
    sock.receive(frame(FRAME.LIVE, await sealed(key, [0, 2, 99])));
    sock.receive(seqFrame(FRAME.MSG, 7, await sealed(key, [0, 2, 7])));
    await vi.waitFor(() => expect(got.length).toBe(3));
    expect(got).toEqual([[0, 2, 5], [0, 2, 99], [0, 2, 7]]);
    expect(ws.relayInfo).toMatchObject({ epoch: 'e1', cursor: 7, backlogHead: 6, caughtUp: true });
    cursors.flush();
    expect(cursors.get('room')).toEqual({ epoch: 'e1', seq: 7 });

    // Reconnexion : y-websocket recrée la socket, qui relit le curseur
    new Socket('ws://relay/room?async=1&token=t');
    expect(new URL(FakeSocket.last!.url).searchParams.get('since')).toBe('e1:7');
  });

  it('starts over when the relay epoch changed', async () => {
    const key = await generateEncryptionKey();
    const cursors = memoryStore();
    cursors.set('room', { epoch: 'old', seq: 40 });
    const Socket = createEncryptedWebSocketClass(key, undefined, null, 'ws', { roomId: 'room', cursors });
    const ws = new Socket('ws://relay/room?async=1') as unknown as EncryptedWebSocket;
    FakeSocket.last!.receive(hello('new', 3));
    await vi.waitFor(() => expect(ws.relayInfo).not.toBeNull());
    expect(ws.relayInfo).toMatchObject({ epoch: 'new', cursor: 0, caughtUp: false });
  });

  it('drops sync requests and presences of the backlog, not live ones', async () => {
    const key = await generateEncryptionKey();
    const Socket = createEncryptedWebSocketClass(key, undefined, null, 'ws', { roomId: 'r', cursors: memoryStore() });
    const ws = new Socket('ws://relay/r?async=1') as unknown as EncryptedWebSocket;
    const got: number[][] = [];
    ws.onmessage = (e) => got.push(Array.from(new Uint8Array(e.data as ArrayBuffer)));
    const sock = FakeSocket.last!;
    sock.receive(hello('e', 3));
    sock.receive(seqFrame(FRAME.MSG, 1, await sealed(key, [0, 0, 1])));  // step 1 ancien
    sock.receive(seqFrame(FRAME.MSG, 2, await sealed(key, [1, 1])));     // présence ancienne
    sock.receive(seqFrame(FRAME.MSG, 3, await sealed(key, [0, 2, 3])));  // mise à jour : gardée
    sock.receive(seqFrame(FRAME.MSG, 4, await sealed(key, [0, 0, 4])));  // step 1 en direct
    await vi.waitFor(() => expect(ws.relayInfo?.cursor).toBe(4));
    expect(got).toEqual([[0, 2, 3], [0, 0, 4]]);
  });

  it('passes control messages and posts checkpoints with a clear header', async () => {
    const key = await generateEncryptionKey();
    const controls: RelayControl[] = [];
    const Socket = createEncryptedWebSocketClass(key, undefined, null, 'ws', {
      roomId: 'r', cursors: memoryStore(), onControl: (c) => controls.push(c),
    });
    const ws = new Socket('ws://relay/r?async=1') as unknown as EncryptedWebSocket;
    const sock = FakeSocket.last!;
    // Sans le journal (relais ancien), pas de point de reprise
    await vi.waitFor(() => expect(ws.sendCheckpoint(new Uint8Array([0, 2, 0]), { id: new Uint8Array(8), i: 0, n: 1, covers: 0 })).toBe(false));
    sock.receive(hello('e', 0));
    sock.receive(frame(FRAME.CONTROL, new TextEncoder().encode('{"type":"checkpoint-wanted"}')));
    await vi.waitFor(() => expect(controls).toEqual([{ type: 'checkpoint-wanted' }]));
    expect(ws.sendCheckpoint(new Uint8Array([0, 2, 7]), { id: new Uint8Array([9, 9, 9, 9, 9, 9, 9, 9]), i: 0, n: 1, covers: 0 })).toBe(true);
    await ws.flush();
    const out = sock.sent.at(-1)!;
    expect(Array.from(out.subarray(0, 3))).toEqual([MARK0, MARK1, FRAME.CHECKPOINT]);
    expect(Array.from(out.subarray(3, 11))).toEqual([9, 9, 9, 9, 9, 9, 9, 9]);
    expect(Array.from(out.subarray(27, 29))).toEqual([0xe2, 0xe2]); // le contenu reste chiffré
    expect(out.length).toBeGreaterThan(27 + 2 + 12 + 3);
  });

  it('an older relay (no frames) works as before', async () => {
    const key = await generateEncryptionKey();
    const Socket = createEncryptedWebSocketClass(key, undefined, null, 'ws', { roomId: 'r', cursors: memoryStore() });
    const ws = new Socket('ws://relay/r?async=1') as unknown as EncryptedWebSocket;
    const got: number[][] = [];
    ws.onmessage = (e) => got.push(Array.from(new Uint8Array(e.data as ArrayBuffer)));
    FakeSocket.last!.receive(await sealed(key, [0, 0, 1]));
    await vi.waitFor(() => expect(got).toEqual([[0, 0, 1]]));
    expect(ws.relayInfo).toBeNull();
  });

  it('tells y-websocket the socket is open only once the backlog is in', async () => {
    const key = await generateEncryptionKey();
    const Socket = createEncryptedWebSocketClass(key, undefined, null, 'ws', { roomId: 'r', cursors: memoryStore() });
    const ws = new Socket('ws://relay/r?async=1') as unknown as EncryptedWebSocket;
    const opened = vi.fn();
    ws.onopen = opened;
    const sock = FakeSocket.last!;
    sock.onopen?.(new Event('open'));
    sock.receive(hello('e', 2));
    sock.receive(seqFrame(FRAME.MSG, 1, await sealed(key, [0, 2, 1])));
    await vi.waitFor(() => expect(ws.relayInfo?.cursor).toBe(1));
    expect(opened).not.toHaveBeenCalled();
    sock.receive(seqFrame(FRAME.SKIP, 2));
    await vi.waitFor(() => expect(opened).toHaveBeenCalledTimes(1));
  });

  it('with an older relay (plain messages or no hello), opens without waiting for a backlog', async () => {
    const key = await generateEncryptionKey();
    const Socket = createEncryptedWebSocketClass(key, undefined, null, 'ws', { roomId: 'r', cursors: memoryStore() });
    const a = new Socket('ws://relay/r?async=1') as unknown as EncryptedWebSocket;
    const openedA = vi.fn();
    a.onopen = openedA;
    const sockA = FakeSocket.last!;
    sockA.onopen?.(new Event('open'));
    sockA.receive(await sealed(key, [1, 0]));
    await vi.waitFor(() => expect(openedA).toHaveBeenCalledTimes(1));

    const b = new Socket('ws://relay/r?async=1') as unknown as EncryptedWebSocket;
    const openedB = vi.fn();
    b.onopen = openedB;
    FakeSocket.last!.onopen?.(new Event('open'));
    await vi.waitFor(() => expect(openedB).toHaveBeenCalledTimes(1), { timeout: 4000 });
  });
});
