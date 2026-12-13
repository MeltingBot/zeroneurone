// Worker auxiliaire d'écriture de lots (`bulkPool.ts`) : rouvre le répertoire OPFS de la base et y écrit
// les lots que le Worker du moteur lui envoie. Il reçoit la clé HKDF non extractible le temps du
// chargement ; le moteur le termine ensuite. Compresse sur place : le moteur a un seul budget de cœurs.

import { disableDeflatePool } from '../crypto/deflatePool';
import { BulkHelper, type HelperReply, type HelperRequest } from './bulkHelper';
import { OpfsDir } from './fs';

disableDeflatePool();

const scope = self as unknown as { onmessage: ((e: MessageEvent<HelperRequest>) => void) | null; postMessage(m: HelperReply): void; __bulkDone?: number };

// Lots écrits, lisible depuis les tests navigateur (Worker.evaluate) pour prouver qu'aucun lot n'a été rejoué
let written = 0;

const helper = new BulkHelper(
  (reply) => {
    if (reply.t === 'done') scope.__bulkDone = ++written;
    scope.postMessage(reply);
  },
  (peer) => OpfsDir.at(peer.path),
);

scope.onmessage = (e) => void helper.handle(e.data);
scope.postMessage({ t: 'ready' });
