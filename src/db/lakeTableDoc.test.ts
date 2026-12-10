// The settings of a DataLake's table (lakeTableDoc.ts): normalised, kept in the base's own meta collection, and
// never marking the statistics stale. The engine runs in-process on a memory directory.
import { describe, it, expect } from 'vitest';
import { IMPORTED_ELEMENTS, IMPORTED_META } from './importedData';
import { markStatsStale, readStatsDoc, staleOnWrite } from './lakeStatsDoc';
import { KIND_COLUMN, LABEL_COLUMN, defaultTableSettings, normalizeTableSettings, readTableDoc, writeTableDoc } from './lakeTableDoc';
import type { NeuroneDBHandle } from './neuronedbStorage';

const SOURCES = new URL('../../packages/neuronedb/src', import.meta.url).href;
type TestBase = NeuroneDBHandle & { close(): void };

async function memoryBase(): Promise<TestBase> {
  const [{ Engine }, { MemoryDir }] = (await Promise.all([
    import(/* @vite-ignore */ `${SOURCES}/engine.ts`),
    import(/* @vite-ignore */ `${SOURCES}/storage/fs.ts`),
  ])) as [{ Engine: { open(dir: unknown, opts?: Record<string, unknown>): Promise<never> } }, { MemoryDir: new () => unknown }];
  return Engine.open(new MemoryDir(), { key: null, deltaMaxRows: 5000 });
}

describe('normalizeTableSettings', () => {
  it('falls back to the default on anything unexpected', () => {
    expect(normalizeTableSettings(null)).toEqual(defaultTableSettings());
    expect(normalizeTableSettings('x')).toEqual(defaultTableSettings());
    expect(normalizeTableSettings({ order: 3, hidden: {}, widths: [], pageSize: 77 })).toEqual(defaultTableSettings());
  });
  it('keeps what is sound: names once, never the label hidden, widths clamped, a known page size', () => {
    const s = normalizeTableSettings({ order: ['a', 'a', 5, KIND_COLUMN, LABEL_COLUMN], hidden: [LABEL_COLUMN, 'b'], widths: { a: 10, b: 200.4, c: 'x' }, pageSize: 250 });
    expect(s).toEqual({ order: ['a', KIND_COLUMN], hidden: ['b'], widths: { a: 48, b: 200 }, pageSize: 250 });
  });
});

describe('table doc in the base', () => {
  it('reads nothing before a write, then what was written', async () => {
    const base = await memoryBase();
    expect(await readTableDoc(base)).toBeNull();
    const settings = { order: ['phone', KIND_COLUMN], hidden: ['x'], widths: { phone: 180 }, pageSize: 500 };
    await writeTableDoc(base, settings);
    expect(await readTableDoc(base)).toEqual(settings);
    await writeTableDoc(base, { ...settings, pageSize: 50 });
    expect((await readTableDoc(base))?.pageSize).toBe(50);
    base.close();
  });

  it('does not mark the statistics stale, though a write of the elements does', async () => {
    const raw = await memoryBase();
    const lent = staleOnWrite(raw);
    await raw.ensureCollection(IMPORTED_META);
    await writeTableDoc(lent, defaultTableSettings());
    expect(await readStatsDoc(raw)).toBeNull();
    await raw.putMany(IMPORTED_META, [{ id: 'stats', at: 1, total: 0 } as never]);
    await writeTableDoc(lent, { ...defaultTableSettings(), hidden: ['a'] });
    expect((await readStatsDoc(raw))?.stale).toBeUndefined();
    await raw.ensureCollection(IMPORTED_ELEMENTS);
    await lent.putMany(IMPORTED_ELEMENTS, [{ id: 'r1', label: 'r1' } as never]);
    expect((await readStatsDoc(raw))?.stale).toBe(true);
    void markStatsStale;
    raw.close();
  });
});
