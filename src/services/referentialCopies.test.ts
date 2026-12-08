// The copies of a referential's rows in a dossier's graph, as the registry keeps them (docs/datalake-commun-v1.md §3.2)
import 'fake-indexeddb/auto';
import { describe, it, expect, beforeEach } from 'vitest';
import { storageDb } from '../db/storageDatabase';
import { referentialRegistry } from '../db/storageSelect';
import { missingReferentials, recordCopies, reconcileCopies, referentialsOf } from './referentialCopies';
import type { DossierId, Property } from '../types';

const A = 'A' as DossierId;
const B = 'B' as DossierId;

/** A graph element copied from row `id` of the referential `ref` (or of the dossier's DataLake, ref null). */
const copy = (id: string, ref: string | null): { properties: Property[] } => ({
  properties: [{ key: 'DataLake', value: id, type: 'text' }, ...(ref ? [{ key: 'DataLakeRef', value: ref, type: 'text' as const }] : [])],
});

const entries = async (dossierId: DossierId) =>
  (await storageDb.referentialCopies.where('dossierId').equals(dossierId).toArray()).map((e) => [e.referentialId, e.rowId, e.alignedAt]).sort();
const attached = async (dossierId: DossierId) =>
  (await storageDb.dossierReferentials.where('dossierId').equals(dossierId).toArray()).map((a) => a.referentialId).sort();

describe('referential copies', () => {
  beforeEach(async () => {
    await referentialRegistry.clear();
    await storageDb.referentials.bulkPut([
      { id: 'r1', name: 'Un', base: 'znref-r1', encrypted: false, createdAt: 0 },
      { id: 'r2', name: 'Deux', base: 'znref-r2', encrypted: false, createdAt: 0 },
    ]);
  });

  it('records the copies made, to be checked once, and attaches the dossier at the first', async () => {
    await recordCopies(A, 'r1', ['x', 'y'], 100);
    // Aligned at 0: the row may have been read before a correction from another tab (§7)
    expect(await entries(A)).toEqual([['r1', 'x', 0], ['r1', 'y', 0]]);
    expect(await attached(A)).toEqual(['r1']);
    const first = await storageDb.dossierReferentials.get([A, 'r1']);
    await storageDb.referentialCopies.update([A, 'r1', 'y'], { alignedAt: 150 });
    // Copied again later: the entry to be checked anew, the attachment kept from the first copy
    await recordCopies(A, 'r1', ['y'], 200);
    expect(await entries(A)).toEqual([['r1', 'x', 0], ['r1', 'y', 0]]);
    expect(await storageDb.dossierReferentials.get([A, 'r1'])).toEqual(first);
    expect(await entries(B)).toEqual([]);
  });

  it('brings the tables in line with the graph when the dossier opens', async () => {
    await recordCopies(A, 'r1', ['x', 'gone'], 100);
    await recordCopies(A, 'r2', ['z'], 100);
    await recordCopies(B, 'r1', ['x'], 100);
    // x seen aligned since, in both dossiers: kept as it is
    await storageDb.referentialCopies.update([A, 'r1', 'x'], { alignedAt: 100 });
    await storageDb.referentialCopies.update([B, 'r1', 'x'], { alignedAt: 100 });
    // The graph: x of r1 still there, a copy of r1 arrived without an entry (a ZIP, Y.js), the copy of r2
    // undone, a copy of the dossier's own DataLake and one of an unknown referential
    const graph = [copy('x', 'r1'), copy('w', 'r1'), copy('x', null), copy('q', 'r9'), { properties: [] }];
    expect(await reconcileCopies(A, graph, 500)).toEqual({ added: 1, removed: 2, attached: 0, detached: 1 });
    expect(await entries(A)).toEqual([['r1', 'w', 0], ['r1', 'x', 100]]);
    // No copy of r2 left: no longer attached to it; none for the unknown one
    expect(await attached(A)).toEqual(['r1']);
    // Another dossier's untouched
    expect(await entries(B)).toEqual([['r1', 'x', 100]]);
    // Nothing more to change
    expect(await reconcileCopies(A, graph, 600)).toEqual({ added: 0, removed: 0, attached: 0, detached: 0 });
  });

  it('attaches a dossier holding copies it has no attachment for, and detaches one holding none', async () => {
    expect(await reconcileCopies(A, [copy('x', 'r2')], 700)).toEqual({ added: 1, removed: 0, attached: 1, detached: 0 });
    expect(await storageDb.dossierReferentials.get([A, 'r2'])).toEqual({ dossierId: A, referentialId: 'r2', attachedAt: 700 });
    expect(await reconcileCopies(A, [], 800)).toEqual({ added: 0, removed: 1, attached: 0, detached: 1 });
    expect(await attached(A)).toEqual([]);
  });

  it('names the referentials a graph holds copies of, and those this browser lacks, as a ZIP names them', async () => {
    const graph = [copy('x', 'r1'), copy('y', 'r9'), copy('z', 'r1'), copy('w', null), { properties: [] }];
    // From the graph, not from the attachments; one unknown here named by its id
    expect(await referentialsOf(graph)).toEqual([{ id: 'r1', name: 'Un' }, { id: 'r9', name: 'r9' }]);
    expect(await referentialsOf([copy('w', null)])).toEqual([]);
    // Imported: r1 is here, r9 is not (named as the ZIP names it, else by its id)
    expect(await missingReferentials(graph, [{ id: 'r9', name: 'Neuf' }, { id: 'r1', name: 'Un' }])).toEqual([{ id: 'r9', name: 'Neuf' }]);
    expect(await missingReferentials(graph)).toEqual([{ id: 'r9', name: 'r9' }]);
    expect(await missingReferentials([copy('x', 'r1')], [])).toEqual([]);
  });
});
