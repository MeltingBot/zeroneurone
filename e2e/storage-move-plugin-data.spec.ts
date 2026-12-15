import { test, expect, type Page } from './fixtures/test';
import { setupCleanEnvironment, waitForAppLoad } from './fixtures/test-utils';

/**
 * The move to NeuroneDB and what it does not carry. Plugin data stays in the
 * Dexie table `pluginData`, read by dossier: a move neither copies nor removes
 * it, and the keys a plugin shares through the dossier's Y.Doc are still
 * there once the moved dossier is opened again. And a profile last used by an
 * old ZN (the Dexie schema of version 7, before dossiers were named so) is
 * brought up to date, then moved, without losing a row.
 */

const PASSWORD = 'MotDePasse123!';
const PLUGIN = 'zz-plugin';

type Values = { note: unknown; shared: unknown; global: unknown; other: unknown };

/** What the plugin reads, through the plugin API, for the moved dossier, the global key and another dossier. */
async function pluginValues(page: Page, moved: string, other: string): Promise<Values> {
  return page.evaluate(async ({ moved, other, plugin }) => {
    const { pluginAPI } = await import(new URL('/src/plugins/pluginAPI.ts', location.href).href);
    const data = pluginAPI.pluginData;
    return {
      note: await data.get(plugin, moved, 'note'),
      shared: await data.get(plugin, moved, 'shared:x'),
      global: await data.getGlobal(plugin, 'g'),
      other: await data.get(plugin, other, 'note'),
    };
  }, { moved, other, plugin: PLUGIN });
}

/** The plugin declares its shared keys, as it does at its registration (a reload forgets them). */
async function declareShared(page: Page) {
  await page.evaluate(async (plugin) => {
    const { pluginAPI } = await import(new URL('/src/plugins/pluginAPI.ts', location.href).href);
    pluginAPI.pluginData.shareKeys(plugin, ['shared:']);
  }, PLUGIN);
}

/** The shared entry of the open dossier's Y.Doc, as its JSON value. */
async function sharedInYDoc(page: Page): Promise<string | null> {
  return page.evaluate(async (plugin) => {
    const { syncService } = await import(new URL('/src/services/syncService.ts', location.href).href);
    const entry = syncService.getYDoc()?.getMap('pluginData').get(`${plugin}|shared:x`) as { value?: string } | undefined;
    return entry?.value ?? null;
  }, PLUGIN);
}

async function showList(page: Page) {
  const list = page.locator('[data-testid="view-dossiers-link"]');
  if (await list.isVisible().catch(() => false)) await list.click();
}

async function openDossier(page: Page, id: string) {
  await showList(page);
  await page.getByTestId(`dossier-card-${id}`).click();
  await page.locator('.react-flow__pane').waitFor({ state: 'visible' });
}

/** The base recorded for a dossier, or null while Dexie holds it. */
async function baseOf(page: Page, id: string): Promise<string | null> {
  return page.evaluate((id) => new Promise<string | null>((resolve) => {
    const open = indexedDB.open('zeroneurone-storage');
    open.onupgradeneeded = () => open.transaction?.abort();
    open.onerror = () => resolve(null);
    open.onsuccess = () => {
      const get = open.result.transaction('storageBases').objectStore('storageBases').get(id);
      get.onsuccess = () => { resolve((get.result as { base?: string } | undefined)?.base ?? null); open.result.close(); };
      get.onerror = () => { resolve(null); open.result.close(); };
    };
  }), id);
}

