import { describe, it, expect } from 'vitest';
import { IMPORTED_ELEMENTS, TIME_INDEX } from '../db/importedData';
import type { NeuroneDBHandle } from '../db/neuronedbStorage';
import { dateCandidates, dateDataLake } from './dataLakeDating';

const SOURCES = new URL('../../packages/neuronedb/src', import.meta.url).href;
type Base = NeuroneDBHandle & { close(): void };

describe('dating a DataLake after its import', () => {
  it('finds the properties that read as dates, then dates every element from the one chosen', async () => {
    const [{ Engine }, { MemoryDir }] = (await Promise.all([
      import(/* @vite-ignore */ `${SOURCES}/engine.ts`),
      import(/* @vite-ignore */ `${SOURCES}/storage/fs.ts`),
    ])) as [{ Engine: { open(dir: unknown): Promise<Base> } }, { MemoryDir: new () => unknown }];
    const b = await Engine.open(new MemoryDir());
    try {
      await b.ensureCollection(IMPORTED_ELEMENTS);
      // 12 000 relays (past one page): put in service on varied days, updated all on one day, a code, a count
      await b.putMany(IMPORTED_ELEMENTS, Array.from({ length: 12_000 }, (_, i) => ({
        id: `r${String(i).padStart(5, '0')}`,
        label: `Relais ${i}`,
        position: { x: i, y: 0 },
        properties: { mise_en_service: `${String(1 + (i % 28)).padStart(2, '0')}/0${1 + (i % 9)}/20${String(10 + (i % 15))}`, date_maj: '2026-10-22', code: `0${i}`, hauteur: 30 },
      })) as never);
      const found = await dateCandidates(b);
      expect(found[0]).toBe('mise_en_service');
      expect(found).not.toContain('date_maj'); // the same day everywhere: no use to a timeline
      expect(found).not.toContain('hauteur');
      const steps: number[] = [];
      const t0 = Date.now();
      const dated = await dateDataLake(b, 'mise_en_service', (read) => steps.push(read));
      expect(dated).toBe(12_000);
      expect(steps.at(-1)).toBe(12_000);
      expect(steps.length).toBeGreaterThan(2);
      const counted = await b.gridCount(IMPORTED_ELEMENTS, TIME_INDEX, { minX: -1e14, minY: -1e14, maxX: 1e14, maxY: 1e14 }, { cols: 1, rows: 1 });
      expect(counted.total).toBe(12_000);
      const [one] = await b.getMany(IMPORTED_ELEMENTS, ['r00000']);
      // Written now: stamped with the time of the write (docs/datalake-commun-v1.md §3.1)
      expect((one as { rev?: number }).rev).toBeGreaterThanOrEqual(t0);
      expect(new Date((one as unknown as { t: number }).t).getUTCFullYear()).toBe(2010);
      // Again: nothing to write
      expect(await dateDataLake(b, 'mise_en_service')).toBe(0);
    } finally {
      b.close();
    }
  });
});
