import { describe, expect, it } from 'vitest';
import { BloomFilter } from '../../src/storage/bloom';

describe('BloomFilter', () => {
  it('aucun faux négatif, environ 1 % de faux positifs, aller-retour', () => {
    const inside = Array.from({ length: 20_000 }, (_, i) => `+33${String(i * 7919).padStart(9, '0')}`);
    const f = BloomFilter.decode(BloomFilter.build(inside).encode());
    for (const v of inside) expect(f.mayContain(v)).toBe(true);
    let fp = 0;
    const tries = 50_000;
    for (let i = 0; i < tries; i++) if (f.mayContain(`autre-${i}`)) fp++;
    expect(fp / tries).toBeLessThan(0.02);
    expect(f.bytes).toBeLessThan(20_000 * 2);
  });

  it('ensemble vide et chaînes non ASCII', () => {
    const empty = BloomFilter.decode(BloomFilter.build([]).encode());
    expect(empty.mayContain('x')).toBe(false);
    const f = BloomFilter.build(['nœud-é', '日本語', '😀']);
    for (const v of ['nœud-é', '日本語', '😀']) expect(f.mayContain(v)).toBe(true);
  });

  it('repli (fusion) : exactement le filtre construit à la petite taille, sans faux négatif', () => {
    const values = Array.from({ length: 5_000 }, (_, i) => `n${i * 31}`);
    // Capacité surestimée six fois, comme une fusion de six lots qui partagent leurs nœuds
    const big = BloomFilter.emptyPow2(6 * values.length);
    for (const v of values) big.add(v);
    const folded = big.fold(values.length);
    const direct = BloomFilter.emptyPow2(values.length);
    for (const v of values) direct.add(v);
    expect(folded.bytes).toBe(direct.bytes);
    expect(folded.bytes).toBeLessThan(big.bytes / 4);
    expect(Array.from(folded.encode())).toEqual(Array.from(direct.encode()));
    const back = BloomFilter.decode(folded.encode());
    for (const v of values) expect(back.mayContain(v)).toBe(true);
    let fp = 0;
    for (let i = 0; i < 20_000; i++) if (back.mayContain(`autre-${i}`)) fp++;
    expect(fp / 20_000).toBeLessThan(0.02);
    expect(big.fold(6 * values.length)).toBe(big); // rien à replier
  });
});
