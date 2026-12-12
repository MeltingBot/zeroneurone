import { test, expect } from '@playwright/test';
import { setupCleanEnvironment, navigateHomeViaBackButton } from './fixtures/test-utils';

/**
 * Deleting a dossier that holds a DataLake: the confirmation offers to export the dossier first
 * (a plain ZIP, or one encrypted with a password, encrypted by default when
 * ZN's storage is; downloaded, the window still open).
 */

/** Past the mass import's threshold (MASS_SUGGEST) */
const N = 21_000;

test('deleting a dossier with a DataLake: exported first, then deleted', async ({ page }) => {
  test.setTimeout(180_000);
  await setupCleanEnvironment(page);
  const records = Array.from({ length: N }, (_, i) => ({ nom: `Abonné ${i}`, ville: ['Lyon', 'Lille', 'Brest'][i % 3] }));
  await page.click('[data-testid="import-button"]');
  await page.locator('[data-testid="import-file-input"]').setInputFiles({
    name: 'abonnes.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(records), 'utf-8'),
  });
  const modal = page.locator('[data-testid="json-mapping-modal"]');
  await expect(modal).toBeVisible({ timeout: 30_000 });
  await modal.locator('[data-testid="json-mapping-mass-mass"]').check();
  await modal.locator('[data-testid="json-mapping-import"]').click();
  await expect(modal).toBeHidden({ timeout: 120_000 });
  await expect(page.getByTestId('tab-datalake')).toBeVisible();

  await navigateHomeViaBackButton(page);
  const card = page.locator('[data-testid^="dossier-card-"]');
  await expect(card).toHaveCount(1);
  await card.locator('[data-testid="card-menu"]').click();
  await page.click('[data-testid="delete-action"]');

  // The export offered as a menu: a plain ZIP or an encrypted one, its password asked in a window of its own
  const exportFirst = page.getByTestId('confirm-delete-export');
  await expect(exportFirst).toHaveText('Export', { timeout: 30_000 });
  await exportFirst.click();
  await expect(page.getByTestId('confirm-delete-export-plain')).toBeVisible();
  await page.getByTestId('confirm-delete-export-encrypted').click();
  const go = page.getByTestId('confirm-delete-password-go');
  await expect(go).toBeDisabled();
  await page.getByTestId('confirm-delete-password').fill('s3cret');
  await page.getByTestId('confirm-delete-password-confirm').fill('s3cre');
  await expect(go).toBeDisabled();
  await page.getByTestId('confirm-delete-password-confirm').fill('s3cret');
  await expect(go).toBeEnabled();
  const download = page.waitForEvent('download', { timeout: 60_000 });
  await go.click();
  expect((await download).suggestedFilename()).toMatch(/\.znzip$/);
  // The password window gone, the question still open once exported: deleted on confirmation only
  await expect(go).toBeHidden({ timeout: 60_000 });
  await expect(page.getByTestId('confirm-delete')).toBeEnabled({ timeout: 60_000 });
  await page.getByTestId('confirm-delete').click();
  await expect(card).toHaveCount(0, { timeout: 30_000 });
});
