import { describe, it, expect } from 'vitest';
import { parquetMetadataAsync, parquetReadObjects } from 'hyparquet';
import { dataLakeToParquet } from './dataLakeParquet';
import { IMPORTED_ELEMENTS, IMPORTED_LINKS } from '../db/importedData';

type Doc = { id: string } & Record<string, unknown>;

/** A base holding these collections, read in batches of `batch` */
function baseOf(collections: Record<string, Doc[]>, batch = 2) {
  return {
    collections: async () => Object.keys(collections).map((name) => ({ name })) as never,
    stats: async () => ({ collections: Object.fromEntries(Object.entries(collections).map(([name, docs]) => [name, { docs: docs.length }])) }) as never,
    async *exportCollection(name: string) {
      const docs = collections[name] ?? [];
      for (let i = 0; i < docs.length; i += batch) yield docs.slice(i, i + batch);
    },
  };
}

const fileOf = (blob: Blob) => ({ byteLength: blob.size, slice: async (s: number, e?: number) => blob.slice(s, e).arrayBuffer() });

async function read(blob: Blob) {
  const file = fileOf(blob);
  const meta = await parquetMetadataAsync(file);
  const rows = await parquetReadObjects({ file });
  const types = Object.fromEntries(meta.schema.slice(1).map((s) => [s.name, s.converted_type ?? s.type]));
  return { rows, types, groups: meta.row_groups.length };
}

describe('dataLakeToParquet', () => {
  it('fixed columns, one column per property typed by its values, and names unique letter case aside', async () => {
    const elements: Doc[] = [
      { id: 'a', label: 'Abonné 1', kind: 'Ligne', geo: { lat: 45.5, lng: 4.8 }, t: Date.UTC(2024, 0, 1), properties: { ville: 'Lyon', age: 31, actif: true, vu: '2024-01-02T03:04:05.000Z', Ville: 'LYON', label: 'x', tags: ['a', 'b'] } },
      { id: 'b', label: 'Abonné 2', properties: { ville: 'Lille', age: 2.5 } },
      { id: 'c', label: 'Abonné 3' },
    ];
    const links: Doc[] = [{ id: 'l1', fromId: 'a', toId: 'b', at: Date.UTC(2024, 0, 3), type: 'appel', properties: { durée: 42 } }];
    const out = await dataLakeToParquet(baseOf({ [IMPORTED_ELEMENTS]: elements, [IMPORTED_LINKS]: links }));

    const el = await read(out.elements!);
    expect(el.rows).toHaveLength(3);
    expect(el.types).toMatchObject({ id: 'UTF8', lat: 'DOUBLE', date: 'TIMESTAMP_MILLIS', ville: 'UTF8', age: 'DOUBLE', actif: 'BOOLEAN', vu: 'TIMESTAMP_MILLIS', 'Ville (2)': 'UTF8', 'label (2)': 'UTF8', tags: 'UTF8' });
    const a = el.rows[0]!;
    expect(a).toMatchObject({ id: 'a', label: 'Abonné 1', tag: 'Ligne', lat: 45.5, lng: 4.8, ville: 'Lyon', age: 31, actif: true, 'Ville (2)': 'LYON', 'label (2)': 'x', tags: '["a","b"]' });
    expect((a.date as Date).toISOString()).toBe('2024-01-01T00:00:00.000Z');
    expect((a.vu as Date).toISOString()).toBe('2024-01-02T03:04:05.000Z');
    expect(el.rows[2]).toMatchObject({ id: 'c', ville: null, age: null, lat: null });

    const lk = await read(out.links!);
    expect(lk.rows).toEqual([expect.objectContaining({ id: 'l1', from: 'a', to: 'b', type: 'appel', durée: 42 })]);
  });

  it('a column of days is a timestamp column at their UTC midnight, mixed with instants too; a day text with other text stays text', async () => {
    const elements: Doc[] = [
      { id: 'a', label: 'A', t: Date.UTC(1987, 10, 19), properties: { naissance: '1987-11-19', vu: '2024-01-02T03:04:05.000Z', note: '2020-01-01' } },
      { id: 'b', label: 'B', properties: { naissance: '1990-02-03', vu: '2020-05-06', note: 'x' } },
    ];
    const out = await dataLakeToParquet(baseOf({ [IMPORTED_ELEMENTS]: elements }));
    const el = await read(out.elements!);
    expect(el.types).toMatchObject({ naissance: 'TIMESTAMP_MILLIS', vu: 'TIMESTAMP_MILLIS', note: 'UTF8' });
    expect((el.rows[0]!.naissance as Date).toISOString()).toBe('1987-11-19T00:00:00.000Z');
    expect((el.rows[1]!.vu as Date).toISOString()).toBe('2020-05-06T00:00:00.000Z');
    expect((el.rows[0]!.date as Date).toISOString()).toBe('1987-11-19T00:00:00.000Z');
    expect(el.rows[0]!.note).toBe('2020-01-01');
  });

  it('a date column says by its `date_only` column whether it is a day (marked) or an instant, even at 00:00:00.000 UTC', async () => {
    const elements: Doc[] = [
      { id: 'a', label: 'A', t: Date.UTC(1987, 10, 19), tDay: true },
      { id: 'b', label: 'B', t: Date.UTC(1987, 10, 19) },
      { id: 'c', label: 'C' },
    ];
    const links: Doc[] = [
      { id: 'l1', fromId: 'a', toId: 'b', at: Date.UTC(1987, 10, 19), atDay: true },
      { id: 'l2', fromId: 'a', toId: 'b', at: Date.UTC(1987, 10, 19) },
    ];
    const out = await dataLakeToParquet(baseOf({ [IMPORTED_ELEMENTS]: elements, [IMPORTED_LINKS]: links }));
    const el = await read(out.elements!);
    expect(el.rows.map((r) => [(r.date as Date | null)?.toISOString() ?? null, r.date_only ?? null])).toEqual([
      ['1987-11-19T00:00:00.000Z', true],
      ['1987-11-19T00:00:00.000Z', null],
      [null, null],
    ]);
    const lk = await read(out.links!);
    expect(lk.rows.map((r) => [(r.date as Date).toISOString(), r.date_only ?? null])).toEqual([
      ['1987-11-19T00:00:00.000Z', true],
      ['1987-11-19T00:00:00.000Z', null],
    ]);
  });

  it('writes by row groups, and gives no file for a collection absent or empty', async () => {
    const elements = Array.from({ length: 120_000 }, (_, i) => ({ id: `e${i}`, label: `E${i}`, properties: { n: i } }));
    const seen: [number, number][] = [];
    const out = await dataLakeToParquet(baseOf({ [IMPORTED_ELEMENTS]: elements }, 5000), (done, total) => { seen.push([done, total]); });
    const el = await read(out.elements!);
    expect(el.rows).toHaveLength(120_000);
    expect(el.groups).toBe(3);
    expect(el.rows[119_999]).toMatchObject({ id: 'e119999', n: 119_999 });
    // Both reads counted, always going up, up to the total
    expect(seen.at(-1)).toEqual([240_000, 240_000]);
    expect(seen.every(([d], i) => i === 0 || d >= seen[i - 1]![0])).toBe(true);
    expect(out.links).toBeNull();
  });
});
