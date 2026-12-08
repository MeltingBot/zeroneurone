import { test, expect } from '@playwright/test';
import { setupCleanEnvironment, createTestDossier, goToHomePage } from './fixtures/test-utils';

/**
 * A referential previewed in the referentials window (referentialPreview.ts): a click on its name shows
 * its tags with their counts, the fields its search reads and its first rows with their most frequent
 * properties; nothing in it changes.
 */
test('a referential previewed under its row, read only', async ({ page }) => {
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
  await page.locator('[data-testid="view-dossiers-link"]').click();
  await page.getByTestId('referentials-button').click();
  await expect(page.getByTestId('referential-preview')).toHaveCount(0);
  await page.getByTestId('referential-preview-toggle').click();

  await expect(page.getByTestId('referential-preview-kinds')).toContainText('Antenne (2), Mairie (1)');
  await expect(page.getByTestId('referential-preview-searched')).toContainText('insee');
  const table = page.getByTestId('referential-preview-rows');
  await expect(table.locator('tbody tr')).toHaveCount(3);
  // The most frequent property first
  await expect(table.locator('thead th').nth(2)).toHaveText('insee');
  await expect(table).toContainText('Antenne Glénay');
  await expect(table).toContainText('Orange');

  // Closed by a second click; nothing written meanwhile
  await page.getByTestId('referential-preview-toggle').click();
  await expect(page.getByTestId('referential-preview')).toHaveCount(0);
  expect(await stats()).toBe(before);
});
