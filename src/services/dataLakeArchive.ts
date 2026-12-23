import JSZip from 'jszip';
import { computeStatsIn } from './dataLakeStats';
import { unmarked } from '../db/lakeStatsDoc';
import { addMassToZip, massCollections, massTotal, readMassManifest, restoreMassFromZip, type MassBase } from './massArchive';
import { massSize } from './massView';
import { emptyDataLake } from './dataLakeEmpty';
import { maxArchiveBytes, readZipEntryText, ZIP_LIMITS } from './zipLimits';
import type { NeuroneDBHandle } from '../db/neuronedbStorage';
import { IMPORTED_META, REFERENTIAL_DOC, REFERENTIAL_NAME_MAX } from '../db/importedData';

/**
 * A dossier's DataLake on its own, apart from the dossier ZIP: the same
 * imported/ folder (massArchive.ts), plus a marker at the root. The marker
 * tells this archive from a dossier ZIP (no dossier.json): ZN reads it as a
 * DataLake, an earlier ZN refuses it (dossier.json missing) rather than
 * opening an empty dossier.
 *
 * A referential's rows (docs/datalake-commun-v1.md §6) go in the same
 * archive, its marker saying so (`kind`, `referentialId`): read back into a
 * referential of the same id, never into a dossier.
 */

export const DATALAKE_MARKER = 'datalake.json';
export const DATALAKE_FORMAT = 1;
const MARKER_MAX_BYTES = 64 * 1024;

export interface DataLakeMarker {
  format: number;
  exportedAt: string;
  /** Name of the dossier it came from (of the referential, for one), for the user only. */
  name: string;
  /** A referential's rows, and its id (copies in the dossiers' graphs name it). */
  kind?: 'referential';
  referentialId?: string;
}

/** A referential's archive given to a dossier: its rows go to a referential only. */
export class ReferentialArchiveError extends Error {}
/** A dossier's DataLake archive given as a referential. */
export class NotReferentialArchiveError extends Error {}

/** A referential's id as ZN makes it (crypto.randomUUID): it names a base, nothing else is taken. */
const REFERENTIAL_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** The dossier already has a DataLake: an archive is never merged into it. */
export class DataLakePresentError extends Error {}
/** Not a DataLake archive, or one of a later format. */
export class DataLakeFormatError extends Error {}

/** True for a DataLake archive (marker at the root, no dossier.json). */
export function isDataLakeZip(zip: JSZip): boolean {
  return zip.file(DATALAKE_MARKER) !== null && zip.file('dossier.json') === null && zip.file('investigation.json') === null;
}

/** The DataLake of the base as an archive; null when the dossier has none. */
export async function exportDataLake(base: MassBase, name: string, onProgress: (docs: number) => void | Promise<void> = () => {}, referentialId?: string): Promise<Blob | null> {
  const zip = new JSZip();
  if ((await addMassToZip(zip, base, onProgress)) === 0) return null;
  const marker: DataLakeMarker = {
    format: DATALAKE_FORMAT,
    exportedAt: new Date().toISOString(),
    name,
    ...(referentialId ? { kind: 'referential' as const, referentialId } : {}),
  };
  zip.file(DATALAKE_MARKER, JSON.stringify(marker, null, 2));
  // The gzip files are stored as they are (addMassToZip): nothing left to compress
  return zip.generateAsync({ type: 'blob', compression: 'STORE' });
}

export type DataLakeBase = MassBase & Pick<NeuroneDBHandle, 'stats' | 'gridCount' | 'dropCollection'>;

/**
 * Loads a DataLake archive into the base: only when the dossier has no
 * DataLake (DataLakePresentError otherwise). Collections left empty by
 * deletions are dropped first, so that the archive fills them. Reports the
 * documents loaded out of the manifest's total; returns the documents loaded.
 * Cancelled through `signal` or failed, it leaves the dossier without DataLake.
 */
export async function restoreDataLake(zip: JSZip, zipBytes: number, base: DataLakeBase, onProgress: (docs: number, total: number) => void = () => {}, signal?: AbortSignal): Promise<number> {
  const marker = await readMarker(zip);
  // A referential's rows: never into a dossier (its copies would not find their referential)
  if (marker.kind !== undefined) throw new ReferentialArchiveError(marker.name);
  const manifest = await readMassManifest(zip);
  if (manifest === null || manifest.collections.length === 0) throw new DataLakeFormatError('imported/manifest.json');
  if ((await massSize(base)) !== null) throw new DataLakePresentError();
  if ((await massCollections(base)).length > 0) await emptyDataLake(base);
  const total = massTotal(manifest);
  onProgress(0, total);
  try {
    const restored = await restoreMassFromZip(zip, manifest, base, { left: ZIP_LIMITS.MAX_DECOMPRESSED_SIZE_WITH_MASS, ratioOf: zipBytes }, (docs) => onProgress(docs, total), signal);
    return restored.docs;
  } catch (err) {
    // Cancelled or failed: no part of the DataLake stays (the dossier had none)
    await emptyDataLake(base).catch(() => {});
    throw err;
  }
}

