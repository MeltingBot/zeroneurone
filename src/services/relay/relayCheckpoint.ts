/**
 * Points de reprise posés auprès du relais.
 *
 * Un point de reprise est un instantané chiffré de tout le document. Le
 * relais le garde à la place de tous les messages qu'il couvre (jusqu'au
 * curseur de l'émetteur) : les retardataires reçoivent le point, puis la
 * suite, au lieu de tout l'historique. On n'en pose que si notre état est
 * complet pour le journal : curseur rattrapé, aucune mise à jour en attente
 * (`encodeStateAsUpdate` laisse de côté ce qui attend une dépendance).
 */

import * as Y from 'yjs';
import * as encoding from 'lib0/encoding';
import type { EncryptedWebSocket } from '../encryptedWebSocket';
import type { RelayControl } from './relayFrames';
import { sliceState, sliceSupported } from '../yjs/sliceState';

// Y.js sync protocol (y-protocols/sync)
const messageSync = 0;
const messageYjsUpdate = 2;
/** Place laissée au chiffrement (préfixe, IV, tag) et à l'en-tête du point */
const OVERHEAD = 128;
/** Taille d'un morceau de point de reprise */
const CHUNK_BYTES = 1024 * 1024;

export type CheckpointResult = 'posted' | 'no-relay' | 'behind' | 'pending' | 'too-large' | 'not-sent';

function updateMessage(update: Uint8Array): Uint8Array {
  const encoder = encoding.createEncoder();
  encoding.writeVarUint(encoder, messageSync);
  encoding.writeVarUint(encoder, messageYjsUpdate);
  encoding.writeVarUint8Array(encoder, update);
  return encoding.toUint8Array(encoder);
}

export function postCheckpoint(ws: EncryptedWebSocket, doc: Y.Doc): CheckpointResult {
  const info = ws.relayInfo;
  if (!info) return 'no-relay';
  if (!info.caughtUp) return 'behind';
  if (doc.store.pendingStructs || doc.store.pendingDs) return 'pending';
  // Tout est encodé d'un coup, au curseur courant : le point couvre exactement
  // ce que le document contenait à cet instant. En morceaux bornés quand le
  // découpage est possible, sinon en un message.
  const updates = sliceSupported()
    ? Array.from(sliceState(doc, new Map(), Math.min(CHUNK_BYTES, info.maxMessage - OVERHEAD)))
    : [Y.encodeStateAsUpdate(doc)];
  if (updates.length === 0) updates.push(Y.encodeStateAsUpdate(doc));
  const messages = updates.map(updateMessage);
  // Une structure seule plus grosse que ce qu'admet le relais fermerait la connexion
  if (messages.some((m) => m.byteLength + OVERHEAD > info.maxMessage)) return 'too-large';
  const id = crypto.getRandomValues(new Uint8Array(8));
  const covers = info.cursor;
  for (let i = 0; i < messages.length; i++) {
    if (!ws.sendCheckpoint(messages[i], { id, i, n: messages.length, covers })) return 'not-sent';
  }
  return 'posted';
}

export interface RelayControlCallbacks {
  /** Le relais ne garde plus nos modifications pour les absents */
  onNotKept?: (reason: 'full' | 'checkpoint-refused') => void;
}

export function handleRelayControl(
  control: RelayControl,
  ws: EncryptedWebSocket,
  doc: Y.Doc | null,
  callbacks: RelayControlCallbacks = {},
): CheckpointResult | null {
  switch (control.type) {
    case 'checkpoint-wanted': {
      if (!doc) return null;
      const result = postCheckpoint(ws, doc);
      if (result === 'too-large') {
        console.warn('[Relay] Checkpoint not posted: one piece of the document exceeds the relay message size');
      }
      return result;
    }
    case 'not-kept':
      callbacks.onNotKept?.('full');
      return null;
    case 'checkpoint-refused':
      console.warn('[Relay] Checkpoint refused by the relay: its kept size per room is too small for this document');
      callbacks.onNotKept?.('checkpoint-refused');
      return null;
    default:
      return null;
  }
}
