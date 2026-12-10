import { test, expect } from '@playwright/test';
import { setupCleanEnvironment, createTestDossier, goToHomePage, openDataLakes, openDataLake } from './fixtures/test-utils';

/**
 * A referential seen on its page (referentialBrowse.ts): a click on its card opens it and shows its rows with
 * all their properties, its tags with their counts, the fields its search reads; nothing in it changes.
 */
test('a referential seen on its page, read only', async ({ page }) => {
  await setupCleanEnvironment(page);
  await createTestDossier(page, 'Enquête');
  const id = await page.evaluate(async () => {
    const s = await import('/src/db/storageSelect.ts');
    const d = await import('/src/db/importedData.ts');
    const { writeRows } = await import('/src/services/dataLakeWrite.ts');
    const ref = await s.createReferential('Antennes');
    await s.withReferentialBase(ref, async (base) => {
      await base.ensureCollection(d.IMPORTED_ELEMENTS);
      await writeRows(base as never, {
        elements: [[
          { id: '1', label: 'Antenne Glénay', kind: 'Antenne', properties: { insee: '79134', exploitant: 'Orange' } },
          { id: '2', label: 'Antenne Bressuire', kind: 'Antenne', properties: { insee: '79049' } },
          { id: '3', label: 'Mairie de Glénay', kind: 'Mairie', properties: { insee: '79134' } },
        ] as never],
      }, { searchable: { elements: ['properties.insee'] } });
      await s.setReferentialCounts(ref, { elements: 3, links: 0 });
    });
    return ref;
  });
  const stats = () => page.evaluate(async (id) => {
    const s = await import('/src/db/storageSelect.ts');
    return s.withReferentialBase(id, async (base) => JSON.stringify((await base.collections()).map((c) => [c.name, c.indexes.length])));
  }, id);
  const before = await stats();

  await goToHomePage(page);
  await openDataLakes(page);
  // The card carries no table: the page of the DataLake does
  await expect(page.getByTestId('datalake-table')).toHaveCount(0);
  await openDataLake(page, 'Antennes');

  await expect(page.getByTestId('datalake-tag-bar')).toHaveText([/Antenne\s*2/, /Mairie\s*1/]);
  // The field the search reads is marked
  await expect(page.locator('[data-testid="datalake-profile-field"][data-field="insee"] [data-testid="datalake-profile-searched"]')).toHaveCount(1);
  const table = page.getByTestId('datalake-rows');
  await expect(table.locator('tbody tr')).toHaveCount(3);
  // The most frequent property first
  await expect(table.locator('thead th').nth(2)).toHaveText('insee');
  await expect(table).toContainText('Antenne Glénay');
  await expect(table).toContainText('Orange');

  // Left by the back button; nothing written meanwhile
  await page.getByTestId('datalake-back').click();
  await expect(page.getByTestId('datalakes-tab')).toBeVisible();
  await expect(page.getByTestId('datalake-table')).toHaveCount(0);
  expect(await stats()).toBe(before);
});
