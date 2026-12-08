/**
 * Nouveau client face à l'ancien relais (relay/legacy/index-3.js, celui déployé avant les points
 * de reprise), copie figée pour que la compatibilité tienne aux prochains changements.
 * Bout en bout, sous Node : y-websocket, EncryptedWebSocket avec le vrai chiffrement, curseur demandé
 * (que l'ancien relais ignore) et réponse découpée avec accusés.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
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
  const child: ChildProcess = spawn(process.execPath, [join(process.cwd(), 'relay', 'legacy', 'index-3.js')], {
    env: { ...process.env, PORT: String(port), HOST: '127.0.0.1', ...env },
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

const sorted = (d: Y.Doc) => JSON.stringify(Object.entries(d.getMap('m').toJSON()).sort(([a], [b]) => (a < b ? -1 : 1)));
function same(a: Y.Doc, b: Y.Doc): boolean {
  return Buffer.from(Y.encodeStateVector(a)).equals(Buffer.from(Y.encodeStateVector(b)))
    && sorted(a) === sorted(b)
    && Y.equalDeleteSets(Y.createDeleteSetFromStructStore(a.store), Y.createDeleteSetFromStructStore(b.store))
    && !b.store.pendingStructs && !b.store.pendingDs;
}
async function until(cond: () => boolean, ms = 8000) {
  const t0 = Date.now();
  while (!cond()) {
    if (Date.now() - t0 > ms) throw new Error('timeout');
    await sleep(20);
  }
}
const roomName = () => 'r' + Math.random().toString(36).slice(2, 12);


describe('nouveau client, ancien relais', () => {
  let relay: Relay;
  beforeAll(async () => { relay = await startRelay(); });
  afterAll(async () => { await relay.stop(); });

  for (const async of [true, false]) {
    it(`deux pairs présents se synchronisent, petit et gros dossier, puis en direct (async=${async})`, async () => {
      for (const big of [false, true]) {
        const room = roomName();
        const key = await generateEncryptionKey();
        const a = new Y.Doc();
        const m = a.getMap('m');
        const n = big ? 6000 : 20;
        a.transact(() => { for (let i = 0; i < n; i++) m.set('k' + i, 'v'.repeat(big ? 1000 : 10) + i); });
        const pa = peer(relay, room, key, a, memoryCursors(), { async });
        await sleep(300);
        const b = new Y.Doc();
        const pb = peer(relay, room, key, b, memoryCursors(), { async });
        await until(() => same(a, b), 30_000);
        a.getMap('m').set('live-a', 1);
        b.getMap('m').set('live-b', 2);
        await until(() => same(a, b) && b.getMap('m').get('live-a') === 1 && a.getMap('m').get('live-b') === 2, 10_000);
        expect(pa.closes.filter((c) => c === 1009)).toEqual([]);
        await pa.leave();
        await pb.leave();
      }
    }, 90_000);
  }
});
