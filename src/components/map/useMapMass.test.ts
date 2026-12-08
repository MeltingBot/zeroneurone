// @vitest-environment jsdom
// The DataLake on the map as a heatmap (useMapMass.ts): one point per
// non-empty cell of the counts, at its centre, weighed against the fullest.
import { describe, it, expect } from 'vitest';
import { massHeatPoints } from './useMapMass';

describe('massHeatPoints', () => {
  it('puts one point per non-empty cell at its centre, weighed by the square root of its share of the fullest', () => {
    // 2 × 2 cells over [0, 2] × [10, 12]: row 0 is the south one (y = latitude)
    const points = massHeatPoints({ rect: { minX: 0, minY: 10, maxX: 2, maxY: 12 }, cols: 2, rows: 2, counts: Uint32Array.from([100, 0, 25, 1]), total: 126 });
    expect(points.map((p) => p.geometry.coordinates)).toEqual([[0.5, 10.5], [0.5, 11.5], [1.5, 11.5]]);
    expect(points.map((p) => p.properties!.w)).toEqual([1, 0.5, 0.1]);
    expect(points.map((p) => p.properties!.n)).toEqual([100, 25, 1]);
  });

  it('gives no point for an empty area', () => {
    expect(massHeatPoints({ rect: { minX: 0, minY: 0, maxX: 1, maxY: 1 }, cols: 3, rows: 3, counts: new Uint32Array(9), total: 0 })).toEqual([]);
  });
});

