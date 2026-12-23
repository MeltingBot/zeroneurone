// The imported mass in the dossier ZIP (massArchive): written from one base,
// read back into another, with its collections, indexes and edges; the gzip
// files bounded once decompressed; a manifest naming a working graph table
// refused. The engine runs in-process on memory directories, from the
// NeuroneDB checkout next to this copy (test only), as in neuronedbPool.test.
import { describe, it, expect } from 'vitest';
import JSZip from 'jszip';
import { addMassToZip, gunzipDocs, gzipChunks, MASS_MANIFEST, MassFormatError, MassTooLargeError, readMassManifest, restoreMassFromZip, type MassBase } from './massArchive';
import { CANVAS_INDEX, IMPORTED_EDGES, IMPORTED_ELEMENTS, IMPORTED_LINKS } from '../db/importedData';
import { prepareNeuroneDBStorage, type NeuroneDBHandle } from '../db/neuronedbStorage';

const SOURCES = new URL('../../packages/neuronedb/src', import.meta.url).href;

type Doc = { id: string; [field: string]: unknown };
interface Engine {
  close(): void;
  scan(c: string, q: { limit?: number; after?: string | null }): Promise<{ docs: Doc[]; next: string | null }>;
  count(c: string, q: { where: Record<string, unknown> }): Promise<number>;
  get(c: string, id: string): Promise<Doc | null>;
  inBox(c: string, name: string, rect: object): Promise<{ docs: Doc[] }>;
  neighbors(c: string, id: string, o?: object): Promise<string[]>;
}

async function base(): Promise<Engine & MassBase> {
  const [{ Engine }, { MemoryDir }] = (await Promise.all([
    import(/* @vite-ignore */ `${SOURCES}/engine.ts`),
    import(/* @vite-ignore */ `${SOURCES}/storage/fs.ts`),
  ])) as [{ Engine: { open(dir: unknown): Promise<Engine> } }, { MemoryDir: new () => unknown }];
  const engine = (await Engine.open(new MemoryDir())) as Engine & MassBase;
  engine.exportCollection = async function* (collection, opts) {
    for (let after: string | null = null; ; ) {
      const page = await engine.scan(collection, { limit: opts?.batch ?? 1000, after });
      if (page.docs.length > 0) yield page.docs;
      if ((after = page.next) === null) return;
    }
  };
  return engine;
}

async function* once(docs: Doc[]): AsyncGenerator<Doc[]> {
  yield docs;
}

async function bytes(blob: Blob): Promise<Uint8Array> {
  return new Uint8Array(await blob.arrayBuffer());
}

async function all(gen: AsyncIterable<Doc[]>): Promise<Doc[]> {
  const out: Doc[] = [];
  for await (const docs of gen) out.push(...docs);
  return out;
}

/** A base with the working graph's tables and a small mass: 30 numbers on a grid, 100 dated calls. */
async function filled(): Promise<Engine & MassBase> {
  const b = await base();
  await prepareNeuroneDBStorage(b as unknown as NeuroneDBHandle);
  await b.ensureCollection(IMPORTED_ELEMENTS);
  await b.ensurePointIndex(IMPORTED_ELEMENTS, CANVAS_INDEX, { x: 'position.x', y: 'position.y' });
  const el = await b.bulkLoad(IMPORTED_ELEMENTS);
  await el.add(Array.from({ length: 30 }, (_, i) => ({ id: `n${i}`, label: `+33 6 ${i}`, position: { x: (i % 6) * 120, y: Math.floor(i / 6) * 120 }, ...(i === 3 ? { t: Date.UTC(1987, 10, 19), tDay: true } : {}) })));
  await el.commit();
  const ln = await b.bulkLoad(IMPORTED_LINKS, { edges: IMPORTED_EDGES });
  await ln.add(Array.from({ length: 100 }, (_, i) => ({ id: `c${i}`, fromId: `n${i % 30}`, toId: `n${(i * 7 + 1) % 30}`, at: Date.UTC(1965, 0, 1) + i * 60_000, properties: { duration: i }, ...(i === 3 ? { atDay: true } : {}) })));
  await ln.commit();
  return b;
}

