import type JSZip from 'jszip';
import { TABLE_NAMES } from '../db/storage';
import { INTERNAL_COLLECTION_NAMES } from '../db/baseCollections';
import { requestPersistence } from '../utils/persistentStorage';
import { declareCollection, type CollectionInfo, type NeuroneDBHandle } from '../db/neuronedbStorage';
import { readZipEntryBytes, readZipEntryText, ZipEntryTooLargeError, ZIP_LIMITS } from './zipLimits';
import type { DossierId } from '../types';

/**
 * The imported mass of a dossier (importedData.ts: collections of its base
 * outside the working graph's tables) in the dossier ZIP, so that an export
 * or a backup carries it:
 *
 *   imported/manifest.json            collections, their indexes, their files
 *   imported/<collection>/0001.ndjson.gz   one document per line, gzip
 *
 * Gzip per file, stored as is in the ZIP: the archive is built in memory, and
 * so holds the mass compressed only. NDJSON, so the archive stays readable
 * without ZN or NeuroneDB (gunzip, then one JSON per line); an earlier ZN
 * ignores the folder. Read back only into a dossier with no mass yet.
 */

type Doc = { id: string; [field: string]: unknown };
/** The base calls used here: the collections, a snapshot export, a bulk load. */
export type MassBase = Pick<NeuroneDBHandle, 'collections' | 'bulkLoad' | 'ensureCollection' | 'ensureIndex' | 'ensurePointIndex' | 'ensureIntervalIndex' | 'ensureTextIndex' | 'ensureNgramIndex' | 'ensureWordIndex' | 'ensureGeoIndex'> & {
  exportCollection(name: string, opts?: { batch?: number }): AsyncIterable<Doc[]>;
};

export const MASS_DIR = 'imported';
export const MASS_MANIFEST = `${MASS_DIR}/manifest.json`;
export const MASS_FORMAT = 1;
/** Uncompressed bytes per file: once gzipped, well below the limit of one ZIP entry. */
export const MASS_CHUNK_BYTES = 64 * 1024 * 1024;
/** Decompressed bytes accepted per file on reading (a file of ours stays under MASS_CHUNK_BYTES plus one line). */
export const MASS_FILE_MAX_BYTES = 2 * MASS_CHUNK_BYTES;
const MANIFEST_MAX_BYTES = 1024 * 1024;
const LOAD_BATCH = 50_000;

export interface MassManifest {
  format: number;
  collections: (CollectionInfo & { docs: number; files: string[] })[];
}

/** The documents the manifest announces, for the progress only: the files are read for what they hold. */
export function massTotal(manifest: MassManifest): number {
  return manifest.collections.reduce((sum, c) => sum + (Number.isFinite(c.docs) && c.docs > 0 ? c.docs : 0), 0);
}

/** A gzip file of the mass decompressed past its limit (or past what is left of the archive's). */
export class MassTooLargeError extends Error {}
/** A manifest that does not describe a mass ZN can read. */
export class MassFormatError extends Error {}

const encoder = new TextEncoder();

/** Gzip of these parts, as a Blob. */
async function gzip(parts: Uint8Array[]): Promise<Blob> {
  return new Response(new Blob(parts as BlobPart[]).stream().pipeThrough(new CompressionStream('gzip'))).blob();
}

/** Documents in, gzipped NDJSON files out, each from about `chunkBytes` of text. */
export async function* gzipChunks(batches: AsyncIterable<Doc[]>, chunkBytes = MASS_CHUNK_BYTES): AsyncGenerator<{ blob: Blob; docs: number }> {
  let parts: Uint8Array[] = [];
  let bytes = 0;
  let docs = 0;
  for await (const batch of batches) {
    for (const doc of batch) {
      const line = encoder.encode(`${JSON.stringify(doc)}\n`);
      parts.push(line);
      bytes += line.length;
      docs++;
      if (bytes >= chunkBytes) {
        yield { blob: await gzip(parts), docs };
        parts = [];
        bytes = 0;
        docs = 0;
      }
    }
  }
  if (docs > 0) yield { blob: await gzip(parts), docs };
}

