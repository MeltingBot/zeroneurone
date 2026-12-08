/**
 * Découpe l'état d'un Y.Doc en mises à jour Y.js (format V1) bornées.
 *
 * `Y.encodeStateAsUpdate` produit un seul message : au-delà de la taille
 * admise par le relais, l'émetteur est fermé, et même en dessous un gros
 * message peut être jeté par la contre-pression du relais. Ici, chaque
 * morceau est une mise à jour V1 ordinaire, qu'un pair de n'importe quelle
 * version applique : d'abord les structures (par client, depuis l'horloge
 * que le destinataire a déjà), puis le delete set, lui aussi découpé.
 * Appliqués dans l'ordre, les morceaux reconstituent le même document.
 *
 * Le découpage lit des internes de Y.js (`doc.store.clients`,
 * `struct.write`, `findIndexSS`) : `sliceSupported()` vérifie à la première
 * utilisation, sur un petit document, que la version installée donne bien
 * un document identique. Sinon l'appelant garde l'envoi en un message.
 *
 * Borne : aucun morceau ne dépasse `maxBytes`, sauf une structure seule plus
 * grosse que la borne (un fichier joint d'un bloc, par exemple), envoyée seule.
 *
 * Le générateur relit le document à chaque morceau : on peut modifier le
 * document entre deux morceaux (les structures scindées ou fusionnées sont
 * retrouvées par leur horloge). Ce qui est ajouté après le début n'est pas
 * envoyé : y-websocket le diffuse déjà en direct.
 */

import * as Y from 'yjs';
import * as encoding from 'lib0/encoding';

type StructLike = { id: { client: number; clock: number }; length: number; write(encoder: unknown, offset: number): void };
type DeleteItemLike = { clock: number; len: number };

interface StoreLike {
  clients: Map<number, StructLike[]>;
}

const VARUINT_MAX = 5;

function varUintLength(n: number): number {
  let len = 1;
  while (n > 0x7f) {
    n = Math.floor(n / 128);
    len++;
  }
  return len;
}

function storeOf(doc: Y.Doc): StoreLike {
  return (doc as unknown as { store: StoreLike }).store;
}

/** Octets d'une structure écrite à partir de `offset` (comme le fait Y.js) */
function encodeStruct(struct: StructLike, offset: number): Uint8Array {
  const encoder = new Y.UpdateEncoderV1();
  struct.write(encoder, offset);
  return encoder.toUint8Array();
}

interface Segment {
  client: number;
  clock: number;
  structs: Uint8Array[];
  bytes: number;
}

function encodeStructChunk(segments: Segment[]): Uint8Array {
  const encoder = encoding.createEncoder();
  encoding.writeVarUint(encoder, segments.length);
  for (const seg of segments) {
    encoding.writeVarUint(encoder, seg.structs.length);
    encoding.writeVarUint(encoder, seg.client);
    encoding.writeVarUint(encoder, seg.clock);
    for (const s of seg.structs) encoding.writeUint8Array(encoder, s);
  }
  encoding.writeVarUint(encoder, 0); // delete set vide
  return encoding.toUint8Array(encoder);
}

export interface SliceOptions {
  /**
   * Seulement jusqu'à ces horloges, et seulement ces clients : pour renvoyer
   * le début d'un envoi à un pair arrivé en cours de route.
   */
  until?: Map<number, number>;
  /**
   * Tenu à jour pendant le découpage : horloge atteinte par client. Quand le
   * générateur est suspendu (après un morceau), tout ce qu'elle couvre est
   * dans les morceaux déjà rendus.
   */
  progress?: Map<number, number>;
}

/** Structures que le destinataire n'a pas (`targetSv`), en morceaux bornés. */
export function* sliceStructs(doc: Y.Doc, targetSv: Map<number, number>, maxBytes: number, options: SliceOptions = {}): Generator<Uint8Array> {
  const store = storeOf(doc);
  const { until, progress } = options;
  // L'état au départ : ce qui s'ajoute ensuite part en direct
  const ends = new Map<number, number>();
  for (const client of store.clients.keys()) {
    const end = Y.getState(doc.store, client);
    if (!until) ends.set(client, end);
    else if (until.has(client)) ends.set(client, Math.min(end, until.get(client)!));
  }
  // Même ordre que Y.js : clients par numéro décroissant
  const clients = Array.from(ends.keys()).sort((a, b) => b - a);
  // Réserve : nombre de segments et delete set vide
  const budget = maxBytes - VARUINT_MAX - 1;

  let segments: Segment[] = [];
  let total = 0;

  for (const client of clients) {
    const end = ends.get(client)!;
    let clock = targetSv.get(client) ?? 0;
    while (clock < end) {
      const structs = store.clients.get(client);
      if (!structs || structs.length === 0) break;
      clock = Math.max(clock, structs[0].id.clock);
      if (clock >= end) break;
      let i = Y.findIndexSS(structs as never, clock);
      const seg: Segment = { client, clock, structs: [], bytes: 0 };
      const header = VARUINT_MAX + varUintLength(client) + varUintLength(clock);
      while (i < structs.length && clock < end) {
        const s = structs[i];
        const bytes = encodeStruct(s, clock - s.id.clock);
        const extra = bytes.byteLength + (seg.structs.length === 0 ? header : 0);
        // Ne déborde jamais, sauf une structure seule dans un morceau vide
        if (total + extra > budget && (seg.structs.length > 0 || segments.length > 0)) break;
        seg.structs.push(bytes);
        seg.bytes += bytes.byteLength;
        total += extra;
        clock = s.id.clock + s.length;
        progress?.set(client, clock);
        i++;
      }
      if (seg.structs.length > 0) segments.push(seg);
      if (clock < end || total >= budget) {
        if (segments.length > 0) yield encodeStructChunk(segments);
        segments = [];
        total = 0;
      }
    }
  }
  if (segments.length > 0) yield encodeStructChunk(segments);
}

