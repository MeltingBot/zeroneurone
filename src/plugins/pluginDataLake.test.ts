// @vitest-environment jsdom
// api.datalake as plugins receive it: the contract version, and the members
// a community plugin gets from its permissions (pluginSandbox.ts).
import 'fake-indexeddb/auto';
import { describe, it, expect } from 'vitest';
import type { DataLakeAPI } from '../types/plugin-api';

// The first import of pluginAPI loads most of the app: slow under a full run
describe('api.datalake for plugins', { timeout: 60_000 }, () => {
  it('announces contract version 10', async () => {
    const { pluginAPI } = await import('./pluginAPI');
    expect(pluginAPI.features.datalake).toBe(12);
    expect(pluginAPI.datalake.version).toBe(12);
    expect(pluginAPI.datalake.originProperty).toBe('DataLake');
    expect(pluginAPI.datalake.originOf({ properties: [{ key: 'DataLake', value: 'origin:x', type: 'text' }] })).toBe('origin:x');
    expect(pluginAPI.datalake.originOf({ properties: [] })).toBeNull();
    // The published contract (plugin-api.d.ts) is what the host gives
    const published: DataLakeAPI = pluginAPI.datalake;
    expect(published.version).toBe(12);
    // Contract 7: where a copy comes from, its referential included
    expect(pluginAPI.datalake.copyOrigin({ properties: [{ key: 'DataLake', value: 'r1', type: 'text' }] })).toEqual({ id: 'r1', referential: null });
    expect(pluginAPI.datalake.copyOrigin({ properties: [{ key: 'DataLake', value: 'r1', type: 'text' }, { key: 'DataLakeRef', value: 'ref1', type: 'text' }] })).toEqual({ id: 'r1', referential: 'ref1' });
    expect(pluginAPI.datalake.copyOrigin({ properties: [] })).toBeNull();
  });

  it('referentials: those attached to the dossier only; a referential not attached is refused', async () => {
    const { pluginAPI } = await import('./pluginAPI');
    const { storageDb } = await import('../db/storageDatabase');
    const { DataLakeReferentialError } = await import('./pluginDataLake');
    expect(await pluginAPI.datalake.referentials('d-none')).toEqual([]);
    await expect(pluginAPI.datalake.referential('d-none', 'ref-x').search('a')).rejects.toBeInstanceOf(DataLakeReferentialError);
    await expect(pluginAPI.datalake.referential('d-none', 'ref-x').query('op = "FREE"')).rejects.toBeInstanceOf(DataLakeReferentialError);
    // Attached, but no longer in the registry: not listed, not read
    await storageDb.dossierReferentials.put({ dossierId: 'd-gone' as never, referentialId: 'ref-gone', attachedAt: 1 });
    expect(await pluginAPI.datalake.referentials('d-gone')).toEqual([]);
    await expect(pluginAPI.datalake.referential('d-gone', 'ref-gone').count()).rejects.toBeInstanceOf(DataLakeReferentialError);
    // A referential's key passed where a dossier is expected: refused, by every read of contract 6
    await expect(pluginAPI.datalake.count('ref:ref-gone')).rejects.toBeInstanceOf(TypeError);
    await expect(pluginAPI.datalake.search('ref:ref-gone', 'a')).rejects.toBeInstanceOf(TypeError);
    await expect(pluginAPI.datalake.query('ref:ref-gone', 'op = "FREE"')).rejects.toBeInstanceOf(TypeError);
  });

  it('query: a text that is not ZNQuery is said invalid, a dossier without DataLake finds nothing', async () => {
    const { pluginAPI } = await import('./pluginAPI');
    expect(await pluginAPI.datalake.query('nowhere', 'op = ')).toMatchObject({ status: 'invalid' });
    expect(await pluginAPI.datalake.query('nowhere', 'op = "FREE"')).toEqual({ status: 'done', kind: 'elements', rows: [], total: 0, next: null });
    expect(await pluginAPI.datalake.get('nowhere', ['a', 'b'])).toEqual([null, null]);
    expect(await pluginAPI.datalake.contacts('nowhere', 'a', { limit: 10 })).toEqual({ contacts: [], total: 0 });
  });

  it('is whole for a trusted plugin and with datalake:write, read only with datalake:read, absent otherwise', async () => {
    const { createScopedPluginAPI } = await import('./pluginAPI');
    const { buildSandboxedAPI } = await import('./pluginSandbox');
    const scoped = createScopedPluginAPI('p');
    expect(buildSandboxedAPI(scoped, 'trusted', []).datalake).toBe(scoped.datalake);
    expect(buildSandboxedAPI(scoped, 'community', ['datalake:write']).datalake).toBe(scoped.datalake);

    const read = buildSandboxedAPI(scoped, 'community', ['datalake:read']).datalake as unknown as Record<string, unknown>;
    expect(read.linksBetween).toBe(scoped.datalake.linksBetween);
    expect(read.search).toBe(scoped.datalake.search);
    expect(read.available).toBe(scoped.datalake.available);
    for (const member of ['get', 'contacts', 'query', 'referentials', 'referential', 'copyOrigin', 'show', 'linksAmong', 'scope', 'onScopeChange'] as const) expect(read[member]).toBe(scoped.datalake[member]);
    expect(read.version).toBe(12);
    for (const member of ['write', 'remove', 'promote']) expect(read).not.toHaveProperty(member);

    expect(buildSandboxedAPI(scoped, 'community', ['stores:dossier:read']).datalake).toBeUndefined();
    // The capability is announced to every plugin: it tests it, then finds the member or not
    expect(buildSandboxedAPI(scoped, 'community', []).features.datalake).toBe(12);
  });

  it('is given to a plugin of a v1 manifest (all permissions) and to a trusted one', async () => {
    const { resolvePermissions } = await import('../services/pluginLoaderService');
    for (const [entry, v2] of [[{ id: 'p', file: 'p.js' }, false], [{ id: 'p', file: 'p.js', trust: 'trusted' }, true]] as const) {
      const { permissions } = resolvePermissions(entry as never, v2);
      expect(permissions).toEqual(expect.arrayContaining(['datalake:read', 'datalake:write']));
    }
  });

  it('the slot datalake:rowActions: taken with datalake:read or datalake:write, ignored without', async () => {
    const { createScopedPluginAPI } = await import('./pluginAPI');
    const { buildSandboxedAPI } = await import('./pluginSandbox');
    const { getPlugins, clearAllPlugins } = await import('./pluginRegistry');
    clearAllPlugins();
    const action = (id: string) => ({ id, label: id, icon: 'ExternalLink', run: () => {} });
    const errors: unknown[] = [];
    const error = console.error;
    console.error = (...args: unknown[]) => errors.push(args);
    try {
      buildSandboxedAPI(createScopedPluginAPI('none'), 'community', ['slots:ui']).registerPlugin('datalake:rowActions', action('none'));
      expect(getPlugins('datalake:rowActions')).toHaveLength(0);
      expect(errors).toHaveLength(1);
      buildSandboxedAPI(createScopedPluginAPI('reader'), 'community', ['datalake:read']).registerPlugin('datalake:rowActions', action('reader'));
      buildSandboxedAPI(createScopedPluginAPI('writer'), 'community', ['datalake:write']).registerPlugins('datalake:rowActions', [action('writer')]);
      buildSandboxedAPI(createScopedPluginAPI('trusted'), 'trusted', []).registerPlugin('datalake:rowActions', action('trusted'));
      expect(getPlugins('datalake:rowActions').map((a) => a.id)).toEqual(['reader', 'writer', 'trusted']);
    } finally {
      console.error = error;
      clearAllPlugins();
    }
  });

  it('an action is offered where appliesTo says so, a failing one left out, its failure kept from ZN', async () => {
    const { actionsFor, runRowAction, actionRowOfLink } = await import('../services/dataLakeRowActions');
    const row = actionRowOfLink({
      id: 'l1', fromId: 'a', toId: 'b', type: 'message', label: 'Canal · reçu', at: new Date(5), properties: { texte: 'x' }, source: null, notes: null, scope: 'p:import',
    });
    expect(row).toEqual({ id: 'l1', fromId: 'a', toId: 'b', at: 5, type: 'message', label: 'Canal · reçu', properties: { texte: 'x' }, scope: 'p:import' });
    const seen: unknown[] = [];
    const ctx = { dossierId: 'd', rowType: 'link' as const };
    const mine = { id: 'mine', label: 'm', icon: 'X', appliesTo: (r: { scope?: string }) => r.scope?.startsWith('p:') === true, run: (r: unknown, c: unknown) => { seen.push([r, c]); } };
    const other = { id: 'other', label: 'o', icon: 'X', appliesTo: (r: { scope?: string }) => r.scope === 'q', run: () => {} };
    const broken = { id: 'broken', label: 'b', icon: 'X', appliesTo: () => { throw new Error('no'); }, run: () => {} };
    const always = { id: 'always', label: 'a', icon: 'X', run: () => { throw new Error('fails'); } };
    const warn = console.warn;
    console.warn = () => {};
    try {
      const offered = actionsFor([mine, other, broken, always] as never, row, ctx);
      expect(offered.map((a) => a.id)).toEqual(['mine', 'always']);
      runRowAction(offered[0]!, row, ctx);
      expect(seen).toEqual([[row, ctx]]);
      expect(() => runRowAction(offered[1]!, row, ctx)).not.toThrow();
    } finally {
      console.warn = warn;
    }
  });
});

describe('api.datalake.locate (contract 4)', () => {
  it('does nothing and says so when the DataLake is not the view shown; centres the view on a place when it is', async () => {
    const [{ pluginDataLake }, { useDossierStore }, { useTabStore }, { useImportedFocus }] = await Promise.all([
      import('./pluginDataLake'), import('../stores/dossierStore'), import('../stores/tabStore'), import('../services/importedFocus'),
    ]);
    useDossierStore.setState({ currentDossier: { id: 'd1' } as never });
    useTabStore.setState({ dataLake: null });
    expect(await pluginDataLake.locate('d1', { point: { lat: 48.85, lng: 2.35 } })).toBe(false);
    expect(useImportedFocus.getState().flyToPoint).toBeNull();
    useTabStore.setState({ dataLake: { kind: 'dossier' } });
    expect(await pluginDataLake.locate('other', { point: { lat: 48.85, lng: 2.35 } })).toBe(false);
    expect(await pluginDataLake.locate('d1', { point: { lat: 48.85, lng: 2.35 } })).toBe(true);
    expect(useImportedFocus.getState().flyToPoint).toEqual({ lat: 48.85, lng: 2.35 });
    useTabStore.setState({ dataLake: null });
  });
});
