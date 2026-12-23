// The statistics of a referential (dataLakeStats.ts, lakeStatsDoc.ts): the accumulator, the paged scan, the mark
// of staleness on writes, and the statistics an import writes. The engine runs in-process on a memory directory.
import { describe, it, expect } from 'vitest';
import { IMPORTED_ELEMENTS, IMPORTED_META, STATS_DOC } from '../db/importedData';
import { markStatsStale, readStatsDoc, staleOnWrite, type LakeStats } from '../db/lakeStatsDoc';
import type { NeuroneDBHandle } from '../db/neuronedbStorage';
import type { FieldMapping } from '../utils/jsonMapping';
import { DISTINCT_CAP, scanStats, StatsAccumulator, TAGS_KEPT } from './dataLakeStats';
import { MASS_BATCH, MassCancelled, writeMass, type MassBase, type MassTable } from './massImport';

const SOURCES = new URL('../../packages/neuronedb/src', import.meta.url).href;
type TestBase = NeuroneDBHandle & { close(): void };

async function memoryBase(): Promise<TestBase> {
  const [{ Engine }, { MemoryDir }] = (await Promise.all([
    import(/* @vite-ignore */ `${SOURCES}/engine.ts`),
    import(/* @vite-ignore */ `${SOURCES}/storage/fs.ts`),
  ])) as [{ Engine: { open(dir: unknown, opts?: Record<string, unknown>): Promise<never> } }, { MemoryDir: new () => unknown }];
  return Engine.open(new MemoryDir(), { key: null, deltaMaxRows: 5000 });
}

const none = { properties: [] as string[], label: false };
const result = (acc: StatsAccumulator) => acc.result(none, 1);
const prop = (acc: StatsAccumulator, field: string) => result(acc).properties!.find((p) => p.field === field)!;

