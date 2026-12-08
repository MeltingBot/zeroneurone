import { describe, it, expect } from 'vitest';
import { circleRing, convexHull } from '../geo';

describe('convexHull', () => {
  it('keeps the outer points, the inner ones left out', () => {
    const hull = convexHull([[0, 0], [2, 0], [2, 2], [0, 2], [1, 1], [1, 0.5]]);
    expect(hull).toHaveLength(4);
    expect(hull).not.toContainEqual([1, 1]);
  });

  it('gives fewer than three points back as they are', () => {
    expect(convexHull([[1, 1], [2, 2]])).toEqual([[1, 1], [2, 2]]);
  });
});

describe('circleRing', () => {
  it('closes a ring at about the radius', () => {
    const ring = circleRing(48.85, 2.35, 1000);
    expect(ring[0]).toEqual(ring[ring.length - 1]);
    // 1 km north: about 0.009 degree of latitude
    expect(Math.max(...ring.map(([, lat]) => lat)) - 48.85).toBeCloseTo(0.009, 3);
  });
});

describe('gapText', () => {
  it('says a signed gap in seconds, minutes, hours', async () => {
    const { gapText } = await import('../dates');
    expect(gapText(45_000)).toBe('+45 s');
    expect(gapText(-120_000)).toBe('−2 min');
    expect(gapText(3_900_000)).toBe('+1 h 05');
  });
});
