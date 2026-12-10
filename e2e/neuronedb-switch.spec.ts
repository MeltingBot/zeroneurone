import { test, expect, type Page } from '@playwright/test';
import { setupCleanEnvironment, createTestDossier, createElementOnCanvas, waitForAppLoad } from './fixtures/test-utils';

/**
 * A dossier of an installation from before (rows in the Dexie tables, no
 * base) moves to its own NeuroneDB base at its first use, for good; and
 * turning encryption on and off re-encrypts the bases. After each step, the
 * engine that holds the dossier's rows has exactly the current ones.
 */

const PASSWORD = 'MotDePasse123!';

/** The base recorded for the (only) dossier, or null when Dexie holds it; read again if the page reloads meanwhile. */
async function holder(page: Page): Promise<string | null> {
  for (;;) {
    try {
      return await page.evaluate(() => new Promise<string | null>((resolve) => {
        const open = indexedDB.open('zeroneurone-storage');
        open.onupgradeneeded = () => open.transaction?.abort(); // not created yet: no base at all
        open.onerror = () => resolve(null);
        open.onsuccess = () => {
          const all = open.result.transaction('storageBases').objectStore('storageBases').getAll();
          all.onsuccess = () => { resolve((all.result[0] as { base?: string } | undefined)?.base ?? null); open.result.close(); };
        };
      }));
    } catch (err) {
      if (!String(err).includes('Execution context was destroyed')) throw err;
      await page.waitForLoadState('load');
    }
  }
}

async function dexieElements(page: Page): Promise<number> {
  return page.evaluate(() => new Promise<number>((resolve) => {
    const open = indexedDB.open('zeroneurone');
    open.onsuccess = () => {
      const count = open.result.transaction('elements').objectStore('elements').count();
      count.onsuccess = () => { resolve(count.result); open.result.close(); };
    };
  }));
}

/** NeuroneDB bases in OPFS, and whether any of their files holds `text` as is. */
async function bases(page: Page, text = ''): Promise<{ names: string[]; plain: boolean }> {
  return page.evaluate(async (needle) => {
    const names: string[] = [];
    let plain = false;
    const top = await navigator.storage.getDirectory();
    let root: FileSystemDirectoryHandle;
    try {
      root = await top.getDirectoryHandle('neuronedb');
    } catch {
      return { names, plain };
    }
    for await (const [name, dir] of root as unknown as AsyncIterable<[string, FileSystemDirectoryHandle]>) {
      if (dir.kind !== 'directory') continue;
      names.push(name);
      if (!needle) continue;
      // A base without key: its manifest says so in its plain header (the blocks of its files are
      // compressed, its text no longer shows in their bytes), and its journal holds the text as written
      for await (const [fname, file] of dir as unknown as AsyncIterable<[string, FileSystemFileHandle]>) {
        if (file.kind !== 'file') continue;
        const text = await (await file.getFile()).text();
        if ((fname.startsWith('manifest-') && text.includes('"encrypted":false')) || text.includes(needle)) plain = true;
      }
    }
    return { names: names.sort(), plain };
  }, text);
}

async function cardShows(page: Page, elements: number) {
  const list = page.locator('[data-testid="view-dossiers-link"]');
  if (await list.isVisible().catch(() => false)) await list.click();
  // The count has its own span: read alone, not glued to the date before it ("now2 element(s)")
  await expect(page.locator('[data-testid^="dossier-card-"]').first().getByText(new RegExp(`^${elements} (element|élément)`))).toBeVisible();
}

async function openDossier(page: Page) {
  const list = page.locator('[data-testid="view-dossiers-link"]');
  if (await list.isVisible().catch(() => false)) await list.click();
  await page.locator('[data-testid^="dossier-card-"]').first().click();
  await page.locator('.react-flow__pane').waitFor({ state: 'visible' });
}