describe('StatsAccumulator', () => {
  it('counts the elements per tag, the largest first, and those with none', () => {
    const acc = new StatsAccumulator();
    for (const kind of ['b', 'a', 'a', undefined, '', 'c', 'a', 'b']) acc.add({ id: 'x', ...(kind === undefined ? {} : { kind }) });
    const r = result(acc);
    expect(r.total).toBe(8);
    expect(r.tags).toEqual([{ tag: 'a', count: 3 }, { tag: 'b', count: 2 }, { tag: 'c', count: 1 }]);
    expect(r.untagged).toBe(2);
    expect(r.more).toBeUndefined();
  });

  it('keeps the largest TAGS_KEPT and counts the rest', () => {
    const acc = new StatsAccumulator();
    for (let t = 0; t < TAGS_KEPT + 10; t++) for (let i = 0; i < TAGS_KEPT + 10 - t; i++) acc.add({ id: `${t}-${i}`, kind: `t${String(t).padStart(3, '0')}` });
    const r = result(acc);
    expect(r.tags).toHaveLength(TAGS_KEPT);
    expect(r.tags![0]).toEqual({ tag: 't000', count: TAGS_KEPT + 10 });
    expect(r.more).toBe(10);
    expect(r.moreCount).toBe(Array.from({ length: 10 }, (_, k) => 10 - k).reduce((a, b) => a + b, 0));
  });

  it('counts a row once for a property, whatever the items of its list; each item is a value', () => {
    const acc = new StatsAccumulator();
    acc.add({ id: '1', properties: { phones: ['a', 'b'] } });
    acc.add({ id: '2', properties: { phones: ['b', 'c', 'c'] } });
    acc.add({ id: '3', properties: { phones: [] } });
    acc.add({ id: '4', properties: { phones: ['', null] } });
    acc.add({ id: '5', properties: {} });
    expect(prop(acc, 'phones')).toEqual({ field: 'phones', filled: 2, distinct: 3 });
  });

  it('takes a number and its text for one value; empty text and null for none', () => {
    const acc = new StatsAccumulator();
    acc.add({ id: '1', properties: { code: 30007, a: '', b: null, flag: true } });
    acc.add({ id: '2', properties: { code: '30007', a: '', b: null, flag: 'true' } });
    acc.add({ id: '3', properties: { code: 30008, a: 'x' } });
    expect(prop(acc, 'code')).toEqual({ field: 'code', filled: 3, distinct: 2 });
    expect(prop(acc, 'a')).toEqual({ field: 'a', filled: 1, distinct: 1 });
    // A property holding nothing but nulls is not one
    expect(result(acc).properties!.some((p) => p.field === 'b')).toBe(false);
    expect(prop(acc, 'flag')).toEqual({ field: 'flag', filled: 2, distinct: 1 });
  });

  it('stops tracking the values of a property past DISTINCT_CAP and says so, the fill rate staying exact', () => {
    const acc = new StatsAccumulator();
    for (let i = 0; i < DISTINCT_CAP + 50; i++) acc.add({ id: `${i}`, properties: { id: `value-${i}`, few: `v${i % 3}` } });
    expect(prop(acc, 'id')).toEqual({ field: 'id', filled: DISTINCT_CAP + 50, distinct: DISTINCT_CAP, capped: true });
    expect(prop(acc, 'few')).toEqual({ field: 'few', filled: DISTINCT_CAP + 50, distinct: 3 });
    // Exactly the cap is not past it
    const exact = new StatsAccumulator();
    for (let i = 0; i < DISTINCT_CAP; i++) exact.add({ id: `${i}`, properties: { id: `${i}` } });
    expect(prop(exact, 'id')).toEqual({ field: 'id', filled: DISTINCT_CAP, distinct: DISTINCT_CAP });
  });

  it('tells long texts apart, and tracks many properties within bounds', () => {
    const acc = new StatsAccumulator();
    const long = 'x'.repeat(500);
    acc.add({ id: '1', properties: { t: `${long}a` } });
    acc.add({ id: '2', properties: { t: `${long}b` } });
    acc.add({ id: '3', properties: { t: `${long}a` } });
    expect(prop(acc, 't')).toEqual({ field: 't', filled: 3, distinct: 2 });
    const many = new StatsAccumulator();
    many.add({ id: '1', properties: Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`f${i}`, i])) });
    many.add({ id: '2', properties: Object.fromEntries(Array.from({ length: 600 }, (_, i) => [`g${i}`, i])) });
    const r = result(many);
    expect(r.properties!.length).toBe(500);
    expect(r.fieldsCapped).toBe(true);
    expect(prop(many, 'f7')).toEqual({ field: 'f7', filled: 1, distinct: 1 });
  });

  it('stops tracking a property when all the tracked values pass the budget, and counts what it held', () => {
    const acc = new StatsAccumulator();
    // 120 properties x 10 000 distinct values would pass 1 000 000 tracked values
    for (let i = 0; i < DISTINCT_CAP; i++) {
      const properties: Record<string, string> = {};
      for (let f = 0; f < 120; f++) properties[`f${f}`] = `v${i}`;
      acc.add({ id: String(i), properties });
    }
    const caps = result(acc).properties!.filter((p) => p.capped);
    expect(caps.length).toBeGreaterThan(0);
    for (const p of caps) {
      expect(p.filled).toBe(DISTINCT_CAP);
      expect(p.distinct).toBeLessThanOrEqual(DISTINCT_CAP);
    }
  });

  it('keeps the untagged count when every row is untagged', () => {
    const acc = new StatsAccumulator();
    acc.add({ id: 'a' });
    expect(result(acc)).toMatchObject({ total: 1, tags: [], untagged: 1 });
  });

  it('lists the properties the search reads even when no row holds them', () => {
    const acc = new StatsAccumulator();
    acc.add({ id: '1', properties: { a: 'x' } });
    const r = acc.result({ properties: ['a', 'ghost'], label: true }, 5);
    expect(r.searched).toEqual(['a', 'ghost']);
    expect(r.searchesLabel).toBe(true);
    expect(r.properties).toEqual([{ field: 'a', filled: 1, distinct: 1 }, { field: 'ghost', filled: 0, distinct: 0 }]);
  });
});

const rows = (n: number, from = 0) => Array.from({ length: n }, (_, i) => ({ id: `r${from + i}`, label: `Row ${from + i}`, ...((from + i) % 4 === 0 ? {} : { kind: (from + i) % 2 ? 'odd' : 'even' }), properties: { n: from + i, grp: `g${(from + i) % 7}` } }));

