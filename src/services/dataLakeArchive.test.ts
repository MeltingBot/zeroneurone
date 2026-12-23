// A DataLake on its own (dataLakeArchive): exported from one base, read back
// into another with its documents, indexes, edges and facets; refused into a
// dossier that already has one; told apart from a dossier ZIP. The engine runs
// in-process on memory directories, as in massArchive.test.
import { describe, it, expect } from 'vitest';
import JSZip from 'jszip';
import { DATALAKE_MARKER, DataLakeFormatError, DataLakePresentError, exportDataLake, fillReferential, isDataLakeZip, NotReferentialArchiveError, ReferentialArchiveError, referentialOfArchive, restoreDataLake, type DataLakeBase, type ReferentialFillBase } from './dataLakeArchive';
import { MASS_MANIFEST } from './massArchive';
import { massSize } from './massView';
import { CANVAS_INDEX, FACETS_DOC, IMPORTED_EDGES, IMPORTED_ELEMENTS, IMPORTED_LINKS, IMPORTED_META, REFERENTIAL_DOC } from '../db/importedData';
import { prepareNeuroneDBStorage, type NeuroneDBHandle } from '../db/neuronedbStorage';
import { writeRows, type RowsBase } from './dataLakeWrite';
import { deleteByScope, pruneOrphans } from './dataLakeEmpty';
import { readStatsDoc, staleOnWrite } from '../db/lakeStatsDoc';

const SOURCES = new URL('../../packages/neuronedb/src', import.meta.url).href;

type Doc = { id: string; [field: string]: unknown };
interface Engine {
  close(): void;
  scan(c: string, q: { limit?: number; after?: string | null }): Promise<{ docs: Doc[]; next: string | null }>;
  get(c: string, id: string): Promise<Doc | null>;
  inBox(c: string, name: string, rect: object): Promise<{ docs: Doc[] }>;
  neighbors(c: string, id: string, o?: object): Promise<string[]>;
  putMany(c: string, docs: Doc[]): Promise<void>;
  deleteMany(c: string, ids: string[]): Promise<void>;
}

async function base(): Promise<Engine & DataLakeBase> {
  const [{ Engine }, { MemoryDir }] = (await Promise.all([
    import(/* @vite-ignore */ `${SOURCES}/engine.ts`),
    import(/* @vite-ignore */ `${SOURCES}/storage/fs.ts`),
  ])) as [{ Engine: { open(dir: unknown): Promise<Engine> } }, { MemoryDir: new () => unknown }];
  const engine = (await Engine.open(new MemoryDir())) as Engine & DataLakeBase;
  engine.exportCollection = async function* (collection, opts) {
    for (let after: string | null = null; ; ) {
      const page = await engine.scan(collection, { limit: opts?.batch ?? 1000, after });
      if (page.docs.length > 0) yield page.docs;
      if ((after = page.next) === null) return;
    }
  };
  await prepareNeuroneDBStorage(engine as unknown as NeuroneDBHandle);
  return engine;
}

/** A base with a small DataLake: 30 numbers on a grid, 100 dated calls, the facets. */
async function filled(): Promise<Engine & DataLakeBase> {
  const b = await base();
  await b.ensureCollection(IMPORTED_ELEMENTS);
  await b.ensurePointIndex(IMPORTED_ELEMENTS, CANVAS_INDEX, { x: 'position.x', y: 'position.y' });
  const el = await b.bulkLoad(IMPORTED_ELEMENTS);
  await el.add(Array.from({ length: 30 }, (_, i) => ({ id: `n${i}`, label: `+33 6 ${i}`, position: { x: (i % 6) * 120, y: Math.floor(i / 6) * 120 } })));
  await el.commit();
  const ln = await b.bulkLoad(IMPORTED_LINKS, { edges: IMPORTED_EDGES });
  await ln.add(Array.from({ length: 100 }, (_, i) => ({ id: `c${i}`, fromId: `n${i % 30}`, toId: `n${(i * 7 + 1) % 30}`, at: Date.UTC(1965, 0, 1) + i * 60_000 })));
  await ln.commit();
  await b.ensureCollection(IMPORTED_META);
  await b.putMany(IMPORTED_META, [{ id: FACETS_DOC, fields: { operator: ['A', 'B'] } }]);
  return b;
}

