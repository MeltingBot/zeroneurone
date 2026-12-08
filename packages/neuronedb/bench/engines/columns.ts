// Colonnes des prototypes de banc (bench/engines) : codecs de nombres, blocs de chaînes, colonnes d'ids.
// Le moteur de src/ n'en garde que le dictionnaire (src/storage/dictionary.ts).
// Encodages de colonnes des segments immuables (BIGDATA.md §3) : entiers au plus juste, point fixe
// vérifié à l'aller-retour, horodatages en secondes + millisecondes, chaînes en bloc UTF-8, et
// identifiants implicites quand ils suivent un motif préfixe + numéro de ligne.
// Chaque encodage est exact : un décodage redonne la valeur d'origine, ou l'encodage n'est pas retenu.

export type NumberCodec = 'u8' | 'u16' | 'u32' | 'fixed6' | 'f64';

export interface NumberColumn {
  codec: NumberCodec;
  data: Uint8Array | Uint16Array | Uint32Array | Int32Array | Float64Array;
}

/** Tableau de nombres qui grandit par doublement (import en flux). */
export class GrowableF64 {
  length = 0;
  private buf = new Float64Array(1024);

  push(x: number): void {
    if (this.length === this.buf.length) {
      const b = new Float64Array(this.buf.length * 2);
      b.set(this.buf);
      this.buf = b;
    }
    this.buf[this.length++] = x;
  }

  view(): Float64Array {
    return this.buf.subarray(0, this.length);
  }
}

export class GrowableU32 {
  length = 0;
  private buf = new Uint32Array(1024);

  push(x: number): void {
    if (this.length === this.buf.length) {
      const b = new Uint32Array(this.buf.length * 2);
      b.set(this.buf);
      this.buf = b;
    }
    this.buf[this.length++] = x;
  }

  view(): Uint32Array {
    return this.buf.subarray(0, this.length);
  }
}

const FIXED_SCALE = 1e6;

/**
 * Choisit l'encodage le plus compact qui redonne exactement chaque valeur : entier non signé sur
 * 8, 16 ou 32 bits, point fixe à 6 décimales sur 32 bits signés (coordonnées), sinon flottant 64 bits.
 */
export function encodeNumbers(values: Float64Array): NumberColumn {
  let max = 0;
  let unsigned = true;
  for (let i = 0; i < values.length; i++) {
    const v = values[i]!;
    if (!Number.isInteger(v) || v < 0 || v > 0xffffffff) {
      unsigned = false;
      break;
    }
    if (v > max) max = v;
  }
  if (unsigned) {
    if (max <= 0xff) return { codec: 'u8', data: Uint8Array.from(values) };
    if (max <= 0xffff) return { codec: 'u16', data: Uint16Array.from(values) };
    return { codec: 'u32', data: Uint32Array.from(values) };
  }
  const fixed = new Int32Array(values.length);
  let ok = true;
  for (let i = 0; i < values.length; i++) {
    const v = values[i]!;
    const q = Math.round(v * FIXED_SCALE);
    // La division est correctement arrondie : q / 1e6 redonne le double le plus proche du décimal,
    // donc le même que la lecture du texte d'origine, mais on le vérifie quand même valeur par valeur.
    if (q < -0x80000000 || q > 0x7fffffff || q / FIXED_SCALE !== v) {
      ok = false;
      break;
    }
    fixed[i] = q;
  }
  if (ok) return { codec: 'fixed6', data: fixed };
  return { codec: 'f64', data: Float64Array.from(values) };
}

export function decodeNumbers(col: NumberColumn): Float64Array {
  if (col.codec === 'f64') return col.data as Float64Array;
  if (col.codec === 'fixed6') {
    const src = col.data as Int32Array;
    const out = new Float64Array(src.length);
    for (let i = 0; i < src.length; i++) out[i] = src[i]! / FIXED_SCALE;
    return out;
  }
  return Float64Array.from(col.data);
}

export function numberAt(col: NumberColumn, i: number): number {
  const v = col.data[i]!;
  return col.codec === 'fixed6' ? v / FIXED_SCALE : v;
}

export function bytesPerValue(codec: NumberCodec): number {
  return codec === 'u8' ? 1 : codec === 'u16' ? 2 : codec === 'f64' ? 8 : 4;
}

/** Construit une colonne typée à partir des octets lus sur disque. */
export function numberColumnFromBytes(codec: NumberCodec, buf: ArrayBuffer): NumberColumn {
  const data =
    codec === 'u8'
      ? new Uint8Array(buf)
      : codec === 'u16'
        ? new Uint16Array(buf)
        : codec === 'u32'
          ? new Uint32Array(buf)
          : codec === 'fixed6'
            ? new Int32Array(buf)
            : new Float64Array(buf);
  return { codec, data };
}

/** Horodatages (ms) : secondes sur 32 bits + millisecondes sur 16 bits, comme le CSR. */
export class TimestampBuffer {
  readonly sec = new GrowableU32();
  private msBuf = new Uint16Array(1024);

  push(tsMs: number): void {
    const s = Math.floor(tsMs / 1000);
    if (!Number.isInteger(tsMs) || s < 0 || s > 0xffffffff) throw new RangeError(`Horodatage hors plage : ${tsMs}`);
    const i = this.sec.length;
    this.sec.push(s);
    if (i === this.msBuf.length) {
      const b = new Uint16Array(this.msBuf.length * 2);
      b.set(this.msBuf);
      this.msBuf = b;
    }
    this.msBuf[i] = tsMs - s * 1000;
  }

