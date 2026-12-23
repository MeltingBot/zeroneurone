import type JSZip from 'jszip';
import { storageDb } from '../db/storageDatabase';
import { createReferential, dropReferential, replaceReferential, setReferentialCounts, withReferentialBase } from '../db/storageSelect';
import { IMPORTED_ELEMENTS, IMPORTED_LINKS } from '../db/importedData';
import { dossierMassChanged } from '../hooks/useDossierMass';
import { lakeKey } from '../utils/dataLakeTarget';
import { exportDataLake, fillReferential, openDataLakeFile, referentialOfArchive } from './dataLakeArchive';

/**
 * A referential exported and imported on its own (docs/datalake-commun-v1.md §6): the DataLake archive
 * (dataLakeArchive.ts), its marker naming the referential. Imported, it keeps its id, so that the copies
 * of its rows in the dossiers' graphs find it again: a referential of this id already here is replaced
 * (never merged) or left as it is; otherwise one is made.
 */

/** A referential of this id is here already: replaced only when asked. */
export class ReferentialPresentError extends Error {}

/** The referential as an archive, encrypted with `password` when given (.znzip); null when it has no rows. */
export async function exportReferentialArchive(id: string, password?: string, onProgress: (docs: number) => void | Promise<void> = () => {}): Promise<Blob | null> {
  const rec = await storageDb.referentials.get(id);
  if (!rec) return null;
  const zip = await withReferentialBase(id, (base) => exportDataLake(base, rec.name, onProgress, id));
  if (!zip || !password) return zip;
  const { encryptZip } = await import('./encryption/zipEncryption');
  return new Blob([await encryptZip(zip, password)], { type: 'application/octet-stream' });
}

/** What an archive file holds, checked before anything is written. */
export interface ReferentialArchive {
  zip: JSZip;
  bytes: number;
  id: string;
  name: string;
  /** Rows and links it announces */
  total: number;
  /** The name of the referential of this id already here (null: none) */
  present: string | null;
}

/** A referential's archive file read: its referential, and whether one of its id is here. */
export async function readReferentialArchive(file: Blob): Promise<ReferentialArchive> {
  const zip = await openDataLakeFile(file);
  const ref = await referentialOfArchive(zip);
  const here = await storageDb.referentials.get(ref.id);
  return { zip, bytes: file.size, ...ref, present: here?.name ?? null };
}

/** The counts kept for the home page, read from the base. */
async function recount(id: string): Promise<void> {
  const totals = await withReferentialBase(id, async (base) => {
    const { collections } = await base.stats();
    return { elements: collections[IMPORTED_ELEMENTS]?.docs ?? 0, links: collections[IMPORTED_LINKS]?.docs ?? 0 };
  });
  await setReferentialCounts(id, totals);
}

/**
 * The archive read into its referential: made when none of its id is here; replaced when one is and
 * `replace` (ReferentialPresentError otherwise), in a new base that takes its place once filled, the
 * copies of every dossier then checked again at their next opening (its rows may be older than what they
 * were aligned on, §7). Returns the documents loaded.
 */
export async function importReferentialArchive(archive: ReferentialArchive, replace: boolean, onProgress: (docs: number, total: number) => void = () => {}, signal?: AbortSignal): Promise<number> {
  const { zip, bytes, id, name } = archive;
  let docs = 0;
  if (await storageDb.referentials.get(id)) {
    if (!replace) throw new ReferentialPresentError(name);
    await replaceReferential(id, async (base) => {
      docs = await fillReferential(zip, bytes, base, { id, name }, onProgress, signal);
    });
    await storageDb.transaction('rw', [storageDb.referentials, storageDb.referentialCopies], async () => {
      await storageDb.referentials.update(id, { name });
      await storageDb.referentialCopies.where('referentialId').equals(id).modify({ alignedAt: 0 });
    });
  } else {
    await createReferential(name, id);
    try {
      docs = await withReferentialBase(id, (base) => fillReferential(zip, bytes, base, { id, name }, onProgress, signal));
    } catch (err) {
      await dropReferential(id).catch((e: unknown) => console.warn('[ZN] Referential left', id, e));
      throw err;
    }
  }
  await recount(id);
  dossierMassChanged(lakeKey('', { kind: 'referential', id }));
  return docs;
}

/** A dossier attached to a referential: its name, and its copies of the referential's rows. */
export interface ReferentialUse {
  /** Marked hidden in discreet mode: the screens show a neutral mask instead of `name` */
  hidden: boolean;
  dossierId: string;
  name: string;
  copies: number;
}

/**
 * The dossiers attached to the referential, with their copies, as the registry knows them (it learns of a
 * dossier's copies when the dossier opens: one not opened since an import from a ZIP is not counted).
 */
export async function referentialUses(id: string): Promise<ReferentialUse[]> {
  const [attached, copies] = await Promise.all([
    storageDb.dossierReferentials.where('referentialId').equals(id).toArray(),
    storageDb.referentialCopies.where('referentialId').equals(id).toArray(),
  ]);
  const count = new Map<string, number>();
  for (const c of copies) count.set(c.dossierId, (count.get(c.dossierId) ?? 0) + 1);
  const { dossierRepository } = await import('../db/repositories/dossierRepository');
  const dossiers = await Promise.all(attached.map((a) => dossierRepository.getById(a.dossierId).catch(() => undefined)));
  return attached
    .map((a, i) => ({ dossierId: a.dossierId, name: dossiers[i]?.name ?? a.dossierId, copies: count.get(a.dossierId) ?? 0, hidden: dossiers[i]?.hiddenInDiscreet === true }))
    .sort((a, b) => a.name.localeCompare(b.name));
}