/**
 * The documents of a gzipped NDJSON file, by batches. Stops with
 * MassTooLargeError past `maxBytes` decompressed: the size is counted as it
 * comes out, nothing declared in the file is trusted.
 */
export async function* gunzipDocs(bytes: Uint8Array, maxBytes: number, batch = LOAD_BATCH, onBytes: (n: number) => void = () => {}): AsyncGenerator<Doc[]> {
  let total = 0;
  const counted = new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, out) {
      total += chunk.length;
      onBytes(chunk.length);
      if (total > maxBytes) throw new MassTooLargeError(`more than ${maxBytes} bytes once decompressed`);
      out.enqueue(chunk);
    },
  });
  const reader = new Blob([bytes as BlobPart]).stream()
    .pipeThrough(new DecompressionStream('gzip'))
    .pipeThrough(counted)
    .pipeThrough(new TextDecoderStream() as unknown as ReadableWritablePair<string, Uint8Array>)
    .getReader();
  let rest = '';
  let docs: Doc[] = [];
  const take = (line: string) => {
    if (line.trim() === '') return;
    const doc = JSON.parse(line) as Doc;
    if (doc === null || typeof doc !== 'object' || typeof doc.id !== 'string') throw new MassFormatError('document without a string id');
    docs.push(doc);
  };
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    rest += value;
    const lines = rest.split('\n');
    rest = lines.pop() ?? '';
    for (const line of lines) take(line);
    if (docs.length >= batch) {
      yield docs;
      docs = [];
    }
  }
  take(rest);
  if (docs.length > 0) yield docs;
}

/** The collections of a base that are not the working graph's tables: the imported mass. */
export async function massCollections(base: Pick<NeuroneDBHandle, 'collections'>): Promise<CollectionInfo[]> {
  // Not the working graph's tables, nor the base's own collections
  return (await base.collections()).filter((c) => !(TABLE_NAMES as readonly string[]).includes(c.name) && !INTERNAL_COLLECTION_NAMES.includes(c.name));
}

/**
 * Drops every collection of the imported mass: exactly those an export puts
 * in imported/ (massCollections), so that restoring an archive finds none of
 * them present (not emptyDataLake, which leaves importedIslands). Returns the
 * number of collections dropped.
 */
export async function dropMass(base: Pick<NeuroneDBHandle, 'collections' | 'dropCollection'>): Promise<number> {
  const names = (await massCollections(base)).map((c) => c.name);
  for (const name of names) await base.dropCollection(name);
  return names.length;
}

/** dropMass on the dossier's base; 0 when the dossier has no base (still in the former storage). */
export async function dropDossierMass(dossierId: DossierId): Promise<number> {
  const { withExistingDossierBase } = await import('../db/storageSelect');
  return (await withExistingDossierBase(dossierId, (base) => dropMass(base))) ?? 0;
}

/** Documents of the imported mass, every collection together: the total of an export's progress. */
export async function massDocCount(base: Pick<NeuroneDBHandle, 'collections' | 'stats'>): Promise<number> {
  const names = (await massCollections(base)).map((c) => c.name);
  const all = (await base.stats()).collections;
  return names.reduce((n, name) => n + (all[name]?.docs ?? 0), 0);
}

/** Adds the base's imported mass to the dossier ZIP; the number of documents written (0: no mass, no folder). */
export async function addMassToZip(zip: JSZip, base: MassBase, onProgress: (docs: number) => void | Promise<void> = () => {}): Promise<number> {
  const manifest: MassManifest = { format: MASS_FORMAT, collections: [] };
  let written = 0;
  for (const info of await massCollections(base)) {
    const files: string[] = [];
    let docs = 0;
    for await (const chunk of gzipChunks(base.exportCollection(info.name, { batch: 5000 }))) {
      const file = `${MASS_DIR}/${info.name}/${String(files.length + 1).padStart(4, '0')}.ndjson.gz`;
      zip.file(file, chunk.blob, { compression: 'STORE', binary: true });
      files.push(file);
      docs += chunk.docs;
      await onProgress((written += chunk.docs));
    }
    manifest.collections.push({ name: info.name, edges: info.edges, indexes: info.indexes, docs, files });
  }
  if (manifest.collections.length === 0) return 0;
  zip.file(MASS_MANIFEST, JSON.stringify(manifest, null, 2));
  return written;
}

