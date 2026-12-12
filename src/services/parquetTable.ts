import { CANVAS_LIMIT, MASS_BATCH } from './massImport';

/**
 * A Parquet file as a table for the field mapping, as a CSV gives one: named
 * after the file (neuronedb/parquet, loaded on demand only: nothing of it in
 * the app's first load). Values come typed (numbers, ISO dates, lists,
 * structures); a codec not read is refused with its name.
 */
export const isParquetName = (name: string): boolean => /\.parquet$/i.test(name);

const tableName = (name: string) => name.replace(/\.[^.]+$/, '') || 'parquet';

/** Every row of a Parquet file, read batch by batch into one table. */
export async function parquetAsTable(file: Blob, name: string): Promise<Record<string, Record<string, unknown>[]>> {
  const { parquetRows } = await import('neuronedb/parquet');
  const records: Record<string, unknown>[] = [];
  for await (const batch of parquetRows(file)) {
    for (const row of batch.rows) records.push(row);
  }
  return { [tableName(name)]: records };
}

/** A table too big to hold: its first rows, its size, and the file read again by batches. */
export interface StreamedRows {
  /** Its records; while `counted` is pending, those seen so far (a lower bound) */
  count: number;
  /** The exact count, once the whole file is read (a big CSV is counted after its mapping is shown) */
  counted?: Promise<number>;
  /** While `counted` is pending: the count estimated from the file's size (an import does not wait for the count) */
  estimated?: number;
  rows: (signal?: AbortSignal) => AsyncIterable<Record<string, unknown>[]>;
}

/**
 * A Parquet file for the mapping: whole when the canvas could hold it
 * (CANVAS_LIMIT rows at most); past that, its first `sample` rows only, the
 * rest read again by batches at the import (the mass import, required then).
 * Its size is read from its footer alone.
 */
export async function openParquet(file: Blob, name: string, sample: number): Promise<{ table: Record<string, Record<string, unknown>[]>; streamed: StreamedRows | null }> {
  const { parquetInfo, parquetRows } = await import('neuronedb/parquet');
  const { rows: count } = await parquetInfo(file);
  if (count <= CANVAS_LIMIT) return { table: await parquetAsTable(file, name), streamed: null };
  let first: Record<string, unknown>[] = [];
  // The first batch only: leaving the loop stops the reading
  for await (const batch of parquetRows(file, { batchRows: sample })) {
    first = batch.rows;
    break;
  }
  return {
    table: { [tableName(name)]: first },
    streamed: {
      count,
      rows: async function* (signal?: AbortSignal) {
        for await (const batch of parquetRows(file, { batchRows: MASS_BATCH, signal })) yield batch.rows;
      },
    },
  };
}