/** Delete set complet (comme Y.js), en morceaux bornés. */
export function* sliceDeleteSet(doc: Y.Doc, maxBytes: number): Generator<Uint8Array> {
  const ds = Y.createDeleteSetFromStructStore(doc.store) as unknown as { clients: Map<number, DeleteItemLike[]> };
  const budget = maxBytes - 1 - VARUINT_MAX; // 0 structure, nombre de clients
  let parts: Array<[number, DeleteItemLike[]]> = [];
  let total = 0;
  const flush = (): Uint8Array => {
    const encoder = encoding.createEncoder();
    encoding.writeVarUint(encoder, 0);
    encoding.writeVarUint(encoder, parts.length);
    for (const [client, items] of parts) {
      encoding.writeVarUint(encoder, client);
      encoding.writeVarUint(encoder, items.length);
      for (const it of items) {
        encoding.writeVarUint(encoder, it.clock);
        encoding.writeVarUint(encoder, it.len);
      }
    }
    parts = [];
    total = 0;
    return encoding.toUint8Array(encoder);
  };
  for (const [client, items] of Array.from(ds.clients.entries()).sort((a, b) => b[0] - a[0])) {
    let k = 0;
    while (k < items.length) {
      const header = varUintLength(client) + VARUINT_MAX;
      const part: DeleteItemLike[] = [];
      let used = header;
      while (k < items.length) {
        const it = items[k];
        const size = varUintLength(it.clock) + varUintLength(it.len);
        if (total + used + size > budget && (part.length > 0 || parts.length > 0)) break;
        part.push(it);
        used += size;
        k++;
      }
      if (part.length > 0) {
        parts.push([client, part]);
        total += used;
      }
      if (k < items.length) yield flush();
    }
  }
  if (parts.length > 0) yield flush();
}

/**
 * Tout ce qui manque à un destinataire dont le vecteur d'état est `targetSv`
 * (vide : tout le document), en mises à jour V1 d'au plus `maxBytes`.
 */
export function* sliceState(doc: Y.Doc, targetSv: Map<number, number> = new Map(), maxBytes = 1024 * 1024, options: SliceOptions = {}): Generator<Uint8Array> {
  if (maxBytes < 64) throw new Error('sliceState: maxBytes too small');
  yield* sliceStructs(doc, targetSv, maxBytes, options);
  yield* sliceDeleteSet(doc, maxBytes);
}

let supported: boolean | null = null;

/**
 * Le découpage donne-t-il, avec la version de Y.js installée, un document
 * identique ? Vérifié une fois, sur un petit document qui couvre les cas
 * délicats (texte scindé, suppressions, carte, tableau, binaire).
 */
export function sliceSupported(): boolean {
  if (supported !== null) return supported;
  try {
    const src = new Y.Doc();
    const other = new Y.Doc();
    const text = src.getText('t');
    text.insert(0, 'abcdefghijklmnopqrstuvwxyz');
    text.delete(3, 5);
    text.insert(10, 'XYZ');
    const map = src.getMap('m');
    map.set('a', 1);
    map.set('a', { nested: [1, 2, 3] });
    map.set('bin', new Uint8Array([1, 2, 3]));
    const arr = new Y.Array<number>();
    map.set('arr', arr);
    arr.push([1, 2, 3, 4, 5]);
    arr.delete(1, 2);
    other.getMap('m').set('other', 'x');
    Y.applyUpdate(src, Y.encodeStateAsUpdate(other));
    const dst = new Y.Doc();
    for (const chunk of sliceState(src, new Map(), 64)) Y.applyUpdate(dst, chunk);
    // Référence : l'envoi en un message (Y.js ne rend pas toujours les octets de la source)
    const ref = new Y.Doc();
    Y.applyUpdate(ref, Y.encodeStateAsUpdate(src));
    const a = Y.encodeStateAsUpdate(ref);
    const b = Y.encodeStateAsUpdate(dst);
    supported = a.byteLength === b.byteLength && a.every((x, i) => x === b[i])
      && !(dst.store as unknown as { pendingStructs: unknown }).pendingStructs;
  } catch {
    supported = false;
  }
  if (!supported) console.warn('[sliceState] Unsupported Yjs version: the state is sent in one message');
  return supported;
}
