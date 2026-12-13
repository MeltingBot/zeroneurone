// Worker auxiliaire d'écriture de lots (`bulkPool.ts`) : rouvre le répertoire OPFS de la base et y écrit
// les lots que le Worker du moteur lui envoie. Il reçoit la clé HKDF non extractible le temps du
// chargement ; le moteur le termine ensuite. Les lots se compressent sur place (le moteur a un seul budget
// de cœurs) ; une fusion de paquet, elle, confie ses blocs à des Workers de compression (`deflatePool.ts`),
// comme la compaction sur place dans le moteur : sans eux, une fusion de 1 M de documents prenait environ
// 70 s au lieu de 50 (banc Firefox). Ces Workers vivent jusqu'à la fin de l'auxiliaire.

import { resumeDeflatePool, suspendDeflatePool } from '../crypto/deflatePool';
import { BulkHelper, type HelperReply, type HelperRequest } from './bulkHelper';
import { OpfsDir } from './fs';

suspendDeflatePool();

const scope = self as unknown as { onmessage: ((e: MessageEvent<HelperRequest>) => void) | null; postMessage(m: HelperReply): void; __bulkDone?: number; __bulkIndexed?: number; __bulkMerged?: number; __bulkMerging?: number; __bulkMergeSpans?: [number, number][] };

// Lots écrits, lisible depuis les tests navigateur (Worker.evaluate) pour prouver qu'aucun lot n'a été rejoué
let written = 0;
// Segments dont l'index a été construit ici (index déclaré après coup), lisible de même
let indexed = 0;
// Fusions de paquets : nombre terminé, début de celle en cours (ms d'époque, 0 sinon) et intervalles [début, fin]
let merged = 0;
const spans: [number, number][] = [];
scope.__bulkMergeSpans = spans;
scope.__bulkMerging = 0;

const helper = new BulkHelper(
  (reply) => {
    if (reply.t === 'done') scope.__bulkDone = ++written;
    if (reply.t === 'ixdone') scope.__bulkIndexed = ++indexed;
    if (reply.t === 'merged') {
      spans.push([scope.__bulkMerging!, Date.now()]);
      scope.__bulkMerging = 0;
      scope.__bulkMerged = ++merged;
    }
    scope.postMessage(reply);
  },
  (peer) => OpfsDir.at(peer.path),
  // Une fusion ne fait que lire, fusionner et compresser : ses blocs se compressent dans des Workers de compression, comme sur place dans le moteur
  { start: resumeDeflatePool, end: suspendDeflatePool },
);

scope.onmessage = (e) => {
  if (e.data.t === 'merge') scope.__bulkMerging = Date.now(); // début approximatif : à la réception, la chaîne peut le retarder de peu
  void helper.handle(e.data);
};
scope.postMessage({ t: 'ready' });
