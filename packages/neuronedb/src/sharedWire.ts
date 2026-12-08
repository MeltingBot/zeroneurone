// Mode partagé : ce qui passe entre les onglets sur BroadcastChannel. Utilisé par le client (suiveur)
// et par le Worker du meneur ; ne charge pas le moteur.
//
// Base chiffrée : chaque suiveur prouve qu'il détient la clé (HMAC d'une clé de session), puis tous ses
// échanges avec le meneur sont chiffrés en AES-256-GCM sous une clé de session, avec un compteur par
// sens pour nonce (un message rejoué ou réordonné est refusé). BroadcastChannel n'a aucune protection :
// tout contexte de la même origine peut écouter un canal et y écrire. Base en clair : messages en clair.

const encoder = new TextEncoder();
const decoder = new TextDecoder();

// ---------- encodage des valeurs (ce que le clonage structuré garde, et que JSON perd) ----------

const TAG = '\u0000ndb';
type Typed = Uint8Array | Uint16Array | Uint32Array | Int8Array | Int16Array | Int32Array | Float32Array | Float64Array | Uint8ClampedArray | BigInt64Array | BigUint64Array;
const TYPED: Record<string, new (b: ArrayBuffer) => Typed> = {
  Uint8Array,
  Uint16Array,
  Uint32Array,
  Int8Array,
  Int16Array,
  Int32Array,
  Float32Array,
  Float64Array,
  Uint8ClampedArray,
  BigInt64Array,
  BigUint64Array,
};

function toBase64(bytes: Uint8Array): string {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

function fromBase64(s: string): Uint8Array {
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** Valeur → arbre sûr pour JSON. Les objets dont une clé est le marqueur sont enveloppés. */
function pack(v: unknown): unknown {
  if (v === null || typeof v === 'string' || typeof v === 'boolean') return v;
  if (typeof v === 'number') {
    if (Number.isFinite(v) && !Object.is(v, -0)) return v;
    return { [TAG]: 'n', v: Object.is(v, -0) ? '-0' : String(v) };
  }
  if (v === undefined) return { [TAG]: 'u' };
  if (typeof v === 'bigint') return { [TAG]: 'b', v: v.toString() };
  if (Array.isArray(v)) return v.map(pack);
  if (ArrayBuffer.isView(v)) {
    const name = v.constructor.name;
    if (!(name in TYPED)) throw new TypeError(`Valeur non transmissible : ${name}`);
    return { [TAG]: 't', k: name, v: toBase64(new Uint8Array(v.buffer, v.byteOffset, v.byteLength)) };
  }
  if (v instanceof ArrayBuffer) return { [TAG]: 'a', v: toBase64(new Uint8Array(v)) };
  if (v instanceof Date) return { [TAG]: 'd', v: v.getTime() };
  if (typeof v === 'object') {
    const o: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v)) o[k] = pack(x);
    return TAG in o ? { [TAG]: 'o', v: o } : o;
  }
  throw new TypeError(`Valeur non transmissible : ${typeof v}`);
}

function unpack(v: unknown): unknown {
  if (v === null || typeof v !== 'object') return v;
  if (Array.isArray(v)) return v.map(unpack);
  const o = v as Record<string, unknown>;
  switch (o[TAG]) {
    case undefined: {
      const out: Record<string, unknown> = {};
      for (const [k, x] of Object.entries(o)) out[k] = unpack(x);
      return out;
    }
    case 'n':
      return o.v === '-0' ? -0 : Number(o.v);
    case 'u':
      return undefined;
    case 'b':
      return BigInt(o.v as string);
    case 't': {
      const Ctor = TYPED[o.k as string];
      if (Ctor === undefined) throw new TypeError('Tableau typé inconnu');
      return new Ctor(fromBase64(o.v as string).buffer as ArrayBuffer);
    }
    case 'a':
      return fromBase64(o.v as string).buffer;
    case 'd':
      return new Date(o.v as number);
    case 'o': {
      const out: Record<string, unknown> = {};
      for (const [k, x] of Object.entries(o.v as Record<string, unknown>)) out[k] = unpack(x);
      return out;
    }
    default:
      throw new TypeError('Marqueur inconnu');
  }
}