  get length(): number {
    return this.sec.length;
  }

  finish(): { sec: Uint32Array; ms: Uint16Array } {
    return { sec: this.sec.view().slice(), ms: this.msBuf.slice(0, this.sec.length) };
  }
}

/** Chaînes en un seul bloc UTF-8, avec la position de début de chacune (n + 1 positions). */
export interface StringBlock {
  bytes: Uint8Array;
  offsets: Uint32Array;
}

const encoder = new TextEncoder();
const decoder = new TextDecoder();

export class StringBlockBuilder {
  private chunks: Uint8Array[] = [];
  private offsets = new GrowableU32();
  private size = 0;

  constructor() {
    this.offsets.push(0);
  }

  push(s: string): void {
    const b = encoder.encode(s);
    this.chunks.push(b);
    this.size += b.length;
    if (this.size > 0xffffffff) throw new RangeError('Bloc de chaînes de plus de 4 Gio');
    this.offsets.push(this.size);
  }

  get length(): number {
    return this.offsets.length - 1;
  }

  finish(): StringBlock {
    const bytes = new Uint8Array(this.size);
    let at = 0;
    for (const c of this.chunks) {
      bytes.set(c, at);
      at += c.length;
    }
    this.chunks = [];
    return { bytes, offsets: this.offsets.view().slice() };
  }
}

export function stringAt(block: StringBlock, i: number): string {
  return decoder.decode(block.bytes.subarray(block.offsets[i]!, block.offsets[i + 1]!));
}

/** Longueur UTF-8 d'une chaîne, sans l'encoder. */
export function utf8Length(s: string): number {
  let n = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c < 0x80) n += 1;
    else if (c < 0x800) n += 2;
    else if (c >= 0xd800 && c <= 0xdbff) {
      n += 4;
      i++;
    } else n += 3;
  }
  return n;
}

/**
 * Identifiants des documents. Implicites tant que l'identifiant de la ligne i vaut
 * `préfixe + i` complété par des zéros (cas du générateur) ; sinon, bloc de chaînes et
 * permutation triée pour la recherche par identifiant.
 */
export type IdColumn =
  | { kind: 'implicit'; prefix: string; width: number; length: number }
  | { kind: 'strings'; block: StringBlock; sorted: Uint32Array };

export class IdColumnBuilder {
  private prefix: string | null = null;
  private width = 0;
  private implicit = true;
  private block: StringBlockBuilder | null = null;
  private n = 0;
  /** Taille qu'aurait le repli en chaînes (bloc + positions + permutation triée), pour comparaison. */
  stringBytes = 4;

  push(id: string): void {
    this.stringBytes += utf8Length(id) + 8;
    if (this.implicit) {
      if (this.n === 0) {
        const m = /^(.*?)(\d+)$/.exec(id);
        if (m !== null && Number(m[2]) === 0) {
          this.prefix = m[1]!;
          this.width = m[2]!.length;
        }
      }
      if (this.prefix !== null && id === implicitId(this.prefix, this.width, this.n)) {
        this.n++;
        return;
      }
      // Le motif ne tient plus : on bascule en chaînes, en régénérant les identifiants déjà vus.
      this.implicit = false;
      this.block = new StringBlockBuilder();
      for (let i = 0; i < this.n; i++) this.block.push(implicitId(this.prefix!, this.width, i));
    }
    this.block!.push(id);
    this.n++;
  }

  get length(): number {
    return this.n;
  }

  finish(): IdColumn {
    if (this.implicit) return { kind: 'implicit', prefix: this.prefix ?? '', width: this.width, length: this.n };
    const block = this.block!.finish();
    const keys = Array.from({ length: this.n }, (_, i) => stringAt(block, i));
    const sorted = Uint32Array.from(keys.keys()).sort((a, b) => (keys[a]! < keys[b]! ? -1 : keys[a]! > keys[b]! ? 1 : 0));
    return { kind: 'strings', block, sorted };
  }
}

function implicitId(prefix: string, width: number, i: number): string {
  return prefix + String(i).padStart(width, '0');
}

export function idAt(col: IdColumn, i: number): string {
  return col.kind === 'implicit' ? implicitId(col.prefix, col.width, i) : stringAt(col.block, i);
}

/** Ligne portant cet identifiant, ou -1. */
export function rowOfId(col: IdColumn, id: string): number {
  if (col.kind === 'implicit') {
    if (!id.startsWith(col.prefix)) return -1;
    const digits = id.slice(col.prefix.length);
    if (!/^\d+$/.test(digits)) return -1;
    const i = Number(digits);
    return i < col.length && implicitId(col.prefix, col.width, i) === id ? i : -1;
  }
  let lo = 0;
  let hi = col.sorted.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    const s = stringAt(col.block, col.sorted[mid]!);
    if (s < id) lo = mid + 1;
    else hi = mid;
  }
  return lo < col.sorted.length && stringAt(col.block, col.sorted[lo]!) === id ? col.sorted[lo]! : -1;
}

export { Dictionary } from '../../src/storage/dictionary';

/** Valeur absente dans une colonne de codes de dictionnaire. */
export const NONE = 0xffffffff;
