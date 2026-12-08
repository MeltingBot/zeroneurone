/**
 * Réponse découpée, contre un faux relais qui fait comme le vrai en salle non
 * gardée : il jette un message pour un destinataire qui a plus de 4 Mio en
 * attente. Le lecteur est lent (sa socket est suspendue un moment).
 */
import { describe, it, expect, afterEach } from 'vitest';
import * as Y from 'yjs';
import { WebsocketProvider } from 'y-websocket';
import { createRequire } from 'node:module';

// `ws` (paquet Node, sans types dans le projet) : serveur du faux relais et
// client dont on peut suspendre la socket
interface NodeSocket {
  readyState: number;
  bufferedAmount: number;
  send(data: Uint8Array | Buffer): void;
  terminate(): void;
  on(event: string, cb: (...args: never[]) => void): void;
  once(event: string, cb: (...args: never[]) => void): void;
}
interface NodeSocketClass { new (url: string): NodeSocket; OPEN: number }
interface NodeServer {
  clients: Set<NodeSocket>;
  address(): unknown;
  close(cb: () => void): void;
  on(event: 'connection', cb: (ws: NodeSocket, req: { url?: string }) => void): void;
  once(event: string, cb: () => void): void;
}
const wsLib = createRequire(import.meta.url)('ws') as {
  WebSocket: NodeSocketClass;
  WebSocketServer: new (opts: object) => NodeServer;
};
const NodeWebSocket = wsLib.WebSocket;
const WebSocketServer = wsLib.WebSocketServer;
type NodeWebSocket = NodeSocket;
import * as encoding from 'lib0/encoding';
import * as decoding from 'lib0/decoding';
import * as syncProtocol from 'y-protocols/sync';
import * as awarenessProtocol from 'y-protocols/awareness';
import { installChunkedSync, estimateDiffBytes, type ChunkedSync } from './chunkedSync';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const LIMIT = 4 * 1024 * 1024;

interface FakeRelay { url: string; dropped: number; maxMessage: number; updates: number; close(): Promise<void> }

async function fakeRelay(): Promise<FakeRelay> {
  const wss = new WebSocketServer({ port: 0, host: '127.0.0.1', perMessageDeflate: false, maxPayload: 100 * 1024 * 1024 });
  await new Promise<void>((r) => wss.once('listening', () => r()));
  const rooms = new Map<string, Set<NodeWebSocket>>();
  const relay: FakeRelay = {
    url: `ws://127.0.0.1:${(wss.address() as { port: number }).port}`,
    dropped: 0,
    maxMessage: 0,
    updates: 0,
    close: () => new Promise<void>((r) => { for (const c of wss.clients) c.terminate(); wss.close(() => r()); }),
  };
  wss.on('connection', (ws, req) => {
    const room = req.url ?? '/';
    if (!rooms.has(room)) rooms.set(room, new Set());
    rooms.get(room)!.add(ws);
    ws.on('message', (data: Buffer) => {
      relay.maxMessage = Math.max(relay.maxMessage, data.length);
      if (data[0] === 0 && data[1] === 2) relay.updates++;
      for (const c of rooms.get(room)!) {
        if (c === ws || c.readyState !== NodeWebSocket.OPEN) continue;
        if (c.bufferedAmount > LIMIT) { relay.dropped++; continue; }
        c.send(data);
      }
    });
    ws.on('close', () => rooms.get(room)!.delete(ws));
  });
  return relay;
}

function bigDoc(): Y.Doc {
  const doc = new Y.Doc();
  const els = doc.getMap('elements');
  doc.transact(() => {
    for (let i = 0; i < 20000; i++) {
      const m = new Y.Map();
      els.set('el-' + i, m);
      m.set('label', 'Élément ' + i + ' ' + 'x'.repeat(60));
      m.set('position', { x: i, y: i });
    }
  });
  const assets = new Y.Array<Uint8Array>();
  doc.getMap('assets').set('a', assets);
  for (let i = 0; i < 16; i++) {
    const u = new Uint8Array(512 * 1024);
    for (let j = 0; j < u.length; j += 101) u[j] = (i * 7 + j) & 255;
    assets.push([u]);
  }
  return doc;
}

