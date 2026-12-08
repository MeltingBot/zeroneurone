import { describe, it, expect } from 'vitest';
import { IMPORTED_EDGES, IMPORTED_ELEMENTS, IMPORTED_LINKS, IMPORTED_META } from '../db/importedData';
import type { NeuroneDBHandle } from '../db/neuronedbStorage';
import { deleteFromDataLake, emptyDataLake } from './dataLakeEmpty';

const SOURCES = new URL('../../packages/neuronedb/src', import.meta.url).href;
type Base = NeuroneDBHandle & { close(): void };

async function lake(): Promise<Base> {
  const [{ Engine }, { MemoryDir }] = (await Promise.all([
    import(/* @vite-ignore */ `${SOURCES}/engine.ts`),
    import(/* @vite-ignore */ `${SOURCES}/storage/fs.ts`),
  ])) as [{ Engine: { open(dir: unknown): Promise<Base> } }, { MemoryDir: new () => unknown }];
  const b = await Engine.open(new MemoryDir());
  await b.ensureCollection(IMPORTED_ELEMENTS);
  await b.putMany(IMPORTED_ELEMENTS, Array.from({ length: 30 }, (_, i) => ({ id: `e${i}`, label: `E${i}`, kind: i % 3 === 0 ? 'Relais' : 'Site' })) as never);
  await b.ensureCollection(IMPORTED_LINKS, { edges: IMPORTED_EDGES });
  // A chain e0 - e1 - … - e29
  await b.putMany(IMPORTED_LINKS, Array.from({ length: 29 }, (_, i) => ({ id: `l${i}`, fromId: `e${i}`, toId: `e${i + 1}`, at: i })) as never);
  await b.ensureCollection(IMPORTED_META);
  await b.putMany(IMPORTED_META, [{ id: 'facets', fields: {} }] as never);
  return b;
}

const allIds = async (b: Base, c: string) => (await b.scan(c, { limit: 1000 })).docs.map((d) => d.id).sort();

describe('deleting from the DataLake', () => {
  it('deletes the elements given and every link that touches them, the rest kept', async () => {
    const b = await lake();
    try {
      const relais = Array.from({ length: 30 }, (_, i) => i).filter((i) => i % 3 === 0).map((i) => `e${i}`);
      const steps: number[] = [];
      const r = await deleteFromDataLake(b, relais, (done) => steps.push(done));
      expect(r.elements).toBe(10);
      // Each relay but e0 and the last touches two links, e0 one: 19 links in all
      expect(r.links).toBe(19);
      expect(steps.at(-1)).toBe(29);
      expect(await allIds(b, IMPORTED_ELEMENTS)).toEqual(Array.from({ length: 30 }, (_, i) => i).filter((i) => i % 3 !== 0).map((i) => `e${i}`).sort());
      // Left: the links between two sites kept (e1-e2, e4-e5, …)
      const left = await allIds(b, IMPORTED_LINKS);
      expect(left).toEqual(Array.from({ length: 29 }, (_, i) => i).filter((i) => i % 3 === 1).map((i) => `l${i}`).sort());
    } finally {
      b.close();
    }
  });

  it('empties it whole: elements, links and metadata', async () => {
    const b = await lake();
    try {
      await emptyDataLake(b);
      const names = (await b.collections()).map((c) => c.name);
      expect(names.filter((n) => [IMPORTED_ELEMENTS, IMPORTED_LINKS, IMPORTED_META].includes(n))).toEqual([]);
    } finally {
      b.close();
    }
  });
});
