import { describe, it, expect } from 'vitest';
import { IMPORTED_ELEMENTS, IMPORTED_META, TAGS_DOC } from '../db/importedData';
import type { NeuroneDBHandle } from '../db/neuronedbStorage';
import { writeStatsDoc } from '../db/lakeStatsDoc';
import { dataLakeTags, dominantColors, syncTagIndexes } from './dataLakeTagDensity';

const SOURCES = new URL('../../packages/neuronedb/src', import.meta.url).href;
type Base = NeuroneDBHandle & { close(): void };

describe('the colour of the tags in the density cells', () => {
  it('indexes the coloured tags present, colours each cell by the tag holding half of it, drops a tag no longer coloured', async () => {
    const [{ Engine }, { MemoryDir }] = (await Promise.all([
      import(/* @vite-ignore */ `${SOURCES}/engine.ts`),
      import(/* @vite-ignore */ `${SOURCES}/storage/fs.ts`),
    ])) as [{ Engine: { open(dir: unknown): Promise<Base> } }, { MemoryDir: new () => unknown }];
    const b = await Engine.open(new MemoryDir());
    try {
      await b.ensureCollection(IMPORTED_ELEMENTS);
      // Left half (x < 50): relays; right half: three sites for one relay
      const docs = Array.from({ length: 2000 }, (_, i) => {
        const x = i % 100;
        const kind = x < 50 ? 'Relais' : i % 4 === 0 ? 'Relais' : 'Site';
        return { id: `e${i}`, label: `E${i}`, kind, position: { x, y: Math.floor(i / 100) } };
      });
      await b.putMany(IMPORTED_ELEMENTS, docs as never);
      expect((await dataLakeTags(b)).sort()).toEqual(['Relais', 'Site']);
      let tags = await syncTagIndexes(b, 'canvas', [{ tag: 'Relais', color: '#e11d48' }]);
      expect(tags.map((t) => t.name)).toEqual(['tag-canvas:Relais']);
      const rect = { minX: 0, minY: 0, maxX: 100, maxY: 20 };
      const grid = { cols: 2, rows: 1 };
      const total = (await b.gridCount(IMPORTED_ELEMENTS, 'canvas-all', rect, grid).catch(async () => {
        await b.ensurePointIndex(IMPORTED_ELEMENTS, 'canvas-all', { x: 'position.x', y: 'position.y' });
        return b.gridCount(IMPORTED_ELEMENTS, 'canvas-all', rect, grid);
      })).counts;
      // Left cell all relays: red; right cell a quarter relays: grey
      expect(await dominantColors(b, tags, rect, grid, total)).toEqual(['#e11d48', null]);
      // Both coloured: the right cell goes to the sites
      tags = await syncTagIndexes(b, 'canvas', [{ tag: 'Relais', color: '#e11d48' }, { tag: 'Site', color: '#2563eb' }]);
      expect(await dominantColors(b, tags, rect, grid, total)).toEqual(['#e11d48', '#2563eb']);
      // Relays no longer coloured: their index dropped
      tags = await syncTagIndexes(b, 'canvas', [{ tag: 'Site', color: '#2563eb' }]);
      const names = (await b.collections()).find((c) => c.name === IMPORTED_ELEMENTS)!.indexes.flatMap((x) => (x.kind === 'point' ? [x.name] : []));
      expect(names.filter((n) => n.startsWith('tag-canvas:'))).toEqual(['tag-canvas:Site']);
    } finally {
      b.close();
    }
  });

  it('joins the recorded list and the statistics, the sample only when both are empty', async () => {
    const [{ Engine }, { MemoryDir }] = (await Promise.all([
      import(/* @vite-ignore */ `${SOURCES}/engine.ts`),
      import(/* @vite-ignore */ `${SOURCES}/storage/fs.ts`),
    ])) as [{ Engine: { open(dir: unknown): Promise<Base> } }, { MemoryDir: new () => unknown }];
    const b = await Engine.open(new MemoryDir());
    try {
      await b.ensureCollection(IMPORTED_ELEMENTS);
      await b.putMany(IMPORTED_ELEMENTS, [{ id: 'a', kind: 'Relais' }, { id: 'b', kind: 'Site' }, { id: 'c', kind: 'Lieu' }] as never);
      // Neither list nor statistics: the sample
      expect((await dataLakeTags(b)).sort()).toEqual(['Lieu', 'Relais', 'Site']);
      // A partial list alone: it is what is read
      await b.ensureCollection(IMPORTED_META);
      await b.putMany(IMPORTED_META, [{ id: TAGS_DOC, list: ['Relais'] }] as never);
      expect(await dataLakeTags(b)).toEqual(['Relais']);
      // Completed by the statistics' tags
      await writeStatsDoc(b, { tags: [{ tag: 'Site', count: 1 }, { tag: 'Relais', count: 1 }] });
      expect((await dataLakeTags(b)).sort()).toEqual(['Relais', 'Site']);
    } finally {
      b.close();
    }
  });
});
