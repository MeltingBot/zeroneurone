import { describe, expect, it } from 'vitest';
import { computePolygonAreaKm2, formatAreaKm2 } from './geo';

describe('zone area', () => {
  // About 560 m x 556 m near Paris: some 0.31 km²
  const small: [number, number][] = [[2.35, 48.85], [2.3576, 48.85], [2.3576, 48.855], [2.35, 48.855]];

  it('is not rounded, so a small zone keeps its size', () => {
    const area = computePolygonAreaKm2(small);
    expect(area).toBeGreaterThan(0.3);
    expect(area).toBeLessThan(0.32);
    expect(Math.round(area * 100) / 100).not.toBe(area);
  });

  it('shows in km² to three decimals', () => {
    expect(formatAreaKm2(0.31234)).toBe('0.312');
    expect(formatAreaKm2(0.0004)).toBe('0.000');
    expect(formatAreaKm2(12)).toBe('12.000');
  });
});
