import { describe, expect, it } from 'vitest';
import { createRng, randInt } from '../../generator/rng';
import { InvertedIndexBuilder, postingsOf } from '../../bench/engines/inverted';
import { buildHilbertIndex, hilbertD, searchBox, type SpatialBox } from '../../src/indexes/spatial/hilbert';
import { buildGroupedIndex, rowsInWindow } from '../../bench/engines/grouped';
import {
  decodeNumbers,
  encodeNumbers,
  IdColumnBuilder,
  idAt,
  numberAt,
  rowOfId,
  StringBlockBuilder,
  stringAt,
  TimestampBuffer,
  utf8Length,
} from '../../bench/engines/columns';

describe('encodeNumbers', () => {
  it('choisit le plus petit entier non signé', () => {
    expect(encodeNumbers(Float64Array.from([0, 255])).codec).toBe('u8');
    expect(encodeNumbers(Float64Array.from([0, 256])).codec).toBe('u16');
    expect(encodeNumbers(Float64Array.from([70_000])).codec).toBe('u32');
  });

  it('point fixe à 6 décimales : redonne exactement les doubles lus depuis le texte', () => {
    const rng = createRng('fixed');
    const values = Float64Array.from({ length: 10_000 }, () => Number((40 + rng() * 10).toFixed(6)));
    const col = encodeNumbers(values);
    expect(col.codec).toBe('fixed6');
    const back = decodeNumbers(col);
    for (let i = 0; i < values.length; i++) {
      expect(back[i]).toBe(values[i]);
      expect(numberAt(col, i)).toBe(values[i]);
    }
  });

  it('repli en flottant 64 bits quand le point fixe perdrait de la précision', () => {
    const values = Float64Array.from([1.5, Math.PI, -2]);
    const col = encodeNumbers(values);
    expect(col.codec).toBe('f64');
    expect(Array.from(decodeNumbers(col))).toEqual(Array.from(values));
  });

  it('négatifs entiers : point fixe', () => {
    expect(encodeNumbers(Float64Array.from([-1, 2])).codec).toBe('fixed6');
  });
});

describe('TimestampBuffer', () => {
  it('sépare secondes et millisecondes sans perte', () => {
    const b = new TimestampBuffer();
    const ts = [1_735_689_685_728, 1_735_689_600_000, 1_767_225_599_999];
    for (const t of ts) b.push(t);
    const { sec, ms } = b.finish();
    expect(ts.map((_, i) => sec[i]! * 1000 + ms[i]!)).toEqual(ts);
  });

  it('refuse un horodatage non entier ou négatif', () => {
    expect(() => new TimestampBuffer().push(1.5)).toThrow(RangeError);
    expect(() => new TimestampBuffer().push(-1000)).toThrow(RangeError);
  });
});

describe('chaînes et identifiants', () => {
  it('bloc UTF-8', () => {
    const b = new StringBlockBuilder();
    const words = ['', 'été', 'naïve 🙂', 'x'];
    for (const w of words) b.push(w);
    const block = b.finish();
    expect(words.map((_, i) => stringAt(block, i))).toEqual(words);
    expect(words.map(utf8Length)).toEqual(words.map((w) => new TextEncoder().encode(w).length));
  });

  it('identifiants implicites quand ils suivent le numéro de ligne', () => {
    const b = new IdColumnBuilder();
    for (let i = 0; i < 1000; i++) b.push('c' + String(i).padStart(8, '0'));
    const col = b.finish();
    expect(col.kind).toBe('implicit');
    expect(idAt(col, 42)).toBe('c00000042');
    expect(rowOfId(col, 'c00000042')).toBe(42);
    expect(rowOfId(col, 'c00001000')).toBe(-1);
    expect(rowOfId(col, 'c0000042')).toBe(-1);
    expect(rowOfId(col, 'p00000042')).toBe(-1);
    expect(b.stringBytes).toBe(4 + 1000 * (9 + 8));
  });

  it('repli en chaînes dès que le motif ne tient plus, sans perdre les premiers', () => {
    const ids = ['c00000000', 'c00000001', 'zz', 'c00000003', 'a'];
    const b = new IdColumnBuilder();
    for (const id of ids) b.push(id);
    const col = b.finish();
    expect(col.kind).toBe('strings');
    expect(ids.map((_, i) => idAt(col, i))).toEqual(ids);
    ids.forEach((id, i) => expect(rowOfId(col, id)).toBe(i));
    expect(rowOfId(col, 'absent')).toBe(-1);
  });

  it('identifiants aléatoires (UUID) : chaînes dès la première ligne', () => {
    const b = new IdColumnBuilder();
    const ids = Array.from({ length: 200 }, () => crypto.randomUUID());
    for (const id of ids) b.push(id);
    const col = b.finish();
    expect(col.kind).toBe('strings');
    ids.forEach((id, i) => expect(rowOfId(col, id)).toBe(i));
  });
});

