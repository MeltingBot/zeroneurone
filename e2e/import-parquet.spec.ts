import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { setupCleanEnvironment } from './fixtures/test-utils';

/**
 * A Parquet file (simulated sites, written by pyarrow: Snappy, typed columns)
 * imported into the DataLake: chosen in the import dialog, its columns in the
 * field mapping, imported in mass, found by a field. A file that is not
 * Parquet: the mapping says why.
 */
test('a Parquet file into the DataLake: mapped, imported in mass, searched', async ({ page }) => {
  test.setTimeout(180_000);
  await setupCleanEnvironment(page);
  await page.click('[data-testid="import-button"]');
  await page.locator('[data-testid="import-file-input"]').setInputFiles({
    name: 'sites.parquet', mimeType: 'application/octet-stream', buffer: readFileSync(new URL('./fixtures/parquet/sites.parquet', import.meta.url)),
  });
  const modal = page.locator('[data-testid="json-mapping-modal"]');
  await expect(modal).toBeVisible({ timeout: 60_000 });
  await expect(modal.getByTestId('json-mapping-raw-folded')).toContainText('sites.parquet');
  await modal.locator('[data-testid="json-mapping-mass-mass"]').check();
  await expect(modal.getByTestId('json-mapping-mass-searched')).toContainText('sup_id');
  await expect(modal.getByTestId('json-mapping-mass-geo')).toContainText('lat');
  await modal.locator('[data-testid="json-mapping-import"]').click();
  await expect(modal).toBeHidden({ timeout: 120_000 });

  await page.locator('button[title="DataLake"]').first().click();
  await page.getByTestId('imported-search').fill('30007');
  await expect(page.getByTestId('imported-hit')).toHaveCount(4);
  await page.getByTestId('imported-hit-toggle').first().click();
  await expect(page.getByTestId('imported-hit-properties').first()).toContainText('2010-01-08');
});

test('a Parquet file bigger than the canvas holds: a sample mapped, the file read again into the DataLake', async ({ page }) => {
  test.setTimeout(240_000);
  await setupCleanEnvironment(page);
  await page.click('[data-testid="import-button"]');
  await page.locator('[data-testid="import-file-input"]').setInputFiles({
    name: 'sites-150k.parquet', mimeType: 'application/octet-stream', buffer: readFileSync(new URL('./fixtures/parquet/sites-150k.parquet', import.meta.url)),
  });
  const modal = page.locator('[data-testid="json-mapping-modal"]');
  await expect(modal).toBeVisible({ timeout: 60_000 });
  // Its size is the file's, not the sample's: the mass is required
  await expect(modal).toContainText(/150[\s,. ]?000/);
  await expect(modal.getByTestId('json-mapping-mass-searched')).toContainText('sup_id');
  await modal.locator('[data-testid="json-mapping-import"]').click();
  await expect(modal).toBeHidden({ timeout: 180_000 });
  const docs = await page.evaluate(async () => {
    const id = location.pathname.split('/dossier/')[1]!.split('/')[0]!;
    const [{ withExistingDossierBase }, d] = await Promise.all([import('/src/db/storageSelect.ts'), import('/src/db/importedData.ts')]);
    return withExistingDossierBase(id as never, async (base) => (await base.stats()).collections[d.IMPORTED_ELEMENTS]?.docs ?? 0);
  });
  expect(docs).toBe(150_000);
  // The last rows, never held by the mapping, are found
  await page.locator('button[title="DataLake"]').first().click();
  await page.getByTestId('imported-search').fill('67499');
  await expect(page.getByTestId('imported-hit')).toHaveCount(4);
});

test('a file named .parquet that is not one: the mapping says it cannot be read', async ({ page }) => {
  await setupCleanEnvironment(page);
  await page.click('[data-testid="import-button"]');
  await page.locator('[data-testid="import-file-input"]').setInputFiles({
    name: 'faux.parquet', mimeType: 'application/octet-stream', buffer: Buffer.from('id;label\n1;un\n'),
  });
  const modal = page.locator('[data-testid="json-mapping-modal"]');
  await expect(modal).toBeVisible({ timeout: 30_000 });
  await expect(modal).toContainText(/Parquet/);
});