describe('staleness', () => {
  it('is marked by a write to the elements, and by none other', async () => {
    const raw = await memoryBase();
    try {
      await raw.ensureCollection(IMPORTED_ELEMENTS);
      await scanStats(async (fn) => fn(raw));
      expect((await readStatsDoc(raw))?.stale).toBeUndefined();
      const base = staleOnWrite(raw);
      // Reads, and writes to the other collections: nothing
      await base.scan(IMPORTED_ELEMENTS, {});
      await base.ensureCollection('other');
      await base.putMany('other', [{ id: 'x' }]);
      expect((await readStatsDoc(raw))?.stale).toBeUndefined();
      // Each kind of write to the elements
      const writes: [string, () => Promise<unknown>][] = [
        ['putMany', () => staleOnWrite(raw).putMany(IMPORTED_ELEMENTS, rows(3))],
        ['deleteMany', () => staleOnWrite(raw).deleteMany(IMPORTED_ELEMENTS, ['r1'])],
        ['writeMany', () => staleOnWrite(raw).writeMany([{ collection: IMPORTED_ELEMENTS, put: rows(1, 10) }])],
        ['bulkLoad', async () => (await staleOnWrite(raw).bulkLoad('fresh')).abort()],
      ];
      for (const [name, write] of writes) {
        await scanStats(async (fn) => fn(raw));
        expect((await readStatsDoc(raw))?.stale, `${name}: fresh before`).toBeUndefined();
        if (name === 'bulkLoad') {
          // A bulk load of another collection is no write to the elements
          await write();
          expect((await readStatsDoc(raw))?.stale).toBeUndefined();
          continue;
        }
        await write();
        expect((await readStatsDoc(raw))?.stale, name).toBe(true);
      }
      // Dropping the elements
      await scanStats(async (fn) => fn(raw));
      await staleOnWrite(raw).dropCollection(IMPORTED_ELEMENTS);
      expect((await readStatsDoc(raw))?.stale).toBe(true);
    } finally {
      raw.close();
    }
  });

  it('is cleared by a recompute, kept when a write lands while the scan runs, and counted at each write of a long one', async () => {
    const raw = await memoryBase();
    try {
      await raw.ensureCollection(IMPORTED_ELEMENTS);
      await raw.putMany(IMPORTED_ELEMENTS, rows(5200));
      const lent = staleOnWrite(raw);
      await lent.putMany(IMPORTED_ELEMENTS, rows(1, 9000));
      await lent.putMany(IMPORTED_ELEMENTS, rows(1, 9001));
      const marked = await readStatsDoc(raw);
      // Each write marks: a writer that goes on after a recompute is seen too
      expect(marked).toMatchObject({ stale: true });
      expect(staleOnWrite(raw)).toBe(lent);
      expect(marked?.at).toBeUndefined();

      const fresh = await scanStats(async (fn) => fn(raw));
      expect(fresh.stale).toBeUndefined();
      expect(fresh.total).toBe(5202);
      expect((await readStatsDoc(raw))?.stale).toBeUndefined();

      // A write between two pages of the scan: the figures are stored, stale
      let calls = 0;
      const raced = await scanStats(async (fn) => {
        if (++calls === 3) await staleOnWrite(raw).putMany(IMPORTED_ELEMENTS, rows(1, 9100));
        return fn(raw);
      });
      expect(raced.stale).toBe(true);
      expect((await readStatsDoc(raw))?.stale).toBe(true);
      expect((await scanStats(async (fn) => fn(raw))).stale).toBeUndefined();
      // The same lend writing again after the recompute: stale again
      await lent.putMany(IMPORTED_ELEMENTS, rows(1, 9200));
      expect((await readStatsDoc(raw))?.stale).toBe(true);
    } finally {
      raw.close();
    }
  });

  it('a write that lands after the scan read its rows (no mark since) is caught by the mark it leaves on completion', async () => {
    const raw = await memoryBase();
    try {
      await raw.ensureCollection(IMPORTED_ELEMENTS);
      await raw.putMany(IMPORTED_ELEMENTS, rows(5200));
      const lent = staleOnWrite(raw);
      await lent.putMany(IMPORTED_ELEMENTS, rows(1, 9000));
      // The write starts (already stale: no new mark), the scan runs all through, the write lands at its end
      let calls = 0;
      const raced = await scanStats(async (fn) => {
        const out = await fn(raw);
        if (++calls === 3) await lent.putMany(IMPORTED_ELEMENTS, rows(1, 9100));
        return out;
      });
      expect(raced.stale).toBe(true);
    } finally {
      raw.close();
    }
  });

  it('a bulk load into the elements marks stale at its commit too', async () => {
    const raw = await memoryBase();
    try {
      const lent = staleOnWrite(raw);
      const load = await lent.bulkLoad(IMPORTED_ELEMENTS);
      const startRev = (await readStatsDoc(raw))!.staleRev!;
      await load.add(rows(3));
      await load.commit();
      expect((await readStatsDoc(raw))!.staleRev!).toBe(startRev + 1);
    } finally {
      raw.close();
    }
  });

  it('cancelled, writes nothing', async () => {
    const raw = await memoryBase();
    try {
      await raw.ensureCollection(IMPORTED_ELEMENTS);
      await raw.putMany(IMPORTED_ELEMENTS, rows(12_000));
      const abort = new AbortController();
      await expect(scanStats(async (fn) => fn(raw), { signal: abort.signal, onProgress: () => abort.abort() })).rejects.toMatchObject({ name: 'AbortError' });
      expect(await readStatsDoc(raw)).toBeNull();
    } finally {
      raw.close();
    }
  });

  it('markStatsStale keeps the figures of the document', async () => {
    const raw = await memoryBase();
    try {
      await raw.ensureCollection(IMPORTED_ELEMENTS);
      await raw.putMany(IMPORTED_ELEMENTS, rows(10));
      await scanStats(async (fn) => fn(raw));
      await markStatsStale(raw);
      const doc = (await raw.get(IMPORTED_META, STATS_DOC)) as unknown as LakeStats;
      expect(doc).toMatchObject({ stale: true, total: 10 });
      expect(doc.tags).toBeDefined();
    } finally {
      raw.close();
    }
  });
});

