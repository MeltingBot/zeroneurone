// api.datalake.groupBy and linkEnds (contract 11) on a real NeuroneDB base filled by writeRows: rows
// counted per value through the indexes (built when lacking), the most or the fewest first, ties told.
import { describe, it, expect } from 'vitest';
import { groupElements, groupLinkEnds } from './dataLakeGroups';
import { writeRows, type LakeElementRow, type LakeLinkRow } from './dataLakeWrite';
import { keysByCase } from './query/ndb/imported';
import type { NeuroneDBHandle } from '../db/neuronedbStorage';

const SOURCES = new URL('../../packages/neuronedb/src', import.meta.url).href;
type TestBase = NeuroneDBHandle & { close(): void };

async function withBase(fn: (base: TestBase) => Promise<void>): Promise<void> {
  const [{ Engine }, { MemoryDir }] = (await Promise.all([
    import(/* @vite-ignore */ `${SOURCES}/engine.ts`),
    import(/* @vite-ignore */ `${SOURCES}/storage/fs.ts`),
  ])) as [{ Engine: { open(dir: unknown, opts?: Record<string, unknown>): Promise<TestBase> } }, { MemoryDir: new () => unknown }];
  const base = await Engine.open(new MemoryDir(), { key: null, deltaMaxRows: 5000 });
  try {
    await fn(base);
  } finally {
    base.close();
  }
}

const byCase = keysByCase(['Commune', 'sexe']);

/**
 * Towns A (3 elected), B (2), C and D (1 each), E (none); one more link of another type to D.
 * Elected people carry their sex and their town's name.
 */
async function fill(base: TestBase): Promise<void> {
  const towns = ['A', 'B', 'C', 'D', 'E'];
  const of = ['A', 'A', 'A', 'B', 'B', 'C', 'D'];
  const elements: LakeElementRow[] = [
    ...towns.map((t) => ({ id: `t${t}`, label: `Ville ${t}`, kind: 'commune' })),
    ...of.map((t, i) => ({ id: `e${i}`, label: `Élu ${i}`, kind: 'élu', properties: { Commune: t, sexe: i % 2 ? 'F' : 'M' } })),
  ];
  const links: LakeLinkRow[] = [
    ...of.map((t, i) => ({ id: `l${i}`, fromId: `e${i}`, toId: `t${t}`, type: 'Élu' })),
    { id: 'x', fromId: 'e0', toId: 'tD', type: 'Voisin' },
  ];
  await writeRows(base, { elements: [elements], links: [links] });
}

describe('groupLinkEnds', () => {
  it('counts the links per end, the most or the fewest first, of one type when asked, with labels and ties', async () => {
    await withBase(async (base) => {
      await fill(base);
      const most = await groupLinkEnds(base, { end: 'to', limit: 2 });
      expect(most).toEqual({ status: 'done', groups: [{ id: 'tA', label: 'Ville A', count: 3 }, { id: 'tB', label: 'Ville B', count: 2 }], distinct: 4, total: 8, tied: 1, tiesMore: false });
      // Of type Élu only: C and D tie at the bottom (E has no link: in no group)
      const fewest = await groupLinkEnds(base, { end: 'to', type: 'Élu', order: 'asc', limit: 1 });
      expect(fewest).toEqual({ status: 'done', groups: [{ id: 'tC', label: 'Ville C', count: 1 }], distinct: 4, total: 7, tied: 2, tiesMore: false });
      const none = await groupLinkEnds(base, { end: 'from', type: 'Absent' });
      expect(none).toMatchObject({ status: 'done', groups: [], total: 0 });
      await expect(groupLinkEnds(base, { end: 'side' as never })).rejects.toBeInstanceOf(TypeError);
    });
  });
});

describe('groupElements', () => {
  it('counts the elements per value of a field, those a query finds or all, its index built', async () => {
    await withBase(async (base) => {
      await fill(base);
      const all = await groupElements(base, byCase, { field: 'tag' });
      expect(all).toEqual({ status: 'done', groups: [{ value: 'élu', count: 7 }, { value: 'commune', count: 5 }], distinct: 2, total: 12, tied: 1, tiesMore: false });
      // A property in another case; the fewest first, among the women only
      const women = await groupElements(base, byCase, { field: 'commune', query: 'sexe = "F"', order: 'asc' });
      expect(women).toEqual({ status: 'done', groups: [{ value: 'A', count: 1 }, { value: 'B', count: 1 }, { value: 'C', count: 1 }], distinct: 3, total: 3, tied: 3, tiesMore: false });
      expect(await groupElements(base, byCase, { field: 'tag', query: 'sexe = ' })).toMatchObject({ status: 'invalid' });
      expect(await groupElements(base, byCase, { field: 'tag', query: 'type = "link"' })).toEqual({ status: 'links' });
    });
  });
});
