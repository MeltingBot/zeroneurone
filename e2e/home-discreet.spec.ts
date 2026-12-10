import { test, expect, type Page } from '@playwright/test';
import { setupCleanEnvironment, createTestDossier, goToHomePage, openDataLakes, openDataLake } from './fixtures/test-utils';

/**
 * The discreet mode: a dossier marked hidden shows as grey bars (nothing of its text in the DOM), is not found by
 * the search nor the tag filter, and still opens; outside the mode it is shown, with a marker.
 */
const SECRET = 'Affaire Tournesol';
const TAG = 'tag-reserve';
const idOfUrl = (page: Page) => new URL(page.url()).pathname.split('/').pop() ?? '';

test('discreet mode masks the hidden dossier on the home page and the DataLake page', async ({ page }) => {
  await setupCleanEnvironment(page);
  await createTestDossier(page, SECRET);
  const dossierId = idOfUrl(page);
  await page.evaluate(async ({ id, tag }) => {
    const { dossierRepository } = await import('/src/db/repositories/dossierRepository.ts');
    await dossierRepository.update(id as never, { tags: [tag] });
    const s = await import('/src/db/storageSelect.ts');
    const d = await import('/src/db/importedData.ts');
    const { writeRows } = await import('/src/services/dataLakeWrite.ts');
    const { recordCopies } = await import('/src/services/referentialCopies.ts');
    const lake = await s.createReferential('Annuaire');
    await s.withReferentialBase(lake, async (base) => {
      await base.ensureCollection(d.IMPORTED_ELEMENTS);
      await writeRows(base as never, { elements: [[{ id: '1', label: 'Ligne', kind: 'K' }] as never], links: [[]] });
      await s.setReferentialCounts(lake, { elements: 1, links: 0 });
    });
    await recordCopies(id as never, lake, ['1']);
  }, { id: dossierId, tag: TAG });
  await goToHomePage(page);
  await page.getByTestId('view-dossiers-link').click();

  const card = page.getByTestId(`dossier-card-${dossierId}`);
  await expect(card).toContainText(SECRET);
  await card.getByTestId('card-menu').click();
  await page.getByTestId('hide-discreet-action').click();
  // Outside discreet mode: shown as usual, with the marker
  await expect(card).toContainText(SECRET);
  await expect(card.getByTestId('card-hidden-discreet')).toBeVisible();

  const toggle = page.getByTestId('discreet-mode-toggle');
  await expect(toggle).toHaveAttribute('aria-pressed', 'false');
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-pressed', 'true');
  await expect(card).toHaveAttribute('data-redacted', 'true');
  const html = await page.content();
  expect(html).not.toContain(SECRET);
  expect(html).not.toContain('Tournesol');
  expect(html).not.toContain(TAG);

  // The search finds nothing, and shows nothing of the name
  const search = page.getByPlaceholder(/./).first();
  await search.fill('Tournesol');
  await expect(card).toHaveCount(0);
  await expect(page.getByTestId('dossier-list')).not.toContainText(SECRET);
  await search.fill('');
  await expect(card).toHaveCount(1);

  // The DataLake page: the dossier using it is masked too
  await page.getByTestId('home-tab-datalakes').click();
  await openDataLake(page, 'Annuaire');
  const uses = page.getByTestId('datalake-uses');
  await expect(uses.getByTestId('datalake-use-link')).toHaveAttribute('data-redacted', 'true');
  expect(await page.content()).not.toContain('Tournesol');
  await page.getByTestId('referential-delete').click();
  const uses2 = page.getByTestId('referential-delete-uses');
  await expect(uses2).toBeVisible();
  await expect(uses2).not.toContainText('Tournesol');
  expect(await page.content()).not.toContain('Tournesol');
  await page.keyboard.press('Escape');

  // The card still opens the dossier
  await page.getByTestId('datalake-back').click();
  await page.getByTestId('home-tab-dossiers').click();
  await page.getByTestId(`dossier-card-${dossierId}`).click();
  await expect(page).toHaveURL(new RegExp(`/dossier/${dossierId}$`));

  // Discreet mode off: the name is back
  await goToHomePage(page);
  await page.getByTestId('view-dossiers-link').click();
  await page.getByTestId('discreet-mode-toggle').click();
  await expect(page.getByTestId(`dossier-card-${dossierId}`)).toContainText(SECRET);
  await openDataLakes(page);
  await openDataLake(page, 'Annuaire');
  await expect(page.getByTestId('datalake-uses')).toContainText(SECRET);
});

test('discreet mode masks a hidden DataLake in its tab and in the merge choices', async ({ page }) => {
  const LAKE = 'Écoutes Zéphyr';
  await setupCleanEnvironment(page);
  await page.evaluate(async (name) => {
    const s = await import('/src/db/storageSelect.ts');
    await s.createReferential(name);
    await s.createReferential('Annuaire');
  }, LAKE);
  await openDataLakes(page);

  const secret = page.locator('[data-testid^="referential-card-"]', { hasText: LAKE });
  await secret.getByTestId('referential-card-menu').click();
  await page.getByTestId('referential-hide-discreet').click();
  await expect(secret.getByTestId('referential-hidden-discreet')).toBeVisible();
  const secretId = ((await secret.getAttribute('data-testid')) ?? '').replace('referential-card-', '');

  await page.getByTestId('discreet-mode-toggle').click();
  const masked = page.getByTestId(`referential-card-${secretId}`);
  await expect(masked.getByTestId('referential-row')).toHaveAttribute('data-redacted', 'true');
  expect(await page.content()).not.toContain('Zéphyr');

  // The search does not find it
  await page.getByTestId('datalakes-search').fill('Zéph');
  await expect(masked).toHaveCount(0);
  await page.getByTestId('datalakes-search').fill('');

  // Merging the other one: the hidden DataLake is offered under a neutral name
  const other = page.locator('[data-testid^="referential-card-"]', { hasText: 'Annuaire' });
  await other.getByTestId('referential-card-menu').click();
  await page.getByTestId('referential-merge').click();
  await expect(page.getByTestId('referential-merge-into')).toBeVisible();
  expect(await page.content()).not.toContain('Zéphyr');
  await page.keyboard.press('Escape');

  // Its masked menu only shows it again
  await masked.getByTestId('referential-card-menu').click();
  await expect(page.getByTestId('referential-delete')).toHaveCount(0);
  await page.getByTestId('referential-hide-discreet').click();
  await expect(page.getByTestId(`referential-card-${secretId}`)).toContainText(LAKE);
});
