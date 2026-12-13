import { test, expect, type Page } from '@playwright/test';
import { setupCleanEnvironment, goToHomePage, openDataLakes, openDataLake, runMassQuery } from './fixtures/test-utils';

/**
 * The query panel of a shared DataLake's page (the dossier's panel, in a column beside the table): its text
 * editor and its run on the DataLake's base; the table shows only the rows found, the clear button brings the
 * whole table back, a query replaces the search and the tag, a syntax error is shown as in the dossier's panel.
 */
test.use({ locale: 'en-US' });

const seed = (page: Page) =>
  page.evaluate(async () => {
    const s = await import('/src/db/storageSelect.ts');
    const d = await import('/src/db/importedData.ts');
    const { writeRows } = await import('/src/services/dataLakeWrite.ts');
    const id = await s.createReferential('Annuaire');
    const elements = [
      { id: '1', label: 'Antenne Glenay', kind: 'Antenne', properties: { ville: 'Glenay' } },
      { id: '2', label: 'Antenne Faye', kind: 'Antenne', properties: { ville: 'Faye' } },
      { id: '3', label: 'Mairie Faye', kind: 'Mairie', properties: { ville: 'Faye' } },
      { id: '4', label: 'Mairie Thouars', kind: 'Mairie', properties: { ville: 'Thouars' } },
    ];
    await s.withReferentialBase(id, async (base) => {
      await base.ensureCollection(d.IMPORTED_ELEMENTS);
      await writeRows(base as never, { elements: [elements as never], links: [[]] });
      await s.setReferentialCounts(id, { elements: elements.length, links: 0 });
    });
    return id;
  });

const openPanel = async (page: Page) => {
  await page.getByTestId('datalake-tab-query').click();
  const panel = page.getByTestId('datalake-query-panel');
  await expect(panel).toBeVisible();
  await panel.getByRole('button', { name: 'Text', exact: true }).click();
  return { panel, editor: panel.locator('textarea') };
};

