import { test, expect } from '@playwright/test';
import { setupCleanEnvironment } from './fixtures/test-utils';

/**
 * A CSV bigger than the canvas holds (120 000 rows): the mapping reads a
 * sample only, its size from the file; another delimiter reads the file
 * again; the import reads the file again by slices into the DataLake, its
 * last rows (never held by the mapping) found there.
 */
test('a CSV bigger than the canvas holds: a sample mapped, the file read again into the DataLake', async ({ page }) => {
  test.setTimeout(240_000);
  await setupCleanEnvironment(page);
  const rows = ['id#support#commune#note'];
  for (let i = 0; i < 120_000; i++) rows.push(`${i}#${30000 + Math.floor(i / 4)}#Commune ${i % 50}#${i % 9 === 0 ? `"deux\nlignes # ${i}"` : `n ${i}`}`);
  await page.click('[data-testid="import-button"]');
  await page.locator('[data-testid="import-file-input"]').setInputFiles({ name: 'gros.csv', mimeType: 'text/csv', buffer: Buffer.from(rows.join('\n'), 'utf-8') });
  const modal = page.locator('[data-testid="json-mapping-modal"]');
  await expect(modal).toBeVisible({ timeout: 60_000 });
  // A delimiter of one's own: the file read again, its columns there
  await modal.locator('[data-testid="json-mapping-delimiter"]').selectOption('custom');
  await modal.locator('[data-testid="json-mapping-delimiter-custom"]').fill('#');
  await expect(modal.locator('[data-testid="json-mapping-target-support"]')).toBeVisible({ timeout: 30_000 });
  // Its size is the file's, not the sample's
  await expect(modal).toContainText(/120[\s,. ]?000/);
  await modal.locator('[data-testid="json-mapping-import"]').click();
  await expect(modal).toBeHidden({ timeout: 180_000 });
  const docs = await page.evaluate(async () => {
    const id = location.pathname.split('/dossier/')[1]!.split('/')[0]!;
    const [{ withExistingDossierBase }, d] = await Promise.all([import('/src/db/storageSelect.ts'), import('/src/db/importedData.ts')]);
    return withExistingDossierBase(id as never, async (base) => (await base.stats()).collections[d.IMPORTED_ELEMENTS]?.docs ?? 0);
  });
  expect(docs).toBe(120_000);
  await page.locator('button[title="DataLake"]').first().click();
  // The very last row (its id and its note)
  await page.getByTestId('imported-search').fill('119999');
  await expect(page.getByTestId('imported-hit')).toHaveCount(1);
});
