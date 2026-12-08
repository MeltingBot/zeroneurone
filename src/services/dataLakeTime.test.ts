// The DataLake's timeline read from the base (dataLakeTime.ts): sources dated,
// extent, histogram and items of a period, from a mass written by the mass
// import itself. The engine runs in-process on a memory directory, from the
// NeuroneDB checkout next to this copy (test only).
import { describe, expect, it } from 'vitest';
import { coerceForTarget, type FieldMapping } from '../utils/jsonMapping';
import { writeMass, timeFieldOf, type MassBase, type MassTable } from './massImport';
import type { NeuroneDBHandle } from '../db/neuronedbStorage';
import { datedSources, timeExtent, timeHistogram, timeItems } from './dataLakeTime';

const SOURCES = new URL('../../packages/neuronedb/src', import.meta.url).href;

async function memoryBase(): Promise<MassBase & Pick<NeuroneDBHandle, 'inBox' | 'getMany'> & { close(): void }> {
  const [{ Engine }, { MemoryDir }] = (await Promise.all([
    import(/* @vite-ignore */ `${SOURCES}/engine.ts`),
    import(/* @vite-ignore */ `${SOURCES}/storage/fs.ts`),
  ])) as [{ Engine: { open(dir: unknown, opts?: Record<string, unknown>): Promise<never> } }, { MemoryDir: new () => unknown }];
  return Engine.open(new MemoryDir(), { deltaMaxRows: 500 });
}

const on = (target: FieldMapping['target'], extra: Partial<FieldMapping> = {}): FieldMapping => ({ enabled: true, target, propKey: '', ...extra });
const day = (d: number) => Date.UTC(2024, 0, 1 + d);
/** A date without hour, as the import reads it (local midnight) */
const local = (d: number) => (coerceForTarget(new Date(day(d)).toISOString().slice(0, 10), 'date') as Date).getTime();

describe('the DataLake over time', () => {
  // Sites put into service on various days, with an export date the same on every row
  const sites: MassTable = {
    key: 'array:sites',
    records: Array.from({ length: 1200 }, (_, i) => ({ id: i + 1, nom: `Site ${i}`, maj: '2026-10-22', service: new Date(day(i % 300)).toISOString().slice(0, 10) })),
    mapping: { id: on('id'), nom: on('property'), maj: on('date'), service: on('date') },
    labelTemplate: '{nom}',
  };
  const calls: MassTable = {
    key: 'array:calls',
    records: Array.from({ length: 900 }, (_, i) => ({ a: `+336${i % 30}`, b: `+337${i % 17}`, when: new Date(day(i % 90) + 3600_000 * (i % 24)).toISOString() })),
    mapping: { a: on('property'), b: on('property'), when: on('date') },
    labelTemplate: 'appel',
    links: { fromField: 'a', toField: 'b', dateField: 'when' } as never,
  };

  it('dates the elements by their first date that varies, and the links by theirs', async () => {
    expect(timeFieldOf(sites)).toBe('service');
    expect(timeFieldOf({ ...sites, mapping: { ...sites.mapping, service: on('property') } })).toBeUndefined();
    const base = await memoryBase();
    try {
      await writeMass(base, [sites, calls], { noLabel: '?', included: new Set(['array:sites', 'array:calls']) });
      expect(await datedSources(base)).toEqual(['elements', 'links']);

      const ext = await timeExtent(base, 'elements');
      expect(ext![0]).toBeLessThanOrEqual(local(0));
      expect(ext![0]).toBeGreaterThan(local(0) - 1000);
      expect(ext![1]).toBeGreaterThanOrEqual(local(299));
      expect(ext![1]).toBeLessThan(local(299) + 1000);

      // Counts per slice, without reading the documents: as counted directly
      const span: [number, number] = [local(0), local(300)];
      const h = await timeHistogram(base, 'elements', span, 7);
      expect(h.total).toBe(1200);
      const want = new Array(7).fill(0);
      for (let i = 0; i < 1200; i++) want[Math.min(6, Math.floor(((local(i % 300) - span[0]) / (span[1] - span[0])) * 7))]++;
      expect([...h.counts]).toEqual(want);

      const lh = await timeHistogram(base, 'links', [day(0), day(90)], 3);
      expect(lh.total).toBe(900);

      // A day: its sites, by date, and the calls of a day with their ends
      const one = await timeItems(base, 'elements', [local(5), local(5) + 1], 100);
      expect(one.items.map((i) => i.label)).toEqual(['Site 305', 'Site 5', 'Site 605', 'Site 905']); // same date: by id (text order)
      const dayCalls = await timeItems(base, 'links', [day(2), day(3) - 1], 100);
      expect(dayCalls.items.length).toBe(10);
      expect(dayCalls.items.every((i, k, all) => k === 0 || all[k - 1]!.t <= i.t)).toBe(true);
      expect(dayCalls.items[0]!.from!.label).toMatch(/^\+336/);
      expect(dayCalls.items[0]!.to!.label).toMatch(/^\+337/);
      const few = await timeItems(base, 'elements', span, 50);
      expect(few).toMatchObject({ truncated: true });
      expect(few.items.length).toBe(50);
    } finally {
      base.close();
    }
  });
});