describe('index de Hilbert', () => {
  it('hilbertD est une bijection sur une petite grille', () => {
    // Sur un coin de 64 × 64 cellules de la grille d'ordre 16, les distances sont distinctes.
    const seen = new Set<number>();
    for (let x = 0; x < 64; x++) for (let y = 0; y < 64; y++) seen.add(hilbertD(x, y));
    expect(seen.size).toBe(64 * 64);
  });

  it('mêmes points que le filtre naïf, bornes comprises', () => {
    const rng = createRng('spatial');
    const n = 20_000;
    const lat = Float64Array.from({ length: n }, () => Number((45 + rng() * 0.5).toFixed(6)));
    const lon = Float64Array.from({ length: n }, () => Number((4.5 + rng() * 0.6).toFixed(6)));
    // Quelques doublons exacts et des points sur les bords des boîtes.
    for (let i = 0; i < 50; i++) {
      lat[n - 1 - i] = lat[i]!;
      lon[n - 1 - i] = lon[i]!;
    }
    const idx = buildHilbertIndex(lat, lon, 64);
    expect(new Set(idx.order).size).toBe(n);
    for (let q = 0; q < 50; q++) {
      const a = randInt(rng, n);
      const box: SpatialBox =
        q % 5 === 0
          ? { minLat: lat[a]!, maxLat: lat[a]!, minLon: lon[a]!, maxLon: lon[a]! }
          : { minLat: lat[a]! - rng() * 0.05, maxLat: lat[a]! + rng() * 0.05, minLon: lon[a]! - rng() * 0.05, maxLon: lon[a]! };
      const got: number[] = [];
      searchBox(idx, lat, lon, box, (r) => (got.push(r), false));
      const want: number[] = [];
      for (let i = 0; i < n; i++) if (lat[i]! >= box.minLat && lat[i]! <= box.maxLat && lon[i]! >= box.minLon && lon[i]! <= box.maxLon) want.push(i);
      expect(got.sort((x, y) => x - y)).toEqual(want);
      expect(want).toContain(a);
    }
  });

  it("s'arrête quand visit renvoie true", () => {
    const lat = Float64Array.from({ length: 1000 }, (_, i) => i / 1000);
    const lon = Float64Array.from({ length: 1000 }, (_, i) => i / 1000);
    const idx = buildHilbertIndex(lat, lon, 16);
    let k = 0;
    searchBox(idx, lat, lon, { minLat: 0, maxLat: 1, minLon: 0, maxLon: 1 }, () => ++k === 10);
    expect(k).toBe(10);
  });
});

describe('index (entité, temps)', () => {
  it('mêmes lignes que le filtre naïf, dans l’ordre chronologique', () => {
    const rng = createRng('grouped');
    const m = 5000;
    const n = 50;
    const entity = Uint32Array.from({ length: m }, () => randInt(rng, n));
    const ts = Float64Array.from({ length: m }, () => randInt(rng, 1000));
    const key = (r: number) => ts[r]!;
    const idx = buildGroupedIndex(entity, n, key);
    for (let q = 0; q < 200; q++) {
      const e = randInt(rng, n);
      const w0 = randInt(rng, 1000);
      const w1 = w0 + randInt(rng, 300);
      const got = Array.from(rowsInWindow(idx, e, w0, w1, key));
      const want = [];
      for (let i = 0; i < m; i++) if (entity[i] === e && ts[i]! >= w0 && ts[i]! <= w1) want.push(i);
      expect([...got].sort((a, b) => a - b)).toEqual(want);
      for (let k = 1; k < got.length; k++) expect(ts[got[k]!]!).toBeGreaterThanOrEqual(ts[got[k - 1]!]!);
    }
  });
});

describe('index inversé', () => {
  it('mêmes lignes que la recherche naïve', () => {
    const rng = createRng('fts');
    const vocab = ['rendez', 'colis', 'été', 'demain', 'a', 'zz'];
    const docs = Array.from({ length: 2000 }, () => [...new Set(Array.from({ length: 1 + randInt(rng, 4) }, () => vocab[randInt(rng, vocab.length)]!))]);
    const b = new InvertedIndexBuilder();
    docs.forEach((d, i) => b.add(i, d));
    const idx = b.finish();
    for (const t of [...vocab, 'absent']) {
      const want = docs.flatMap((d, i) => (d.includes(t) ? [i] : []));
      expect(Array.from(postingsOf(idx, t))).toEqual(want);
    }
  });

  it('refuse des lignes non croissantes', () => {
    const b = new InvertedIndexBuilder();
    b.add(3, ['x']);
    expect(() => b.add(3, ['y'])).toThrow(RangeError);
  });
});