test('a dossier of an installation from before stays in Dexie until the user agrees, then moves to its own base for good', async ({ page }) => {
  await setupCleanEnvironment(page);
  // An installation from before: the dossier and its rows only in the Dexie tables, never asked (the empty
  // profile of the first load was agreed at once)
  const dossierId = await page.evaluate(async () => {
    localStorage.removeItem('zn:storage:moveConsent');
    const { db } = await import('/src/db/database.ts');
    const id = crypto.randomUUID();
    const now = new Date();
    await db.dossiers.add({ id, name: 'Ancien', description: '', createdAt: now, updatedAt: now } as never);
    const el = (n: number) => ({
      id: crypto.randomUUID(), dossierId: id, label: `Élément ${n}`, notes: '', tags: [], properties: [], confidence: null,
      source: '', date: null, dateRange: null, position: { x: 200 * n, y: 0 }, isPositionLocked: false, geo: null, events: [],
      visual: { color: '#ffffff', borderColor: '#333333', shape: 'rectangle', size: 'medium', icon: null, image: null },
      assetIds: [], parentGroupId: null, isGroup: false, isAnnotation: false, childIds: [], createdAt: now, updatedAt: now,
    });
    await db.elements.bulkAdd([el(1), el(2)] as never);
    return id;
  });
  await page.reload();
  await waitForAppLoad(page);

  // Asked first; "Later": nothing moves, the dossier works as before, in Dexie
  const modal = page.getByTestId('storage-move');
  await expect(modal).toBeVisible();
  await expect(modal).toContainText(/1 (dossier|dossiers)/);
  await page.getByTestId('storage-move-later').click();
  await expect(modal).toHaveCount(0);
  await cardShows(page, 2);
  await openDossier(page);
  expect(await page.locator('.react-flow__node').count()).toBe(2);
  await createElementOnCanvas(page, 400, 450);
  await page.waitForTimeout(1500);
  expect(await holder(page)).toBeNull();
  expect(await dexieElements(page)).toBe(3);

  // Back home: "Later" kept, not asked again on its own; asked from the home page's button. "Move now": the
  // rows move, the Dexie tables keep none
  await page.goto('/');
  await waitForAppLoad(page);
  await page.waitForTimeout(1000);
  await expect(modal).toHaveCount(0);
  await page.getByTestId('storage-move-button').click();
  await expect(modal).toBeVisible();
  // The room it needs and the room free, said before the agreement
  await expect(page.getByTestId('storage-move-room')).toBeVisible();
  await expect(page.getByTestId('storage-move-room')).not.toHaveAttribute('data-no-room', 'true');
  await page.getByTestId('storage-move-confirm').click();
  await expect(page.getByTestId('storage-move-done')).toBeVisible({ timeout: 30_000 });
  await page.getByTestId('storage-move-close').click();
  expect(await holder(page)).toBe(`zn-${dossierId}`);
  expect(await dexieElements(page)).toBe(0);
  await cardShows(page, 3);

  // Not asked any more, no button, and the dossier reads from its base after a reload
  await page.reload();
  await waitForAppLoad(page);
  await page.waitForTimeout(1000);
  await expect(modal).toHaveCount(0);
  await expect(page.getByTestId('storage-move-button')).toHaveCount(0);
  await openDossier(page);
  expect(await page.locator('.react-flow__node').count()).toBe(3);
  expect((await bases(page)).names).toEqual([`zn-${dossierId}`]);
});

test('a dossier that cannot move stays in Dexie, and its failure is said once per tab', async ({ page }) => {
  await setupCleanEnvironment(page);
  // Agreed already, and a row that is not JSON (a BigInt, which IndexedDB keeps)
  await page.evaluate(async () => {
    const { db } = await import('/src/db/database.ts');
    const id = crypto.randomUUID();
    const now = new Date();
    await db.dossiers.add({ id, name: 'Rétif', description: '', createdAt: now, updatedAt: now } as never);
    await db.elements.bulkAdd([{
      id: crypto.randomUUID(), dossierId: id, label: 'Élément', notes: '', tags: [], properties: [{ key: 'n', type: 'number', value: 10n }],
      confidence: null, source: '', date: null, dateRange: null, position: { x: 0, y: 0 }, isPositionLocked: false, geo: null, events: [],
      visual: { color: '#ffffff', borderColor: '#333333', shape: 'rectangle', size: 'medium', icon: null, image: null },
      assetIds: [], parentGroupId: null, isGroup: false, isAnnotation: false, childIds: [], createdAt: now, updatedAt: now,
    }] as never);
    localStorage.setItem('zn:storage:moveConsent', now.toISOString());
  });
  await page.reload();
  await waitForAppLoad(page);

  // Resumed on its own, the move fails, naming the dossier
  const modal = page.getByTestId('storage-move');
  await expect(modal).toContainText('Rétif', { timeout: 30_000 });
  await page.getByTestId('storage-move-close').click();
  await expect(modal).toHaveCount(0);
  expect(await dexieElements(page)).toBe(1);

  // Back home in the same tab: not tried again, nothing shown; the dossier reads from Dexie
  await page.goto('/');
  await waitForAppLoad(page);
  await page.waitForTimeout(1000);
  await expect(modal).toHaveCount(0);
  await cardShows(page, 1);
  await openDossier(page);
  expect(await page.locator('.react-flow__node').count()).toBe(1);
});

