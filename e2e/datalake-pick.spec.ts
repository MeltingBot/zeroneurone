import { test, expect } from '@playwright/test';
import { setupCleanEnvironment, createTestDossier } from './fixtures/test-utils';

/**
 * Points of the DataLake picked one by one on its canvas (Ctrl + click):
 * ringed, counted in the canvas toolbar, then added to the graph at
 * once with the link between them; a point picked again is taken out.
 */
test('DataLake points picked by Ctrl + click are added to the graph at once', async ({ page }) => {
  await setupCleanEnvironment(page);
  await createTestDossier(page, 'Pick');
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
      await load.add([{ id: 'm1', fromId: 'jean', toId: 'ville', at: Date.UTC(2020, 2, 15), type: 'Mandat' }]);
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
  const layer = page.getByTestId('canvas-mass-layer');
  await expect(layer).toHaveAttribute('data-mass-mode', 'detail');
  await page.waitForTimeout(500);

  // Both dots picked: ringed
  await page.mouse.move(at.x - 200, at.y);
  await page.keyboard.down('Control');
  await page.mouse.click(at.x - 200, at.y);
  await expect(page.getByTestId('datalake-pick')).toBeVisible();
  await page.mouse.click(at.x + 200, at.y);
  await page.keyboard.up('Control');
  await expect(layer).toHaveAttribute('data-mass-picked', '2');
  if (process.env.ZN_SHOTS) await page.screenshot({ path: `${process.env.ZN_SHOTS}/datalake-picked.png` });
  // In the toolbar, as the graph's selection
  await expect(page.getByTestId('datalake-pick-count')).toContainText('2');
  // Listed in the DataLake panel too, and kept above the results of a search
  await expect(page.getByTestId('imported-pick-count')).toContainText('2');
  await expect(page.getByTestId('imported-pick-row')).toHaveCount(2);
  await expect(page.getByTestId('imported-pick')).toContainText('Jean ARMANDO');
  await page.getByTestId('imported-search').fill('Sainte');
  await expect(page.getByTestId('imported-hit')).toHaveCount(1);
  await expect(page.getByTestId('imported-pick-row')).toHaveCount(2);
  if (process.env.ZN_SHOTS) await page.screenshot({ path: `${process.env.ZN_SHOTS}/datalake-picked-search.png` });
  await page.getByTestId('imported-search').fill('');

  // Added at once: both elements and the link between them
  await page.getByTestId('datalake-pick-add').click();
  await expect(page.getByTestId('datalake-pick')).toHaveCount(0);
  const graph = () => page.evaluate(async () => {
    const s = (await import('/src/stores/dossierStore.ts')).useDossierStore.getState();
    return { elements: s.elements.map((e) => e.label).sort(), links: s.links.length };
  });
  await expect.poll(async () => (await graph()).elements).toEqual(['Jean ARMANDO', 'Sainte-Colombe']);
  expect((await graph()).links).toBe(1);
  await expect(layer).toHaveAttribute('data-mass-picked', '0');
});
