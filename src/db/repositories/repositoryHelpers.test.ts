import 'fake-indexeddb/auto';
import { describe, it, expect, beforeEach } from 'vitest';
import { db } from '../database';
import type { Element } from '../../types';
import { deleteDossierRowsNotIn, rehydrateDateRange, rehydrateTimestamps } from './repositoryHelpers';

const row = (id: string, dossierId: string) => ({ id, dossierId, label: id }) as unknown as Element;

describe('repositoryHelpers', () => {
  beforeEach(async () => {
    await db.elements.clear();
    await db.elements.bulkAdd([row('a', 'd1'), row('b', 'd1'), row('c', 'd1'), row('x', 'd2')]);
  });

  it('deletes the rows of the dossier that are not kept, only those', async () => {
    await deleteDossierRowsNotIn(db.elements, 'd1', ['b']);
    const ids = (await db.elements.toArray()).map((r) => r.id).sort();
    expect(ids).toEqual(['b', 'x']);
  });

  it('reads dates stored as strings back as dates, keeping the precision', () => {
    const range = rehydrateDateRange({ start: '2024-01-02T00:00:00.000Z', end: null, precision: 'day' } as never);
    expect(range?.start).toBeInstanceOf(Date);
    expect(range?.end).toBeNull();
    expect(range).toMatchObject({ precision: 'day' });
    expect(rehydrateDateRange(null)).toBeNull();

    const stamped = rehydrateTimestamps({ createdAt: '2024-01-01' as never, updatedAt: '2024-02-01' as never, name: 'n' });
    expect(stamped.updatedAt).toBeInstanceOf(Date);
    expect(stamped.name).toBe('n');
  });
});
