// Hiérarchie de clés (BIGDATA.md §6, DESIGN §5 « Chiffrement ») :
// - l'hôte fournit une clé maîtresse brute de 32 octets ; NeuroneDB ne dérive rien d'un mot de passe ;
// - la base a sa propre clé de données, tirée au hasard à la création, enveloppée (AES-256-GCM) par
//   la clé maîtresse et rangée dans le manifeste : changer de clé maîtresse ne réécrit pas les données ;
// - chaque fichier a sa sous-clé, dérivée de la clé de données par HKDF-SHA256 à partir de son id.
// Les clés WebCrypto sont non extractibles ; les copies brutes sont effacées dès l'import.

import { NeuroneDBError, WrongKeyError } from '../errors';
import { aesGcmFromKey, CHECKSUM, DecryptError, type BlockCipher } from './cipher';

const encoder = new TextEncoder();
const WRAP_AAD = encoder.encode('neuronedb/data-key/v1');

function checkKey(key: Uint8Array): void {
  if (!(key instanceof Uint8Array) || key.length !== 32) throw new RangeError(`Clé de 32 octets attendue, ${key?.length ?? 0} reçus`);
}

async function importAes(raw: Uint8Array): Promise<CryptoKey> {
  const copy = new Uint8Array(raw);
  try {
    return await crypto.subtle.importKey('raw', copy, 'AES-GCM', false, ['encrypt', 'decrypt']);
  } finally {
    copy.fill(0);
  }
}

/** Chiffre d'un fichier : AES-256-GCM sous sa sous-clé, ou, sans clé, le contrôle CRC-32 par bloc. */
export function fileCipher(ring: KeyRing | null, name: string): Promise<BlockCipher> {
  return ring === null ? Promise.resolve(CHECKSUM) : ring.cipher(name);
}

export class KeyRing {
  private ciphers = new Map<string, Promise<BlockCipher>>();

  private constructor(private readonly hkdf: CryptoKey) {}

  /** Nouvelle base : tire une clé de données, et la rend enveloppée par la clé maîtresse. */
  static async create(master: Uint8Array): Promise<{ ring: KeyRing; wrapped: Uint8Array }> {
    checkKey(master);
    const data = crypto.getRandomValues(new Uint8Array(32));
    try {
      const wrapped = await aesGcmFromKey(await importAes(master)).seal(data, WRAP_AAD);
      return { ring: await KeyRing.fromData(data), wrapped };
    } finally {
      data.fill(0);
    }
  }

  /** Base existante : désenveloppe la clé de données ; une mauvaise clé lève WrongKeyError. */
  static async unwrap(master: Uint8Array, wrapped: Uint8Array): Promise<KeyRing> {
    checkKey(master);
    const data = new Uint8Array(32);
    try {
      if (wrapped.length !== 12 + 32 + 16) throw new WrongKeyError('Clé de données enveloppée de taille inattendue');
      try {
        await aesGcmFromKey(await importAes(master)).open(wrapped, WRAP_AAD, data);
      } catch (err) {
        if (err instanceof DecryptError) throw new WrongKeyError('Clé refusée : la clé de données ne se désenveloppe pas');
        throw err;
      }
      return await KeyRing.fromData(data);
    } finally {
      data.fill(0);
    }
  }

  private static async fromData(data: Uint8Array): Promise<KeyRing> {
    const copy = new Uint8Array(data);
    try {
      return new KeyRing(await crypto.subtle.importKey('raw', copy, 'HKDF', false, ['deriveKey', 'deriveBits']));
    } finally {
      copy.fill(0);
    }
  }

  /** Chiffre AES-256-GCM de la sous-clé `purpose` (un id de fichier, ou « manifest »). */
  cipher(purpose: string): Promise<BlockCipher> {
    let c = this.ciphers.get(purpose);
    if (c === undefined) {
      c = crypto.subtle
        .deriveKey(
          { name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(0), info: encoder.encode(`neuronedb/subkey/v1/${purpose}`) },
          this.hkdf,
          { name: 'AES-GCM', length: 256 },
          false,
          ['encrypt', 'decrypt'],
        )
        .then(aesGcmFromKey);
      this.ciphers.set(purpose, c);
    }
    return c;
  }

  /**
   * La clé HKDF (non extractible) à poster, par clonage structuré, à un Worker auxiliaire d'écriture : il en
   * dérive les mêmes sous-clés sans qu'aucun octet de clé ne traverse. À ne pas garder au-delà du chargement.
   */
  forHelper(): CryptoKey {
    return this.hkdf;
  }

  /** Anneau d'un auxiliaire, depuis la clé reçue de `forHelper` ; refuse une clé extractible ou d'un autre algorithme. */
  static fromHelper(key: CryptoKey): KeyRing {
    if (typeof CryptoKey === 'undefined' || !(key instanceof CryptoKey) || key.extractable || key.algorithm.name !== 'HKDF') {
      throw new NeuroneDBError('INVALID', 'Clé HKDF non extractible attendue');
    }
    return new KeyRing(key);
  }

  /** Oublie les sous-clés dérivées (les CryptoKey non extractibles partent avec le ramasse-miettes). */
  close(): void {
    this.ciphers.clear();
  }
}
