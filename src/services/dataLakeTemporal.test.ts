import { describe, expect, it } from 'vitest';
import { IMPORTED_ELEMENTS, IMPORTED_LINKS, TIME_INDEX } from '../db/importedData';
import { ACTIVE_LIMIT, dataLakeActive, refineSteps, stepWindow, type CountSlices } from './dataLakeTemporal';

describe('DataLake navigator steps', () => {
  /** Counts of dates in a span cut in equal slices, as the time index gives them. */
  const counter = (dates: number[]): CountSlices => async ([from, to], buckets) => {
    const out = new Uint32Array(buckets);
    const w = (to - from) / buckets;
    for (const d of dates) if (d >= from && d < to) out[Math.min(buckets - 1, Math.floor((d - from) / w))]! += 1;
    return out;
  };
  const HOUR = 3_600_000;
  const DAY = 24 * HOUR;

  it('steps over the non-empty slices only, an hour wide at most', async () => {
    const t0 = Date.UTC(2024, 0, 1);
    const dates = [t0, t0 + 2 * HOUR + 5, t0 + 3 * DAY];
    const steps = await refineSteps([t0, t0 + 3 * DAY + 1], counter(dates));
    expect(steps.dates.length).toBe(3);
    steps.dates.forEach((d, i) => expect(steps.ends[i]! - d).toBeLessThanOrEqual(HOUR));
    for (const d of dates) expect(steps.dates.some((s, i) => d >= s && d < steps.ends[i]!)).toBe(true);
  });

  it('keeps fine steps where the dates are, whatever a date far from the others', async () => {
    const t0 = Date.UTC(2024, 0, 1);
    const dates = [0, ...Array.from({ length: 48 }, (_, i) => t0 + i * HOUR)];
    const steps = await refineSteps([0, t0 + 48 * HOUR], counter(dates));
    // 1970 alone, then the 48 hours of 2024, each its own step
    expect(steps.dates.length).toBe(49);
    expect(steps.dates.slice(1).every((d, i) => steps.ends[i + 1]! - d <= HOUR)).toBe(true);
  });

  it('stops at the most steps', async () => {
    const dates = Array.from({ length: 500 }, (_, i) => i * 10 * HOUR);
    const steps = await refineSteps([0, 5000 * HOUR], counter(dates), { max: 150 });
    expect(steps.dates.length).toBeLessThanOrEqual(150);
    expect(steps.dates.length).toBeGreaterThan(100);
  });

  it('gives one step in instant mode, from start to the end of the last step in period mode', () => {
    const steps = { dates: [0, 20, 90], ends: [10, 30, 100] };
    expect(stepWindow(steps, 20, null)).toEqual([20, 29]);
    expect(stepWindow(steps, 20, 90)).toEqual([20, 99]);
  });
});

/** A base whose dated elements and links are given with their `t`. */
function base(elements: { id: string; t: number }[], links: { id: string; t: number; fromId: string; toId: string }[]) {
  const of = (c: string) => (c === IMPORTED_ELEMENTS ? elements : c === IMPORTED_LINKS ? links : []);
  const inside = (c: string, r: { minX: number; maxX: number }) => of(c).filter((d) => d.t >= r.minX && d.t <= r.maxX);
  return {
    collections: async () => [IMPORTED_ELEMENTS, IMPORTED_LINKS].map((name) => ({ name, indexes: [{ kind: 'point', name: TIME_INDEX }] })) as never,
    gridCount: async (c: string, _i: string, r: { minX: number; maxX: number }) => ({ counts: new Uint32Array(1), total: inside(c, r).length }),
    inBox: async (c: string, _i: string, r: { minX: number; maxX: number }) => ({ docs: inside(c, r) as never, truncated: false }),
  };
}

describe('DataLake navigator window', () => {
  it('holds the elements dated in it and both ends of the links dated in it', async () => {
    const b = base([{ id: 'gps1', t: 15 }, { id: 'gps2', t: 50 }], [{ id: 'l1', t: 12, fromId: 'a', toId: 'b' }, { id: 'l2', t: 70, fromId: 'a', toId: 'c' }]);
    const r = await dataLakeActive(b, [10, 20]);
    expect(r.kind).toBe('active');
    if (r.kind !== 'active') return;
    expect([...r.ids].sort()).toEqual(['a', 'b', 'gps1']);
    expect(r.links).toEqual([['a', 'b']]);
  });

  it('says how many it holds past the limit, without reading them', async () => {
    const many = Array.from({ length: ACTIVE_LIMIT + 1 }, (_, i) => ({ id: `e${i}`, t: 5 }));
    expect(await dataLakeActive(base(many, []), [0, 10])).toEqual({ kind: 'over', total: ACTIVE_LIMIT + 1 });
  });
});