/** Valeur → octets (UTF-8 d'un JSON étendu) : tableaux typés, dates, nombres non finis, undefined, bigint. */
export function encodeValue(v: unknown): Uint8Array {
  return encoder.encode(JSON.stringify(pack(v)));
}

export function decodeValue(bytes: Uint8Array): unknown {
  return unpack(JSON.parse(decoder.decode(bytes)));
}

// ---------- clé de session ----------

/** Sens d'un message : du suiveur au meneur, ou l'inverse (premier octet du nonce). */
export const TO_LEADER = 0;
export const TO_FOLLOWER = 1;

/** Clé HKDF importée de la clé brute de la base (non extractible), d'où dérivent les clés de session. */
export function importSharedKey(raw: Uint8Array): Promise<CryptoKey> {
  const copy = new Uint8Array(raw);
  return crypto.subtle.importKey('raw', copy, 'HKDF', false, ['deriveKey']).finally(() => copy.fill(0));
}

/**
 * Session d'un suiveur avec le meneur : deux clés dérivées de la clé de la base, des nonces des deux
 * côtés (celui du `hello` du suiveur, celui du défi du meneur) et du client (HKDF-SHA-256), l'une pour
 * les preuves (HMAC), l'autre pour les messages (AES-256-GCM). Le nonce du suiveur, neuf à chaque
 * ouverture, fait qu'un défi rejoué ne redonne jamais une clé déjà employée.
 * Envois et réceptions sont mis en file : les compteurs restent dans l'ordre malgré le chiffrement
 * asynchrone. Un message dont le compteur n'est pas plus grand que le dernier reçu est refusé.
 */
export class Session {
  private sent = 0;
  private received = 0;
  private sendChain: Promise<unknown> = Promise.resolve();
  private recvChain: Promise<unknown> = Promise.resolve();
  /** Messages refusés (déchiffrement impossible, compteur rejoué ou en arrière). */
  rejected = 0;

  private constructor(
    private readonly mac: CryptoKey,
    private readonly enc: CryptoKey,
    /** Sens des messages envoyés par ce côté. */
    private readonly side: typeof TO_LEADER | typeof TO_FOLLOWER,
  ) {}

  static async derive(base: CryptoKey, nonces: { follower: Uint8Array; leader: Uint8Array }, clientId: string, side: typeof TO_LEADER | typeof TO_FOLLOWER): Promise<Session> {
    const salt = new Uint8Array(nonces.leader.length + nonces.follower.length);
    salt.set(nonces.leader, 0);
    salt.set(nonces.follower, nonces.leader.length);
    const params = (what: string) => ({ name: 'HKDF', hash: 'SHA-256', salt, info: encoder.encode(`neuronedb:shared:${clientId}:${what}`) });
    const mac = await crypto.subtle.deriveKey(params('mac'), base, { name: 'HMAC', hash: 'SHA-256', length: 256 }, false, ['sign', 'verify']);
    const enc = await crypto.subtle.deriveKey(params('enc'), base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
    return new Session(mac, enc, side);
  }

  /** Preuve de détention de la clé : `hello` pour celle du suiveur, `welcome` pour l'accueil du meneur. */
  async proof(what: 'hello' | 'welcome'): Promise<Uint8Array> {
    return new Uint8Array(await crypto.subtle.sign('HMAC', this.mac, encoder.encode(what)));
  }

  /** Vérifie une preuve de l'autre côté (temps constant, WebCrypto). */
  verify(what: 'hello' | 'welcome', mac: unknown): Promise<boolean> {
    if (!(mac instanceof Uint8Array)) return Promise.resolve(false);
    return crypto.subtle.verify('HMAC', this.mac, mac as Uint8Array<ArrayBuffer>, encoder.encode(what));
  }

  private static iv(side: number, n: number): Uint8Array<ArrayBuffer> {
    const iv = new Uint8Array(12);
    iv[0] = side;
    new DataView(iv.buffer).setFloat64(4, n);
    return iv;
  }

  /** Chiffre un message (dans l'ordre des appels) et le passe à `post` avec son compteur. */
  seal(msg: unknown, post: (n: number, data: Uint8Array) => void): Promise<void> {
    const n = ++this.sent;
    const plain = encodeValue(msg) as Uint8Array<ArrayBuffer>;
    const next = this.sendChain.then(async () => {
      const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv: Session.iv(this.side, n) }, this.enc, plain);
      post(n, new Uint8Array(ct));
    });
    this.sendChain = next.catch(() => {});
    return next;
  }

  /** Déchiffre un message reçu (dans l'ordre de réception) ; null s'il est refusé. */
  open(n: unknown, data: unknown): Promise<unknown> {
    const next = this.recvChain.then(async () => {
      if (typeof n !== 'number' || !Number.isSafeInteger(n) || n <= this.received || !(data instanceof Uint8Array)) {
        this.rejected++;
        return null;
      }
      const other = this.side === TO_LEADER ? TO_FOLLOWER : TO_LEADER;
      let plain: ArrayBuffer;
      try {
        plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: Session.iv(other, n) }, this.enc, data as Uint8Array<ArrayBuffer>);
      } catch {
        this.rejected++;
        return null;
      }
      if (n <= this.received) {
        this.rejected++;
        return null;
      }
      this.received = n;
      return decodeValue(new Uint8Array(plain));
    });
    this.recvChain = next.catch(() => {});
    return next;
  }
}

