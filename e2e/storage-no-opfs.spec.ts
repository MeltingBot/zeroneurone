import { test, expect } from '@playwright/test';
import { setupCleanEnvironment, waitForAppLoad, createTestDossier, createElementOnCanvas, goToHomePage } from './fixtures/test-utils';

/**
 * A browser that refuses its file storage (OPFS), as Safari's and Firefox's private browsing do: the
 * dossiers are kept in the former storage (Dexie) and read back after a reload, nothing offers to move
 * them, and the DataLakes are not offered. A file attached is refused, and said.
 */
test('without the browser\'s file storage, dossiers are kept in the former storage, without DataLake', async ({ page }) => {
  const escaped: string[] = [];
  page.on('pageerror', (err) => escaped.push(err.message));
  await setupCleanEnvironment(page);
  // On the prototype: refused in every page from now on, as a private window does
  await page.addInitScript(() => {
    StorageManager.prototype.getDirectory = () => Promise.reject(new DOMException('The operation is insecure.', 'SecurityError'));
  });
  await page.reload();
  await waitForAppLoad(page);
  await expect(page.getByTestId('referentials-button')).toHaveCount(0);

  await createTestDossier(page, 'Privé');
  await createElementOnCanvas(page, 300, 250);
  await page.locator('[data-testid="element-label-input"]').fill('Gardé');
  await page.waitForTimeout(600);
  // A file attached: refused, said in a short toast
  await page.locator('input[type="file"][multiple]').first().setInputFiles({ name: 'note.txt', mimeType: 'text/plain', buffer: Buffer.from('texte') });
  await expect(page.getByText(/^(Storage unavailable|Stockage indisponible)$/)).toBeVisible();
  await page.locator('[data-testid="canvas"]').click({ position: { x: 100, y: 100 } });
  await page.waitForTimeout(800);

  // Read back after a reload, from the Dexie tables
  await page.reload();
  await page.waitForSelector('.react-flow__node', { timeout: 30_000 });
  await expect(page.locator('.react-flow__node', { hasText: 'Gardé' })).toHaveCount(1);
  expect(await page.evaluate(async () => {
    const { db } = await import('/src/db/database.ts');
    const { storageDb } = await import('/src/db/storageDatabase.ts');
    return { elements: await db.elements.count(), bases: await storageDb.storageBases.count() };
  })).toEqual({ elements: 1, bases: 0 });

  // The home page: no move offered, no DataLakes
  await goToHomePage(page);
  await expect(page.getByTestId('import-button').first()).toBeVisible();
  await expect(page.getByTestId('referentials-button')).toHaveCount(0);
  await expect(page.getByTestId('storage-move-button')).toHaveCount(0);
  await expect(page.getByTestId('storage-move')).toHaveCount(0);
  // The list shows the dossiers only, even when the DataLakes are asked by the address
  await page.goto('/?tab=datalakes');
  await waitForAppLoad(page);
  const toList = page.getByTestId('view-dossiers-link');
  if (await toList.isVisible()) await toList.click();
  await expect(page.getByTestId('home-tab-dossiers')).toBeVisible();
  await expect(page.getByTestId('home-tab-datalakes')).toHaveCount(0);
  await expect(page.getByTestId('new-datalake')).toHaveCount(0);
  await expect(page.getByTestId('storage-move-button')).toHaveCount(0);
  expect(escaped).toEqual([]);
});
