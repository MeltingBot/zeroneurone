import { describe, expect, it } from 'vitest';
import { freeCanvasSpot } from './freeCanvasSpot';

describe('freeCanvasSpot', () => {
  const center = { x: 100, y: 100 };

  it('gives the centre when nothing stands there', () => {
    expect(freeCanvasSpot(center, [{ x: 600, y: 600 }])).toEqual(center);
  });

  it('never puts two elements on the same spot', () => {
    const taken = [center];
    for (let n = 0; n < 12; n++) {
      const spot = freeCanvasSpot(center, taken);
      expect(taken.every((p) => Math.abs(p.x - spot.x) >= 180 || Math.abs(p.y - spot.y) >= 90)).toBe(true);
      taken.push(spot);
    }
    // Stays around the centre: the first ring is filled before the next
    expect(taken.slice(1, 9).every((p) => Math.abs(p.x - 100) <= 180 && Math.abs(p.y - 100) <= 90)).toBe(true);
  });
});
