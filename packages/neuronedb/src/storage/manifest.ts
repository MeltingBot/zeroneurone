// Manifeste versionné (BIGDATA.md §2) : il liste ce qui est publié (segments, réglages du format).
// Il est écrit sur deux emplacements alternés (`manifest-0`, `manifest-1`) avec un numéro de
// génération ; à l'ouverture, on prend le plus récent qui soit valide. Une écriture interrompue ne
// laisse donc jamais la base sans manifeste valide, sans renommage atomique.
//
// Emplacement : « NDBM » | u32 longueur de l'en-tête | en-tête JSON en clair | corps.
// - En-tête : version du format, génération, chiffrement, clé de données enveloppée (si clé).
// - Corps avec clé : JSON scellé (AES-256-GCM, sous-clé « manifest »), l'en-tête en données associées.
// - Corps sans clé : JSON, puis SHA-256 de l'en-tête et du JSON (détection de corruption).

import { KeyRing } from '../crypto/keys';
import { DecryptError } from '../crypto/cipher';
import { NeuroneDBError, WrongKeyError } from '../errors';
import { FileNotFoundError, readAll, writeAll, type Dir } from './fs';

/**
 * 2 : offsets des blocs de chaînes en 64 bits ; 3 : sans clé, CRC-32 par bloc ; 4 : horodatages des
 * arêtes en ms f64, toutes dates de JavaScript (2026-11-07).
 */
export { FORMAT_VERSION } from '../shared';
import { FORMAT_VERSION } from '../shared';
const MAGIC = 0x4d42444e; // « NDBM » en petit-boutiste
const SLOTS = ['manifest-0', 'manifest-1'] as const;
const encoder = new TextEncoder();
const decoder = new TextDecoder();

interface Header {
  formatVersion: number;
  generation: number;
  encrypted: boolean;
  /** Clé de données enveloppée par la clé maîtresse, en base64. */
  wrappedKey?: string;
}

const b64 = (b: Uint8Array) => btoa(String.fromCharCode(...b));
const unb64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

async function sha256(...parts: Uint8Array[]): Promise<Uint8Array> {
  const all = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) (all.set(p, at), (at += p.length));
  return new Uint8Array(await crypto.subtle.digest('SHA-256', all));
}

function equal(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a[i]! ^ b[i]!;
  return d === 0;
}

export class Manifest<T> {
  private constructor(
    private readonly dir: Dir,
    private generation: number,
    readonly ring: KeyRing | null,
    private readonly wrappedKey: Uint8Array | null,
    /** Version du format écrite par `publish` (celle de la base, jusqu'à sa migration). */
    private version: number,
  ) {}

  /** Nouvelle base : aucune génération publiée ; la clé de données est tirée si une clé est fournie. */
  static async create<T>(dir: Dir, key: Uint8Array | null, version = FORMAT_VERSION): Promise<Manifest<T>> {
    if (key === null) return new Manifest<T>(dir, 0, null, null, version);
    const { ring, wrapped } = await KeyRing.create(key);
    return new Manifest<T>(dir, 0, ring, wrapped, version);
  }