const same = (a: Y.Doc, b: Y.Doc) =>
  Buffer.from(Y.encodeStateVector(a)).equals(Buffer.from(Y.encodeStateVector(b)))
  && Y.encodeStateAsUpdate(a, Y.encodeStateVector(b)).byteLength === Y.encodeStateAsUpdate(a, Y.encodeStateVector(a)).byteLength
  && !b.store.pendingStructs && !b.store.pendingDs;

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => { for (const c of cleanups.splice(0).reverse()) await c(); });

async function scenario(acks: boolean) {
  const relay = await fakeRelay();
  cleanups.push(() => relay.close());
  const docA = bigDoc();
  const pa = new WebsocketProvider(relay.url, 'room', docA, { WebSocketPolyfill: NodeWebSocket as unknown as typeof WebSocket, disableBc: true });
  pa.awareness.setLocalState({ name: 'A' });
  cleanups.push(() => pa.destroy());
  const sync: ChunkedSync = installChunkedSync(pa, { acks, ackGraceMs: 500 });
  cleanups.push(() => sync.destroy());
  await new Promise<void>((r) => pa.once('status', ({ status }: { status: string }) => { if (status === 'connected') r(); }));

  // Lecteur : y-websocket tel quel (comme un pair ancien), socket suspendue 3 s
  const docB = new Y.Doc();
  const pb = new WebsocketProvider(relay.url, 'room', docB, { WebSocketPolyfill: NodeWebSocket as unknown as typeof WebSocket, disableBc: true });
  cleanups.push(() => pb.destroy());
  pb.on('status', ({ status }: { status: string }) => {
    const sock = (pb.ws as unknown as { _socket?: { pause(): void; resume(): void } } | null)?._socket;
    if (status === 'connected' && sock) {
      sock.pause();
      setTimeout(() => sock.resume(), 3000);
    }
  });
  let syncedAt = 0;
  pb.on('sync', (s: boolean) => { if (s && !syncedAt) syncedAt = Date.now(); });
  const t0 = Date.now();
  // Le SyncStep2 final suit le dernier morceau : on attend les deux
  while (!(same(docA, docB) && syncedAt > 0) && Date.now() - t0 < 45_000) {
    await sleep(100);
    if (!acks && sync.busy() === false && Date.now() - t0 > 6000) break;
  }
  return { relay, docA, docB, sync, synced: syncedAt > 0 };
}