/** Nonce aléatoire d'une ouverture (32 octets), de chaque côté. */
export function randomNonce(): Uint8Array {
  return crypto.getRandomValues(new Uint8Array(32));
}

// ---------- messages ----------

/** Canaux d'une base : annonces du meneur, requêtes vers le meneur, réponses à un client. */
export const channelNames = (name: string) => ({
  announce: `neuronedb:${name}`,
  toLeader: `neuronedb:${name}:req`,
  toClient: (clientId: string) => `neuronedb:${name}:to:${clientId}`,
});

/** Verrous Web Locks : la base, la marque du mode partagé tenue par le meneur, et un verrou par client. */
export const lockNames = (name: string) => ({
  base: `neuronedb:${name}`,
  shared: `neuronedb:${name}:shared`,
  client: (clientId: string) => `neuronedb:${name}:client:${clientId}`,
});

/** Du suiveur au meneur, en clair (ouverture). */
export type HelloMsg = { t: 'hello'; c: string; protocol: number; format: number; keyed: boolean; nonce: Uint8Array };
export type ProofMsg = { t: 'proof'; c: string; mac: Uint8Array };
/** Du suiveur au meneur après l'accueil : chiffré (`n`, `data`) avec une clé, sinon `m` en clair. */
export type FollowerFrame = { t: 'msg'; c: string; n?: number; data?: Uint8Array; m?: FollowerMsg };
/** Contenu d'un message de suiveur. */
export type FollowerMsg = { k: 'req'; id: number; req: unknown } | { k: 'ping' } | { k: 'bye' };

/** Du meneur à un suiveur, en clair (ouverture). */
/** `welcome.mac` : preuve du meneur (base chiffrée), sur la session de cette ouverture. */
export type LeaderOpenMsg = { t: 'challenge'; nonce: Uint8Array; leader: string } | { t: 'welcome'; leader: string; mac?: Uint8Array } | { t: 'denied'; reason: 'version' | 'key' | 'closing'; leader: string };
export type LeaderFrame = { t: 'msg'; n?: number; data?: Uint8Array; m?: LeaderMsg };
/** Contenu d'un message du meneur à un suiveur : réponse, avancement, abonnement, présence. */
export type LeaderMsg = { k: 'reply'; reply: unknown } | { k: 'progress'; ev: unknown } | { k: 'live'; ev: unknown } | { k: 'pong' };
/** Annonce d'un nouveau meneur (canal `announce`). */
export type AnnounceMsg = { t: 'leader'; leader: string };