test('plugin data stays with a moved dossier: private, shared and global keys, encryption on and off, gone with the dossier', async ({ page }) => {
  test.setTimeout(180_000);
  await setupCleanEnvironment(page);

  // An installation from before: two dossiers in Dexie, never asked; the plugin's keys written through its API
  const [moved, other] = await page.evaluate(async (plugin) => {
    localStorage.removeItem('zn:storage:moveConsent');
    const { db } = await import(new URL('/src/db/database.ts', location.href).href);
    const { pluginAPI } = await import(new URL('/src/plugins/pluginAPI.ts', location.href).href);
    const now = new Date();
    const ids = [crypto.randomUUID(), crypto.randomUUID()];
    for (const [i, id] of ids.entries()) {
      await db.dossiers.add({ id, name: i === 0 ? 'Passé' : 'Resté', description: '', createdAt: now, updatedAt: now } as never);
      await db.elements.add({
        id: crypto.randomUUID(), dossierId: id, label: `Élément ${i}`, notes: '', tags: [], properties: [], confidence: null,
        source: '', date: null, dateRange: null, position: { x: 0, y: 0 }, isPositionLocked: false, geo: null, events: [],
        visual: { color: '#ffffff', borderColor: '#333333', shape: 'rectangle', size: 'medium', icon: null, image: null },
        assetIds: [], parentGroupId: null, isGroup: false, isAnnotation: false, childIds: [], createdAt: now, updatedAt: now,
      } as never);
    }
    const data = pluginAPI.pluginData;
    data.shareKeys(plugin, ['shared:']);
    await data.set(plugin, ids[0], 'note', { n: 1 });
    await data.set(plugin, ids[0], 'shared:x', 'v1');
    await data.setGlobal(plugin, 'g', 42);
    await data.set(plugin, ids[1], 'note', 'autre');
    return ids;
  }, PLUGIN);
  const expected: Values = { note: { n: 1 }, shared: 'v1', global: 42, other: 'autre' };

  await page.reload();
  await waitForAppLoad(page);
  await page.getByTestId('storage-move-later').click();

  // Opened while still in Dexie: the shared key goes into the dossier's Y.Doc
  await declareShared(page);
  await openDossier(page, moved);
  await expect.poll(() => sharedInYDoc(page)).toBe('"v1"');
  expect(await pluginValues(page, moved, other)).toEqual(expected);

  // Moved alone, from its card: its plugin data neither copied nor removed
  await page.goto('/');
  await waitForAppLoad(page);
  await showList(page);
  await page.getByTestId(`dossier-card-${moved}`).getByTestId('card-menu').click();
  await page.getByTestId('move-storage-action').click();
  await page.getByTestId('storage-move-confirm').click();
  await expect(page.getByTestId('storage-move-done')).toBeVisible({ timeout: 30_000 });
  await page.getByTestId('storage-move-close').click();
  expect(await baseOf(page, moved)).toBe(`zn-${moved}`);
  expect(await baseOf(page, other)).toBeNull();
  expect(await pluginValues(page, moved, other)).toEqual(expected);

  // Reloaded, then opened from its base: the shared key still in the Y.Doc and in Dexie
  await page.reload();
  await waitForAppLoad(page);
  await declareShared(page);
  await openDossier(page, moved);
  await page.waitForTimeout(1500);
  expect(await sharedInYDoc(page)).toBe('"v1"');
  expect(await pluginValues(page, moved, other)).toEqual(expected);

  // Encryption on: the same values, read through the key
  await page.goto('/');
  await waitForAppLoad(page);
  await page.click('[data-testid="encryption-settings-button"]');
  await page.click('[data-testid="enable-encryption-button"]');
  await page.fill('[data-testid="enable-password-input"]', PASSWORD);
  await page.fill('[data-testid="enable-password-confirm-input"]', PASSWORD);
  const reloadedOn = page.waitForEvent('load', { timeout: 30_000 });
  await page.click('[data-testid="enable-confirm-button"]');
  await reloadedOn;
  await page.waitForSelector('[data-testid="unlock-password-input"]', { timeout: 30_000 });
  await page.fill('[data-testid="unlock-password-input"]', PASSWORD);
  await page.click('[data-testid="unlock-submit-button"]');
  await waitForAppLoad(page);
  expect(await pluginValues(page, moved, other)).toEqual(expected);

  // Off again: the same values
  await page.click('[data-testid="encryption-settings-button"]');
  await page.click('[data-testid="disable-encryption-button"]');
  await page.fill('[data-testid="disable-password-input"]', PASSWORD);
  const reloadedOff = page.waitForEvent('load', { timeout: 30_000 });
  await page.click('[data-testid="disable-confirm-button"]');
  await reloadedOff;
  await waitForAppLoad(page);
  expect(await pluginValues(page, moved, other)).toEqual(expected);

  // The moved dossier deleted: its keys go, the global one and the other dossier's stay
  const deleted = await page.evaluate(async (id) => {
    const { useDossierStore } = await import(new URL('/src/stores/dossierStore.ts', location.href).href);
    const receipt = await useDossierStore.getState().deleteDossier(id);
    return receipt.ok;
  }, moved);
  expect(deleted).toBe(true);
  expect(await pluginValues(page, moved, other)).toEqual({ note: undefined, shared: undefined, global: 42, other: 'autre' });
});