const NAME = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/;
const isString = (v: unknown): v is string => typeof v === 'string';

/** The manifest of the mass in this ZIP, checked; null when the ZIP has none. */
export async function readMassManifest(zip: JSZip): Promise<MassManifest | null> {
  const entry = zip.file(MASS_MANIFEST);
  if (!entry) return null;
  const raw = JSON.parse(await readZipEntryText(entry, MANIFEST_MAX_BYTES)) as MassManifest;
  if (raw?.format !== MASS_FORMAT || !Array.isArray(raw.collections)) throw new MassFormatError(`format ${String(raw?.format)}`);
  for (const c of raw.collections) {
    // Never one of the working graph's tables: those go through the Y.Doc
    if (!isString(c.name) || !NAME.test(c.name) || (TABLE_NAMES as readonly string[]).includes(c.name) || INTERNAL_COLLECTION_NAMES.includes(c.name)) throw new MassFormatError(`collection ${String(c.name)}`);
    if (!Array.isArray(c.files) || !c.files.every(isString) || !Array.isArray(c.indexes)) throw new MassFormatError(`collection ${c.name}`);
    if (c.edges !== null && (typeof c.edges !== 'object' || !isString(c.edges.from) || !isString(c.edges.to))) throw new MassFormatError(`edges of ${c.name}`);
  }
  return raw;
}

export interface MassRestore {
  collections: number;
  docs: number;
  /** Collections the dossier already had: left as they are. */
  skipped: string[];
}

/**
 * Loads the mass of the ZIP into the base, one bulk load per collection.
 * `budget.left`: decompressed bytes the archive may still take (ZIP bomb
 * check, shared with the rest of the import); `budget.ratioOf`: the archive's
 * size, the whole mass decompressed staying under ZIP_LIMITS' ratio of it. A collection that fails keeps
 * none of its documents (the bulk load is aborted; the collection stays, empty).
 * `signal` stops it between two batches, as a failure of the collection being loaded.
 */
export async function restoreMassFromZip(zip: JSZip, manifest: MassManifest, base: MassBase, budget: { left: number; ratioOf?: number }, onProgress: (docs: number) => void = () => {}, signal?: AbortSignal): Promise<MassRestore> {
  requestPersistence();
  const present = new Set((await base.collections()).map((c) => c.name));
  const out: MassRestore = { collections: 0, docs: 0, skipped: [] };
  let spent = 0;
  for (const c of manifest.collections) {
    if (present.has(c.name)) {
      out.skipped.push(c.name);
      continue;
    }
    const info: CollectionInfo = { name: c.name, edges: c.edges, indexes: c.indexes };
    await declareCollection(base as unknown as NeuroneDBHandle, info);
    const load = await base.bulkLoad(c.name, { edges: c.edges });
    try {
      for (const file of c.files) {
        signal?.throwIfAborted();
        const entry = zip.file(file);
        if (!entry) throw new MassFormatError(`missing ${file}`);
        let bytes: Uint8Array;
        try {
          bytes = await readZipEntryBytes(entry, ZIP_LIMITS.MAX_FILE_SIZE_IN_ZIP);
        } catch (err) {
          throw err instanceof ZipEntryTooLargeError ? new MassTooLargeError(err.message) : err;
        }
        budget.left -= bytes.length;
        const byRatio = budget.ratioOf !== undefined && budget.ratioOf > 1024 ? budget.ratioOf * ZIP_LIMITS.MAX_COMPRESSION_RATIO - spent : Infinity;
        const max = Math.min(MASS_FILE_MAX_BYTES, budget.left, byRatio);
        if (max < 0) throw new MassTooLargeError('archive too large once decompressed');
        for await (const docs of gunzipDocs(bytes, max, LOAD_BATCH, (n) => {
          budget.left -= n;
          spent += n;
        })) {
          signal?.throwIfAborted();
          await load.add(docs);
          out.docs += docs.length;
          onProgress(out.docs);
        }
      }
      await load.commit();
      out.collections++;
    } catch (err) {
      await load.abort().catch(() => {});
      throw err;
    }
  }
  return out;
}