test('a query filters the table, is cleared, and replaces the search and the tag', async ({ page }) => {
  await setupCleanEnvironment(page);
  await seed(page);
  await goToHomePage(page);
  await openDataLakes(page);
  await openDataLake(page, 'Annuaire');
  const rows = page.getByTestId('datalake-row');
  await expect(rows).toHaveCount(4);
  const { panel, editor } = await openPanel(page);

  // A query on the tag: the indexes it lacks are built, then the table shows the rows found
  await editor.fill('tag = "Antenne"');
  await runMassQuery(page);
  await expect(rows).toHaveCount(2, { timeout: 20_000 });
  await expect(rows.first()).toContainText('Antenne');
  await expect(panel.getByTestId('query-mass-count')).toHaveText(/2/);
  await expect(page.getByTestId('datalake-range')).toContainText('1–2');
  await expect(page.getByTestId('datalake-query-partial')).toHaveCount(0);
  // Nothing of a dossier in the panel: the rows are in the table
  await expect(panel.getByTestId('query-mass-edit')).toHaveCount(0);
  await expect(panel.getByTestId('query-mass-delete')).toHaveCount(0);

  // Typed in part: nothing run, the last answer stays; complete, still not run until Ctrl + Enter
  await editor.fill('tag = "Mairie" AND ville =');
  await expect(page.getByTestId('query-run')).toBeDisabled();
  await page.waitForTimeout(600);
  await expect(rows).toHaveCount(2);
  await editor.fill('tag = "Mairie" AND ville = "Faye"');
  await expect(page.getByTestId('query-run')).toBeEnabled();
  await page.waitForTimeout(600);
  await expect(rows).toHaveCount(2);
  await editor.press('Control+Enter');
  await expect(page.getByTestId('query-run')).toBeDisabled({ timeout: 20_000 });

  // Another one, with an AND
  await editor.fill('tag = "Mairie" AND ville = "Faye"');
  await runMassQuery(page);
  await expect(rows).toHaveCount(1, { timeout: 20_000 });
  await expect(rows.first()).toContainText('Mairie Faye');

  // A query that finds nothing: an empty table
  await editor.fill('ville = "Nulle part"');
  await runMassQuery(page);
  await expect(panel.getByTestId('query-mass-count')).toHaveText(/0/, { timeout: 20_000 });
  await expect(rows).toHaveCount(0);

  // The clear button gives the whole table back
  await panel.getByTestId('datalake-query-clear').click();
  await expect(editor).toHaveValue('');
  await expect(rows).toHaveCount(4);

  // Typing in the search ends the query
  await editor.fill('tag = "Antenne"');
  await runMassQuery(page);
  await expect(rows).toHaveCount(2, { timeout: 20_000 });
  await page.getByTestId('datalake-search').fill('Thouars');
  await expect(editor).toHaveValue('');
  await expect(rows).toHaveCount(1);
  await page.getByTestId('datalake-search').fill('');

  // A tag chosen under the Detail tab ends the query
  await editor.fill('tag = "Antenne"');
  await runMassQuery(page);
  await expect(rows).toHaveCount(2, { timeout: 20_000 });
  await page.getByTestId('datalake-tab-detail').click();
  await page.getByTestId('datalake-tag-bar').filter({ hasText: 'Mairie' }).click();
  await page.getByTestId('datalake-tab-query').click();
  await expect(editor).toHaveValue('');
  await expect(rows).toHaveCount(2);
  await expect(rows.first()).toContainText('Mairie');

  // As in a dossier, the query lives on under the Detail tab and while the panel is folded (a dot on its tab);
  // the cross ends it
  await page.getByTestId('datalake-tag-chip-clear').click();
  await editor.fill('tag = "Antenne"');
  await runMassQuery(page);
  await expect(rows).toHaveCount(2, { timeout: 20_000 });
  await page.getByTestId('datalake-tab-detail').click();
  await expect(panel).toBeHidden();
  await expect(page.getByTestId('datalake-detail')).toBeVisible();
  await expect(rows).toHaveCount(2);
  await page.getByTestId('datalake-side-collapse').click();
  await expect(rows).toHaveCount(2);
  await page.getByTestId('datalake-tab-query').click();
  await expect(panel).toBeVisible();
  await page.getByTestId('datalake-query-clear').click();
  await expect(rows).toHaveCount(4);
});

test('a syntax error is shown, and a query on links shows no element', async ({ page }) => {
  await setupCleanEnvironment(page);
  await seed(page);
  await goToHomePage(page);
  await openDataLakes(page);
  await openDataLake(page, 'Annuaire');
  const rows = page.getByTestId('datalake-row');
  const { panel, editor } = await openPanel(page);

  await editor.fill('tag = "Mairie"');
  await runMassQuery(page);
  await expect(rows).toHaveCount(2, { timeout: 20_000 });
  await editor.fill('ville =');
  await runMassQuery(page);
  await expect(panel.locator('.text-error')).toBeVisible();
  // A query that does not parse (typed in part) runs nothing: the last answer stays
  await expect(page.getByTestId('query-run')).toBeDisabled();
  await expect(rows).toHaveCount(2);
  await editor.fill('type = "link"');
  await runMassQuery(page);
  await expect(rows).toHaveCount(0, { timeout: 20_000 });
  await panel.getByTestId('datalake-query-clear').click();
  await expect(rows).toHaveCount(4);
});

test('the guided and visual editors are those of the dossier', async ({ page }) => {
  await setupCleanEnvironment(page);
  await seed(page);
  await goToHomePage(page);
  await openDataLakes(page);
  await openDataLake(page, 'Annuaire');
  const { panel } = await openPanel(page);
  await expect(panel.getByTestId('query-mode-guided')).toBeVisible({ timeout: 15_000 });
  await panel.getByTestId('query-mode-guided').click();
  await expect(panel.locator('textarea')).toHaveCount(0);
  await panel.getByRole('button', { name: 'Visual', exact: true }).click();
  await expect(panel.locator('textarea')).toHaveCount(0);
});

