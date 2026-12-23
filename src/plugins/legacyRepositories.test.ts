// The repositories as plugins call them (an id without its dossier): the row
// is found wherever it is, as Dexie found it before, not only in the open
// dossier. An import plugin writes into a dossier it creates, often with no dossier
// open, then attaches events with update(id, changes).
import 'fake-indexeddb/auto';
import { describe, it, expect, beforeEach, vi } from 'vitest';

const open = vi.hoisted(() => ({ id: null as string | null }));
vi.mock('../services/syncService', () => ({ syncService: { getDossierId: () => open.id } }));

import { db } from '../db/database';
import { storage } from '../db/storage';
import { pluginElementRepository as elements, pluginLinkRepository as links } from './legacyRepositories';
import type { DossierId } from '../types';

const A = 'dossier-a' as DossierId;
const B = 'dossier-b' as DossierId;

describe('plugin repositories (id without its dossier)', () => {
  beforeEach(async () => {
    await storage().clear();
    await db.dossiers.clear();
    await db.dossiers.bulkAdd([
      { id: A, name: 'A', createdAt: new Date(), updatedAt: new Date() },
      { id: B, name: 'B', createdAt: new Date(), updatedAt: new Date() },
    ] as never);
    open.id = null;
  });

  it('updates an element of a dossier that is not open, with no dossier open (import by a plugin)', async () => {
    const created = await elements.create(B, 'Téléphone', { x: 0, y: 0 });
    await elements.update(created.id, { events: [{ id: 'ev', label: 'Appel', date: new Date('2024-01-01') }] } as never);
    expect((await storage().dossier(B).elements.get(created.id))?.events).toHaveLength(1);
  });

  it('finds a row created elsewhere: in another dossier than the open one, in the Dexie tables', async () => {
    await storage().insertByDossier({ elements: [{ id: 'x', dossierId: B, label: 'Avant', tags: [], assetIds: [], childIds: [] } as never] });
    open.id = A;
    await elements.update('x', { label: 'Après' });
    await elements.addTag('x', 'suspect');
    const x = await elements.getById('x');
    expect(x?.label).toBe('Après');
    expect(x?.tags).toEqual(['suspect']);
    expect(x?.dossierId).toBe(B);
  });

  it('an id found nowhere reads nothing and writes nothing, as before', async () => {
    expect(await elements.getById('none')).toBeUndefined();
    await expect(elements.update('none', { label: 'x' })).resolves.toBeUndefined();
    expect(await links.getByElement('none')).toEqual([]);
    expect((await storage().totals()).elements).toBe(0);
  });

  it('links and many-row methods follow each row to its dossier', async () => {
    const a1 = await elements.create(A, 'a1', { x: 0, y: 0 });
    const a2 = await elements.create(A, 'a2', { x: 1, y: 0 });
    const b1 = await elements.create(B, 'b1', { x: 0, y: 0 });
    const lk = await links.create(A, a1.id, a2.id);
    expect((await links.getByElement(a1.id)).map((x) => x.id)).toEqual([lk.id]);
    await links.update(lk.id, { label: 'appelle' });
    expect((await links.getById(lk.id))?.label).toBe('appelle');
    await elements.updatePositions([{ id: a1.id, position: { x: 9, y: 9 } }, { id: b1.id, position: { x: 7, y: 7 } }]);
    expect((await storage().dossier(B).elements.get(b1.id))?.position).toEqual({ x: 7, y: 7 });
    await elements.deleteMany([a2.id, b1.id]);
    expect(await storage().dossier(A).elements.ids()).toEqual([a1.id]);
    expect(await storage().dossier(B).elements.count()).toBe(0);
  });
});