describe('chunkedSync', () => {
  it('estimates a big difference without encoding everything, and a small one exactly enough', () => {
    const doc = bigDoc();
    const empty = new Map<number, number>();
    expect(estimateDiffBytes(doc, empty, 1024 * 1024)).toBeGreaterThan(1024 * 1024);
    expect(estimateDiffBytes(doc, Y.decodeStateVector(Y.encodeStateVector(doc)), 1024 * 1024)).toBe(0);
  });

  it('a slow reader behind a relay that drops past 4 MiB gets everything, in bounded messages', async () => {
    const { relay, docA, docB, synced } = await scenario(true);
    expect(same(docA, docB)).toBe(true);
    expect(synced).toBe(true);
    expect(relay.dropped).toBe(0);
    // Chaque message reste sous la borne (+ en-têtes), loin des 18 Mio d'un envoi d'un bloc
    expect(relay.maxMessage).toBeLessThan(1024 * 1024 + 1024);
  }, 60_000);

  it('without acknowledgements, the same relay drops chunks (the test does catch losses)', async () => {
    const { relay, docA, docB } = await scenario(false);
    expect(relay.dropped).toBeGreaterThan(0);
    expect(same(docA, docB)).toBe(false);
  }, 40_000);

  it('sends the whole state in chunks before leaving (unshare)', async () => {
    const relay = await fakeRelay();
    cleanups.push(() => relay.close());
    const docA = bigDoc();
    const pa = new WebsocketProvider(relay.url, 'room2', docA, { WebSocketPolyfill: NodeWebSocket as unknown as typeof WebSocket, disableBc: true });
    cleanups.push(() => pa.destroy());
    const sync = installChunkedSync(pa, { ackGraceMs: 500 });
    cleanups.push(() => sync.destroy());
    await new Promise<void>((r) => pa.once('status', ({ status }: { status: string }) => { if (status === 'connected') r(); }));
    // B ne demande rien (pas de SyncStep1) : seul l'envoi complet de A le remplit
    const docB = new Y.Doc();
    const b = new NodeWebSocket(`${relay.url}/room2`);
    cleanups.push(() => b.terminate());
    b.on('message', (data: Buffer) => {
      const dec = decoding.createDecoder(new Uint8Array(data));
      if (decoding.readVarUint(dec) !== 0) return;
      const enc = encoding.createEncoder();
      encoding.writeVarUint(enc, 0);
      syncProtocol.readSyncMessage(dec, enc, docB, null);
      if (encoding.length(enc) > 1) b.send(encoding.toUint8Array(enc));
    });
    await new Promise<void>((r) => b.once('open', () => r()));
    // Sa présence : A sait qu'un pair attend ses accusés
    const awareness = new awarenessProtocol.Awareness(docB);
    // Horloge 0 : ignorée par les pairs ; un état posé la fait passer à 1
    awareness.setLocalState({ name: 'B' });
    const enc = encoding.createEncoder();
    encoding.writeVarUint(enc, 1);
    encoding.writeVarUint8Array(enc, awarenessProtocol.encodeAwarenessUpdate(awareness, [docB.clientID]));
    b.send(encoding.toUint8Array(enc));
    const tp = Date.now();
    while (pa.awareness.getStates().size < 2 && Date.now() - tp < 20_000) await sleep(20);
    expect(pa.awareness.getStates().size).toBe(2);
    const before = relay.maxMessage;
    await sync.sendFullState();
    const t1 = Date.now();
    while (!same(docA, docB) && Date.now() - t1 < 30_000) await sleep(100);
    expect(relay.dropped).toBe(0);
    expect(same(docA, docB)).toBe(true);
    awareness.destroy();
    expect(Math.max(before, relay.maxMessage)).toBeLessThan(1024 * 1024 + 1024);
  }, 60_000);

  it('a peer that asks the same thing while an answer is under way still gets everything', async () => {
    const relay = await fakeRelay();
    cleanups.push(() => relay.close());
    const opts = { WebSocketPolyfill: NodeWebSocket as unknown as typeof WebSocket, disableBc: true };
    const docA = bigDoc();
    const pa = new WebsocketProvider(relay.url, 'room3', docA, opts);
    pa.awareness.setLocalState({ name: 'A' });
    cleanups.push(() => pa.destroy());
    const sync = installChunkedSync(pa, { ackGraceMs: 2000 });
    cleanups.push(() => sync.destroy());
    await new Promise<void>((r) => pa.once('status', ({ status }: { status: string }) => { if (status === 'connected') r(); }));

    const docB = new Y.Doc();
    const pb = new WebsocketProvider(relay.url, 'room3', docB, opts);
    pb.awareness.setLocalState({ name: 'B' });
    cleanups.push(() => pb.destroy());
    // B accuse sans rien partager : C ne peut tenir le début que de A
    const handlers = pb.messageHandlers as unknown as Array<(e: encoding.Encoder, d: decoding.Decoder, ...rest: unknown[]) => void>;
    const original = handlers[0];
    handlers[0] = (enc, dec, ...rest) => {
      const start = dec.pos;
      if (decoding.readVarUint(dec) === 0) {
        decoding.readVarUint8Array(dec);
        encoding.writeVarUint(enc, 0);
        encoding.writeVarUint(enc, 1);
        encoding.writeVarUint8Array(enc, Y.encodeStateAsUpdate(new Y.Doc()));
        return;
      }
      dec.pos = start;
      original(enc, dec, ...rest);
    };
    // Quelques morceaux partis vers B, puis C arrive avec la même demande (document vide)
    const t0 = Date.now();
    while (relay.updates < 3 && Date.now() - t0 < 10_000) await sleep(5);
    expect(sync.busy()).toBe(true);
    const docC = new Y.Doc();
    const pc = new WebsocketProvider(relay.url, 'room3', docC, opts);
    pc.awareness.setLocalState({ name: 'C' });
    cleanups.push(() => pc.destroy());
    let cSynced = false;
    pc.on('sync', (v: boolean) => { if (v) cSynced = true; });

    const t1 = Date.now();
    while (!(same(docA, docB) && same(docA, docC) && cSynced) && Date.now() - t1 < 45_000) await sleep(100);
    expect(same(docA, docB)).toBe(true);
    expect(same(docA, docC)).toBe(true);
    expect(cSynced).toBe(true);
    expect(relay.dropped).toBe(0);
  }, 60_000);
});
