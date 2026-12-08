import { describe, it, expect } from 'vitest';
import { parseQuery } from '../parser';
import { serializeQuery } from '../serializer';
import { evaluateQuery, parseInsideValue, parseNearValue } from '../evaluator';

describe('NEAR with a time margin', () => {
  it('reads the margin after the radius, in minutes or hours, and writes it back', () => {
    for (const [text, margin] of [['geo NEAR 48.85,2.35 500m 10min', 10], ['geo NEAR 48.85,2.35 500m 2h', 120], ['geo NEAR 48.85,2.35 500m 15 min', 15]] as const) {
      const r = parseQuery(text);
      expect(r.error).toBeNull();
      const value = (r.ast as { value: string }).value;
      expect(parseNearValue(value)).toEqual({ lat: 48.85, lng: 2.35, radiusKm: 0.5, marginMin: margin });
      expect(serializeQuery(r.ast!)).toBe(`geo NEAR 48.85,2.35 500m ${margin}min`);
    }
  });

  it('keeps a NEAR without margin as before, and goes on with AND', () => {
    const r = parseQuery('geo NEAR 48.85,2.35 500m AND label = "x"');
    expect(r.error).toBeNull();
    expect(r.ast!.type).toBe('and');
    expect(parseNearValue('48.85,2.35,0.5')).toEqual({ lat: 48.85, lng: 2.35, radiusKm: 0.5 });
  });
});

describe('INSIDE a zone', () => {
  it('reads the vertices (latitude then longitude, negatives too) and the margin, and writes them back', () => {
    const r = parseQuery('geo INSIDE (48.85 -2.35, 48.86 -2.36, 48.85 -2.37) 10min AND label = "x"');
    expect(r.error).toBeNull();
    const cond = (r.ast as { children: { value: string }[] }).children[0]!;
    expect(cond.value).toBe('48.85 -2.35;48.86 -2.36;48.85 -2.37|10');
    expect(parseInsideValue(cond.value)).toEqual({ ring: [[48.85, -2.35], [48.86, -2.36], [48.85, -2.37]], marginMin: 10 });
    expect(serializeQuery(r.ast!)).toBe('geo INSIDE (48.85 -2.35, 48.86 -2.36, 48.85 -2.37) 10min AND label = "x"');
  });

  it('wants 3 vertices at least', () => {
    expect(parseQuery('geo INSIDE (48.85 2.35, 48.86 2.36)').error).not.toBeNull();
  });

  it('matches the graph elements whose point is in the zone', () => {
    const at = (id: string, lat: number, lng: number) => ({ id, label: id, tags: [], properties: [], events: [], geo: { type: 'point', lat, lng } }) as never;
    const r = parseQuery('geo INSIDE (48 2, 49 2, 49 3, 48 3)');
    const found = evaluateQuery(r.ast!, [at('in', 48.5, 2.5), at('out', 47, 2.5)], []).elementIds;
    expect([...found]).toEqual(['in']);
  });
});
