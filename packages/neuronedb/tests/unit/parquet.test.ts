// Lecture Parquet (`neuronedb/parquet`) : schéma lu au pied seul, lignes par groupe puis par lots,
// valeurs rendues JSON (entiers 64 bits, instants, dates, octets, listes, structures), compressions
// prises en charge ou refusées par un code, lecture arrêtée, et documents rangés tels quels par le moteur.

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parquetMetadata } from 'hyparquet';
import { parquetWriteBuffer } from 'hyparquet-writer';
import { gzipSync } from 'fflate';
import { Engine } from '../../src/engine';
import { MemoryDir } from '../../src/storage/fs';
import { jsonValue, parquetInfo, parquetRows, type ParquetBatch, type ParquetSource } from '../../src/parquet/index';

const fixture = (name: string) => new Uint8Array(readFileSync(new URL(`../fixtures/parquet/${name}`, import.meta.url)));

async function all(source: ParquetSource, opts: Parameters<typeof parquetRows>[1] = {}): Promise<ParquetBatch[]> {
  const out: ParquetBatch[] = [];
  for await (const b of parquetRows(source, opts)) out.push(b);
  return out;
}

/** Un fichier écrit par hyparquet-writer : `n` lignes, groupes de `group` lignes. */
function written(n: number, group: number, codec: 'UNCOMPRESSED' | 'SNAPPY' | 'GZIP' = 'SNAPPY', pageSize?: number): ArrayBuffer {
  return parquetWriteBuffer({
    codec,
    ...(pageSize ? { pageSize } : {}),
    ...(codec === 'GZIP' ? { compressors: { GZIP: (b: Uint8Array) => gzipSync(b) } } : {}),
    rowGroupSize: group,
    columnData: [
      { name: 'id', data: Array.from({ length: n }, (_, i) => `s${i}`), type: 'STRING' },
      { name: 'label', data: Array.from({ length: n }, (_, i) => (i % 5 === 0 ? null : `Site ${i}`)), type: 'STRING', nullable: true },
      { name: 'n', data: Int32Array.from({ length: n }, (_, i) => i), type: 'INT32' },
    ],
  });
}

describe('Parquet écrit par un autre outil (pyarrow)', () => {
  for (const codec of ['zstd', 'gzip']) {
    it(`${codec} : schéma, groupes, valeurs rendues JSON`, async () => {
      const file = fixture(`mixed-${codec}.parquet`);
      const info = await parquetInfo(file);
      expect(info).toEqual({
        columns: [
          { name: 'id', type: 'STRING', nullable: true },
          { name: 'big', type: 'INT64', nullable: true },
          { name: 'x', type: 'DOUBLE', nullable: true },
          { name: 'at', type: 'TIMESTAMP', nullable: true },
          { name: 'day', type: 'DATE', nullable: true },
          { name: 'tags', type: 'LIST', nullable: true },
          { name: 'place', type: 'STRUCT', nullable: true },
          { name: 'raw', type: 'BYTE_ARRAY', nullable: true },
        ],
        rows: 300,
        rowGroups: 3,
        codecs: [codec.toUpperCase()],
      });
      const batches = await all(file, { batchRows: 100 });
      // Groupes de 128 lignes rendus par lots de 100 au plus : 100, 28, 100, 28, 44
      expect(batches.map((b) => b.rows.length)).toEqual([100, 28, 100, 28, 44]);
      expect(batches.map((b) => b.done)).toEqual([100, 128, 228, 256, 300]);
      expect(new Set(batches.map((b) => b.total))).toEqual(new Set([300]));
      const rows = batches.flatMap((b) => b.rows);
      expect(rows.map((r) => r.id)).toEqual(Array.from({ length: 300 }, (_, i) => `r${String(i).padStart(4, '0')}`));
      expect(rows[0]).toEqual({
        id: 'r0000', big: 0, x: null, at: '2026-01-01T00:00:00.000Z', day: '2026-03-01',
        tags: ['t0', 'u0'], place: { lat: 45, lng: 2 }, raw: 'AAEC',
      });
      // Un entier au-delà de 2^53 : en chaîne, exact
      expect(rows[1]!.big).toBe('1152921504606846977');
      expect(rows[2]!.big).toBe(2);
      expect(rows[201]).toMatchObject({ x: 50.25, at: '2026-01-01T03:21:00.000Z', day: '2026-03-22', tags: ['t0', 'u1'] });
    });
  }

  it('les lignes lues sont des documents que le moteur range et relit tels quels', async () => {
    const rows = (await all(fixture('mixed-zstd.parquet'))).flatMap((b) => b.rows);
    const db = await Engine.open(new MemoryDir(), { key: new Uint8Array(32).fill(9) });
    await db.ensureCollection('p');
    await db.putMany('p', rows as never);
    await db.flush();
    expect(await db.get('p', 'r0001')).toEqual(rows[1]);
    expect((await db.getMany('p', ['r0150', 'r0299'])).map((d) => d)).toEqual([rows[150], rows[299]]);
    db.close();
  });

  it('une compression non prise en charge est refusée, le codec nommé', async () => {
    const file = fixture('brotli.parquet');
    expect((await parquetInfo(file)).codecs).toEqual(['BROTLI']);
    await expect(all(file)).rejects.toMatchObject({ code: 'INVALID', message: expect.stringContaining('BROTLI') });
  });
});

