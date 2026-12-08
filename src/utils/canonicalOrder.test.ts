import { describe, expect, it } from 'vitest';
import { compareCanonical, inCanonicalOrder } from './canonicalOrder';

const at = (iso: string) => new Date(iso);

describe('ordre canonique', () => {
  it('par date de création, puis par id ; sans date en tête', () => {
    const items = [
      { id: 'c', createdAt: at('2024-01-02') },
      { id: 'b', createdAt: at('2024-01-01') },
      { id: 'a', createdAt: at('2024-01-02') },
      { id: 'z', createdAt: new Date(NaN) },
      { id: 'y', createdAt: '2023-12-31T00:00:00.000Z' as unknown as Date },
    ];
    expect(inCanonicalOrder(items).map((x) => x.id)).toEqual(['z', 'y', 'b', 'a', 'c']);
  });

  it('le même ordre quel que soit l’ordre reçu', () => {
    const base = Array.from({ length: 200 }, (_, i) => ({ id: `id${(i * 37) % 200}`, createdAt: new Date(1_700_000_000_000 + (i % 13) * 1000) }));
    const want = inCanonicalOrder(base).map((x) => x.id);
    for (let k = 0; k < 5; k++) {
      const shuffled = [...base].sort(() => Math.random() - 0.5);
      expect(inCanonicalOrder(shuffled).map((x) => x.id)).toEqual(want);
    }
  });

  it('rend le même tableau quand il est déjà en ordre', () => {
    const sorted = [{ id: 'a', createdAt: at('2024-01-01') }, { id: 'b', createdAt: at('2024-01-01') }];
    expect(inCanonicalOrder(sorted)).toBe(sorted);
    expect(compareCanonical(sorted[0]!, sorted[0]!)).toBe(0);
  });
});
