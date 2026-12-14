// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import { importService } from './importService';
import { db } from '../db/database';

/** A ZN archive keeps the creation and modification dates of its elements and links. */

const element = (id: string, extra: Record<string, unknown> = {}) => ({
  id, label: id, notes: '', tags: [], properties: [], confidence: null, source: '', date: null, dateRange: null,
  position: { x: 0, y: 0 }, geo: null, events: [], visual: { color: '#fff', shape: 'circle' }, assetIds: [],
  isGroup: false, parentGroupId: null, childIds: [], ...extra,
});

const archive = (elements: unknown[], links: unknown[] = []) => JSON.stringify({
  version: '1.2.0', exportedAt: '2026-12-10T10:00:00.000Z',
  dossier: { id: 'old', name: 'Affaire', createdAt: '2024-02-01T10:00:00.000Z', updatedAt: '2024-06-02T10:00:00.000Z' },
  elements, links,
});

const addDossier = (id: string) => db.dossiers.add({
  id, name: id, description: '', createdAt: new Date(), updatedAt: new Date(),
} as never);

describe('ZN archive import — creation and modification dates', () => {
  beforeEach(async () => {
    await db.elements.clear();
    await db.links.clear();
    await db.dossiers.clear();
  });

  it('keeps the dates of elements and links', async () => {
    const result = await importService.importFromJSON(archive(
      [
        element('a', { createdAt: '2024-03-01T08:00:00.000Z', updatedAt: '2024-05-02T09:30:00.000Z' }),
        element('b', { createdAt: '2024-03-01T08:05:00.000Z', updatedAt: '2024-03-01T08:05:00.000Z' }),
      ],
      [{
        id: 'l', fromId: 'a', toId: 'b', label: 'x', notes: '', tags: [], properties: [], directed: true,
        confidence: null, source: '', date: null, dateRange: null, visual: { color: '#000', style: 'solid' },
        createdAt: '2024-04-01T12:00:00.000Z', updatedAt: '2024-06-01T12:00:00.000Z',
      }],
    ), 'd1');
    expect(result.success).toBe(true);
    const a = (await db.elements.toArray()).find((e) => e.label === 'a')!;
    expect(a.createdAt.toISOString()).toBe('2024-03-01T08:00:00.000Z');
    expect(a.updatedAt.toISOString()).toBe('2024-05-02T09:30:00.000Z');
    const [link] = await db.links.toArray();
    expect(link.createdAt.toISOString()).toBe('2024-04-01T12:00:00.000Z');
    expect(link.updatedAt.toISOString()).toBe('2024-06-01T12:00:00.000Z');
  });

  it('dates an element without readable dates at the import', async () => {
    const before = Date.now();
    await importService.importFromJSON(archive([element('a', { createdAt: 'n/a' })]), 'd1');
    const [a] = await db.elements.toArray();
    expect(a.createdAt.getTime()).toBeGreaterThanOrEqual(before);
    expect(a.updatedAt.getTime()).toBeGreaterThanOrEqual(before);
  });

  it('gives a dossier created for the import the dates of the archive', async () => {
    await addDossier('d1');
    await importService.importFromJSON(archive([element('a')]), 'd1');
    const dossier = (await db.dossiers.get('d1'))!;
    expect(dossier.createdAt.toISOString()).toBe('2024-02-01T10:00:00.000Z');
    expect(dossier.updatedAt.toISOString()).toBe('2024-06-02T10:00:00.000Z');
  });

  it('leaves the dates of a dossier that already had elements', async () => {
    await addDossier('d1');
    await db.elements.add({ ...element('x'), dossierId: 'd1', createdAt: new Date(), updatedAt: new Date() } as never);
    const before = Date.now();
    await importService.importFromJSON(archive([element('a')]), 'd1');
    const dossier = (await db.dossiers.get('d1'))!;
    expect(dossier.createdAt.getTime()).toBeGreaterThanOrEqual(before - 5000);
    expect(dossier.updatedAt.getTime()).toBeGreaterThanOrEqual(before);
  });
});