describe('Parquet écrit par hyparquet-writer', () => {
  for (const codec of ['UNCOMPRESSED', 'SNAPPY', 'GZIP'] as const) {
    it(`${codec} : toutes les lignes, dans l'ordre, nulles comprises`, async () => {
      const batches = await all(written(2500, 1000, codec), { batchRows: 400 });
      expect(batches.map((b) => b.rows.length)).toEqual([400, 400, 200, 400, 400, 200, 400, 100]);
      const rows = batches.flatMap((b) => b.rows);
      expect(rows).toHaveLength(2500);
      expect(rows[3]).toEqual({ id: 's3', label: 'Site 3', n: 3 });
      expect(rows[2495]).toEqual({ id: 's2495', label: null, n: 2495 });
    });
  }

  it('un grand groupe avec index des pages : lu par tranches, toutes les lignes dans l’ordre', async () => {
    // 250 000 lignes en un seul groupe, pages de 64 Kio (donc un index des pages) : trois tranches
    const file = written(250_000, 250_000, 'SNAPPY', 64 * 1024);
    const meta = parquetMetadata(file);
    expect(meta.row_groups).toHaveLength(1);
    expect(meta.row_groups[0]!.columns.every((c) => c.offset_index_offset !== undefined)).toBe(true);
    let reads = 0;
    const counted = { byteLength: file.byteLength, slice: (a: number, b?: number) => (reads++, file.slice(a, b)) };
    let n = 0;
    let ordered = true;
    let firstReads = -1;
    for await (const b of parquetRows(counted, { batchRows: 30_000, columns: ['id', 'n'] })) {
      if (firstReads < 0) firstReads = reads;
      for (const r of b.rows) {
        if (r.n !== n || r.id !== `s${n}`) ordered = false;
        n++;
      }
    }
    expect(n).toBe(250_000);
    expect(ordered).toBe(true);
    // Les pages de la première tranche seulement avant le premier lot, les autres ensuite
    expect(firstReads).toBeLessThan(reads);
  });

  it('colonnes choisies : seules elles sont rendues ; une colonne absente est refusée', async () => {
    const file = written(50, 20);
    const rows = (await all(file, { columns: ['n'] })).flatMap((b) => b.rows);
    expect(rows[7]).toEqual({ n: 7 });
    await expect(all(file, { columns: ['n', 'nope'] })).rejects.toMatchObject({ code: 'INVALID', message: expect.stringContaining('nope') });
  });

  it('sortir de la boucle arrête la lecture ; un signal l’interrompt', async () => {
    const file = written(5000, 1000);
    let groupsRead = 0;
    const counted = { byteLength: file.byteLength, slice: (a: number, b?: number) => (groupsRead++, file.slice(a, b)) };
    for await (const b of parquetRows(counted, { batchRows: 1000 })) if (b.done >= 1000) break;
    const afterOne = groupsRead;
    groupsRead = 0;
    await all(counted, { batchRows: 1000 });
    expect(afterOne).toBeLessThan(groupsRead);

    const ctrl = new AbortController();
    const seen: number[] = [];
    await expect((async () => {
      for await (const b of parquetRows(file, { batchRows: 500, signal: ctrl.signal })) {
        seen.push(b.done);
        if (b.done === 1500) ctrl.abort();
      }
    })()).rejects.toMatchObject({ name: 'AbortError' });
    expect(seen).toEqual([500, 1000, 1500]);
  });

  it('un Blob est lu par tranches : le schéma ne lit que le pied', async () => {
    // Plus grand que la fin lue d'office pour trouver le pied (512 Kio)
    const buf = written(200_000, 50_000);
    const blob = new Blob([buf]);
    let read = 0;
    const slicing = new Proxy(blob, {
      get(target, prop) {
        if (prop === 'slice') return (a: number, b: number) => { read += b - a; return target.slice(a, b); };
        const v = Reflect.get(target, prop, target);
        return typeof v === 'function' ? v.bind(target) : v;
      },
    });
    Object.setPrototypeOf(slicing, Blob.prototype);
    const info = await parquetInfo(slicing as Blob);
    expect(buf.byteLength).toBeGreaterThan(2 << 20);
    expect(info.rows).toBe(200_000);
    expect(info.rowGroups).toBe(4);
    expect(read).toBeLessThan(buf.byteLength / 2);
    const rows = (await all(blob)).flatMap((b) => b.rows);
    expect(rows).toHaveLength(200_000);
    expect(rows[199_999]).toEqual({ id: 's199999', label: 'Site 199999', n: 199_999 });
  });

  it('un fichier sans ligne : aucun lot ; un fichier qui n’est pas du Parquet : INVALID', async () => {
    expect(await all(written(0, 10))).toEqual([]);
    expect((await parquetInfo(written(0, 10))).rows).toBe(0);
    await expect(parquetInfo(new TextEncoder().encode('id;label\n1;un\n2;deux\n'))).rejects.toMatchObject({ code: 'INVALID' });
    await expect(parquetInfo(new Uint8Array(4))).rejects.toMatchObject({ code: 'INVALID' });
    await expect(all(written(5, 5), { batchRows: 0 })).rejects.toMatchObject({ code: 'INVALID' });
  });
});

