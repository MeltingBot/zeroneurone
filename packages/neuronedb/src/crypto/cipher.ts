// Chiffres authentifiés (AEAD) des blocs de segments (BIGDATA.md §6). Un bloc scellé est
// `nonce ‖ texte chiffré ‖ étiquette` ; le nonce est tiré au hasard à chaque bloc.
// La clé est fournie brute par l'hôte (32 octets) : rien n'est dérivé ici.

import { crc32 } from './crc32';

export type CipherName = 'aes-256-gcm' | 'xchacha20-poly1305' | 'crc32';

export interface BlockCipher {
  readonly name: CipherName;
  readonly nonceBytes: number;
  readonly tagBytes: number;
  /** Rend `nonce ‖ chiffré ‖ étiquette`. */
  seal(plain: Uint8Array, aad: Uint8Array): Promise<Uint8Array>;
  /** Écrit le clair dans `out` (longueur : scellé − nonce − étiquette) ; lève DecryptError si le bloc est refusé. */
  open(sealed: Uint8Array, aad: Uint8Array, out: Uint8Array): Promise<void>;
}

export class DecryptError extends Error {
  override readonly name = 'DecryptError';
}

function checkKey(key: Uint8Array): void {
  if (key.length !== 32) throw new RangeError(`Clé de 32 octets attendue, ${key.length} reçus`);
}

/** AES-256-GCM via WebCrypto (natif, asynchrone), nonce de 96 bits aléatoire. */
export async function aesGcm(key: Uint8Array): Promise<BlockCipher> {
  checkKey(key);
  return aesGcmFromKey(await crypto.subtle.importKey('raw', key as Uint8Array<ArrayBuffer>, 'AES-GCM', false, ['encrypt', 'decrypt']));
}

/** AES-256-GCM sur une clé WebCrypto déjà importée ou dérivée (non extractible). */
export function aesGcmFromKey(k: CryptoKey): BlockCipher {
  const NONCE = 12;
  const TAG = 16;
  return {
    name: 'aes-256-gcm',
    nonceBytes: NONCE,
    tagBytes: TAG,
    async seal(plain, aad) {
      const iv = crypto.getRandomValues(new Uint8Array(NONCE));
      const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: aad as Uint8Array<ArrayBuffer> }, k, plain as Uint8Array<ArrayBuffer>);
      const out = new Uint8Array(NONCE + ct.byteLength);
      out.set(iv, 0);
      out.set(new Uint8Array(ct), NONCE);
      return out;
    },
    async open(sealed, aad, out) {
      let plain: ArrayBuffer;
      try {
        plain = await crypto.subtle.decrypt(
          { name: 'AES-GCM', iv: sealed.subarray(0, NONCE) as Uint8Array<ArrayBuffer>, additionalData: aad as Uint8Array<ArrayBuffer> },
          k,
          sealed.subarray(NONCE) as Uint8Array<ArrayBuffer>,
        );
      } catch {
        throw new DecryptError('Bloc refusé (AES-GCM)');
      }
      if (plain.byteLength !== out.length) throw new DecryptError('Longueur de bloc inattendue');
      out.set(new Uint8Array(plain));
    },
  };
}

/**
 * Fichiers d'une base sans clé : rien n'est chiffré, mais chaque bloc porte un CRC-32 de ses données
 * associées (fichier, index, dernier bloc) et de son clair : `clair ‖ crc`. Même disposition par blocs
 * qu'un fichier chiffré ; un bloc altéré, déplacé, échangé ou tronqué est refusé (DecryptError). Ce
 * n'est pas une protection contre une altération volontaire, seulement contre la corruption.
 */
export const CHECKSUM: BlockCipher = {
  name: 'crc32',
  nonceBytes: 0,
  tagBytes: 4,
  async seal(plain, aad) {
    const out = new Uint8Array(plain.length + 4);
    out.set(plain);
    new DataView(out.buffer).setUint32(plain.length, crc32(plain, crc32(aad)), true);
    return out;
  },
  async open(sealed, aad, out) {
    const len = sealed.length - 4;
    if (len !== out.length) throw new DecryptError('Longueur de bloc inattendue');
    const plain = sealed.subarray(0, len);
    if (crc32(plain, crc32(aad)) !== new DataView(sealed.buffer, sealed.byteOffset + len, 4).getUint32(0, true)) throw new DecryptError('Bloc refusé (CRC-32)');
    out.set(plain);
  },
};

