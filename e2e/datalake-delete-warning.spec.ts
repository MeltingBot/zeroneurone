import { test, expect } from '@playwright/test';
import { setupCleanEnvironment, navigateHomeViaBackButton } from './fixtures/test-utils';

/**
 * Deleting a dossier that holds a DataLake: the confirmation says how many
 * elements and links would be lost, and offers to export the dossier first
 * (a plain ZIP, or one encrypted with a password, encrypted by default when
 * ZN's storage is; downloaded, the window still open).
 */

/** Past the mass import's threshold (MASS_SUGGEST) */
const N = 21_000;

test('deleting a dossier with a DataLake: its size shown, exported first, then deleted', async ({ page }) => {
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

  // What would be lost, and the export offered
  const detail = page.getByTestId('confirm-delete-detail');
  await expect(detail).toContainText(/21.?000/, { timeout: 30_000 });
  // ZN's storage not encrypted here: a plain ZIP by default; encrypted, once a password is typed twice the same
  await expect(page.getByTestId('confirm-delete-plain')).toBeChecked();
  await page.getByTestId('confirm-delete-encrypted').check();
  const exportFirst = page.getByTestId('confirm-delete-export');
  await expect(exportFirst).toBeDisabled();
  await page.getByTestId('confirm-delete-password').fill('s3cret');
  await page.getByTestId('confirm-delete-password-confirm').fill('s3cre');
  await expect(exportFirst).toBeDisabled();
  await page.getByTestId('confirm-delete-password-confirm').fill('s3cret');
  await expect(exportFirst).toBeEnabled();
  const download = page.waitForEvent('download', { timeout: 60_000 });
  await exportFirst.click();
  expect((await download).suggestedFilename()).toMatch(/\.znzip$/);
  // Still open once exported: deleted on confirmation only
  await expect(page.getByTestId('confirm-delete')).toBeEnabled({ timeout: 60_000 });
  await page.getByTestId('confirm-delete').click();
  await expect(card).toHaveCount(0, { timeout: 30_000 });
});