describe('valeurs rendues JSON', () => {
  it('entiers 64 bits, nombres non finis, dates, octets, tableaux typés, imbrications', () => {
    expect(jsonValue(12n)).toBe(12);
    expect(jsonValue(-(2n ** 62n))).toBe('-4611686018427387904');
    expect(jsonValue(Number.NaN)).toBeNull();
    expect(jsonValue(Infinity)).toBeNull();
    expect(jsonValue(undefined)).toBeNull();
    expect(jsonValue(new Date(Date.UTC(2026, 10, 9, 8, 30)))).toBe('2026-11-09T08:30:00.000Z');
    expect(jsonValue(new Date(Number.NaN))).toBeNull();
    // Octets : du texte s'ils en sont, sinon du base64
    expect(jsonValue(new TextEncoder().encode('Brest é'))).toBe('Brest é');
    expect(jsonValue(new Uint8Array([0, 1, 2]))).toBe('AAEC');
    expect(jsonValue(new Uint8Array([0xff, 0xfe]))).toBe('//4=');
    expect(jsonValue(Float64Array.from([1.5, 2]))).toEqual([1.5, 2]);
    expect(jsonValue(BigInt64Array.from([3n]))).toEqual([3]);
    expect(jsonValue({ a: [1n, { b: new Date(0) }], c: null })).toEqual({ a: [1, { b: '1970-01-01T00:00:00.000Z' }], c: null });
  });
});