  /**
   * Lit le manifeste le plus récent et valide ; null si la base n'existe pas encore. Un format plus
   * récent que `current` est refusé (FORMAT) ; un format plus ancien est rendu tel quel, avec sa
   * version (`formatVersion`) : la décision de migrer revient au moteur.
   */
  static async open<T>(dir: Dir, key: Uint8Array | null, current = FORMAT_VERSION): Promise<{ manifest: Manifest<T>; body: T; formatVersion: number } | null> {
    const raws: Uint8Array[] = [];
    for (const name of SLOTS) {
      try {
        const f = await dir.open(name, false);
        try {
          raws.push(readAll(f));
        } finally {
          f.close();
        }
      } catch (err) {
        if (!(err instanceof FileNotFoundError)) throw err;
      }
    }
    if (raws.length === 0) return null;
    // Candidats par génération décroissante ; le premier qui s'ouvre l'emporte.
    const candidates = raws.flatMap((raw) => {
      const parsed = parseSlot(raw);
      return parsed === null ? [] : [parsed];
    });
    candidates.sort((a, b) => b.header.generation - a.header.generation);
    let wrongKey: WrongKeyError | null = null;
    for (const c of candidates) {
      const h = c.header;
      if (!Number.isSafeInteger(h.formatVersion) || h.formatVersion < 1) continue;
      if (h.formatVersion > current) {
        throw new NeuroneDBError('FORMAT', `Format ${h.formatVersion} plus récent que ${current} : ouverture refusée (mettre NeuroneDB à jour)`, { found: h.formatVersion, current, upgradable: false });
      }
      try {
        if (h.encrypted) {
          if (key === null) throw new WrongKeyError('Base chiffrée ouverte sans clé');
          const wrapped = unb64(h.wrappedKey ?? '');
          const ring = await KeyRing.unwrap(key, wrapped);
          const cipher = await ring.cipher('manifest');
          // Corps plus court que nonce et étiquette (écriture déchirée) : emplacement corrompu, on essaie l'autre
          if (c.body.length < cipher.nonceBytes + cipher.tagBytes) continue;
          const plain = new Uint8Array(c.body.length - cipher.nonceBytes - cipher.tagBytes);
          try {
            await cipher.open(c.body, c.headerBytes, plain);
          } catch (err) {
            if (err instanceof DecryptError) continue; // emplacement corrompu : on essaie l'autre
            throw err;
          }
          return { manifest: new Manifest<T>(dir, h.generation, ring, wrapped, h.formatVersion), body: JSON.parse(decoder.decode(plain)) as T, formatVersion: h.formatVersion };
        }
        if (key !== null) throw new WrongKeyError('Base en clair ouverte avec une clé');
        if (c.body.length < 32) continue;
        const json = c.body.subarray(0, c.body.length - 32);
        if (!equal(await sha256(c.headerBytes, json), c.body.subarray(c.body.length - 32))) continue;
        return { manifest: new Manifest<T>(dir, h.generation, null, null, h.formatVersion), body: JSON.parse(decoder.decode(json)) as T, formatVersion: h.formatVersion };
      } catch (err) {
        if (err instanceof WrongKeyError) {
          wrongKey = err;
          continue;
        }
        throw err;
      }
    }
    if (wrongKey !== null) throw wrongKey;
    throw new NeuroneDBError('CORRUPT', 'Aucun manifeste valide');
  }

  get currentGeneration(): number {
    return this.generation;
  }

  /** Version du format de la base. */
  get formatVersion(): number {
    return this.version;
  }

  /**
   * Publie un nouveau corps, sur l'emplacement de la génération suivante, puis le force sur le disque.
   * `version` : celle d'une étape de migration (sinon celle de la base, inchangée).
   */
  async publish(body: T, version = this.version): Promise<void> {
    const generation = this.generation + 1;
    const header: Header = { formatVersion: version, generation, encrypted: this.ring !== null };
    if (this.wrappedKey !== null) header.wrappedKey = b64(this.wrappedKey);
    const headerBytes = encoder.encode(JSON.stringify(header));
    const json = encoder.encode(JSON.stringify(body));
    const payload = this.ring === null ? concat(json, await sha256(headerBytes, json)) : await (await this.ring.cipher('manifest')).seal(json, headerBytes);
    const out = new Uint8Array(8 + headerBytes.length + payload.length);
    const v = new DataView(out.buffer);
    v.setUint32(0, MAGIC, true);
    v.setUint32(4, headerBytes.length, true);
    out.set(headerBytes, 8);
    out.set(payload, 8 + headerBytes.length);
    const f = await this.dir.open(SLOTS[generation % 2]!, true);
    try {
      writeAll(f, out);
    } finally {
      f.close();
    }
    this.generation = generation;
    this.version = version;
  }
}

function concat(a: Uint8Array, b: Uint8Array): Uint8Array {
  const out = new Uint8Array(a.length + b.length);
  out.set(a);
  out.set(b, a.length);
  return out;
}

function parseSlot(raw: Uint8Array): { header: Header; headerBytes: Uint8Array; body: Uint8Array } | null {
  if (raw.length < 8) return null;
  const v = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
  if (v.getUint32(0, true) !== MAGIC) return null;
  const len = v.getUint32(4, true);
  if (8 + len > raw.length) return null;
  const headerBytes = raw.subarray(8, 8 + len);
  try {
    const header = JSON.parse(decoder.decode(headerBytes)) as Header;
    if (!Number.isInteger(header.generation) || !Number.isInteger(header.formatVersion)) return null;
    return { header, headerBytes, body: raw.subarray(8 + len) };
  } catch {
    return null;
  }
}
