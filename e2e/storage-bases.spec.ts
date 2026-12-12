import { test, expect } from '@playwright/test';
import { setupCleanEnvironment, goToHomePage, createTestDossier } from './fixtures/test-utils';

/**
 * The Storage window shows the NeuroneDB bases (in OPFS) beside IndexedDB: their weight apart from the attached
 * files, and under Maintenance one line per base, named after its dossier or its shared DataLake.
 */
test.use({ locale: 'en-US' });

test('the Storage window lists the NeuroneDB bases of the dossiers and the shared DataLakes', async ({ page }) => {
  test.setTimeout(120_000);
  await setupCleanEnvironment(page);
  await createTestDossier(page, 'Dossier en base');
  await page.evaluate(async () => {
    const s = await import('/src/db/storageSelect.ts');
    const d = await import('/src/db/importedData.ts');
    const { writeRows } = await import('/src/services/dataLakeWrite.ts');
    const id = await s.createReferential('Lac partagé');
    await s.withReferentialBase(id, async (base) => {
      await base.ensureCollection(d.IMPORTED_ELEMENTS);
      await writeRows(base as never, { elements: [[{ id: '1', label: 'Un', kind: 'Tag', properties: {} }] as never], links: [[]] });
      await s.setReferentialCounts(id, { elements: 1, links: 0 });
    });
  });
  await goToHomePage(page);

  // The presentation's footer, or the list's toolbar
  await page.getByRole('button', { name: 'Storage', exact: true }).first().click();
  // The share of the bases in what is measured
  await expect(page.getByRole('dialog').getByText(/^NeuroneDB \d/)).toBeVisible({ timeout: 20_000 });
  await page.getByRole('button', { name: 'Maintenance' }).click();
  await expect(page.getByTestId('storage-neuronedb')).toContainText('base(s)');
  const bases = page.getByTestId('storage-base');
  await expect(bases.filter({ hasText: 'Lac partagé' })).toHaveCount(1);
  await expect(bases.filter({ hasText: 'Dossier en base' })).toHaveCount(1);
});
