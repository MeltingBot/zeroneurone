// What the page of a DataLake reads (referentialBrowse.ts), on a real NeuroneDB base filled by writeRows,
// run in-process on a memory directory (as dataLakeReads.test.ts).
import 'fake-indexeddb/auto';
import { describe, it, expect, beforeEach } from 'vitest';
import { storageDb } from '../db/storageDatabase';
import { useEncryptionStore } from '../stores/encryptionStore';
import { browseRowsOf, referentialInfo, type BrowsePage } from './referentialBrowse';
import { writeRows, type LakeElementRow } from './dataLakeWrite';
import type { NeuroneDBHandle } from '../db/neuronedbStorage';

const SOURCES = new URL('../../packages/neuronedb/src', import.meta.url).href;
type TestBase = NeuroneDBHandle & { close(): void };

async function memoryBase(): Promise<TestBase> {
  const [{ Engine }, { MemoryDir }] = (await Promise.all([
    import(/* @vite-ignore */ `${SOURCES}/engine.ts`),
    import(/* @vite-ignore */ `${SOURCES}/storage/fs.ts`),
  ])) as [{ Engine: { open(dir: unknown, opts?: Record<string, unknown>): Promise<never> } }, { MemoryDir: new () => unknown }];
  return Engine.open(new MemoryDir(), { key: null, deltaMaxRows: 5000 });
}

async function withBase(fn: (base: TestBase) => Promise<void>): Promise<void> {
  const base = await memoryBase();
  try {
    await fn(base);
  } finally {
    base.close();
  }
}

const pad = (i: number) => String(i).padStart(4, '0');

/** `n` rows: kind cycles over `kinds` (none: no tag), a name and a city (every 4th row has none). */
function rowsOf(n: number, kinds: Array<string | undefined>): LakeElementRow[] {
  return Array.from({ length: n }, (_, i) => {
    const kind = kinds[i % kinds.length];
    return {
      id: `r${pad(i)}`,
      label: `Item ${pad(i)}`,
      ...(kind ? { kind } : {}),
      properties: { name: i % 2 ? 'odd' : 'even', ...(i % 4 ? { city: `town${i % 3}` } : {}), ref: `x${pad(i)}` },
    };
  });
}

async function fill(base: TestBase, rows: LakeElementRow[], searchable: string[] = ['properties.name']): Promise<void> {
  await writeRows(base, { elements: [rows] }, { scope: 's', searchable: { elements: searchable } });
}

/** Every page of a query, to the end. */
async function all(base: TestBase, q: { text?: string; tag?: string | null; limit: number }): Promise<{ pages: BrowsePage[]; ids: string[] }> {
  const pages: BrowsePage[] = [];
  let after: string | null = null;
  do {
    const p: BrowsePage = await browseRowsOf(base, { ...q, after });
    pages.push(p);
    after = p.next;
  } while (after !== null && pages.length < 200);
  return { pages, ids: pages.flatMap((p) => p.rows.map((r) => r.id)) };
}