describe('imported mass in the dossier ZIP', () => {
  it('goes from one base to another through the ZIP: documents, point index, dated edges', async () => {
    const source = await filled();
    const zip = new JSZip();
    expect(await addMassToZip(zip, source)).toBe(130);
    const manifest = await readMassManifest(await JSZip.loadAsync(await zip.generateAsync({ type: 'uint8array' })));
    expect(manifest?.collections.map((c) => [c.name, c.docs])).toEqual([[IMPORTED_ELEMENTS, 30], [IMPORTED_LINKS, 100]]);

    const target = await base();
    await prepareNeuroneDBStorage(target as unknown as NeuroneDBHandle);
    const restored = await restoreMassFromZip(zip, manifest!, target, { left: 1e9 });
    expect(restored).toEqual({ collections: 2, docs: 130, skipped: [] });
    expect(await target.get(IMPORTED_LINKS, 'c3')).toEqual(await source.get(IMPORTED_LINKS, 'c3'));
    // The day markers travel with their rows, and a row without one has none
    expect(await target.get(IMPORTED_LINKS, 'c3')).toMatchObject({ atDay: true });
    expect(await target.get(IMPORTED_LINKS, 'c4')).not.toHaveProperty('atDay');
    expect(await target.get(IMPORTED_ELEMENTS, 'n3')).toMatchObject({ t: Date.UTC(1987, 10, 19), tDay: true });
    expect((await target.inBox(IMPORTED_ELEMENTS, CANVAS_INDEX, { minX: 0, minY: 0, maxX: 130, maxY: 0 })).docs.map((d) => d.id).sort()).toEqual(['n0', 'n1']);
    expect((await target.neighbors(IMPORTED_LINKS, 'n0')).sort()).toEqual((await source.neighbors(IMPORTED_LINKS, 'n0')).sort());

    // Again into the same base: the collections it has are left as they are
    expect(await restoreMassFromZip(zip, manifest!, target, { left: 1e9 })).toEqual({ collections: 0, docs: 0, skipped: [IMPORTED_ELEMENTS, IMPORTED_LINKS] });
    source.close();
    target.close();
  });

  it('a base without mass adds nothing to the ZIP', async () => {
    const b = await base();
    await prepareNeuroneDBStorage(b as unknown as NeuroneDBHandle);
    const zip = new JSZip();
    expect(await addMassToZip(zip, b)).toBe(0);
    expect(zip.file(MASS_MANIFEST)).toBeNull();
    b.close();
  });

  it('splits into files by size and reads them back line by line', async () => {
    const docs = Array.from({ length: 1000 }, (_, i) => ({ id: `d${i}`, text: 'x'.repeat(50) }));
    const chunks = [];
    for await (const c of gzipChunks(once(docs), 10_000)) chunks.push(c);
    expect(chunks.length).toBeGreaterThan(5);
    expect(chunks.reduce((n, c) => n + c.docs, 0)).toBe(1000);
    const back: Doc[] = [];
    for (const c of chunks) back.push(...(await all(gunzipDocs(await bytes(c.blob), 1e6, 7))));
    expect(back).toEqual(docs);
  });

  it('stops a gzip file past its decompressed limit (archive bomb)', async () => {
    const [chunk] = await all2(gzipChunks(once([{ id: 'a', pad: '0'.repeat(1_000_000) }])));
    expect((await bytes(chunk.blob)).length).toBeLessThan(10_000);
    await expect(all(gunzipDocs(await bytes(chunk.blob), 100_000))).rejects.toBeInstanceOf(MassTooLargeError);
  });

  it('refuses a manifest naming a table of the working graph, or another format', async () => {
    const zip = new JSZip();
    zip.file(MASS_MANIFEST, JSON.stringify({ format: 1, collections: [{ name: 'elements', edges: null, indexes: [], docs: 0, files: [] }] }));
    await expect(readMassManifest(zip)).rejects.toBeInstanceOf(MassFormatError);
    zip.file(MASS_MANIFEST, JSON.stringify({ format: 2, collections: [] }));
    await expect(readMassManifest(zip)).rejects.toBeInstanceOf(MassFormatError);
    zip.file(MASS_MANIFEST, JSON.stringify({ format: 1, collections: [{ name: '../x', edges: null, indexes: [], docs: 0, files: [] }] }));
    await expect(readMassManifest(zip)).rejects.toBeInstanceOf(MassFormatError);
  });
});

async function all2<T>(gen: AsyncIterable<T>): Promise<T[]> {
  const out: T[] = [];
  for await (const x of gen) out.push(x);
  return out;
}
