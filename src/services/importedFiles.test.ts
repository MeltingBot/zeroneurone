// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { createHash } from 'node:crypto';
import { beforeEach, describe, expect, it } from 'vitest';
import { recordImportedFile } from './importedFiles';
import { exportService } from './exportService';
import { db } from '../db/database';
import { useDossierStore } from '../stores/dossierStore';
import type { Dossier } from '../types';

/** Each file imported into a dossier is kept with its SHA-256, locally only. */

const sha = (s: string) => createHash('sha256').update(s).digest('hex');

describe('imported files of a dossier', () => {
  beforeEach(async () => {
    await db.dossiers.clear();
    await db.dossiers.add({ id: 'd', name: 'D', description: '', createdAt: new Date(), updatedAt: new Date() } as never);
  });

  it('adds each file, oldest first, in the database and the open dossier', async () => {
    useDossierStore.setState({ currentDossier: (await db.dossiers.get('d'))! });
    await recordImportedFile('d', new File(['a'], 'a.zip'));
    const second = await recordImportedFile('d', new File(['b'], 'b.csv'));
    expect(second).toMatchObject({ filename: 'b.csv', sha256: sha('b') });
    const stored = (await db.dossiers.get('d'))!.importedFiles!;
    expect(stored.map((f) => [f.filename, f.sha256])).toEqual([['a.zip', sha('a')], ['b.csv', sha('b')]]);
    expect(useDossierStore.getState().currentDossier?.importedFiles).toHaveLength(2);
  });

  it('does not leave with the dossier in an export', async () => {
    await recordImportedFile('d', new File(['a'], 'a.zip'));
    const dossier = (await db.dossiers.get('d')) as Dossier;
    expect(exportService.exportToJSON(dossier, [], [])).not.toContain('importedFiles');
  });
});
