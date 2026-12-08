/**
 * Bout en bout, sous Node : vrai relais (relay/index.js), y-websocket,
 * EncryptedWebSocket avec le vrai chiffrement : réponse découpée au SyncStep1.
 * Les cas du journal de reprise (relay/roomlog.js) sont partis avec lui, à la
 * fusion de ZN 2.95 (relais de la production) ; le client reste compatible
 * avec un relais sans trames (legacyRelay.integration.test.ts).
 */
import { describe, it, expect } from 'vitest';
import { spawn, type ChildProcess } from 'node:child_process';
import { join } from 'node:path';
import * as Y from 'yjs';
import { WebsocketProvider } from 'y-websocket';

import { createEncryptedWebSocketClass, EncryptedWebSocket } from '../encryptedWebSocket';
import { generateEncryptionKey } from '../cryptoService';
import { RelayCursorStore } from './relayCursor';
import { handleRelayControl } from './relayCheckpoint';
import { installChunkedSync } from '../yjs/chunkedSync';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

interface Relay { url: string; port: number; logs: string[]; stop(): Promise<void> }

async function startRelay(env: Record<string, string> = {}): Promise<Relay> {
  // Port tiré au hasard : on en essaie un autre s'il est déjà pris
  for (let attempt = 0; ; attempt++) {
    try {
      return await startRelayOn(48100 + Math.floor(Math.random() * 800), env);
    } catch (err) {
      if (attempt >= 4 || !String(err).includes('EADDRINUSE')) throw err;
    }
  }
}

async function startRelayOn(port: number, env: Record<string, string>): Promise<Relay> {
  const child: ChildProcess = spawn(process.execPath, [join(process.cwd(), 'relay', 'index.js')], {
    env: { ...process.env, PORT: String(port), HOST: '127.0.0.1', CHECKPOINT_CHECK_S: '1', CHECKPOINT_MIN_INTERVAL_S: '0', ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const logs: string[] = [];
  child.stdout!.on('data', (d) => logs.push(...String(d).split('\n').filter(Boolean)));
  child.stderr!.on('data', (d) => logs.push(...String(d).split('\n').filter(Boolean)));
  const t0 = Date.now();
  while (!logs.some((l) => l.includes('relay server v'))) {
    if (child.exitCode !== null || Date.now() - t0 > 5000) throw new Error('relay did not start: ' + logs.join('\n'));
    await sleep(20);
  }
  return {
    url: `ws://127.0.0.1:${port}`, port, logs,
    stop: () => new Promise<void>((resolve) => { child.once('exit', () => resolve()); child.kill('SIGTERM'); }),
  };
}

function memoryCursors() {
  const map = new Map<string, string>();
  return new RelayCursorStore({ getItem: (k) => map.get(k) ?? null, setItem: (k, v) => { map.set(k, v); }, removeItem: (k) => { map.delete(k); } }, 0);
}

/** Un pair comme ZN : y-websocket + socket chiffrée qui garde le curseur. */
function peer(relay: Relay, room: string, key: string, doc: Y.Doc, cursors: RelayCursorStore, { async = true } = {}) {
  let provider: WebsocketProvider | null = null;
  const Socket = createEncryptedWebSocketClass(key, undefined, null, 'ws', async ? {
    roomId: room,
    cursors,
    onControl: (control, ws) => handleRelayControl(control, ws, doc),
  } : undefined);
  provider = new WebsocketProvider(relay.url, `${room}?${async ? 'async=1&' : ''}token=t`, doc, {
    WebSocketPolyfill: Socket, disableBc: true, maxBackoffTime: 500,
  });
  const chunked = installChunkedSync(provider);
  const closes: number[] = [];
  provider.on('connection-close', (ev: CloseEvent | null) => { if (ev) closes.push(ev.code); });
  return {
    provider,
    closes,
    get ws() { return provider!.ws as unknown as EncryptedWebSocket | null; },
    async caughtUp(ms = 8000) {
      const t0 = Date.now();
      while (!(this.ws?.relayInfo?.caughtUp)) {
        if (Date.now() - t0 > ms) throw new Error('not caught up');
        await sleep(20);
      }
    },
    async leave() {
      const ws = provider!.ws;
      if (ws instanceof EncryptedWebSocket) await ws.flush();
      await sleep(100);
      chunked.destroy();
      provider!.destroy();
      cursors.flush();
    },
  };
}

async function until(cond: () => boolean, ms = 8000) {
  const t0 = Date.now();
  while (!cond()) {
    if (Date.now() - t0 > ms) throw new Error('timeout');
    await sleep(20);
  }
}
const roomName = () => 'r' + Math.random().toString(36).slice(2, 12);

describe('relais asynchrone, bout en bout', () => {
  describe('gros dossier, relais limité à 2 Mio par message', () => {
    function bigDoc(): Y.Doc {
      const doc = new Y.Doc();
      const m = doc.getMap('m');
      doc.transact(() => { for (let i = 0; i < 5000; i++) m.set('k' + i, 'v' + i + 'x'.repeat(100)); });
      const assets = new Y.Array<Uint8Array>();
      m.set('assets', assets);
      for (let i = 0; i < 10; i++) {
        const u = new Uint8Array(600 * 1024);
        for (let j = 0; j < u.length; j += 89) u[j] = (i + j) & 255;
        assets.push([u]);
      }
      return doc;
    }
    const svSame = (a: Y.Doc, b: Y.Doc) => Buffer.from(Y.encodeStateVector(a)).equals(Buffer.from(Y.encodeStateVector(b)))
      && !b.store.pendingStructs && !b.store.pendingDs;

    it('salle en direct : l\'arrivant reçoit tout en morceaux, l\'émetteur n\'est jamais fermé', async () => {
      const r = await startRelay({ MAX_MESSAGE_SIZE_MB: '2' });
      try {
        const room = roomName();
        const key = await generateEncryptionKey();
        const docA = bigDoc();
        expect(Y.encodeStateAsUpdate(docA).byteLength).toBeGreaterThan(6 * 1024 * 1024);
        const a = peer(r, room, key, docA, memoryCursors(), { async: false });
        await until(() => a.provider.wsconnected);
        const docB = new Y.Doc();
        const b = peer(r, room, key, docB, memoryCursors(), { async: false });
        await until(() => svSame(docA, docB), 20_000);
        expect(a.closes).toEqual([]);
        expect(r.logs.some((l) => l.includes('Message too large') || l.includes('oversized'))).toBe(false);
        await Promise.all([a.leave(), b.leave()]);
      } finally {
        await r.stop();
      }
    }, 40_000);
  });
});
