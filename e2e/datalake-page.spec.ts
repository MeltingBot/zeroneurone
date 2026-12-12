import { test, expect, type Page } from '@playwright/test';
import { setupCleanEnvironment, createTestDossier, goToHomePage, openDataLakes, openDataLake, dataLakeCard, dataLakeAction } from './fixtures/test-utils';

/**
 * The page of a DataLake (/datalake/:id): opened by a click on its card, it shows its rows, tags and the dossiers
 * using it, renames it in its title, deletes it (back to the list) or merges it away (on to the target); the
 * back button returns to the DataLakes tab; the URL of a DataLake that is gone returns to the list.
 */

/** « Source » and « Cible » with a row each; « Source » attached to `dossierId` (a copy of its row). */
const seed = (page: Page, dossierId: string | null) =>
  page.evaluate(async (dossierId) => {
    const s = await import('/src/db/storageSelect.ts');
    const d = await import('/src/db/importedData.ts');
    const { writeRows } = await import('/src/services/dataLakeWrite.ts');
    const { recordCopies } = await import('/src/services/referentialCopies.ts');
    const fill = async (id: string, elements: Array<Record<string, unknown>>) => {
      await s.withReferentialBase(id, async (base) => {
        await base.ensureCollection(d.IMPORTED_ELEMENTS);
        await writeRows(base as never, { elements: [elements as never], links: [[]] });
        await s.setReferentialCounts(id, { elements: elements.length, links: 0 });
      });
    };
    const source = await s.createReferential('Source');
    const target = await s.createReferential('Cible');
    await fill(source, [
      { id: '1', label: 'Antenne Glénay', kind: 'Antenne', properties: { insee: '79134' } },
      { id: '2', label: 'Mairie Faye', kind: 'Mairie' },
    ]);
    await fill(target, [{ id: '3', label: 'Antenne Faye', kind: 'Antenne' }]);
    if (dossierId) await recordCopies(dossierId as never, source, ['1']);
    return { source, target };
  }, dossierId);

const idOfUrl = (page: Page) => new URL(page.url()).pathname.split('/').pop() ?? '';

test('a card opens the page: preview, dossiers using it, title renamed in place, back to the tab', async ({ page }) => {
  await setupCleanEnvironment(page);
  await createTestDossier(page, 'Enquête antennes');
  const dossierId = idOfUrl(page);
  const { source } = await seed(page, dossierId);
  await goToHomePage(page);
  await openDataLakes(page);

  await openDataLake(page, 'Source');
  await expect(page).toHaveURL(new RegExp(`/datalake/${source}$`));
  await expect(page.getByTestId('datalake-title')).toHaveValue('Source');
  await expect(page.getByTestId('datalake-tag-bar')).toHaveText([/Antenne\s*1/, /Mairie\s*1/]);
  await expect(page.getByTestId('datalake-row')).toHaveCount(2);
  await expect(page.getByTestId('referential-elements-count')).toHaveText('2');
  const uses = page.getByTestId('datalake-uses');
  await expect(uses).toContainText('Enquête antennes');
  // The tags managed from the page, as in a dossier
  // Its tags without a look listed apart: one opens the editor under its name
  await page.getByTestId('datalake-tag-manager').click();
  await expect(page.getByTestId('tagset-bare')).toHaveText(['Antenne', 'Mairie']);
  await page.getByTestId('tagset-bare').first().click();
  await expect(page.getByRole('dialog').getByRole('textbox').first()).toHaveValue('Antenne');
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(1);
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);

  // The title is the rename: Enter confirms, Escape gives up
  const title = page.getByTestId('datalake-title');
  await title.fill('Annuaire');
  await title.press('Escape');
  await expect(title).toHaveValue('Source');
  const names = () => page.evaluate(async () => (await (await import('/src/db/storageSelect.ts')).listReferentials()).map((r) => r.name).sort());
  await page.waitForTimeout(300);
  expect(await names()).toEqual(['Cible', 'Source']);
  await title.fill('Annuaire');
  await title.press('Enter');
  await expect.poll(() => page.evaluate(async () => (await (await import('/src/db/storageSelect.ts')).listReferentials()).map((r) => r.name).sort())).toEqual(['Annuaire', 'Cible']);
  await page.reload();
  await expect(page.getByTestId('datalake-title')).toHaveValue('Annuaire');

  // The back button: always the DataLakes tab
  await page.getByTestId('datalake-back').click();
  await expect(page).toHaveURL(/\/\?tab=datalakes$/);
  await expect(page.getByTestId('datalakes-tab')).toBeVisible();
  await expect(dataLakeCard(page, 'Annuaire')).toHaveCount(1);

  // A dossier using it: its link opens the dossier
  await openDataLake(page, 'Annuaire');
  await page.getByTestId('datalake-use-link').click();
  await expect(page).toHaveURL(new RegExp(`/dossier/${dossierId}$`));
});

test('deleted from its page: back to the list; the URL of a DataLake gone returns to the list', async ({ page }) => {
  await setupCleanEnvironment(page);
  await createTestDossier(page, 'Autre enquête');
  const { source, target } = await seed(page, null);
  await goToHomePage(page);
  await openDataLakes(page);
  await openDataLake(page, 'Source');

  await page.getByTestId('referential-delete').click();
  await page.getByTestId('confirm-delete').click();
  await expect(page).toHaveURL(/\/\?tab=datalakes$/);
  await expect(page.getByTestId('datalakes-tab')).toBeVisible();
  await expect(dataLakeCard(page)).toHaveCount(1);

  // Typed or bookmarked: the DataLake is gone, the list is shown
  await page.goto(`/datalake/${source}`);
  await expect(page).toHaveURL(/\/\?tab=datalakes$/);
  await expect(page.getByTestId('datalakes-tab')).toBeVisible();
  // The one that remains opens
  await page.goto(`/datalake/${target}`);
  await expect(page.getByTestId('datalake-title')).toHaveValue('Cible');
  // The only DataLake: nothing to merge it into
  await expect(page.getByTestId('referential-merge')).toBeDisabled();
});

test('merged away from its page: the page of the target, the source gone', async ({ page }) => {
  await setupCleanEnvironment(page);
  await createTestDossier(page, 'Autre enquête');
  const { source, target } = await seed(page, null);
  await page.goto(`/datalake/${source}`);
  await expect(page.getByTestId('datalake-title')).toHaveValue('Source');

  await page.getByTestId('referential-merge').click();
  await expect(page.getByTestId('referential-merge-into')).toHaveValue(target);
  await page.getByTestId('referential-merge-drop').check();
  await page.getByTestId('referential-merge-go').click();

  await expect(page).toHaveURL(new RegExp(`/datalake/${target}$`));
  await expect(page.getByTestId('datalake-title')).toHaveValue('Cible');
  await expect(page.getByTestId('referential-elements-count')).toHaveText('3');
  await expect(page.getByTestId('datalake-tag-bar')).toHaveText([/Antenne\s*2/, /Mairie\s*1/]);
  await expect(page.getByTestId('datalake-row')).toHaveCount(3);
  // Its card menu also reaches the actions of the list
  await page.getByTestId('datalake-back').click();
  await expect(dataLakeCard(page)).toHaveCount(1);
  await dataLakeAction(dataLakeCard(page, 'Cible'), 'rename');
  await expect(page.getByTestId('rename-confirm')).toBeVisible();
});
