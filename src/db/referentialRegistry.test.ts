// The referentials' registry kept in storageDb (version 2): records, attachments to dossiers, copies.
import 'fake-indexeddb/auto';
import { describe, it, expect, beforeEach } from 'vitest';
import { storageDb } from './storageDatabase';
import { referentialRegistry } from './storageSelect';

async function seed() {
  await storageDb.referentials.bulkPut([
    { id: 'r1', name: 'Un', base: 'znref-r1', encrypted: false, createdAt: 0 },
    { id: 'r2', name: 'Deux', base: 'znref-r2', encrypted: false, createdAt: 0 },
  ]);
  await storageDb.dossierReferentials.bulkPut([
    { dossierId: 'A', referentialId: 'r1', attachedAt: 0 },
    { dossierId: 'A', referentialId: 'r2', attachedAt: 0 },
    { dossierId: 'B', referentialId: 'r1', attachedAt: 0 },
  ]);
  await storageDb.referentialCopies.bulkPut([
    { dossierId: 'A', referentialId: 'r1', rowId: 'x', alignedAt: 0 },
    { dossierId: 'B', referentialId: 'r1', rowId: 'x', alignedAt: 0 },
    { dossierId: 'A', referentialId: 'r2', rowId: 'y', alignedAt: 0 },
  ]);
}

describe('referential registry (storageDb)', () => {
  beforeEach(async () => {
    await referentialRegistry.clear();
    await seed();
  });

  it('lists the bases and moves one to its copy', async () => {
    expect((await referentialRegistry.all()).map((r) => r.id).sort()).toEqual(['r1', 'r2']);
    await referentialRegistry.setBase('r1', 'znref-r1-b', true);
    const r1 = await storageDb.referentials.get('r1');
    expect(r1).toMatchObject({ base: 'znref-r1-b', encrypted: true, name: 'Un' });
  });

  it('removing a referential removes its attachments and copies, in every dossier', async () => {
    await referentialRegistry.remove('r1');
    expect(await storageDb.referentials.get('r1')).toBeUndefined();
    expect((await storageDb.dossierReferentials.toArray()).map((a) => `${a.dossierId}:${a.referentialId}`)).toEqual(['A:r2']);
    expect((await storageDb.referentialCopies.toArray()).map((c) => `${c.dossierId}:${c.referentialId}`)).toEqual(['A:r2']);
  });

  it("forgetting a dossier removes its attachments and copies only; the referentials stay", async () => {
    await referentialRegistry.forgetDossier('A');
    expect(await storageDb.referentials.count()).toBe(2);
    expect((await storageDb.dossierReferentials.toArray()).map((a) => `${a.dossierId}:${a.referentialId}`)).toEqual(['B:r1']);
    expect((await storageDb.referentialCopies.toArray()).map((c) => `${c.dossierId}:${c.referentialId}`)).toEqual(['B:r1']);
  });

  it('clear empties the three tables', async () => {
    await referentialRegistry.clear();
    expect([await storageDb.referentials.count(), await storageDb.dossierReferentials.count(), await storageDb.referentialCopies.count()]).toEqual([0, 0, 0]);
  });
});
