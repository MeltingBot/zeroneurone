// Filtre de Bloom des identifiants d'un segment, résident : il écarte sans lecture ni déchiffrement
// les noms absents du segment. Sur plusieurs segments, l'essentiel des recherches portent sur des
// noms absents des petits segments (99 % mesurés, DESIGN §7, État de la P1).
//
// Format : [k: u8][3 octets nuls][bits...], m = 8 × (longueur − 4) bits. Hachage double
// (Kirsch–Mitzenmacher) à partir de deux FNV-1a 32 bits sur les unités UTF-16.

/** Bits par élément : environ 1 % de faux positifs avec k = 7. */
const BITS_PER_ITEM = 10;
const K = 7;

/** Bits d'un filtre en puissance de deux pour `capacity` valeurs (au moins 64). */
function pow2Bits(capacity: number): number {
  let m = 64;
  while (m < capacity * BITS_PER_ITEM) m *= 2;
  return m;
}

function hash2(s: string): [number, number] {
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193 ^ s.length;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193);
    h2 = Math.imul(h2 ^ c, 0x5bd1e995);
    h2 ^= h2 >>> 15;
  }
  return [h1 >>> 0, (h2 | 1) >>> 0];
}

export class BloomFilter {
  private constructor(
    private readonly bits: Uint8Array,
    private readonly k: number,
  ) {}

  /** Filtre de ces valeurs (au moins 64 bits). */
  static build(values: readonly string[]): BloomFilter {
    const m = Math.max(64, Math.ceil((values.length * BITS_PER_ITEM) / 8) * 8);
    const f = new BloomFilter(new Uint8Array(m / 8), K);
    for (const v of values) f.add(v);
    return f;
  }

  /** Filtre vide dimensionné pour `capacity` valeurs, rempli ensuite par `add`. */
  static empty(capacity: number): BloomFilter {
    const m = Math.max(64, Math.ceil((capacity * BITS_PER_ITEM) / 8) * 8);
    return new BloomFilter(new Uint8Array(m / 8), K);
  }

  /**
   * Filtre vide de 2^j bits (au moins `capacity` × BITS_PER_ITEM), à replier ensuite par `fold` quand
   * le nombre de valeurs n'est connu qu'à la fin (fusion de segments).
   */
  static emptyPow2(capacity: number): BloomFilter {
    return new BloomFilter(new Uint8Array(pow2Bits(capacity) / 8), K);
  }

  /**
   * Le même filtre replié sur 2^j bits pour `count` valeurs : un bit p devient p mod 2^j. Comme les
   * positions sont `hash mod m`, le résultat est exactement le filtre construit directement à cette
   * taille (m doit être une puissance de deux).
   */
  fold(count: number): BloomFilter {
    const m = this.bits.length * 8;
    const small = Math.min(m, pow2Bits(count));
    if (small === m) return this;
    if ((m & (m - 1)) !== 0) throw new RangeError('Repli d’un filtre dont la taille n’est pas une puissance de deux');
    const out = new Uint8Array(small / 8);
    for (let i = 0; i < this.bits.length; i++) out[i % out.length]! |= this.bits[i]!;
    return new BloomFilter(out, this.k);
  }

  static decode(bytes: Uint8Array): BloomFilter {
    if (bytes.length < 4 + 8 || bytes[0] === 0) throw new RangeError('Filtre de Bloom invalide');
    return new BloomFilter(bytes.slice(4), bytes[0]!);
  }

  encode(): Uint8Array {
    const out = new Uint8Array(4 + this.bits.length);
    out[0] = this.k;
    out.set(this.bits, 4);
    return out;
  }

  add(v: string): void {
    const m = this.bits.length * 8;
    const [a, b] = hash2(v);
    for (let i = 0; i < this.k; i++) {
      const bit = (a + Math.imul(i, b)) >>> 0;
      const p = bit % m;
      this.bits[p >>> 3]! |= 1 << (p & 7);
    }
  }

  /** Faux : la valeur n'est sûrement pas dans le segment ; vrai : elle y est peut-être. */
  mayContain(v: string): boolean {
    const m = this.bits.length * 8;
    const [a, b] = hash2(v);
    for (let i = 0; i < this.k; i++) {
      const p = ((a + Math.imul(i, b)) >>> 0) % m;
      if ((this.bits[p >>> 3]! & (1 << (p & 7))) === 0) return false;
    }
    return true;
  }

  get bytes(): number {
    return this.bits.length + 4;
  }
}
