import { test, expect } from '@playwright/test';
import { setupCleanEnvironment, createTestDossier } from './fixtures/test-utils';

/**
 * A copy of a DataLake row, in the detail panel: its origin (the DataLake
 * property) is read only, cannot be extracted, keeps its grading, and cannot
 * be removed while its row is in the dossier's DataLake; once the DataLake is
 * emptied, it can.
 */
test('the DataLake origin of a copy is read only, kept while its row is there', async ({ page }) => {
  await setupCleanEnvironment(page);
  await createTestDossier(page, 'Origin');
  const dossierUrl = page.url();
  const dossierId = dossierUrl.split('/dossier/')[1]?.split(/[?#/]/)[0] ?? '';
  await page.evaluate(async (dossierId) => {
    const [{ withDossierBase }, d] = await Promise.all([import('/src/db/storageSelect.ts'), import('/src/db/importedData.ts')]);
    await withDossierBase(dossierId as never, async (base) => {
      await base.ensureCollection(d.IMPORTED_ELEMENTS);
      await base.ensurePointIndex(d.IMPORTED_ELEMENTS, d.CANVAS_INDEX, { x: 'position.x', y: 'position.y' });
      await base.putMany(d.IMPORTED_ELEMENTS, [{ id: 'site-1', label: 'Site 1', position: { x: 0, y: 0 }, properties: { op: 'FREE' } }]);
    });
  }, dossierId);
  await page.goto('/');
  await page.goto(dossierUrl);
  await expect(page.getByTestId('tab-datalake')).toBeVisible({ timeout: 30_000 });
  // The row copied into the graph, as the DataLake panel does
  await page.evaluate(async (dossierId) => {
    const [{ withLakeBase }, d, { rowOf }, { addImportedRows }] = await Promise.all([
      import('/src/db/storageSelect.ts'), import('/src/db/importedData.ts'), import('/src/services/dataLakeRows.ts'), import('/src/components/panels/ImportedRowList.tsx'),
    ]);
    const docs = await withLakeBase(dossierId, (base) => base.getMany(d.IMPORTED_ELEMENTS, ['site-1']));
    await addImportedRows((docs ?? []).filter((x): x is NonNullable<typeof x> => x !== null).map(rowOf), dossierId);
  }, dossierId);
  await expect(page.locator('.react-flow__node')).toHaveCount(1);

  await page.locator('.react-flow__node').first().click();
  await page.getByRole('button', { name: /^(Properties|Propriétés)/i }).first().click();
  const origin = page.getByTestId('property-read-only');
  await expect(origin).toHaveText('site-1');
  // Not removable, not extractable; its grading stays
  await expect(page.getByRole('button', { name: /^(Delete property|Supprimer la propriété) DataLake$/ })).toHaveCount(0);
  await expect(page.getByRole('button', { name: /^(Delete property|Supprimer la propriété) op$/ })).toHaveCount(1);
  await expect(page.getByTitle(/Extract to element|Extraire en élément/)).toHaveCount(1); // op's only
  await expect(page.getByTestId('grading-badge')).toHaveCount(2);

  // The DataLake emptied: the row is gone, its origin can be removed
  await page.evaluate(async (dossierId) => {
    const [{ withLakeBase }, { emptyDataLake }, { dossierMassChanged }] = await Promise.all([
      import('/src/db/storageSelect.ts'), import('/src/services/dataLakeEmpty.ts'), import('/src/hooks/useDossierMass.ts'),
    ]);
    await withLakeBase(dossierId, (base) => emptyDataLake(base));
    dossierMassChanged(dossierId);
  }, dossierId);
  await expect(page.getByRole('button', { name: /^(Delete property|Supprimer la propriété) DataLake$/ })).toHaveCount(1);
  await expect(origin).toHaveText('site-1');
});
