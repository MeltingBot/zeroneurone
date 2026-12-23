// api.storage: a dossier's tables read only (no writing method at all), rows
// rehydrated as the repositories give them, and the engine's queries.
import 'fake-indexeddb/auto';
import { describe, it, expect, beforeEach } from 'vitest';
import { storage } from '../db/storage';
import { element, link } from '../db/storage.contract';
import { pluginStorage } from './pluginStorage';
import type { DossierId } from '../types';

const D = 'd1' as DossierId;

describe('api.storage', () => {
  beforeEach(async () => {
    await storage().clear();
    await storage().insertByDossier({
      elements: [element('a', 'd1', { label: 'Garage Dupont', date: new Date('2024-05-01T00:00:00Z') }), element('b'), element('c'), element('z', 'd2')],
      links: [link('ab', 'a', 'b'), link('bc', 'b', 'c')],
      views: [{ id: 'v', dossierId: D, name: 'Vue' } as never],
    });
  });

  it("reads a dossier's tables only, with no way to write them", async () => {
    const d = pluginStorage.dossier(D);
    expect((await d.elements.all()).map((e) => e.id).sort()).toEqual(['a', 'b', 'c']);
    expect(await d.elements.get('z')).toBeUndefined();
    expect(await d.views.count()).toBe(1);
    expect(await d.links.ids()).toHaveLength(2);
    for (const table of Object.values(d)) {
      expect(Object.keys(table).sort()).toEqual(['all', 'count', 'get', 'getMany', 'ids']);
    }
  });

  it('gives elements and links with their dates as Date, as the repositories do', async () => {
    const a = await pluginStorage.dossier(D).elements.get('a');
    expect(a?.date).toBeInstanceOf(Date);
    expect(a?.createdAt).toBeInstanceOf(Date);
    expect((await pluginStorage.dossier(D).links.get('ab'))?.updatedAt).toBeInstanceOf(Date);
  });

  it('queries the dossier: neighbors, path, search', async () => {
    const q = pluginStorage.queries(D);
    expect((await q.neighbors('a', { depth: 2 })).sort()).toEqual(['b', 'c']);
    expect(await q.path('a', 'c')).toEqual(['a', 'b', 'c']);
    const found = await q.search('dupont');
    expect(found.map((e) => e.id)).toEqual(['a']);
    expect(found[0].date).toBeInstanceOf(Date);
  });
});