/** Exports du module Rust `neuronedb-crypto` (rust/neuronedb-crypto, compilé en wasm32). */
interface XChaChaExports {
  memory: WebAssembly.Memory;
  nd_alloc(len: number): number;
  nd_free(ptr: number, len: number): void;
  nd_set_key(ptr: number): void;
  nd_clear_key(): void;
  /** Chiffre `buf[0..len]` sur place ; écrit l'étiquette en `tag`. 0 si réussi. */
  nd_seal(buf: number, len: number, nonce: number, aad: number, aadLen: number, tag: number): number;
  /** Déchiffre sur place ; 0 si l'étiquette est valide. */
  nd_open(buf: number, len: number, nonce: number, aad: number, aadLen: number, tag: number): number;
}

/**
 * XChaCha20-Poly1305 en Rust/WASM (crate chacha20poly1305 de RustCrypto), nonce de 192 bits
 * aléatoire. Les blocs sont copiés dans la mémoire du module, traités sur place, puis recopiés.
 */
export async function xchacha(key: Uint8Array, wasm: BufferSource | WebAssembly.Module): Promise<BlockCipher> {
  checkKey(key);
  const module = wasm instanceof WebAssembly.Module ? wasm : await WebAssembly.compile(wasm);
  const instance = await WebAssembly.instantiate(module, {});
  const x = instance.exports as unknown as XChaChaExports;
  const NONCE = 24;
  const TAG = 16;
  let cap = 0;
  let buf = 0;
  const fixed = x.nd_alloc(32 + NONCE + TAG);
  const keyPtr = fixed;
  const noncePtr = fixed + 32;
  const tagPtr = noncePtr + NONCE;
  new Uint8Array(x.memory.buffer, keyPtr, 32).set(key);
  x.nd_set_key(keyPtr);
  new Uint8Array(x.memory.buffer, keyPtr, 32).fill(0);
  // Une seule zone de travail, agrandie au besoin : données associées puis bloc.
  const reserve = (n: number) => {
    if (n <= cap) return;
    if (cap > 0) x.nd_free(buf, cap);
    cap = Math.max(n, 2 * cap);
    buf = x.nd_alloc(cap);
  };
  const mem = () => new Uint8Array(x.memory.buffer);
  return {
    name: 'xchacha20-poly1305',
    nonceBytes: NONCE,
    tagBytes: TAG,
    async seal(plain, aad) {
      reserve(aad.length + plain.length);
      const nonce = crypto.getRandomValues(new Uint8Array(NONCE));
      let m = mem();
      m.set(nonce, noncePtr);
      m.set(aad, buf);
      m.set(plain, buf + aad.length);
      if (x.nd_seal(buf + aad.length, plain.length, noncePtr, buf, aad.length, tagPtr) !== 0) throw new Error('Chiffrement XChaCha20 refusé');
      m = mem();
      const out = new Uint8Array(NONCE + plain.length + TAG);
      out.set(nonce, 0);
      out.set(m.subarray(buf + aad.length, buf + aad.length + plain.length), NONCE);
      out.set(m.subarray(tagPtr, tagPtr + TAG), NONCE + plain.length);
      return out;
    },
    async open(sealed, aad, out) {
      const len = sealed.length - NONCE - TAG;
      if (len !== out.length) throw new DecryptError('Longueur de bloc inattendue');
      reserve(aad.length + len);
      let m = mem();
      m.set(sealed.subarray(0, NONCE), noncePtr);
      m.set(sealed.subarray(NONCE + len), tagPtr);
      m.set(aad, buf);
      m.set(sealed.subarray(NONCE, NONCE + len), buf + aad.length);
      if (x.nd_open(buf + aad.length, len, noncePtr, buf, aad.length, tagPtr) !== 0) throw new DecryptError('Bloc refusé (XChaCha20-Poly1305)');
      m = mem();
      out.set(m.subarray(buf + aad.length, buf + aad.length + len));
    },
  };
}
