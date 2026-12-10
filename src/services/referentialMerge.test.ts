// A referential merged into another (referentialMerge.ts): the target's statistics are computed again over its
// whole rows at the end of the merge; a merge cancelled leaves them stale. The bases are in-process engines on
// memory directories, lent by a stand-in of the pool's withReferentialBase (the same staleness mark).
import 'fake-indexeddb/auto';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { IMPORTED_ELEMENTS } from '../db/importedData';
import { readStatsDoc, staleOnWrite } from '../db/lakeStatsDoc';
import type { NeuroneDBHandle } from '../db/neuronedbStorage';

type TestBase = NeuroneDBHandle & { close(): void };
const bases = new Map<string, NeuroneDBHandle>();

vi.mock('../db/storageSelect', () => ({
  withReferentialBase: async (id: string, fn: (b: NeuroneDBHandle) => Promise<unknown>) => fn(staleOnWrite(bases.get(id)!)),
  setReferentialCounts: async () => {},
}));
vi.mock('../hooks/useDossierMass', () => ({ dossierMassChanged: () => {} }));

const { mergeReferential } = await import('./referentialMerge');
const { writeRows } = await import('./dataLakeWrite');
const { computeStatsIn } = await import('./dataLakeStats');

const SOURCES = new URL('../../packages/neuronedb/src', import.meta.url).href;
async function memoryBase(): Promise<TestBase> {
  const [{ Engine }, { MemoryDir }] = (await Promise.all([
    import(/* @vite-ignore */ `${SOURCES}/engine.ts`),
    import(/* @vite-ignore */ `${SOURCES}/storage/fs.ts`),
  ])) as [{ Engine: { open(dir: unknown, opts?: Record<string, unknown>): Promise<never> } }, { MemoryDir: new () => unknown }];
  return Engine.open(new MemoryDir(), { key: null, deltaMaxRows: 5000 });
}

const rows = (prefix: string, n: number, kind: string) => Array.from({ length: n }, (_, i) => ({ id: `${prefix}${i}`, label: `${prefix} ${i}`, kind, properties: { city: `c${i % 4}`, code: `${prefix}${i}` } }));

async function fill(id: string, elements: ReturnType<typeof rows>): Promise<void> {
  const base = await memoryBase();
  bases.set(id, base);
  await writeRows(staleOnWrite(base) as never, { elements: [elements as never], links: [[]] }, { scope: 's', searchable: { elements: ['properties.city'] } });
  await computeStatsIn(base);
}

describe('mergeReferential', () => {
  beforeEach(() => {
    for (const b of bases.values()) (b as TestBase).close();
    bases.clear();
  });

  it('computes the target\'s statistics over its whole rows, the source\'s included', async () => {
    await fill('target', rows('t', 20, 'Alpha'));
    await fill('source', rows('s', 30, 'Beta'));
    expect(await readStatsDoc(bases.get('target')!)).toMatchObject({ total: 20 });
    await mergeReferential('source', 'target');
    const doc = (await readStatsDoc(bases.get('target')!))!;
    expect(doc.stale).toBeUndefined();
    expect(doc.total).toBe(50);
    expect(doc.tags).toEqual([{ tag: 'Beta', count: 30 }, { tag: 'Alpha', count: 20 }]);
    expect(doc.properties!.find((p) => p.field === 'code')).toEqual({ field: 'code', filled: 50, distinct: 50 });
    // The source is left as it was
    expect(await readStatsDoc(bases.get('source')!)).toMatchObject({ total: 30 });
    expect((await bases.get('source')!.stats()).collections[IMPORTED_ELEMENTS]?.docs).toBe(30);
  });

  it('leaves them stale when it is cancelled after writing', async () => {
    await fill('target', rows('t', 20, 'Alpha'));
    await fill('source', rows('s', 30, 'Beta'));
    const abort = new AbortController();
    // Cancelled once the rows are written: the scan that follows is cancelled too
    await expect(mergeReferential('source', 'target', (done, total) => { if (done >= total) abort.abort(); }, abort.signal)).rejects.toBeDefined();
    const doc = (await readStatsDoc(bases.get('target')!))!;
    expect(doc.stale).toBe(true);
    expect(doc.total).toBe(20);
  });
});