describe('browseRowsOf', () => {
  it('reads all rows by cursor, each once, with every property as text and the columns by frequency', async () => {
    await withBase(async (base) => {
      await fill(base, rowsOf(95, ['person', 'place', 'org']));
      const { pages, ids } = await all(base, { limit: 40 });
      expect(pages.map((p) => p.rows.length)).toEqual([40, 40, 15]);
      expect(pages[2]!.next).toBeNull();
      expect(new Set(ids).size).toBe(95);
      expect(pages[0]!.capped).toBe(false);
      expect(pages[0]!.columns).toEqual(['name', 'ref', 'city']);
      const r = pages[0]!.rows.find((x) => x.id === 'r0001')!;
      expect(r).toMatchObject({ label: 'Item 0001', kind: 'place', properties: { name: 'odd', city: 'town1', ref: 'x0001' } });
    });
  });

  it('filters by tag by cursor, on the tag alone', async () => {
    await withBase(async (base) => {
      await fill(base, rowsOf(95, ['person', 'place', 'org']));
      const { ids, pages } = await all(base, { tag: 'place', limit: 10 });
      expect(ids).toHaveLength(32);
      expect(new Set(ids).size).toBe(32);
      expect(pages.flatMap((p) => p.rows).every((r) => r.kind === 'place')).toBe(true);
    });
  });

  it('combines text and tag, losing no row across pages', async () => {
    await withBase(async (base) => {
      await fill(base, rowsOf(120, ['person', 'place', 'org']));
      const everyOdd = await all(base, { text: 'odd', limit: 7 });
      expect(everyOdd.ids).toHaveLength(60);
      const odd = rowsOf(120, ['person', 'place', 'org']).filter((r) => r.properties!.name === 'odd');
      const want = odd.filter((r) => r.kind === 'person').map((r) => r.id).sort();
      const got = await all(base, { text: 'odd', tag: 'person', limit: 7 });
      expect(got.ids.slice().sort()).toEqual(want);
      expect(new Set(got.ids).size).toBe(want.length);
      expect(got.pages.flatMap((p) => p.rows).every((r) => r.kind === 'person')).toBe(true);
    });
  });

  it('finds nothing for a word that matches nothing, or text on a lake whose search reads no field it holds', async () => {
    await withBase(async (base) => {
      await fill(base, rowsOf(20, ['a']));
      const r = await browseRowsOf(base, { text: 'zzzz', after: null });
      expect(r).toMatchObject({ rows: [], next: null, columns: [], capped: false });
    });
  });

  it('reads the rows of given ids in their order, by offset, leaving out those gone', async () => {
    await withBase(async (base) => {
      await fill(base, rowsOf(20, ['person']));
      const ids = ['r0007', 'r0003', 'gone', 'r0011', 'r0001'];
      const first = await browseRowsOf(base, { ids, after: null, limit: 2, text: 'ignored', tag: 'ignored' });
      expect(first.rows.map((r) => r.id)).toEqual(['r0007', 'r0003']);
      expect(first.next).toBe('2');
      const second = await browseRowsOf(base, { ids, after: first.next, limit: 2 });
      expect(second.rows.map((r) => r.id)).toEqual(['r0011']);
      expect(second.next).toBe('4');
      const last = await browseRowsOf(base, { ids, after: second.next, limit: 2 });
      expect(last.rows.map((r) => r.id)).toEqual(['r0001']);
      expect(last.next).toBeNull();
      expect((await browseRowsOf(base, { ids: [], after: null })).rows).toEqual([]);
    });
  });

  it('answers an empty lake', async () => {
    await withBase(async (base) => {
      const r = await browseRowsOf(base, { after: null });
      expect(r).toEqual({ rows: [], next: null, columns: [], capped: false });
      expect(await browseRowsOf(base, { text: 'a', tag: 'b', after: null })).toEqual(r);
    });
  });

  it('reads a lake with no tags, and finds no row for a tag', async () => {
    await withBase(async (base) => {
      await fill(base, rowsOf(30, [undefined]));
      const r = await browseRowsOf(base, { after: null, limit: 100 });
      expect(r.rows).toHaveLength(30);
      expect(r.rows.every((x) => x.kind === null)).toBe(true);
      expect((await all(base, { tag: 'person', limit: 10 })).ids).toEqual([]);
    });
  });
});

describe('referentialInfo', () => {
  beforeEach(async () => {
    await storageDb.referentials.clear();
    useEncryptionStore.setState({ isReady: true, isEnabled: false, dek: null });
  });

  it('reads the record: creation, encryption, last change; none when it is absent', async () => {
    await storageDb.referentials.bulkPut([
      { id: 'r1', name: 'Un', base: 'znref-r1', encrypted: true, createdAt: 10, updatedAt: 20 },
      { id: 'r2', name: 'Deux', base: 'znref-r2', createdAt: 10 },
    ]);
    // No OPFS here: the size is unknown and left out
    expect(await referentialInfo('r1')).toEqual({ createdAt: 10, encrypted: true, updatedAt: 20 });
    expect(await referentialInfo('r2')).toEqual({ createdAt: 10, encrypted: false });
    expect(await referentialInfo('nope')).toBeNull();
  });

  it('shows the state of the base when the record does not say: the current key', async () => {
    await storageDb.referentials.put({ id: 'r3', name: 'Trois', base: 'znref-r3', createdAt: 10 });
    useEncryptionStore.setState({ isReady: true, isEnabled: true, dek: new Uint8Array(32).fill(1) });
    expect((await referentialInfo('r3'))!.encrypted).toBe(true);
    useEncryptionStore.setState({ isReady: true, isEnabled: false, dek: null });
    expect((await referentialInfo('r3'))!.encrypted).toBe(false);
  });
});
