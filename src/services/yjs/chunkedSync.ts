/**
 * Réponse découpée au SyncStep1 de y-websocket.
 *
 * y-websocket répond à la demande d'état d'un pair (SyncStep1) par tout ce
 * qui lui manque, en un seul message (SyncStep2). Pour un gros dossier, ce
 * message dépasse la taille admise par le relais (l'émetteur est fermé, en
 * boucle) ou se fait jeter par sa contre-pression (4 Mio en attente par
 * destinataire). Ici, au-delà d'environ 1 Mio, la réponse part en morceaux
 * bornés (sliceState), chacun une mise à jour Y.js ordinaire :
 *
 * - après chaque morceau, un SyncStep1 standard sert d'accusé : tout pair,
 *   de n'importe quelle version, y répond par un SyncStep2, après avoir
 *   appliqué le morceau (les messages sont traités dans l'ordre). Un seul
 *   morceau en vol (fenêtre 1) ;
 * - une session à la fois ; deux demandes identiques n'en font qu'une. Une
 *   demande identique à la session en cours, arrivée après ses premiers
 *   morceaux, reçoit ensuite ce début qu'elle n'a pas vu ;
 * - pour finir, un SyncStep2 vide : le destinataire passe « synchronisé ».
 *
 * Le côté réception n'a rien à faire de spécial : il applique des mises à
 * jour. Il note seulement quand des données arrivent (`lastDataAt`), pour
 * ne pas ouvrir un dossier vide pendant que les morceaux arrivent.
 */

import * as Y from 'yjs';
import * as encoding from 'lib0/encoding';
import * as decoding from 'lib0/decoding';
import type { WebsocketProvider } from 'y-websocket';
import { sliceState, sliceSupported } from './sliceState';
import { EncryptedWebSocket } from '../encryptedWebSocket';

const messageSync = 0;
const messageYjsSyncStep1 = 0;
const messageYjsSyncStep2 = 1;
const messageYjsUpdate = 2;

type MessageHandler = (
  encoder: encoding.Encoder,
  decoder: decoding.Decoder,
  provider: WebsocketProvider,
  emitSynced: boolean,
  messageType: number,
) => void;

export interface ChunkedSyncOptions {
  /** Taille maximale d'un morceau (1 Mio) */
  chunkBytes?: number;
  /** Au-delà de cette taille estimée, la réponse est découpée (1 Mio) */
  thresholdBytes?: number;
  /** Attente maximale d'un accusé (30 s) */
  ackTimeoutMs?: number;
  /** Après le premier accusé, délai laissé aux autres pairs présents (5 s) */
  ackGraceMs?: number;
  /** Accusés entre les morceaux (true). false : seulement la file locale (tests) */
  acks?: boolean;
  /** File d'envoi locale au-delà de laquelle on attend (4 Mio) */
  maxBufferedBytes?: number;
}

export interface ChunkedSync {
  /** Dernière arrivée de données de synchronisation (mise à jour ou SyncStep2), en ms */
  readonly lastDataAt: number;
  /** Des données de synchronisation sont arrivées depuis l'installation */
  readonly receivedData: boolean;
  /** Une réponse découpée est en cours ou en attente */
  busy(): boolean;
  /** Envoie tout l'état en morceaux (avant de quitter le partage) */
  sendFullState(): Promise<void>;
  destroy(): void;
}