test('a profile of an old ZN (Dexie schema 7) is brought up to date, then moved without losing a row', async ({ page }) => {
  test.setTimeout(120_000);
  await setupCleanEnvironment(page);

  // The IndexedDB version of the current schema: Dexie's version times a factor, the same for every version
  const current = await page.evaluate(async () => {
    const { db } = await import(new URL('/src/db/database.ts', location.href).href);
    return { verno: db.verno as number, idb: db.backendDB().version as number };
  });
  expect(current.idb % current.verno).toBe(0);
  const v7 = (current.idb / current.verno) * 7;

  // Out of the app (a static file of the same origin): the database written again as ZN wrote it at schema 7
  await page.goto('/THIRD_PARTY_LICENSES.txt');
  const ids = await page.evaluate(async (version) => {
    localStorage.removeItem('zn:storage:moveConsent');
    await new Promise<void>((resolve, reject) => {
      const del = indexedDB.deleteDatabase('zeroneurone');
      del.onsuccess = () => resolve();
      del.onerror = () => reject(del.error);
      del.onblocked = () => reject(new Error('blocked'));
    });
    const stores: Record<string, { key: string | string[]; indexes: (string | [string, string[]])[] }> = {
      investigations: { key: 'id', indexes: ['createdAt', 'updatedAt', 'isFavorite'] },
      elements: { key: 'id', indexes: ['investigationId', 'parentGroupId', 'createdAt', 'updatedAt'] },
      links: { key: 'id', indexes: ['investigationId', 'fromId', 'toId', 'createdAt', 'updatedAt'] },
      assets: { key: 'id', indexes: ['investigationId', 'hash', 'createdAt', ['[investigationId+hash]', ['investigationId', 'hash']]] },
      views: { key: 'id', indexes: ['investigationId', 'createdAt'] },
      reports: { key: 'id', indexes: ['investigationId', 'createdAt', 'updatedAt'] },
      tagSets: { key: 'id', indexes: [] },
      canvasTabs: { key: 'id', indexes: ['investigationId', 'order'] },
      pluginData: { key: ['pluginId', 'investigationId', 'key'], indexes: ['pluginId', 'investigationId'] },
      _encryptionMeta: { key: 'id', indexes: [] },
    };
    const now = new Date('2026-01-15T10:00:00Z');
    const a = crypto.randomUUID();
    const b = crypto.randomUUID();
    const [e1, e2, e3] = [crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID()];
    const visual = { color: '#ffffff', borderColor: '#333333', shape: 'rectangle', size: 'medium', icon: null, image: null };
    const settings = { defaultElementVisual: {}, defaultLinkVisual: {}, suggestedProperties: [], existingTags: ['personne'], tagPropertyAssociations: {} };
    const investigation = (id: string, name: string) => ({
      id, name, description: '', startDate: null, creator: '', tags: [], properties: [], createdAt: now, updatedAt: now,
      viewport: { x: 0, y: 0, zoom: 1 }, settings, isFavorite: false,
    });
    const rows: Record<string, unknown[]> = {
      investigations: [investigation(a, 'Vieux dossier'), investigation(b, 'Jamais rouvert')],
      elements: [
        {
          id: e1, investigationId: a, label: 'Lieu', notes: 'une note', tags: ['personne'], properties: [{ key: 'ville', value: 'Paris', type: 'text' }],
          confidence: 80, source: 'source', date: now, dateRange: null, position: { x: 0, y: 0 }, isPositionLocked: false,
          geo: { lat: 48.85, lng: 2.35 }, events: [], visual, assetIds: [], parentGroupId: null, isGroup: false,
          isAnnotation: false, childIds: [], createdAt: now, updatedAt: now,
        },
        // Older still: the fields added later are missing
        {
          id: e2, investigationId: a, label: 'Ancien', notes: '', tags: [], properties: [], confidence: null, source: '',
          date: null, dateRange: null, position: { x: 300, y: 0 }, geo: null, visual, assetIds: [], parentGroupId: null,
          isGroup: false, createdAt: now, updatedAt: now,
        },
        {
          id: e3, investigationId: b, label: 'Seul', notes: '', tags: [], properties: [], confidence: null, source: '',
          date: null, dateRange: null, position: { x: 0, y: 0 }, isPositionLocked: false, geo: null, events: [], visual,
          assetIds: [], parentGroupId: null, isGroup: false, isAnnotation: false, childIds: [], createdAt: now, updatedAt: now,
        },
      ],
      links: [{
        id: crypto.randomUUID(), investigationId: a, fromId: e1, toId: e2, sourceHandle: null, targetHandle: null,
        label: 'connaît', notes: '', tags: [], properties: [], directed: true, direction: 'forward', confidence: null, source: '',
        date: null, dateRange: null, visual: { color: '#6b7280', style: 'solid', thickness: 2 }, curveOffset: { x: 0, y: 0 },
        createdAt: now, updatedAt: now,
      }],
      views: [{
        id: crypto.randomUUID(), investigationId: a, name: 'Vue', viewport: { x: 0, y: 0, zoom: 1 }, filters: {},
        hiddenElementIds: [], displayMode: 'canvas', createdAt: now, updatedAt: now,
      }],
      reports: [{
        id: crypto.randomUUID(), investigationId: a, title: 'Rapport',
        sections: [{ id: crypto.randomUUID(), title: 'Partie', order: 0, content: 'texte', elementIds: [e1], graphSnapshot: null }],
        createdAt: now, updatedAt: now,
      }],
      canvasTabs: [{
        id: crypto.randomUUID(), investigationId: a, name: 'Onglet', order: 0, memberElementIds: [e2], excludedElementIds: [],
        viewport: { x: 0, y: 0, zoom: 1 }, createdAt: now, updatedAt: now,
      }],
      pluginData: [
        { pluginId: 'zz-plugin', investigationId: a, key: 'note', value: { n: 1 } },
        { pluginId: 'zz-plugin', investigationId: '__global__', key: 'g', value: 42 },
      ],
    };
    await new Promise<void>((resolve, reject) => {
      const open = indexedDB.open('zeroneurone', version);
      open.onupgradeneeded = () => {
        for (const [name, { key, indexes }] of Object.entries(stores)) {
          const store = open.result.createObjectStore(name, { keyPath: key });
          for (const index of indexes) {
            if (typeof index === 'string') store.createIndex(index, index);
            else store.createIndex(index[0], index[1]);
          }
        }
      };
      open.onsuccess = () => {
        const tx = open.result.transaction(Object.keys(rows), 'readwrite');
        for (const [name, list] of Object.entries(rows)) for (const row of list) tx.objectStore(name).add(row);
        tx.oncomplete = () => { open.result.close(); resolve(); };
        tx.onerror = () => reject(tx.error);
      };
      open.onerror = () => reject(open.error);
    });
    return { a, b, e1, e2, e3 };
  }, v7);

  // Opened by this ZN: the schema brought up to date, then both dossiers moved on the agreement
  await page.goto('/');
  await waitForAppLoad(page);
  const modal = page.getByTestId('storage-move');
  await expect(modal).toBeVisible();
  await expect(modal).toContainText(/2 (dossier|dossiers)/);
  await page.getByTestId('storage-move-confirm').click();
  await expect(page.getByTestId('storage-move-done')).toBeVisible({ timeout: 30_000 });
  await page.getByTestId('storage-move-close').click();
  expect(await baseOf(page, ids.a)).toBe(`zn-${ids.a}`);
  expect(await baseOf(page, ids.b)).toBe(`zn-${ids.b}`);

  const stored = await page.evaluate(async ({ a, b }) => {
    const { db } = await import(new URL('/src/db/database.ts', location.href).href);
    const { storage } = await import(new URL('/src/db/storage.ts', location.href).href);
    const { pluginAPI } = await import(new URL('/src/plugins/pluginAPI.ts', location.href).href);
    const sorted = <T extends { label?: string }>(list: T[]) => [...list].sort((x, y) => (x.label ?? '').localeCompare(y.label ?? ''));
    const of = async (id: string) => {
      const d = storage().dossier(id);
      return {
        elements: sorted(await d.elements.all()).map((e: Record<string, unknown>) => ({
          label: e.label, dossierId: e.dossierId, investigationId: e.investigationId, geo: e.geo, position: e.position,
          tags: e.tags, properties: e.properties, confidence: e.confidence, notes: e.notes,
        })),
        links: (await d.links.all()).map((l: Record<string, unknown>) => ({ label: l.label, dossierId: l.dossierId })),
        views: (await d.views.all()).map((v: Record<string, unknown>) => v.name),
        reports: (await d.reports.all()).map((r: Record<string, unknown>) => ({ title: r.title, sections: (r.sections as unknown[]).length })),
        tabs: (await d.canvasTabs.all()).map((t: Record<string, unknown>) => ({ name: t.name, members: (t.memberElementIds as unknown[]).length })),
      };
    };
    return {
      dossiers: (await db.dossiers.toArray()).map((d: { name: string }) => d.name).sort(),
      dexieElements: await db.elements.count(),
      a: await of(a),
      b: await of(b),
      pluginRow: await db.pluginData.get({ pluginId: 'zz-plugin', investigationId: a, key: 'note' }),
      note: await pluginAPI.pluginData.get('zz-plugin', a, 'note'),
      global: await pluginAPI.pluginData.getGlobal('zz-plugin', 'g'),
    };
  }, ids);

  expect(stored.dossiers).toEqual(['Jamais rouvert', 'Vieux dossier']);
  expect(stored.dexieElements).toBe(0);
  expect(stored.a.elements).toEqual([
    { label: 'Ancien', dossierId: ids.a, investigationId: undefined, geo: null, position: { x: 300, y: 0 }, tags: [], properties: [], confidence: null, notes: '' },
    {
      label: 'Lieu', dossierId: ids.a, investigationId: undefined, geo: { type: 'point', lat: 48.85, lng: 2.35 }, position: { x: 0, y: 0 },
      tags: ['personne'], properties: [{ key: 'ville', value: 'Paris', type: 'text' }], confidence: 80, notes: 'une note',
    },
  ]);
  expect(stored.a.links).toEqual([{ label: 'connaît', dossierId: ids.a }]);
  expect(stored.a.views).toEqual(['Vue']);
  expect(stored.a.reports).toEqual([{ title: 'Rapport', sections: 1 }]);
  expect(stored.a.tabs).toEqual([{ name: 'Onglet', members: 1 }]);
  expect(stored.b.elements.map((e) => e.label)).toEqual(['Seul']);
  expect(stored.pluginRow?.dossierId).toBe(ids.a);
  expect(stored.note).toEqual({ n: 1 });
  expect(stored.global).toBe(42);

  // Both open on the canvas, read from their bases
  await openDossier(page, ids.a);
  // It opens on its tab (one member, the other element shown faded): the whole dossier under "All"
  await page.getByTestId('tab-all').click();
  await expect(page.locator('.react-flow__node')).toHaveCount(2);
  await expect(page.locator('.react-flow__edge[data-id]')).toHaveCount(1);
  await page.goto('/');
  await waitForAppLoad(page);
  await openDossier(page, ids.b);
  await expect(page.locator('.react-flow__node')).toHaveCount(1);
});