test('encryption on, then off, while the dossier is in its NeuroneDB base', async ({ page }) => {
  test.setTimeout(120_000);
  await setupCleanEnvironment(page);
  await createTestDossier(page, 'Chiffré');
  const dossierId = page.url().split('/dossier/')[1]?.split(/[?#/]/)[0] ?? '';
  expect(dossierId).not.toBe('');
  await createElementOnCanvas(page, 300, 250);
  await createElementOnCanvas(page, 500, 300);
  await page.waitForTimeout(1500);
  await page.goto('/');
  await waitForAppLoad(page);
  const [first, second] = [`zn-${dossierId}`, `zn-${dossierId}-b`];
  expect(await bases(page, dossierId)).toEqual({ names: [first], plain: true });

  // On: the rows move to a new base under the key, the old one goes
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
  expect(await holder(page)).toBe(second);
  await cardShows(page, 2);
  expect(await bases(page, dossierId)).toEqual({ names: [second], plain: false });

  // Off: back to a base without key
  await page.click('[data-testid="encryption-settings-button"]');
  await page.click('[data-testid="disable-encryption-button"]');
  await page.fill('[data-testid="disable-password-input"]', PASSWORD);
  // The app reloads by itself once done
  const reloaded = page.waitForEvent('load', { timeout: 30_000 });
  await page.click('[data-testid="disable-confirm-button"]');
  await reloaded;
  await waitForAppLoad(page);
  await expect(page.locator('[data-testid="unlock-password-input"]')).toHaveCount(0);
  expect(await holder(page)).toBe(first);
  await cardShows(page, 2);
  expect(await bases(page, dossierId)).toEqual({ names: [first], plain: true });
});

test('an encryption stopped halfway (storage full) is said, and finished from the encryption settings', async ({ page }) => {
  test.setTimeout(180_000);
  await setupCleanEnvironment(page);
  await createTestDossier(page, 'Inachevé');
  const dossierId = page.url().split('/dossier/')[1]?.split(/[?#/]/)[0] ?? '';
  await createElementOnCanvas(page, 300, 250);
  await createElementOnCanvas(page, 500, 300);
  await page.waitForTimeout(1500);
  await page.goto('/');
  await waitForAppLoad(page);
  const [first, second] = [`zn-${dossierId}`, `zn-${dossierId}-b`];

  // Encryption on, as usual
  await page.click('[data-testid="encryption-settings-button"]');
  await page.click('[data-testid="enable-encryption-button"]');
  await page.fill('[data-testid="enable-password-input"]', PASSWORD);
  await page.fill('[data-testid="enable-password-confirm-input"]', PASSWORD);
  const reloadedOn = page.waitForEvent('load', { timeout: 30_000 });
  await page.click('[data-testid="enable-confirm-button"]');
  await reloadedOn;
  const unlock = async () => {
    await page.waitForSelector('[data-testid="unlock-password-input"]', { timeout: 30_000 });
    await page.fill('[data-testid="unlock-password-input"]', PASSWORD);
    await page.click('[data-testid="unlock-submit-button"]');
    await waitForAppLoad(page);
  };
  await unlock();
  expect(await bases(page)).toEqual({ names: [second], plain: false });
  await expect(page.getByTestId('encryption-unfinished-notice')).toHaveCount(0);

  // What a copy stopped by a full storage leaves: the dossier back in a base without key, recorded so
  await page.evaluate(async ({ dossierId, from, to }) => {
    const [{ NeuroneDB }, { useEncryptionStore }, { storageDb }, { declareCollection }] = await Promise.all([
      import('/@id/neuronedb' as string),
      import('/src/stores/encryptionStore.ts'),
      import('/src/db/storageDatabase.ts'),
      import('/src/db/neuronedbStorage.ts'),
    ]);
    const source = await NeuroneDB.open({ name: from, key: useEncryptionStore.getState().dek });
    const target = await NeuroneDB.open({ name: to });
    for (const info of await source.collections()) {
      await declareCollection(target, info);
      for await (const docs of source.exportCollection(info.name)) await target.putMany(info.name, docs);
    }
    await target.close();
    await source.close();
    await NeuroneDB.delete(from);
    await storageDb.storageBases.put({ dossierId, base: to, encrypted: false });
  }, { dossierId, from: second, to: first });
  await page.reload();
  await unlock();

  // Said on the home page, and in the encryption settings, with the room needed
  await expect(page.getByTestId('encryption-unfinished-notice')).toBeVisible();
  await page.getByTestId('encryption-unfinished-notice').getByRole('button').click();
  await expect(page.getByTestId('encryption-unfinished')).toBeVisible();
  await page.click('[data-testid="finish-encryption-button"]');
  await expect(page.getByTestId('encryption-unfinished')).toHaveCount(0, { timeout: 60_000 });
  expect(await bases(page)).toEqual({ names: [second], plain: false });
  expect(await holder(page)).toBe(second);
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('encryption-unfinished-notice')).toHaveCount(0);

  // The dossier, read under the key
  await page.reload();
  await unlock();
  await cardShows(page, 2);
  await openDossier(page);
  await expect.poll(() => page.evaluate(async () => (await import('/src/stores/dossierStore.ts')).useDossierStore.getState().elements.length)).toBe(2);
});

test('before the agreement a new dossier stays in Dexie; one dossier moves from its card, the others stay', async ({ page }) => {
  await setupCleanEnvironment(page);
  await page.evaluate(async () => {
    localStorage.removeItem('zn:storage:moveConsent');
    const { db } = await import('/src/db/database.ts');
    const id = crypto.randomUUID();
    const now = new Date();
    await db.dossiers.add({ id, name: 'Ancien', description: '', createdAt: now, updatedAt: now } as never);
    await db.elements.add({
      id: crypto.randomUUID(), dossierId: id, label: 'Élément', notes: '', tags: [], properties: [], confidence: null,
      source: '', date: null, dateRange: null, position: { x: 0, y: 0 }, isPositionLocked: false, geo: null, events: [],
      visual: { color: '#ffffff', borderColor: '#333333', shape: 'rectangle', size: 'medium', icon: null, image: null },
      assetIds: [], parentGroupId: null, isGroup: false, isAnnotation: false, childIds: [], createdAt: now, updatedAt: now,
    } as never);
  });
  await page.reload();
  await waitForAppLoad(page);
  await page.getByTestId('storage-move-later').click();

  // A new dossier: in Dexie, marked on its card
  await createTestDossier(page, 'Neuf');
  const newId = new URL(page.url()).pathname.split('/dossier/')[1];
  await createElementOnCanvas(page, 400, 450);
  await page.waitForTimeout(1500);
  expect(await holder(page)).toBeNull();
  expect(await dexieElements(page)).toBe(2);
  await page.goto('/');
  await waitForAppLoad(page);
  const list = page.locator('[data-testid="view-dossiers-link"]');
  if (await list.isVisible().catch(() => false)) await list.click();
  const card = page.getByTestId(`dossier-card-${newId}`);
  await expect(card.getByTestId('card-old-storage')).toBeVisible();

  // Moved from its card: its base made, the other dossier still in Dexie, the button still there
  await card.getByTestId('card-menu').click();
  await page.getByTestId('move-storage-action').click();
  await expect(page.getByTestId('storage-move')).toContainText('Neuf');
  await page.getByTestId('storage-move-confirm').click();
  await expect(page.getByTestId('storage-move-done')).toBeVisible({ timeout: 30_000 });
  await page.getByTestId('storage-move-close').click();
  expect(await holder(page)).toBe(`zn-${newId}`);
  expect(await dexieElements(page)).toBe(1);
  await expect(card.getByTestId('card-old-storage')).toHaveCount(0);
  await expect(page.getByTestId('storage-move-button')).toBeVisible();
  await card.click();
  await page.locator('.react-flow__pane').waitFor({ state: 'visible' });
  expect(await page.locator('.react-flow__node').count()).toBe(1);
});
