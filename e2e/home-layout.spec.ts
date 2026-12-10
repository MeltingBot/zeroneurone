import { test, expect } from '@playwright/test';
import { setupCleanEnvironment, createTestDossier, goToHomePage, navigateHomeViaBackButton } from './fixtures/test-utils';

/** Home page: grid / list switch kept on the device, "/" for the search, counts in the tabs, "Resume" on the presentation. */
const SECRET = 'Affaire Tournesol';

test('grid/list switch is kept, "/" focuses the search, tabs show their counts', async ({ page }) => {
  await setupCleanEnvironment(page);
  for (const name of ['Alpha', 'Beta']) {
    await createTestDossier(page, name);
    await navigateHomeViaBackButton(page);
    await page.waitForSelector('[data-testid="dossier-list"]');
  }

  // Grid by default
  await expect(page.getByTestId('home-view-grid')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByTestId('home-view-list')).toHaveAttribute('aria-pressed', 'false');
  await expect(page.getByTestId('dossier-list-rows')).toHaveCount(0);

  await page.getByTestId('home-view-list').click();
  await expect(page.getByTestId('home-view-list')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByTestId('dossier-list-rows')).toHaveCount(1);
  const rows = page.locator('[data-testid^="dossier-card-"]');
  await expect(rows).toHaveCount(2);
  // The row has the menu of the card
  await rows.filter({ hasText: 'Alpha' }).getByTestId('card-menu').click();
  await expect(page.getByTestId('rename-action')).toBeVisible();
  await page.keyboard.press('Escape');

  // Kept on this device
  expect(await page.evaluate(() => localStorage.getItem('zeroneurone:home-view'))).toBe('list');
  await page.reload();
  await page.getByTestId('view-dossiers-link').click();
  await expect(page.getByTestId('dossier-list-rows')).toHaveCount(1);
  await page.getByTestId('home-view-grid').click();
  await expect(page.getByTestId('dossier-list-rows')).toHaveCount(0);

  // Favorites are grouped in the list too
  await page.getByTestId('home-view-list').click();
  await rows.filter({ hasText: 'Alpha' }).getByTitle('Add to favorites').click();
  await expect(page.getByTestId('dossier-group-favorites')).toContainText('Alpha');
  await expect(page.getByTestId('dossier-group-others')).toContainText('Beta');

  // Counts in the tabs
  await expect(page.getByTestId('home-tab-count-dossiers')).toHaveText('2');
  await expect(page.getByTestId('home-tab-count-datalakes')).toHaveText('0');

  // "/" puts the cursor in the search; typed in a field, it stays a character
  await page.getByTestId('dossier-list').click({ position: { x: 5, y: 5 } });
  await page.keyboard.press('/');
  const search = page.locator('[data-home-search]');
  await expect(search).toBeFocused();
  await expect(search).toHaveValue('');
  await page.keyboard.type('a/b');
  await expect(search).toHaveValue('a/b');
});

test('Resume lists the latest dossier and leaves out the one hidden in discreet mode', async ({ page }) => {
  await setupCleanEnvironment(page);
  await createTestDossier(page, 'Visible');
  await navigateHomeViaBackButton(page);
  await createTestDossier(page, SECRET);
  const secretId = new URL(page.url()).pathname.split('/').pop() ?? '';
  await goToHomePage(page);
  await page.getByTestId('view-dossiers-link').click();
  await page.getByTestId(`dossier-card-${secretId}`).getByTestId('card-menu').click();
  await page.getByTestId('hide-discreet-action').click();
  await page.getByTestId('home-view-list').click();
  await page.getByTestId('discreet-mode-toggle').click();
  // The list row is masked like the card
  await expect(page.getByTestId(`dossier-card-${secretId}`)).toHaveAttribute('data-redacted', 'true');
  expect(await page.content()).not.toContain('Tournesol');

  await page.getByTitle('Back to home').click();
  const resume = page.getByTestId('resume-section');
  await expect(resume).toBeVisible();
  await expect(resume).toContainText('Visible');
  await expect(resume).not.toContainText('Tournesol');
  expect(await page.content()).not.toContain('Tournesol');
  await expect(page.getByTestId('view-dossiers-link')).toBeVisible();

  // Outside discreet mode both are listed; a click opens the dossier
  await page.getByTestId('view-dossiers-link').click();
  await page.getByTestId('discreet-mode-toggle').click();
  await page.getByTitle('Back to home').click();
  await expect(page.getByTestId('resume-section')).toContainText(SECRET);
  await page.getByTestId(`resume-dossier-${secretId}`).click();
  await expect(page).toHaveURL(new RegExp(`/dossier/${secretId}`));
});

test('the presentation shows nothing to resume without a dossier', async ({ page }) => {
  await setupCleanEnvironment(page);
  await expect(page.getByTestId('landing-section')).toBeVisible();
  await expect(page.getByTestId('resume-section')).toHaveCount(0);
  await expect(page.getByTestId('encryption-settings-button')).toContainText(/encrypted/i);
});