async function reopen(blob: Blob): Promise<JSZip> {
  return JSZip.loadAsync(await blob.arrayBuffer());
}

describe('DataLake archive', () => {
  it('goes from one base to another: documents, point index, dated edges, facets, with its progress', async () => {
    const source = await filled();
    const blob = await exportDataLake(source, 'Dossier A');
    expect(blob).not.toBeNull();
    const zip = await reopen(blob!);
    expect(isDataLakeZip(zip)).toBe(true);
    expect(zip.file('dossier.json')).toBeNull();

    const target = await base();
    const progress: [number, number][] = [];
    expect(await restoreDataLake(zip, blob!.size, target, (done, total) => progress.push([done, total]))).toBe(131);
    expect(progress[0]).toEqual([0, 131]);
    expect(progress.at(-1)).toEqual([131, 131]);
    expect(await target.get(IMPORTED_LINKS, 'c3')).toEqual(await source.get(IMPORTED_LINKS, 'c3'));
    expect(await target.get(IMPORTED_META, FACETS_DOC)).toEqual(await source.get(IMPORTED_META, FACETS_DOC));
    expect((await target.inBox(IMPORTED_ELEMENTS, CANVAS_INDEX, { minX: 0, minY: 0, maxX: 130, maxY: 0 })).docs.map((d) => d.id).sort()).toEqual(['n0', 'n1']);
    expect((await target.neighbors(IMPORTED_LINKS, 'n0')).sort()).toEqual((await source.neighbors(IMPORTED_LINKS, 'n0')).sort());
    source.close();
    target.close();
  });

  it('a dossier without DataLake gives no archive', async () => {
    const b = await base();
    expect(await exportDataLake(b, 'vide')).toBeNull();
    b.close();
  });

  it('is refused into a dossier that already has a DataLake, which stays as it is', async () => {
    const source = await filled();
    const blob = (await exportDataLake(source, 'A'))!;
    const target = await filled();
    await target.deleteMany(IMPORTED_ELEMENTS, ['n0']);
    await expect(restoreDataLake(await reopen(blob), blob.size, target)).rejects.toBeInstanceOf(DataLakePresentError);
    expect(await target.get(IMPORTED_ELEMENTS, 'n0')).toBeNull();
    source.close();
    target.close();
  });

  it('cancelled while loading, leaves the dossier without DataLake', async () => {
    const source = await filled();
    const blob = (await exportDataLake(source, 'A'))!;
    const target = await base();
    const controller = new AbortController();
    const loading = restoreDataLake(await reopen(blob), blob.size, target, (done) => { if (done > 0) controller.abort(); }, controller.signal);
    await expect(loading).rejects.toThrow();
    expect(await massSize(target)).toBeNull();
    expect((await target.collections()).map((c) => c.name)).not.toContain(IMPORTED_ELEMENTS);
    source.close();
    target.close();
  });

  it('fills a DataLake left empty by deletions', async () => {
    const source = await filled();
    const blob = (await exportDataLake(source, 'A'))!;
    const target = await filled();
    await target.deleteMany(IMPORTED_LINKS, Array.from({ length: 100 }, (_, i) => `c${i}`));
    await target.deleteMany(IMPORTED_ELEMENTS, Array.from({ length: 30 }, (_, i) => `n${i}`));
    expect(await restoreDataLake(await reopen(blob), blob.size, target)).toBe(131);
    expect(await target.get(IMPORTED_ELEMENTS, 'n5')).toEqual(await source.get(IMPORTED_ELEMENTS, 'n5'));
    source.close();
    target.close();
  });

  it('tells a DataLake archive from a dossier ZIP, and refuses a later format', async () => {
    const dossierZip = new JSZip();
    dossierZip.file('dossier.json', '{}');
    dossierZip.file(MASS_MANIFEST, '{}');
    expect(isDataLakeZip(dossierZip)).toBe(false);

    const later = new JSZip();
    later.file(DATALAKE_MARKER, JSON.stringify({ format: 2, exportedAt: '', name: '' }));
    const b = await base();
    await expect(restoreDataLake(later, 1000, b)).rejects.toBeInstanceOf(DataLakeFormatError);
    b.close();
  });

  it('keeps the scopes and shared rows of api.datalake: a scope restored is removed, its orphans pruned', async () => {
    const src = await base();
    const rows = src as unknown as RowsBase;
    await writeRows(rows, {
      elements: [[{ id: 'origin:a', label: 'A' }, { id: 'common', label: 'Common', shared: true }, { id: 'fix', label: 'Fix', canvas: false, geo: { lat: 45, lng: 4 } }]],
      links: [[{ id: 'a>common', fromId: 'origin:a', toId: 'common', at: Date.UTC(2026, 0, 1) }]],
    }, { scope: 'origin:a' });
    const blob = (await exportDataLake(src, 'Scoped'))!;
    src.close();
    const b = await base();
    await restoreDataLake(await reopen(blob), blob.size, b);
    expect(await b.get(IMPORTED_ELEMENTS, 'fix')).not.toHaveProperty('position');
    expect(await deleteByScope(b as unknown as RowsBase, 'origin:a')).toEqual({ elements: 2, links: 1 });
    expect(await pruneOrphans(b as unknown as RowsBase)).toBe(1);
    expect(await massSize(b)).toBeNull();
    b.close();
  });

  describe('of a referential (docs/datalake-commun-v1.md §6)', () => {
    const ID = '0b6f6e8e-3f5c-4c1e-9a55-2f0d1f5e7a11';

    it('names its referential, goes into a base made for it under the same id, and never into a dossier', async () => {
      const source = await filled();
      await source.putMany(IMPORTED_META, [{ id: REFERENTIAL_DOC, referentialId: ID, name: 'Sociétés', format: 1 }]);
      const blob = await exportDataLake(source, 'Sociétés', undefined, ID);
      const zip = await reopen(blob!);
      expect(JSON.parse(await zip.file(DATALAKE_MARKER)!.async('string'))).toMatchObject({ name: 'Sociétés', kind: 'referential', referentialId: ID });
      expect(await referentialOfArchive(zip)).toEqual({ id: ID, name: 'Sociétés', total: 132 });

      // Into a dossier: refused before anything is written
      const dossier = await base();
      expect(await restoreDataLake(zip, blob!.size, dossier).catch((e: unknown) => e)).toBeInstanceOf(ReferentialArchiveError);
      expect(await massSize(dossier)).toBeNull();
      expect((await dossier.collections()).some((c) => c.name === IMPORTED_ELEMENTS)).toBe(false);

      // Into a referential's base, made with its document: the archive's collections, the document as checked
      const target = await base();
      await target.ensureCollection(IMPORTED_META);
      await target.putMany(IMPORTED_META, [{ id: REFERENTIAL_DOC, referentialId: ID, name: 'avant', format: 1 }]);
      const progress: [number, number][] = [];
      expect(await fillReferential(zip, blob!.size, target as unknown as ReferentialFillBase, { id: ID, name: 'Sociétés' }, (d, t) => progress.push([d, t]))).toBe(132);
      expect(progress.at(-1)).toEqual([132, 132]);
      expect(await massSize(target)).toMatchObject({ elements: 30, links: 100 });
      expect(await target.get(IMPORTED_LINKS, 'c3')).toEqual(await source.get(IMPORTED_LINKS, 'c3'));
      expect(await target.get(IMPORTED_META, REFERENTIAL_DOC)).toEqual({ id: REFERENTIAL_DOC, referentialId: ID, name: 'Sociétés', format: 1 });
      // Its statistics, counted over what was loaded
      const stats = await readStatsDoc(target as unknown as ReferentialFillBase);
      expect(stats).toMatchObject({ total: 30, untagged: 30, tags: [] });
      expect(stats?.stale).toBeUndefined();
      expect(typeof stats?.at).toBe('number');
    });

    it('goes into the base a referential is lent as, the marks of staleness not taking the archive\'s own documents\' place', async () => {
      const source = await filled();
      await source.putMany(IMPORTED_META, [{ id: REFERENTIAL_DOC, referentialId: ID, name: 'Sociétés', format: 1 }]);
      const blob = await exportDataLake(source, 'Sociétés', undefined, ID);
      const zip = await reopen(blob!);
      for (const prepared of [false, true]) {
        const target = await base();
        if (prepared) {
          await target.ensureCollection(IMPORTED_META);
          await target.putMany(IMPORTED_META, [{ id: REFERENTIAL_DOC, referentialId: ID, name: 'avant', format: 1 }]);
        }
        const lent = staleOnWrite(target as unknown as NeuroneDBHandle);
        expect(await fillReferential(zip, blob!.size, lent as unknown as ReferentialFillBase, { id: ID, name: 'Sociétés' })).toBe(132);
        expect(await massSize(target)).toMatchObject({ elements: 30, links: 100 });
        // The archive's own documents of the base are there, beside fresh statistics
        expect(await target.get(IMPORTED_META, FACETS_DOC)).toEqual({ id: FACETS_DOC, fields: { operator: ['A', 'B'] } });
        expect(await target.get(IMPORTED_META, REFERENTIAL_DOC)).toMatchObject({ referentialId: ID, name: 'Sociétés' });
        const stats = await readStatsDoc(target as unknown as ReferentialFillBase);
        expect(stats).toMatchObject({ total: 30 });
        expect(stats?.stale).toBeUndefined();
      }
    });

    it('is told from a dossier\'s DataLake, and its id checked before it names a base', async () => {
      const source = await filled();
      const plain = await reopen((await exportDataLake(source, 'Dossier A'))!);
      expect(await referentialOfArchive(plain).catch((e: unknown) => e)).toBeInstanceOf(NotReferentialArchiveError);
      const forged = await reopen((await exportDataLake(source, 'x', undefined, ID))!);
      for (const referentialId of ['../zn-dossier', 'ABC', '', 42]) {
        forged.file(DATALAKE_MARKER, JSON.stringify({ format: 1, exportedAt: '', name: 'x', kind: 'referential', referentialId }));
        expect(await referentialOfArchive(forged).catch((e: unknown) => e)).toBeInstanceOf(DataLakeFormatError);
      }
      forged.file(DATALAKE_MARKER, JSON.stringify({ format: 1, exportedAt: '', name: 'x', kind: 'other' }));
      expect(await referentialOfArchive(forged).catch((e: unknown) => e)).toBeInstanceOf(DataLakeFormatError);
      // A name too long is cut, an empty one is the id
      forged.file(DATALAKE_MARKER, JSON.stringify({ format: 1, exportedAt: '', name: 'n'.repeat(500), kind: 'referential', referentialId: ID }));
      expect((await referentialOfArchive(forged)).name).toHaveLength(200);
      forged.file(DATALAKE_MARKER, JSON.stringify({ format: 1, exportedAt: '', name: '  ', kind: 'referential', referentialId: ID }));
      expect((await referentialOfArchive(forged)).name).toBe(ID);
      // No rows' manifest: refused before anything is written
      forged.remove(MASS_MANIFEST);
      expect(await referentialOfArchive(forged).catch((e: unknown) => e)).toBeInstanceOf(DataLakeFormatError);
    });
  });
});