/** The archive's marker, of a format this ZN reads (DataLakeFormatError otherwise). */
async function readMarker(zip: JSZip): Promise<DataLakeMarker> {
  const entry = zip.file(DATALAKE_MARKER);
  if (!entry) throw new DataLakeFormatError(DATALAKE_MARKER);
  let marker: DataLakeMarker;
  try {
    marker = JSON.parse(await readZipEntryText(entry, MARKER_MAX_BYTES)) as DataLakeMarker;
  } catch {
    throw new DataLakeFormatError(DATALAKE_MARKER);
  }
  if (marker?.format !== DATALAKE_FORMAT) throw new DataLakeFormatError(`format ${String(marker?.format)}`);
  if (marker.kind !== undefined && marker.kind !== 'referential') throw new DataLakeFormatError(`kind ${String(marker.kind)}`);
  return marker;
}

/**
 * The referential an archive holds: its id (checked: it names a base) and name, its rows' manifest
 * checked too, before anything is written. A dossier's DataLake: NotReferentialArchiveError.
 */
export async function referentialOfArchive(zip: JSZip): Promise<{ id: string; name: string; total: number }> {
  if (!isDataLakeZip(zip)) throw new DataLakeFormatError(DATALAKE_MARKER);
  const marker = await readMarker(zip);
  if (marker.kind !== 'referential') throw new NotReferentialArchiveError(String(marker.name ?? ''));
  const id = marker.referentialId;
  if (typeof id !== 'string' || !REFERENTIAL_ID.test(id)) throw new DataLakeFormatError('referentialId');
  const name = (typeof marker.name === 'string' ? marker.name.trim() : '').slice(0, REFERENTIAL_NAME_MAX) || id;
  const manifest = await readMassManifest(zip);
  if (manifest === null || manifest.collections.length === 0) throw new DataLakeFormatError('imported/manifest.json');
  return { id, name, total: massTotal(manifest) };
}

export type ReferentialFillBase = MassBase & Pick<NeuroneDBHandle, 'dropCollection' | 'ensureCollection' | 'putMany' | 'writeMany' | 'scan' | 'stats' | 'getMany'>;

/**
 * A referential's archive read into a base that has no rows yet (one just made, or the new base of a
 * replacement): what the base holds of a DataLake dropped first, then the archive's collections; the
 * document naming the referential written last, from what was checked (`ref`), not from the archive; then its
 * statistics, counted by a scan of what was loaded (the archive's own are not trusted). Returns the documents loaded.
 */
export async function fillReferential(zip: JSZip, zipBytes: number, lent: ReferentialFillBase, ref: { id: string; name: string }, onProgress: (docs: number, total: number) => void = () => {}, signal?: AbortSignal): Promise<number> {
  // No mark of staleness (lakeStatsDoc.ts): it would make the base's own documents of the archive (importedMeta) arrive
  // in a collection that is there already, and the statistics are written fresh below
  const base = unmarked(lent);
  const manifest = await readMassManifest(zip);
  if (manifest === null || manifest.collections.length === 0) throw new DataLakeFormatError('imported/manifest.json');
  for (const c of await massCollections(base)) await base.dropCollection(c.name);
  const total = massTotal(manifest);
  onProgress(0, total);
  const restored = await restoreMassFromZip(zip, manifest, base, { left: ZIP_LIMITS.MAX_DECOMPRESSED_SIZE_WITH_MASS, ratioOf: zipBytes }, (docs) => onProgress(docs, total), signal);
  await base.ensureCollection(IMPORTED_META);
  await base.putMany(IMPORTED_META, [{ id: REFERENTIAL_DOC, referentialId: ref.id, name: ref.name, format: 1 }]);
  await computeStatsIn(base, signal ? { signal } : {});
  return restored.docs;
}

/** The archive file opened, with the size and count checks of every ZIP read. */
export async function openDataLakeFile(file: Blob): Promise<JSZip> {
  if (file.size > maxArchiveBytes()) throw new DataLakeFormatError('too large');
  const zip = await JSZip.loadAsync(file);
  if (Object.keys(zip.files).length > ZIP_LIMITS.MAX_FILES_IN_ZIP) throw new DataLakeFormatError('too many files');
  return zip;
}
