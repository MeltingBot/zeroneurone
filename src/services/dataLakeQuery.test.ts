// api.datalake.query (contract 6) on a real NeuroneDB base filled by
// writeRows: answered through the indexes present only, built when asked (contract 9).
import { describe, it, expect } from 'vitest';
import { queryLake, type DataLakeQueryResult } from './dataLakeQuery';
import { writeRows, type LakeElementRow, type LakeLinkRow } from './dataLakeWrite';
import { parseQuery } from './query/parser';
import { keysByCase, missingIndexes, translateImported } from './query/ndb/imported';
import { buildQueryIndexes, presentIndexes, QUERY_INDEXES_KEPT } from './query/ndb/importedRun';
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

const T0 = Date.UTC(2026, 0, 1);
const MIN = 60_000;
const byCase = keysByCase(['op', 'dept']);
const ast = (text: string) => {
  const r = parseQuery(text);
  if (!r.ast) throw new Error(r.error?.message);
  return r.ast;
};

/** 5 sites of two operators; calls from s0 to the others, one a minute. */
async function fill(base: TestBase): Promise<void> {
  const elements: LakeElementRow[] = Array.from({ length: 5 }, (_, i) => ({ id: `s${i}`, label: `Site ${i}`, kind: 'site', properties: { op: i % 2 ? 'ORANGE' : 'FREE', dept: `0${i}` } }));
  const links: LakeLinkRow[] = Array.from({ length: 4 }, (_, i) => ({ id: `c${i}`, fromId: 's0', toId: `s${i + 1}`, at: T0 + i * MIN, type: 'call' }));
  await writeRows(base, { elements: [elements], links: [links] });
}

async function build(base: TestBase, text: string): Promise<void> {
  const missing = missingIndexes(translateImported(ast(text), byCase).expr, await presentIndexes(base));
  await buildQueryIndexes(base, missing ?? [], new Set());
}

describe('api.datalake.query (contract 6)', () => {
  it('an index missing is said, never built; once built, pages of rows', async () => {
    await withBase(async (base) => {
      await fill(base);
      const asked = await queryLake(base, ast('op = "FREE"'), byCase);
      expect(asked).toEqual({ status: 'needsIndex', missing: [{ kind: 'field', path: 'properties.op' }] });
      // Asked again: still missing (nothing was built)
      expect((await queryLake(base, ast('op = "FREE"'), byCase)).status).toBe('needsIndex');
      await build(base, 'op = "FREE"');
      const first = await queryLake(base, ast('op = "FREE"'), byCase, { limit: 2 });
      expect(first).toMatchObject({ status: 'done', kind: 'elements', total: 3 });
      const done = first as Extract<DataLakeQueryResult, { kind: 'elements' }>;
      expect(done.rows.map((r) => r.id)).toEqual(['s0', 's2']);
      expect(done.rows[0]).toMatchObject({ label: 'Site 0', properties: { op: 'FREE' } });
      const second = await queryLake(base, ast('op = "FREE"'), byCase, { limit: 2, after: done.next });
      expect(second).toMatchObject({ status: 'done', total: 3, next: null });
      expect((second as typeof done).rows.map((r) => r.id)).toEqual(['s4']);
    });
  });

  it('a link query: by date, by pages; ZN fields absent on the DataLake are refused', async () => {
    await withBase(async (base) => {
      await fill(base);
      const q = ast(`type = "link" AND date >= 2026-01-01 AND date < 2026-01-02`);
      const first = await queryLake(base, q, byCase, { limit: 3 });
      expect(first).toMatchObject({ status: 'done', kind: 'links', total: 4, next: '3' });
      expect((first as Extract<DataLakeQueryResult, { kind: 'links' }>).rows.map((r) => r.id)).toEqual(['c0', 'c1', 'c2']);
      const rest = await queryLake(base, q, byCase, { limit: 3, after: '3' });
      expect(rest).toMatchObject({ status: 'done', kind: 'links', total: 4, next: null });
      const refused = await queryLake(base, ast('confidence > 50'), byCase);
      expect(refused).toMatchObject({ status: 'refused', refused: [{ field: 'confidence', reason: 'absent' }] });
      await expect(queryLake(base, q, byCase, { after: 'x' })).rejects.toThrow(RangeError);
      await expect(queryLake(base, q, byCase, { limit: -1 })).rejects.toThrow(RangeError);
    });
  });
});

describe('api.datalake.query, build (contract 9)', () => {
  it('builds the indexes the query lacks, then answers; drops none of those built for the query panel', async () => {
    await withBase(async (base) => {
      await fill(base);
      // The panel's queries: as many indexes as it keeps
      const panel = Array.from({ length: QUERY_INDEXES_KEPT }, (_, i) => ({ kind: 'field' as const, path: `properties.p${i}` }));
      await buildQueryIndexes(base, panel, new Set());
      const res = await queryLake(base, ast('op = "FREE"'), byCase, { build: true });
      expect(res).toMatchObject({ status: 'done', kind: 'elements', total: 3 });
      const fields = (await base.collections()).find((c) => c.name === 'importedElements')!.indexes
        .filter((x) => x.kind === 'field').map((x) => (x as { path: string }).path);
      expect(fields).toEqual(expect.arrayContaining([...panel.map((n) => n.path), 'properties.op']));
    });
  });

  it('a count with an exclusion (NOT … IN), as a plugin asks it', async () => {
    await withBase(async (base) => {
      await fill(base);
      const res = await queryLake(base, ast('op = "FREE" AND NOT dept IN ("00", "02")'), byCase, { build: true, limit: 1 });
      expect(res).toMatchObject({ status: 'done', kind: 'elements', total: 1 });
    });
  });
});
