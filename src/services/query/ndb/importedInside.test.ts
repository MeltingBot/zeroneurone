import { describe, it, expect } from 'vitest';
import type { NeuroneDBHandle } from '../../../db/neuronedbStorage';
import { writeRows, type RowsBase } from '../../dataLakeWrite';
import { parseQuery } from '../parser';
import { resolveInsides } from './importedRun';

const SOURCES = new URL('../../../../packages/neuronedb/src', import.meta.url).href;
type TestBase = RowsBase & Pick<NeuroneDBHandle, 'inBox' | 'gridCount'> & { close(): void };

describe('INSIDE on the DataLake\'s elements', () => {
  it('stands for the ids of the elements whose point is in the zone, exactly', async () => {
    const [{ Engine }, { MemoryDir }] = (await Promise.all([
      import(/* @vite-ignore */ `${SOURCES}/engine.ts`),
      import(/* @vite-ignore */ `${SOURCES}/storage/fs.ts`),
    ])) as [{ Engine: { open(dir: unknown, opts?: Record<string, unknown>): Promise<never> } }, { MemoryDir: new () => unknown }];
    const base: TestBase = await Engine.open(new MemoryDir(), { key: null, deltaMaxRows: 5000 });
    try {
      await writeRows(base, {
        elements: [[
          { id: 'in', label: 'in', geo: { lat: 48.3, lng: 2.3 } },
          // In the zone's box, out of the zone (a triangle)
          { id: 'corner', label: 'corner', geo: { lat: 48.9, lng: 2.9 } },
          { id: 'out', label: 'out', geo: { lat: 47, lng: 2.5 } },
        ]],
      }, { scope: 's' });
      const r = parseQuery('geo INSIDE (48 2, 49 2, 48 3) AND label = "x"');
      const resolved = await resolveInsides(base as never, r.ast!);
      const ids = (resolved as { children: { field: string; value: string[] }[] }).children[0]!;
      expect(ids.field).toBe('_id');
      expect(ids.value).toEqual(['in']);
    } finally {
      base.close();
    }
  });
});
