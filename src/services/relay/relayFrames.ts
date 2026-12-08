/**
 * Trames du relais (format défini dans relay/roomlog.js, retiré à la fusion de ZN 2.95 :
 * récupérable depuis la branche feat/neuronedb).
 *
 * Le relais n'envoie des trames qu'aux clients qui ont demandé le journal
 * (paramètre `since`). Elles sont en clair et ne portent que des numéros,
 * des tailles et des réglages : le contenu reste chiffré de bout en bout.
 *
 *   marqueur 0xE5 0x51, puis le type :
 *   HELLO (1) JSON · MSG (2) seq u64 + message · SKIP (3) seq u64 ·
 *   LIVE (4) message non numéroté · CONTROL (5) JSON ·
 *   CHECKPOINT (0x10, client → relais) id 8 o + i u32 + n u32 + covers u64 + message
 *
 * Un message y-websocket commence par son type (0 à 3) et un message chiffré
 * par 0xE2 0xE2 : 0xE5 ne peut pas être confondu avec l'un ou l'autre.
 */

export const MARK0 = 0xe5;
export const MARK1 = 0x51;
export const FRAME = { HELLO: 1, MSG: 2, SKIP: 3, LIVE: 4, CONTROL: 5, CHECKPOINT: 0x10 } as const;
const CHECKPOINT_HEADER = 2 + 1 + 8 + 4 + 4 + 8;

export interface RelayHello {
  v: number;
  epoch: string;
  head: number;
  maxMessage: number;
}

export interface RelayControl {
  type: 'checkpoint-wanted' | 'not-kept' | 'checkpoint-refused' | string;
  [key: string]: unknown;
}

export type RelayFrame =
  | { type: 'hello'; hello: RelayHello }
  | { type: 'msg'; seq: number; payload: Uint8Array }
  | { type: 'skip'; seq: number }
  | { type: 'live'; payload: Uint8Array }
  | { type: 'control'; control: RelayControl }
  | { type: 'unknown' };

export function isRelayFrame(data: Uint8Array): boolean {
  return data.length >= 3 && data[0] === MARK0 && data[1] === MARK1;
}

function readU64(data: Uint8Array, offset: number): number {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  return Number(view.getBigUint64(offset));
}

function readJson<T>(data: Uint8Array): T | null {
  try {
    return JSON.parse(new TextDecoder().decode(data.subarray(3))) as T;
  } catch {
    return null;
  }
}

/** Lit une trame du relais ; null si `data` n'en est pas une. */
export function parseRelayFrame(data: Uint8Array): RelayFrame | null {
  if (!isRelayFrame(data)) return null;
  switch (data[2]) {
    case FRAME.HELLO: {
      const hello = readJson<RelayHello>(data);
      return hello && typeof hello.epoch === 'string' ? { type: 'hello', hello } : { type: 'unknown' };
    }
    case FRAME.MSG:
      if (data.length < 11) return { type: 'unknown' };
      return { type: 'msg', seq: readU64(data, 3), payload: data.subarray(11) };
    case FRAME.SKIP:
      if (data.length < 11) return { type: 'unknown' };
      return { type: 'skip', seq: readU64(data, 3) };
    case FRAME.LIVE:
      return { type: 'live', payload: data.subarray(3) };
    case FRAME.CONTROL: {
      const control = readJson<RelayControl>(data);
      return control && typeof control.type === 'string' ? { type: 'control', control } : { type: 'unknown' };
    }
    default:
      return { type: 'unknown' };
  }
}

export interface CheckpointMeta {
  /** 8 octets aléatoires, communs aux morceaux d'un même point */
  id: Uint8Array;
  i: number;
  n: number;
  /** Curseur de l'émetteur quand il a encodé l'état : le point couvre tout jusque-là */
  covers: number;
}

/** Trame de point de reprise : en-tête en clair + message chiffré. */
export function buildCheckpointFrame(meta: CheckpointMeta, encrypted: Uint8Array): Uint8Array {
  const out = new Uint8Array(CHECKPOINT_HEADER + encrypted.length);
  const view = new DataView(out.buffer);
  out[0] = MARK0;
  out[1] = MARK1;
  out[2] = FRAME.CHECKPOINT;
  out.set(meta.id.subarray(0, 8), 3);
  view.setUint32(11, meta.i);
  view.setUint32(15, meta.n);
  view.setBigUint64(19, BigInt(meta.covers));
  out.set(encrypted, CHECKPOINT_HEADER);
  return out;
}

/**
 * Message y-websocket qui n'a de sens qu'en direct : demande d'état (sync
 * step 1), présence (awareness) ou demande de présence. Rejoué depuis le
 * journal, il viendrait d'un pair parti depuis : y répondre gonflerait le
 * journal pour rien, et une présence ancienne ferait apparaître un fantôme.
 */
export function isLiveOnlyMessage(plain: Uint8Array): boolean {
  if (plain.length === 0) return false;
  const type = plain[0];
  if (type === 1 || type === 3) return true; // awareness, query awareness
  return type === 0 && plain.length > 1 && plain[1] === 0; // sync step 1
}

export function formatSince(cursor: { epoch: string; seq: number } | null): string {
  return cursor ? `${cursor.epoch}:${cursor.seq}` : '0';
}
