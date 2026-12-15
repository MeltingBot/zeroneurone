import { test, expect, type Page } from '@playwright/test';
import { mkdtempSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import JSZip from 'jszip';
import { setupCleanEnvironment, waitForAppLoad, createTestDossier, createElementOnCanvas, goToHomePage, openImportedDossier } from './fixtures/test-utils';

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

/** The browser's file storage refused in every page from now on, as a private window does */
async function withoutOpfs(page: Page) {
  await setupCleanEnvironment(page);
  await page.addInitScript(() => {
    StorageManager.prototype.getDirectory = () => Promise.reject(new DOMException('The operation is insecure.', 'SecurityError'));
  });
  await page.reload();
  await waitForAppLoad(page);
}

test('without the browser\'s file storage, a dossier is exported, imported again, deleted, then encrypted', async ({ page }) => {
  test.setTimeout(120_000);
  const escaped: string[] = [];
  page.on('pageerror', (err) => escaped.push(err.message));
  await withoutOpfs(page);
  await createTestDossier(page, 'Sauvé');
  await createElementOnCanvas(page, 300, 250);
  await page.locator('[data-testid="element-label-input"]').fill('Gardé');
  await page.waitForTimeout(600);
  await page.locator('[data-testid="canvas"]').click({ position: { x: 100, y: 100 } });
  await page.waitForTimeout(800);

  // Exported as a ZIP: its element in the archive
  await page.getByTitle('Export', { exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Export' });
  await dialog.getByRole('button', { name: 'Backup' }).click();
  await dialog.getByText('ZIP (complete)', { exact: true }).click();
  const [file] = await Promise.all([page.waitForEvent('download'), dialog.getByRole('button', { name: 'Export', exact: true }).click()]);
  const path = join(mkdtempSync(join(tmpdir(), 'zn-')), file.suggestedFilename());
  await file.saveAs(path);
  await page.keyboard.press('Escape');
  const archive = await JSZip.loadAsync(readFileSync(path));
  expect(await archive.file('dossier.json')!.async('string')).toContain('Gardé');

  // Imported again: a second dossier, in Dexie too
  await goToHomePage(page);
  await page.click('[data-testid="import-button"]');
  await page.setInputFiles('input[type="file"]', path);
  await openImportedDossier(page);
  await expect(page.locator('.react-flow__node', { hasText: 'Gardé' })).toHaveCount(1);
  const counts = () => page.evaluate(async () => {
    const { db } = await import('/src/db/database.ts');
    return { dossiers: await db.dossiers.count(), elements: await db.elements.count() };
  });
  expect(await counts()).toEqual({ dossiers: 2, elements: 2 });

  // The first one deleted: its rows gone, nothing left behind
  await goToHomePage(page);
  const receipt = await page.evaluate(async () => {
    const { db } = await import('/src/db/database.ts');
    const { useDossierStore } = await import('/src/stores/dossierStore.ts');
    const first = (await db.dossiers.toArray()).find((d) => d.name === 'Sauvé')!;
    return useDossierStore.getState().deleteDossier(first.id);
  });
  expect(receipt).toBeTruthy();
  expect(await counts()).toEqual({ dossiers: 1, elements: 1 });

  // Encryption turned on: the remaining dossier read back once unlocked
  await page.click('[data-testid="encryption-settings-button"]');
  await page.click('[data-testid="enable-encryption-button"]');
  await page.fill('[data-testid="enable-password-input"]', 'Motdepasse-123!');
  await page.fill('[data-testid="enable-password-confirm-input"]', 'Motdepasse-123!');
  await page.click('[data-testid="enable-confirm-button"]');
  await page.waitForLoadState('load', { timeout: 30_000 });
  await page.waitForSelector('[data-testid="unlock-password-input"]', { timeout: 15_000 });
  await page.fill('[data-testid="unlock-password-input"]', 'Motdepasse-123!');
  await page.click('[data-testid="unlock-submit-button"]');
  await waitForAppLoad(page);
  const toList = page.getByTestId('view-dossiers-link');
  if (await toList.isVisible()) await toList.click();
  // The one imported again, named after its file
  await page.getByText(/^Sauv/).first().click();
  await page.waitForSelector('.react-flow__node', { timeout: 30_000 });
  await expect(page.locator('.react-flow__node', { hasText: 'Gardé' })).toHaveCount(1);
  expect(escaped).toEqual([]);
});
