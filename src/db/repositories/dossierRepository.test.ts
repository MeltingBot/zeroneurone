// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { db } from '../database';
import { dossierRepository } from './dossierRepository';
import { setStorage } from '../storage';
import { storageDb } from '../storageDatabase';

// Every table that stores rows scoped to a dossier.
const SCOPED_TABLES = [
  'elements',
  'links',
  'assets',
  'views',
  'reports',
  'canvasTabs',
  'pluginData',
  'savedQueries',
  'comments',
] as const;

async function seedDossier(dossierId: string) {
  await db.dossiers.add({ id: dossierId, name: `Case ${dossierId}` } as never);
  await db.elements.add({ id: `el-${dossierId}`, dossierId, label: 'E' } as never);
  await db.links.add({ id: `li-${dossierId}`, dossierId } as never);
  await db.assets.add({ id: `as-${dossierId}`, dossierId } as never);
  await db.views.add({ id: `vi-${dossierId}`, dossierId } as never);
  await db.reports.add({ id: `re-${dossierId}`, dossierId } as never);
  await db.canvasTabs.add({ id: `ct-${dossierId}`, dossierId } as never);
  await db.pluginData.add({ pluginId: 'p', investigationId: dossierId, dossierId, key: 'k', value: 1 } as never);
  await db.savedQueries.add({ id: `sq-${dossierId}`, dossierId, name: 'Q' } as never);
  await db.comments.add({ id: `co-${dossierId}`, dossierId, targetId: 't' } as never);
}

async function countFor(dossierId: string) {
  const counts: Record<string, number> = {};
  for (const table of SCOPED_TABLES) {
    counts[table] = await db.table(table).where({ dossierId }).count();
  }
  return counts;
}

describe('dossierRepository.delete', () => {
  beforeEach(async () => {
    if (!db.isOpen()) await db.open();
    await Promise.all([
      db.dossiers.clear(),
      ...SCOPED_TABLES.map((t) => db.table(t).clear()),
    ]);
  });

  afterEach(async () => {
    await Promise.all([
      db.dossiers.clear(),
      ...SCOPED_TABLES.map((t) => db.table(t).clear()),
    ]);
  });

  it('leaves no rows behind in any dossier-scoped table', async () => {
    await seedDossier('d1');
    // Guard: the fixture really populated every table we check.
    expect(Object.values(await countFor('d1')).every((n) => n === 1)).toBe(true);

    await dossierRepository.delete('d1');

    expect(await countFor('d1')).toEqual(
      Object.fromEntries(SCOPED_TABLES.map((t) => [t, 0]))
    );
    expect(await db.dossiers.get('d1')).toBeUndefined();
  });

  it('does not touch other dossiers', async () => {
    await seedDossier('d1');
    await seedDossier('d2');

    await dossierRepository.delete('d1');

    expect(await countFor('d2')).toEqual(
      Object.fromEntries(SCOPED_TABLES.map((t) => [t, 1]))
    );
    expect(await db.dossiers.get('d2')).toBeDefined();
  });

  it('covers savedQueries and comments, which the delete used to miss', async () => {
    await seedDossier('d1');

    await dossierRepository.delete('d1');

    expect(await db.savedQueries.where({ dossierId: 'd1' }).count()).toBe(0);
    expect(await db.comments.where({ dossierId: 'd1' }).count()).toBe(0);
  });
});

describe('dossierRepository.getStats', () => {
  afterEach(async () => {
    setStorage(null);
    await storageDb.storageBases.clear();
  });

  it('counts a dossier whose base another tab holds (BUSY) as it last closed', async () => {
    const busy = () => Promise.reject(Object.assign(new Error('BUSY'), { code: 'BUSY' }));
    const held = { dossier: () => ({ elements: { count: busy }, links: { count: busy } }) };
    setStorage(held as never);
    await storageDb.storageBases.put({ dossierId: 'held' as never, base: 'zn-held', last: { elements: 7, links: 3, lake: 12 } });
    expect(await dossierRepository.getStats('held' as never)).toEqual({ elementCount: 7, linkCount: 3, assetCount: 0, lakeCount: 12 });
    // Never closed: nothing known, the error stays
    await expect(dossierRepository.getStats('other' as never)).rejects.toMatchObject({ code: 'BUSY' });
  });

  it('counts a dossier whose base did not open (another error) as it last closed, not as 0', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const broken = () => Promise.reject(new Error('Encrypted dossier base, and no key for it'));
    setStorage({ dossier: () => ({ elements: { count: broken }, links: { count: broken } }) } as never);
    await storageDb.storageBases.put({ dossierId: 'shut' as never, base: 'zn-shut', last: { elements: 4, links: 2 } });
    expect(await dossierRepository.getStats('shut' as never)).toEqual({ elementCount: 4, linkCount: 2, assetCount: 0, lakeCount: 0 });
    await expect(dossierRepository.getStats('other' as never)).rejects.toThrow('no key');
  });
});
