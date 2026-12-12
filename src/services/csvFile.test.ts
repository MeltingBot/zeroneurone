// A CSV file read slice by slice (8 MiB): the same records as csvBytesToRecords
// reading all its bytes, across slice boundaries (quotes, line breaks inside
// quotes, CRLF, blank lines, BOM); its count; a big one opened as a sample
// plus the file read again by batches.
import { describe, expect, it } from 'vitest';
import { csvBytesToRecords } from '../utils/csv';
import { csvFileCount, csvFileLines, openBigCsv } from './csvFile';
import { CANVAS_LIMIT, MASS_BATCH } from './massImport';

/** `n` rows of a CSV with quoted fields, some holding line breaks and delimiters, CRLF ends, blank lines. */
function csv(n: number): Uint8Array<ArrayBuffer> {
  const rows = ['﻿id;nom;note'];
  for (let i = 0; i < n; i++) {
    const note = i % 7 === 0 ? `"ligne un\r\nligne ""deux""; ${i}"` : i % 5 === 0 ? `"a;b ${'x'.repeat(i % 300)}"` : `simple ${i}`;
    rows.push(`${i};Nom é ${i} ${'y'.repeat(60)};${note}`);
    if (i % 1000 === 999) rows.push('');
  }
  return new TextEncoder().encode(rows.join('\r\n') + '\r\n');
}

async function lines(file: Blob): Promise<string[]> {
  const out: string[] = [];
  for await (const l of csvFileLines(file)) out.push(l);
  return out;
}

describe('a CSV file read slice by slice', () => {
  // More than 16 MiB read and parsed twice: given room on a loaded machine
  it('gives the records csvBytesToRecords gives, across slices of 8 MiB', async () => {
    const bytes = csv(160_000);
    expect(bytes.length).toBeGreaterThan(2 * (8 << 20));
    const whole = csvBytesToRecords(bytes);
    const file = new Blob([bytes]);
    const read = await lines(file);
    expect(read).toHaveLength(whole.records.length + 1);
    expect(await csvFileCount(file)).toBe(whole.records.length + 1);

    const big = (await openBigCsv(file, 'gros.csv', '', 2000))!;
    expect(big.detected).toBe(';');
    expect(big.table.gros).toEqual(whole.records.slice(0, 2000));
    // Opened without reading it all: past what the canvas holds, then the exact count once read
    expect(big.streamed.count).toBe(CANVAS_LIMIT + 1);
    // Estimated from the file's size meanwhile (what an import started before the count uses): a little over
    expect(big.streamed.estimated).toBeGreaterThanOrEqual(160_000);
    expect(big.streamed.estimated).toBeLessThanOrEqual(1.1 * 160_000);
    expect(await big.streamed.counted).toBe(160_000);
    let n = 0;
    let same = true;
    let biggest = 0;
    for await (const rows of big.streamed.rows()) {
      biggest = Math.max(biggest, rows.length);
      for (const r of rows) {
        const w = whole.records[n++]!;
        if (r.id !== w.id || r.nom !== w.nom || r.note !== w.note) same = false;
      }
    }
    expect(n).toBe(160_000);
    expect(same).toBe(true);
    expect(biggest).toBe(MASS_BATCH);
    expect(whole.records[7]!.note).toBe('ligne un\nligne "deux"; 7');
  }, 30_000);

  it('a file the canvas could hold is not opened by batches; a quote left open at the end becomes plain lines', async () => {
    expect(await openBigCsv(new Blob([csv(CANVAS_LIMIT)]), 'x.csv', '', 2000)).toBeNull();
    const open = new TextEncoder().encode('id,nom\n1,a\n2,"b\n3,c\n');
    expect(await lines(new Blob([open]))).toEqual(['id,nom', '1,a', '2,"b', '3,c']);
  });
});
