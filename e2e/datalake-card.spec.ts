import { test, expect } from '@playwright/test';
import { setupCleanEnvironment, createTestDossier, goToHomePage } from './fixtures/test-utils';

/**
 * The dossiers page tells a dossier that has a DataLake, with its size in
 * short (1.5 K) and exact on hover, read from the counts kept when its base
 * closed: the page opens no base.
 */
test('a dossier card shows the size of its DataLake', async ({ page }) => {
  await setupCleanEnvironment(page);
  await createTestDossier(page, 'Masse');
  const dossierId = page.url().split('/dossier/')[1]?.split(/[?#/]/)[0] ?? '';
  await page.evaluate(async (dossierId) => {
    const [{ withDossierBase }, d] = await Promise.all([import('/src/db/storageSelect.ts'), import('/src/db/importedData.ts')]);
    await withDossierBase(dossierId as never, async (base) => {
      await base.ensureCollection(d.IMPORTED_ELEMENTS);
      await base.putMany(d.IMPORTED_ELEMENTS, Array.from({ length: 1500 }, (_, i) => ({ id: `m${i}`, label: `Site ${i}`, position: { x: i, y: 0 } })) as never);
    });
  }, dossierId);
  await goToHomePage(page);
  await page.reload();
  await page.locator('[data-testid="view-dossiers-link"]').click();
  const card = page.locator(`[data-testid="dossier-card-${dossierId}"]`);
  const lake = card.getByTestId('card-datalake');
  await expect(lake).toContainText(/1[.,]5\s?[kK]/);
  await expect(lake).toHaveAttribute('title', /1[\s,. ]?500/);
  if (process.env.ZN_SHOTS) await card.screenshot({ path: `${process.env.ZN_SHOTS}/dossier-card.png` });
});