interface Job {
  sv: Map<number, number>;
  final: boolean;
  /** Reprise du début d'une session pour un pair arrivé en cours : jusqu'à ces horloges */
  until?: Map<number, number>;
  /** Horloges déjà envoyées, par client */
  progress: Map<number, number>;
  /** Le delete set a commencé à partir */
  inDeleteSet: boolean;
  sentAny: boolean;
  /** Reprise prévue après cette session */
  replay: Job | null;
  done: () => void;
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

function sameSv(a: Map<number, number>, b: Map<number, number>): boolean {
  if (a.size !== b.size) return false;
  for (const [k, v] of a) if (b.get(k) !== v) return false;
  return true;
}

type StructLike = { id: { clock: number }; length: number; content?: ContentLike; constructor: { name: string } };
type ContentLike = { getRef(): number; str?: string; content?: Uint8Array; arr?: unknown[] };

/**
 * Taille estimée de ce qui manque à un pair, sans tout encoder : on parcourt
 * les structures depuis son horloge et on s'arrête dès que `limit` est
 * dépassé. Le delete set n'est pas compté (il reste petit en pratique).
 */
export function estimateDiffBytes(doc: Y.Doc, sv: Map<number, number>, limit: number): number {
  const clients = (doc as unknown as { store: { clients: Map<number, StructLike[]> } }).store.clients;
  let total = 0;
  for (const [client, structs] of clients) {
    if (structs.length === 0) continue;
    const clock = sv.get(client) ?? 0;
    const last = structs[structs.length - 1];
    if (clock >= last.id.clock + last.length) continue;
    let i = clock <= structs[0].id.clock ? 0 : Y.findIndexSS(structs as never, clock);
    for (; i < structs.length; i++) {
      const content = structs[i].content;
      total += 8;
      if (content) {
        switch (content.getRef()) {
          case 3: total += content.content?.byteLength ?? 0; break;          // binaire
          case 4: total += (content.str?.length ?? 0) * 2; break;            // texte
          case 2: case 8: for (const v of content.arr ?? []) total += typeof v === 'string' ? v.length + 2 : typeof v === 'object' && v !== null ? JSON.stringify(v).length : 9; break;
          default: total += 4;
        }
      }
      if (total > limit) return total;
    }
  }
  return total;
}

/** Mise à jour sans structure (seulement un delete set) : premier octet 0 structure */
function isDeleteSetOnly(update: Uint8Array): boolean {
  return update.length > 0 && update[0] === 0;
}

function updateMessage(update: Uint8Array): Uint8Array {
  const e = encoding.createEncoder();
  encoding.writeVarUint(e, messageSync);
  encoding.writeVarUint(e, messageYjsUpdate);
  encoding.writeVarUint8Array(e, update);
  return encoding.toUint8Array(e);
}

function step1Message(doc: Y.Doc): Uint8Array {
  const e = encoding.createEncoder();
  encoding.writeVarUint(e, messageSync);
  encoding.writeVarUint(e, messageYjsSyncStep1);
  encoding.writeVarUint8Array(e, Y.encodeStateVector(doc));
  return encoding.toUint8Array(e);
}

function emptyStep2Message(): Uint8Array {
  const e = encoding.createEncoder();
  encoding.writeVarUint(e, messageSync);
  encoding.writeVarUint(e, messageYjsSyncStep2);
  encoding.writeVarUint8Array(e, Y.encodeStateAsUpdate(new Y.Doc()));
  return encoding.toUint8Array(e);
}

export function installChunkedSync(provider: WebsocketProvider, options: ChunkedSyncOptions = {}): ChunkedSync {
  const chunkBytes = options.chunkBytes ?? 1024 * 1024;
  const threshold = options.thresholdBytes ?? 1024 * 1024;
  const ackTimeoutMs = options.ackTimeoutMs ?? 30_000;
  const ackGraceMs = options.ackGraceMs ?? 5_000;
  const useAcks = options.acks ?? true;
  const maxBuffered = options.maxBufferedBytes ?? 4 * 1024 * 1024;

  const handlers = provider.messageHandlers as unknown as MessageHandler[];
  const original = handlers[messageSync];
  const doc = provider.doc;
  const queue: Job[] = [];
  let running = false;
  let destroyed = false;
  let acksReceived = 0;
  const state = { lastDataAt: 0, receivedData: false };

  const remotePeers = () => Math.max(0, provider.awareness.getStates().size - 1);

  function send(ws: WebSocket, data: Uint8Array): boolean {
    if (destroyed || provider.ws !== ws || ws.readyState !== 1) return false;
    ws.send(data);
    return true;
  }

  /**
   * File locale vidée, puis accusé des pairs présents (ou délai). `minPeers` :
   * pour une réponse, le demandeur existe même si sa présence n'est pas
   * encore arrivée.
   */
  async function settle(ws: WebSocket, minPeers: number): Promise<boolean> {
    if (ws instanceof EncryptedWebSocket) await ws.flush();
    while (ws.bufferedAmount > maxBuffered) {
      if (destroyed || provider.ws !== ws) return false;
      await sleep(50);
    }
    const peers = Math.max(minPeers, remotePeers());
    if (!useAcks || peers === 0) return provider.ws === ws;
    const before = acksReceived;
    if (!send(ws, step1Message(doc))) return false;
    const t0 = Date.now();
    let firstAt = 0;
    for (;;) {
      if (destroyed || provider.ws !== ws) return false;
      const got = acksReceived - before;
      if (got > 0 && firstAt === 0) firstAt = Date.now();
      if (got >= Math.max(1, minPeers, remotePeers())) return true;
      if (firstAt > 0 && Date.now() - firstAt > ackGraceMs) return true;
      if (Date.now() - t0 > ackTimeoutMs) {
        // Personne ne répond : le pair est parti ; on continue si un relais garde les messages
        return ws instanceof EncryptedWebSocket && ws.relayInfo !== null;
      }
      await sleep(10);
    }
  }

  async function stream(job: Job): Promise<void> {
    const ws = provider.ws as WebSocket | null;
    if (!ws) return;
    const structsDone = () => { job.inDeleteSet = true; };
    for (const chunk of sliceState(doc, job.sv, chunkBytes, { until: job.until, progress: job.progress })) {
      // Plus de structure dans ce morceau : on en est au delete set
      if (isDeleteSetOnly(chunk)) structsDone();
      if (!send(ws, updateMessage(chunk))) return;
      job.sentAny = true;
      if (!(await settle(ws, job.final ? 1 : 0))) return;
    }
    // Avec une reprise prévue, c'est elle qui finira (sinon le pair arrivé en
    // cours passerait « synchronisé » sans le début)
    if (job.final && !job.replay) send(ws, emptyStep2Message());
  }

  async function run(): Promise<void> {
    if (running) return;
    running = true;
    try {
      while (queue.length > 0 && !destroyed) {
        const job = queue[0];
        try {
          await stream(job);
        } catch (err) {
          console.warn('[chunkedSync] Chunked answer failed:', err);
        }
        queue.shift();
        job.done();
      }
    } finally {
      running = false;
    }
  }

  const newJob = (sv: Map<number, number>, final: boolean, done: () => void, until?: Map<number, number>): Job =>
    ({ sv, final, until, progress: new Map(), inDeleteSet: false, sentAny: false, replay: null, done });

  const join = (job: Job): Promise<void> =>
    new Promise((resolve) => { const prev = job.done; job.done = () => { prev(); resolve(); }; });

  function enqueue(sv: Map<number, number>, final: boolean): Promise<void> {
    const current = running ? queue[0] : undefined;
    // Même demande en attente : une seule réponse
    const pending = queue.find((j) => j !== current && !j.until && j.final === final && sameSv(j.sv, sv));
    if (pending) return join(pending);
    // Même demande que la session en cours
    if (current && !current.until && current.final === final && sameSv(current.sv, sv)) {
      if (!current.sentAny) return join(current);
      // Le début est déjà parti : on le renverra ensuite, jusqu'où on en est
      // (tout, si le delete set a commencé : il est renvoyé en entier)
      const until = current.inDeleteSet ? undefined : new Map(current.progress);
      if (current.replay && queue.includes(current.replay) && queue[0] !== current.replay) {
        current.replay.until = until;
        return join(current.replay);
      }
      return new Promise((resolve) => {
        const replay = newJob(sv, final, resolve, until ?? new Map(Array.from(doc.store.clients.keys(), (c) => [c, Y.getState(doc.store, c)])));
        current.replay = replay;
        queue.splice(1, 0, replay);
      });
    }
    return new Promise((resolve) => {
      queue.push(newJob(sv, final, resolve));
      void run();
    });
  }

  const handler: MessageHandler = (encoder, decoder, prov, emitSynced, messageType) => {
    const start = decoder.pos;
    let sub = -1;
    try {
      sub = decoding.readVarUint(decoder);
      if (sub === messageYjsSyncStep1 && !destroyed && sliceSupported()) {
        const sv = Y.decodeStateVector(decoding.readVarUint8Array(decoder));
        if (estimateDiffBytes(doc, sv, threshold) > threshold) {
          // Rien dans `encoder` : y-websocket n'envoie pas de réponse d'un bloc
          void enqueue(sv, true);
          return;
        }
      }
    } catch (err) {
      console.warn('[chunkedSync] Falling back to the standard answer:', err);
    }
    if (sub === messageYjsSyncStep2 || sub === messageYjsUpdate) {
      state.lastDataAt = Date.now();
      state.receivedData = true;
    }
    if (sub === messageYjsSyncStep2) acksReceived++;
    decoder.pos = start;
    original(encoder, decoder, prov, emitSynced, messageType);
  };
  handlers[messageSync] = handler;

  return {
    get lastDataAt() { return state.lastDataAt; },
    get receivedData() { return state.receivedData; },
    busy: () => queue.length > 0,
    sendFullState: () => (sliceSupported() ? enqueue(new Map(), false) : Promise.resolve()),
    destroy() {
      destroyed = true;
      if (handlers[messageSync] === handler) handlers[messageSync] = original;
      for (const job of queue.splice(0)) job.done();
    },
  };
}
