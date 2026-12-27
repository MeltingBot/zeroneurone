import { describe, expect, it } from 'vitest';
import { MAX_GLIDES, glidePoint, glideStarts, type LngLatPair, type MarkerPlace } from './mapGeometry';

const PARIS: LngLatPair = [2.3522, 48.8566];
const LYON: LngLatPair = [4.8357, 45.764];
const CLUSTER: LngLatPair = [2.5, 48.5];
const at = (own: LngLatPair, shown = own): MarkerPlace => ({ own, shown });

describe('glideStarts', () => {
  it('moves the elements whose position changed, from where they showed', () => {
    const before = new Map([['a', at(PARIS)], ['b', at(PARIS, CLUSTER)], ['still', at(LYON)]]);
    const after = new Map([['a', at(LYON)], ['b', at(LYON)], ['still', at(LYON)]]);
    expect([...glideStarts(before, after)]).toEqual([['a', PARIS], ['b', CLUSTER]]);
  });

  it('leaves alone the elements that appear, disappear, or only change cluster', () => {
    const before = new Map([['gone', at(PARIS)], ['gathered', at(PARIS)], ['inside', at(PARIS, CLUSTER)]]);
    const after = new Map([['new', at(PARIS)], ['gathered', at(PARIS, CLUSTER)], ['inside', at(LYON, CLUSTER)]]);
    expect(glideStarts(before, after).size).toBe(0);
  });

  it('moves nothing when too many would', () => {
    const ids = Array.from({ length: MAX_GLIDES + 1 }, (_, i) => `e${i}`);
    const places = (p: LngLatPair, n: number) => new Map(ids.slice(0, n).map((id) => [id, at(p)]));
    expect(glideStarts(places(PARIS, MAX_GLIDES), places(LYON, MAX_GLIDES)).size).toBe(MAX_GLIDES);
    expect(glideStarts(places(PARIS, MAX_GLIDES + 1), places(LYON, MAX_GLIDES + 1)).size).toBe(0);
  });
});

describe('glidePoint', () => {
  it('starts and ends exactly on the two positions', () => {
    expect(glidePoint(PARIS, LYON, 0)).toEqual(PARIS);
    expect(glidePoint(PARIS, LYON, 1)).toEqual(LYON);
  });

  it('advances steadily between them, slower at the ends', () => {
    const lngs = [0, 0.1, 0.5, 0.9, 1].map((p) => glidePoint(PARIS, LYON, p)[0]);
    expect([...lngs].sort((a, b) => a - b)).toEqual(lngs);
    expect(lngs[1] - lngs[0]).toBeLessThan((LYON[0] - PARIS[0]) * 0.1);
    expect(lngs[2]).toBeCloseTo((PARIS[0] + LYON[0]) / 2, 6);
  });

  it('is straight on the map: halfway in Mercator, not in degrees of latitude', () => {
    const [, lat] = glidePoint([0, 0], [0, 80], 0.5);
    expect(lat).toBeGreaterThan(50);
    expect(lat).toBeLessThan(60);
  });
});
