// Node environment, not jsdom: under jsdom tweetnacl rejects the bytes of another realm.
// Saved queries written in clear in a base encrypted before 2.99.2: encrypted once after unlocking
// (encryptLateTables), read back the same.
import 'fake-indexeddb/auto';
import { describe, it, expect, vi } from 'vitest';

vi.mock('../syncService', () => ({ syncService: { setAtRestDek: vi.fn() } }));
vi.mock('../../plugins/pluginAPI', () => ({ runBeforeDisableHooks: vi.fn().mockResolvedValue(undefined) }));

import { db } from '../../db/database';
import { encryptLateTables } from './migrationService';

const DEK = new Uint8Array(32).fill(3);

const raw = (store: string) =>
  new Promise<Record<string, unknown>[]>((resolve, reject) => {
    const req = db.backendDB().transaction(store, 'readonly').objectStore(store).getAll();
    req.onsuccess = () => resolve(req.result as Record<string, unknown>[]);
    req.onerror = () => reject(req.error);
  });

describe('encryptLateTables', () => {
  it('encrypts the saved queries left in clear, once, and reads them back the same', async () => {
    await db.open();
    const query = { id: 'q1', dossierId: 'd1', name: 'Appels de nuit', queryText: 'type = "appel"', ast: { op: 'eq' }, createdAt: new Date('2026-01-02T03:04:05Z') };
    await db.savedQueries.put(query as never);

    db.applyEncryption(DEK);
    await encryptLateTables();

    const [stored] = await raw('savedQueries');
    // The key and the indexes stay readable, the rest is encrypted
    expect(stored.id).toBe('q1');
    expect(stored.dossierId).toBe('d1');
    expect(String(stored.name)).toMatch(/^__zn_enc__:/);
    expect(String(stored.queryText)).toMatch(/^__zn_enc__:/);
    expect(JSON.stringify(stored)).not.toContain('Appels de nuit');
    const read = await db.savedQueries.get('q1');
    expect(read).toMatchObject({ name: 'Appels de nuit', queryText: 'type = "appel"', ast: { op: 'eq' } });

    // Nothing left in clear: not rewritten again
    const put = vi.spyOn(db.savedQueries, 'bulkPut');
    await encryptLateTables();
    expect(put).not.toHaveBeenCalled();
  });
});
