// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { db } from '../db/database';
import { pluginAPI } from './pluginAPI';

/**
 * The Dexie instance plugins receive: a dossier's own tables are in its
 * NeuroneDB base, a plugin reading them here is told so, once per table.
 */
describe('api.db', () => {
  afterEach(() => vi.restoreAllMocks());

  it('warns once per dossier table, not for the shared tables, and stays the same Dexie', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const api = pluginAPI.db;

    expect(api.assets).toBe(db.assets);
    expect(api.pluginData).toBe(db.pluginData);
    expect(warn).not.toHaveBeenCalled();

    expect(api.elements).toBe(db.elements);
    void api.elements;
    expect(api.links).toBe(db.links);
    expect(warn).toHaveBeenCalledTimes(2);
    expect(String(warn.mock.calls[0][0])).toContain('api.db.elements');

    // Its methods still work, bound to the real instance
    expect(await api.transaction('r', api.dossiers, () => api.dossiers.count())).toBe(0);
  });
});