const on = (target: FieldMapping['target']): FieldMapping => ({ enabled: true, target, propKey: '' });
const table = (key: string, n: number, kind: string | undefined, from = 0): MassTable => ({
  key,
  records: Array.from({ length: n }, (_, i) => ({ id: `${key}-${from + i}`, name: `name ${from + i}`, city: (from + i) % 5 === 0 ? '' : `city ${(from + i) % 3}`, code: (from + i) % 2 ? from + i : `${from + i}` })),
  mapping: { id: on('id'), name: on('property'), city: on('property'), code: on('property') },
  labelTemplate: '{name}',
  ...(kind ? { kind } : {}),
});

/** What a scan of the whole finds, without the date. */
async function scanned(base: TestBase): Promise<Omit<LakeStats, 'id' | 'at' | 'staleRev'>> {
  const { at, staleRev, id, ...rest } = await scanStats(async (fn) => fn(base));
  void at; void staleRev; void id;
  return rest;
}
async function stored(base: TestBase): Promise<Omit<LakeStats, 'id' | 'at' | 'staleRev'>> {
  const { at, staleRev, id, ...rest } = (await readStatsDoc(base))!;
  void at; void staleRev; void id;
  return rest;
}

describe('the statistics an import writes', () => {
  const included = new Set(['array:a', 'array:b']);

  it('are exact after an import into an empty DataLake, counted as the rows go', async () => {
    const raw = await memoryBase();
    try {
      const base = staleOnWrite(raw);
      await writeMass(base as unknown as MassBase, [table('array:a', 300, 'Alpha'), table('array:b', 120, undefined, 1000)], { noLabel: '?', included, stats: true });
      const doc = (await readStatsDoc(raw))!;
      expect(doc.stale).toBeUndefined();
      expect(doc.total).toBe(420);
      expect(doc.tags).toEqual([{ tag: 'Alpha', count: 300 }]);
      expect(doc.untagged).toBe(120);
      expect(doc.properties!.find((p) => p.field === 'code')).toEqual({ field: 'code', filled: 420, distinct: 420 });
      expect(doc.properties!.find((p) => p.field === 'city')!.filled).toBeLessThan(420);
      expect(doc.searchesLabel).toBe(true);
      // The same as a scan of the whole finds
      expect(await stored(raw)).toEqual(await scanned(raw));
    } finally {
      raw.close();
    }
  });

  it('are exact after a second import beside the first (scanned)', async () => {
    const raw = await memoryBase();
    try {
      const base = staleOnWrite(raw);
      await writeMass(base as unknown as MassBase, [table('array:a', 100, 'Alpha')], { noLabel: '?', included, stats: true });
      await writeMass(staleOnWrite(raw) as unknown as MassBase, [table('array:b', 80, 'Beta', 1000)], { noLabel: '?', included, stats: true });
      const doc = (await readStatsDoc(raw))!;
      expect(doc.stale).toBeUndefined();
      expect(doc.total).toBe(180);
      expect(doc.tags).toEqual([{ tag: 'Alpha', count: 100 }, { tag: 'Beta', count: 80 }]);
      expect(await stored(raw)).toEqual(await scanned(raw));
    } finally {
      raw.close();
    }
  });

  it('count the tags a second import of links gives the ends already there without one', async () => {
    const raw = await memoryBase();
    try {
      const links = (fromTag?: string, toTag?: string): MassTable => ({
        key: 'array:m', records: [{ nom: 'ARMANDO', commune: 'Faye' }, { nom: 'BERNARD', commune: 'Faye' }],
        mapping: { nom: on('property'), commune: on('property') }, labelTemplate: '',
        links: { fromField: 'nom', toField: 'commune', ...(fromTag !== undefined ? { fromTag } : {}), ...(toTag !== undefined ? { toTag } : {}) },
      });
      const included = new Set(['array:m']);
      // First without tags, then with: the three ends were there, untagged
      await writeMass(staleOnWrite(raw) as unknown as MassBase, [links()], { noLabel: '?', included, stats: true });
      const counts = (await writeMass(staleOnWrite(raw) as unknown as MassBase, [links('Élu', 'Commune')], { noLabel: '?', included, stats: true })).counts;
      expect(counts.retagged).toBe(3);
      const doc = (await readStatsDoc(raw))!;
      expect(doc.tags).toEqual([{ tag: 'Élu', count: 2 }, { tag: 'Commune', count: 1 }]);
      expect(await stored(raw)).toEqual(await scanned(raw));
    } finally {
      raw.close();
    }
  });

  it('write none without the option (a dossier\'s DataLake)', async () => {
    const raw = await memoryBase();
    try {
      await writeMass(raw as unknown as MassBase, [table('array:a', 10, 'Alpha')], { noLabel: '?', included });
      expect(await readStatsDoc(raw)).toBeNull();
    } finally {
      raw.close();
    }
  });

  it('leave none claiming a cancelled import complete', async () => {
    const raw = await memoryBase();
    try {
      // First import cancelled: a bulk load dropped whole, no figures
      const first = new AbortController();
      await expect(writeMass(staleOnWrite(raw) as unknown as MassBase, [table('array:a', MASS_BATCH + 2000, 'Alpha')], { noLabel: '?', included, stats: true, signal: first.signal }, (phase, done) => {
        if (phase === 'elements' && done >= MASS_BATCH) first.abort();
      })).rejects.toBeInstanceOf(MassCancelled);
      const none = await readStatsDoc(raw);
      expect(none?.at).toBeUndefined();

      // A complete import, then another cancelled: its batches stay, the figures are stale
      await writeMass(staleOnWrite(raw) as unknown as MassBase, [table('array:a', 50, 'Alpha')], { noLabel: '?', included, stats: true });
      expect((await readStatsDoc(raw))?.stale).toBeUndefined();
      const second = new AbortController();
      await expect(writeMass(staleOnWrite(raw) as unknown as MassBase, [table('array:b', MASS_BATCH + 2000, 'Beta', 1000)], { noLabel: '?', included, stats: true, signal: second.signal }, (phase, done) => {
        if (phase === 'elements' && done >= MASS_BATCH) second.abort();
      })).rejects.toBeInstanceOf(MassCancelled);
      const after = (await readStatsDoc(raw))!;
      expect(after.stale).toBe(true);
      expect(after.total).toBe(50);
    } finally {
      raw.close();
    }
  }, 60_000);
});
