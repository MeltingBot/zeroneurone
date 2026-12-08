import { test, expect } from '@playwright/test';
import { setupCleanEnvironment, createTestDossier } from './fixtures/test-utils';

/**
 * A link of the DataLake's canvas, close enough: its label in its middle;
 * clicked (not a dot): one end opens in the panel, its links with the other
 * unfolded, with their type and fields.
 */
test('a link of the DataLake clicked shows its fields', async ({ page }) => {
  await setupCleanEnvironment(page);
  await createTestDossier(page, 'Liens');
  const dossierUrl = page.url();
  const dossierId = dossierUrl.split('/dossier/')[1]?.split(/[?#/]/)[0] ?? '';
  await page.evaluate(async (dossierId) => {
    const [{ withDossierBase }, d] = await Promise.all([import('/src/db/storageSelect.ts'), import('/src/db/importedData.ts')]);
    await withDossierBase(dossierId as never, async (base) => {
      await base.ensureCollection(d.IMPORTED_ELEMENTS);
      await base.ensurePointIndex(d.IMPORTED_ELEMENTS, d.CANVAS_INDEX, { x: 'position.x', y: 'position.y' });
      await base.ensureTextIndex(d.IMPORTED_ELEMENTS, d.IMPORTED_TEXT, ['label']);
      await base.putMany(d.IMPORTED_ELEMENTS, [
        { id: 'jean', label: 'Jean ARMANDO', position: { x: 0, y: 0 } },
        { id: 'ville', label: 'Sainte-Colombe', position: { x: 400, y: 0 } },
      ]);
      const load = await base.bulkLoad(d.IMPORTED_LINKS, { edges: d.IMPORTED_EDGES });
      await load.add([{ id: 'm1', fromId: 'jean', toId: 'ville', at: Date.UTC(2020, 2, 15), type: 'Mandat', properties: { Fonction: 'Maire' } }]);
      await load.commit();
    });
  }, dossierId);
  await page.goto('/');
  await page.goto(dossierUrl);
  await page.getByTestId('tab-datalake').click();
  await expect(page.locator('.react-flow')).toBeVisible({ timeout: 30_000 });
  // The view centred on the middle of the link, at zoom 1; asked again until it holds
  const centre = () => page.evaluate(async () => {
    const { useViewStore } = await import('/src/stores/viewStore.ts');
    const box = document.querySelector('.react-flow')!.getBoundingClientRect();
    const want = { x: box.width / 2 - 200, y: box.height / 2, zoom: 1 };
    const v = useViewStore.getState().viewport;
    const held = Math.abs(v.x - want.x) <= 1 && Math.abs(v.y - want.y) <= 1 && v.zoom === 1;
    if (!held) useViewStore.getState().requestViewportChange(want);
    return { held, x: box.left + box.width / 2, y: box.top + box.height / 2 };
  });
  await expect.poll(async () => (await centre()).held, { timeout: 15_000 }).toBe(true);
  const at = await centre();
  await expect(page.getByTestId('canvas-mass-layer')).toHaveAttribute('data-mass-mode', 'detail');
  // Nothing of the graph's own settings in the DataLake (grid, alignment, minimap, comments, media); redaction stays
  await expect(page.getByTitle(/^(Snap to grid|Grille magnétique)$/)).toHaveCount(0);
  await expect(page.getByTitle(/^Minimap$/)).toHaveCount(0);
  await expect(page.getByTitle(/comment/i)).toHaveCount(0);
  await page.getByTitle(/^(Anonymous mode \(redaction\)|Mode anonyme \(caviardage\))$/).click();
  await expect(page.getByTestId('canvas-mass-layer')).toHaveAttribute('data-mass-redacted', '1');
  await page.getByTitle(/^(Anonymous mode \(redaction\)|Mode anonyme \(caviardage\)|Show names|Afficher les noms)$/).first().click();
  await expect(page.getByTestId('canvas-mass-layer')).toHaveAttribute('data-mass-redacted', '0');
  // Its label written in its middle (its type, read once on screen)
  await expect(page.getByTestId('canvas-mass-layer')).toHaveAttribute('data-mass-link-labels', '1');
  await page.waitForTimeout(500);
  await page.mouse.click(at.x, at.y);
  await expect(page.getByTestId('imported-panel')).toContainText('Jean ARMANDO');
  const link = page.getByTestId('imported-contact-link');
  await expect(link).toHaveCount(1);
  await expect(link).toContainText('Mandat');
  // Alone between the two: its properties unfolded, one key per line
  const fields = link.getByTestId('imported-contact-link-properties');
  await expect(fields).toContainText('Fonction');
  await expect(fields).toContainText('Maire');
});
