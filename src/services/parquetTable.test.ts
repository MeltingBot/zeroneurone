// A Parquet file read for the field mapping: one table named after the file,
// every row, values typed; a file that is not Parquet refused.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { isParquetName, openParquet, parquetAsTable } from './parquetTable';

const fixture = new URL('../../e2e/fixtures/parquet/sites.parquet', import.meta.url);
const big = new URL('../../e2e/fixtures/parquet/sites-150k.parquet', import.meta.url);

describe('parquetAsTable', () => {
  it('reads every row of a file written by pyarrow, typed', async () => {
    const data = await parquetAsTable(new Blob([readFileSync(fixture)]), 'sites.parquet');
    expect(Object.keys(data)).toEqual(['sites']);
    const rows = data.sites!;
    expect(rows).toHaveLength(24_000);
    expect(rows[0]).toEqual({ id: '1', operateur: 'ORANGE', sup_id: 30000, commune: 'Commune 0', lat: 45, lng: 2, mise_en_service: '2010-01-01' });
    expect(rows[23_999]).toMatchObject({ id: '24000', sup_id: 35999 });
  });

  it('held whole up to what the canvas holds; past it, a sample and the file read again by batches', async () => {
    const small = await openParquet(new Blob([readFileSync(fixture)]), 'sites.parquet', 2000);
    expect(small.streamed).toBeNull();
    expect(small.table.sites).toHaveLength(24_000);

    const { table, streamed } = await openParquet(new Blob([readFileSync(big)]), 'sites-150k.parquet', 2000);
    expect(table['sites-150k']).toHaveLength(2000);
    expect(streamed!.count).toBe(150_000);
    // Read again at each call, every row in order, by batches
    for (let pass = 0; pass < 2; pass++) {
      let n = 0;
      let biggest = 0;
      for await (const rows of streamed!.rows()) {
        if (rows[0]!.id !== String(n + 1)) throw new Error(`row ${n}`);
        n += rows.length;
        biggest = Math.max(biggest, rows.length);
      }
      expect(n).toBe(150_000);
      expect(biggest).toBeLessThanOrEqual(10_000);
    }
  });

  it('a file that is not Parquet is refused', async () => {
    await expect(parquetAsTable(new Blob(['id;label\n1;un\n']), 'x.parquet')).rejects.toMatchObject({ code: 'INVALID' });
    expect(isParquetName('a.PARQUET')).toBe(true);
    expect(isParquetName('a.csv')).toBe(false);
  });
});
