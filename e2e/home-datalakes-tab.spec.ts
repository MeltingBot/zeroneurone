import { test, expect } from './fixtures/test';
import { setupCleanEnvironment, createTestDossier, goToHomePage, openDataLakes, createDataLake, dataLakeCard } from './fixtures/test-utils';

/**
 * The home list has two tabs, Dossiers and DataLakes (the shared ones); the tab shown is in the URL
 * (`/?tab=datalakes`), so that a reload or a link returns to it. With no dossier, the presentation's Library
 * button reaches the DataLakes tab.
 */
const csv = (rows: string) => ({ name: 'rows.csv', mimeType: 'text/csv', buffer: Buffer.from(`nom,ville\n${rows}`) });

test('with no dossier, the presentation reaches the DataLakes tab, kept in the URL', async ({ page }) => {
  await setupCleanEnvironment(page);
  await expect(page.getByTestId('landing-section')).toBeVisible();
  await openDataLakes(page);
  await expect(page).toHaveURL(/\/\?tab=datalakes$/);
  await expect(page.getByTestId('home-tab-datalakes')).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByTestId('home-tab-dossiers')).toHaveAttribute('aria-selected', 'false');
  // Nothing in the list yet: the empty state of the dossiers' list, its button opening the creation
  await expect(page.getByTestId('datalakes-empty')).toBeVisible();
  await expect(page.getByTestId('datalakes-empty')).toContainText('No shared DataLake');
  await page.getByTestId('datalakes-empty-new').click();
  await expect(page.getByRole('dialog')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);

  await createDataLake(page, 'Sociétés', csv('Alpha,Paris\n'));
  // A reload returns to the tab, with the list, though there is still no dossier
  await page.reload();
  await expect(page.getByTestId('datalakes-tab')).toBeVisible();
  await expect(dataLakeCard(page)).toHaveCount(1);
  await expect(page.getByTestId('home-tab-datalakes')).toHaveAttribute('aria-selected', 'true');
});

test('the tabs switch, the URL follows, and the search and sort of the DataLakes apply', async ({ page }) => {
  await setupCleanEnvironment(page);
  await createTestDossier(page, 'Enquête');
  await goToHomePage(page);
  await page.getByTestId('view-dossiers-link').click();
  await expect(page.getByTestId('home-tab-dossiers')).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByTestId('new-dossier')).toBeVisible();
  await expect(page).not.toHaveURL(/tab=/);

  // The header's new and import buttons are those of the tab
  await page.getByTestId('home-tab-datalakes').click();
  await expect(page).toHaveURL(/tab=datalakes/);
  await expect(page.getByTestId('new-dossier')).toHaveCount(0);
  await expect(page.getByTestId('new-datalake')).toBeVisible();
  await expect(page.getByTestId('referential-import')).toBeVisible();

  await createDataLake(page, 'Alpha', csv('Alpha,Paris\nBeta,Lyon\n'));
  await createDataLake(page, 'Bêta', csv('Alpha,Paris\n'));
  const names = page.getByTestId('referential-row').locator('h3');
  // By name, then newest first
  await expect(names).toHaveText(['Alpha', 'Bêta']);
  await page.getByTestId('datalakes-sort').selectOption('created');
  await expect(names).toHaveText(['Bêta', 'Alpha']);
  await page.getByTestId('datalakes-sort').selectOption('name');
  await page.getByTestId('datalakes-search').fill('bê');
  await expect(names).toHaveText(['Bêta']);
  await expect(dataLakeCard(page, 'Bêta').getByTestId('referential-elements-count')).toHaveText('1');
  await page.getByTestId('datalakes-search').fill('zzz');
  await expect(page.getByTestId('datalakes-no-results')).toBeVisible();
  await expect(page.getByTestId('datalakes-empty')).toHaveCount(0);
  await page.getByTestId('datalakes-no-results').getByRole('button').click();
  await expect(names).toHaveText(['Alpha', 'Bêta']);

  // Back to the dossiers; a reload keeps the tab shown
  await page.getByTestId('home-tab-dossiers').click();
  await expect(page).not.toHaveURL(/tab=/);
  await expect(page.getByTestId('new-dossier')).toBeVisible();
  await page.getByTestId('home-tab-datalakes').click();
  await page.reload();
  await expect(page.getByTestId('datalakes-tab')).toBeVisible();
  await expect(dataLakeCard(page)).toHaveCount(2);
});
