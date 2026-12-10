import { test, expect } from '@playwright/test';
import { setupCleanEnvironment, createTestDossier, navigateHomeViaBackButton } from './fixtures/test-utils';

/** Favourites in their own titled group, ahead of the others; no titles while the list holds only one kind. */
test('favourites are grouped ahead of the other dossiers', async ({ page }) => {
  await setupCleanEnvironment(page);
  for (const name of ['Alpha', 'Beta']) {
    await createTestDossier(page, name);
    await navigateHomeViaBackButton(page);
    await page.waitForSelector('[data-testid="dossier-list"]');
  }

  // One kind only: a single group, untitled
  await expect(page.getByTestId('dossier-group-all')).toBeVisible();
  await expect(page.getByTestId('dossier-group-all').locator('h2')).toHaveCount(0);

  const alpha = page.locator('[data-testid^="dossier-card-"]', { hasText: 'Alpha' });
  await alpha.getByTitle('Add to favorites').click();

  const favorites = page.getByTestId('dossier-group-favorites');
  const others = page.getByTestId('dossier-group-others');
  await expect(favorites).toBeVisible();
  await expect(favorites.locator('h2')).toHaveText('Favorites');
  await expect(favorites).toContainText('Alpha');
  await expect(favorites).not.toContainText('Beta');
  await expect(others).toContainText('Beta');
  await expect(page.getByTestId('card-shared')).toHaveCount(0);
});