test('a property of dates: a date picker in the visual editor, a date as the interface writes it in the text one', async ({ page }) => {
  await setupCleanEnvironment(page);
  await page.evaluate(async () => {
    const s = await import('/src/db/storageSelect.ts');
    const d = await import('/src/db/importedData.ts');
    const { writeRows } = await import('/src/services/dataLakeWrite.ts');
    const id = await s.createReferential('Personnes');
    const elements = [
      { id: '1', label: 'Dupont', kind: 'Personne', properties: { 'Date de naissance': '1982-01-15', ville: 'Faye' } },
      { id: '2', label: 'Martin', kind: 'Personne', properties: { 'Date de naissance': '1990-06-01', ville: 'Faye' } },
      { id: '3', label: 'Durand', kind: 'Personne', properties: { 'Date de naissance': '1975-12-24', ville: 'Thouars' } },
    ];
    await s.withReferentialBase(id, async (base) => {
      await base.ensureCollection(d.IMPORTED_ELEMENTS);
      await writeRows(base as never, { elements: [elements as never], links: [[]] });
      await s.setReferentialCounts(id, { elements: elements.length, links: 0 });
    });
  });
  await goToHomePage(page);
  await openDataLakes(page);
  await openDataLake(page, 'Personnes');
  const rows = page.getByTestId('datalake-row');
  await expect(rows).toHaveCount(3);
  await page.getByTestId('datalake-tab-query').click();
  const panel = page.getByTestId('datalake-query-panel');
  await expect(panel).toBeVisible();

  // Visual: the property of dates is chosen, a date picker is offered, the day chosen finds its row
  await panel.getByRole('button', { name: 'Visual', exact: true }).click();
  await panel.getByRole('button', { name: 'Add condition' }).click();
  const field = panel.locator('select').first();
  await expect(field.locator('option', { hasText: 'Date de naissance' })).toHaveCount(1, { timeout: 15_000 });
  await field.selectOption('Date de naissance');
  const picker = panel.locator('input[type="date"]');
  await expect(picker).toBeVisible();
  const operators = await panel.locator('select').nth(1).locator('option').allTextContents();
  expect(operators).toEqual(expect.arrayContaining(['=', '!=', '>', '>=', '<', '<=']));
  await picker.fill('1982-01-15');
  await runMassQuery(page);
  await expect(rows).toHaveCount(1, { timeout: 20_000 });
  await expect(rows.first()).toContainText('Dupont');
  await expect(panel.getByTestId('query-mass-count')).toHaveText(/1/);
  // A text property has no picker
  await field.selectOption('ville');
  await expect(picker).toHaveCount(0);
  await field.selectOption('Date de naissance');

  // Text: the date as this interface writes it (month/day/year in English)
  await panel.getByRole('button', { name: 'Text', exact: true }).click();
  const editor = panel.locator('textarea');
  await expect(editor).toHaveValue(/1982-01-15/);
  await editor.fill('"Date de naissance" = 01/15/1982');
  await runMassQuery(page);
  await expect(rows).toHaveCount(1, { timeout: 20_000 });
  await expect(rows.first()).toContainText('Dupont');
  await editor.fill('"Date de naissance" < 01/01/1990');
  await runMassQuery(page);
  await expect(rows).toHaveCount(2, { timeout: 20_000 });
  // Quoted, it is text: nothing
  await editor.fill('"Date de naissance" = "01/15/1982"');
  await runMassQuery(page);
  await expect(panel.getByTestId('query-mass-count')).toHaveText(/0/, { timeout: 20_000 });
  // A day that does not exist is a syntax error: nothing run, the last answer (none found) stays
  await editor.fill('"Date de naissance" = 13/32/1982');
  await runMassQuery(page);
  await expect(panel.locator('.text-error')).toBeVisible();
  await expect(rows).toHaveCount(0);
});
