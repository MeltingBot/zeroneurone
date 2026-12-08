import { test, expect } from '@playwright/test';
import { setupCleanEnvironment } from './fixtures/test-utils';

/**
 * A big JSON file from the home page, the "Max" cap left as it is: the
 * mapping offers the mass import (the size of the file decides, not the cap),
 * the cap is ignored there, every record lands in the dossier's base as
 * imported data, none in the working graph.
 */
test('a big file is offered the mass import with the default Max, and every record is written', async ({ page }) => {
  test.setTimeout(180_000);
  await setupCleanEnvironment(page);
  const N = 30_000;
  const records = Array.from({ length: N }, (_, i) => ({ nom: `Abonné ${i}`, telephone: `+3360${String(i).padStart(7, '0')}`, ville: ['Lyon', 'Lille', 'Brest'][i % 3] }));

  await page.click('[data-testid="import-button"]');
  await page.locator('[data-testid="import-file-input"]').setInputFiles({
    name: 'abonnes.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(records), 'utf-8'),
  });
  const modal = page.locator('[data-testid="json-mapping-modal"]');
  await expect(modal).toBeVisible({ timeout: 30_000 });

  const mass = modal.locator('[data-testid="json-mapping-mass-mass"]');
  await expect(mass).toBeVisible();
  // Offered although Max still caps the canvas import at its default
  await expect(modal.locator('[data-testid="json-mapping-mass-canvas"]')).toBeChecked();
  await mass.check();
  await modal.locator('[data-testid="json-mapping-import"]').click();
  // While it runs: a window above everything, its progress, a way to cancel
  await expect(page.getByTestId('json-mapping-mass-running')).toBeVisible();
  await expect(page.getByTestId('json-mapping-mass-cancel')).toBeVisible();
  await expect(modal).toBeHidden({ timeout: 120_000 });
  await expect(page.getByTestId('json-mapping-mass-running')).toHaveCount(0);

  const dossierId = page.url().split('/dossier/')[1]?.split(/[?#/]/)[0] ?? '';
  const counts = await page.evaluate(async (dossierId) => {
    const [{ withDossierBase }, d, store] = await Promise.all([
      import('/src/db/storageSelect.ts'), import('/src/db/importedData.ts'), import('/src/stores/dossierStore.ts'),
    ]);
    const imported = await withDossierBase(dossierId as never, async (base) => (await base.stats()).collections[d.IMPORTED_ELEMENTS]?.docs ?? 0);
    return { imported, graph: store.useDossierStore.getState().elements.length };
  }, dossierId);
  expect(counts).toEqual({ imported: N, graph: 0 });

  // No link imported: the panel finds an element, shows its properties, adds it alone
  await page.locator('button[title="DataLake"]').first().click();
  await expect(page.getByTestId('imported-panel')).toBeVisible();
  await page.getByTestId('imported-search').fill('Abonné 12345');
  await expect(page.getByTestId('imported-hit')).toHaveCount(1);
  await page.getByTestId('imported-hit').click();
  await expect(page.getByTestId('imported-properties')).toContainText('+33600012345');
  await expect(page.getByTestId('imported-period')).toHaveCount(0);
  await expect(page.getByTestId('imported-failed')).toHaveCount(0);
  await page.getByTestId('imported-add').click();
  await expect(page.getByTestId('imported-note')).toBeVisible();
  await expect(page.getByTestId('imported-failed')).toHaveCount(0);
  expect(await page.evaluate(async () => (await import('/src/stores/dossierStore.ts')).useDossierStore.getState().elements.map((e) => e.label))).toEqual(['Abonné 12345']);

  // The import opened the DataLake: the mass drawn, the element carried to the graph highlighted, no working node
  await expect(page.getByTestId('tab-datalake')).toBeVisible();
  const layer = page.getByTestId('canvas-mass-layer');
  await expect(layer).toHaveAttribute('data-mass-carried', '1');
  await expect(page.locator('.react-flow__node')).toHaveCount(0);

  // "All": the working graph, without the mass
  await page.getByTestId('tab-all').click();
  await expect(layer).toHaveCount(0);
  await expect(page.locator('.react-flow__node')).toHaveCount(1);

  // An element of the graph: the DataLake searched for its label from its detail, one found completes it
  const fresh = await page.evaluate(async () => {
    const [{ useDossierStore }, { useSelectionStore }, { useUIStore }] = await Promise.all([import('/src/stores/dossierStore.ts'), import('/src/stores/selectionStore.ts'), import('/src/stores/uiStore.ts')]);
    const el = await useDossierStore.getState().createElement('abonné 4242', { x: 300, y: 300 }, { properties: [{ key: 'ville', value: 'gardée', type: 'text' }] });
    useSelectionStore.getState().selectElement(el.id);
    useUIStore.getState().setSidePanelTab('detail');
    return el.id;
  });
  await page.getByTestId('element-datalake-lookup').click();
  await expect(page.getByTestId('datalake-lookup')).toBeVisible();
  await page.getByTestId('datalake-lookup-hit').filter({ hasText: /^Abonné 4242$/ }).click();
  await expect(page.getByTestId('datalake-lookup')).toHaveCount(0);
  await expect.poll(() => page.evaluate(async (id) => {
    const el = (await import('/src/stores/dossierStore.ts')).useDossierStore.getState().elements.find((e) => e.id === id)!;
    const p = (k: string) => el.properties.find((x) => x.key === k)?.value;
    return { label: el.label, ville: p('ville'), tel: p('telephone'), imported: p('DataLake') !== undefined };
  }, fresh)).toEqual({ label: 'Abonné 4242', ville: 'gardée', tel: '+33600004242', imported: true });
  await page.evaluate(async (id) => (await import('/src/stores/dossierStore.ts')).useDossierStore.getState().deleteElements([id as never]), fresh);
  await expect(page.locator('.react-flow__node')).toHaveCount(1);

  // Back to the DataLake: a dot clicked opens its element in the panel
  await page.getByTestId('tab-datalake').click();
  await expect(page.locator('.react-flow__node')).toHaveCount(0);
  // The view centred on subscriber 777 (opening an element centres the view on it, elsewhere); asked again
  // until it holds (coming back to the tab restores its own view)
  const centre = () => page.evaluate(async (dossierId) => {
    const [{ withDossierBase }, d, { useViewStore }] = await Promise.all([import('/src/db/storageSelect.ts'), import('/src/db/importedData.ts'), import('/src/stores/viewStore.ts')]);
    const [hit] = await withDossierBase(dossierId as never, async (base) => (await base.search(d.IMPORTED_ELEMENTS, d.IMPORTED_TEXT, 'Abonné 777', { limit: 1 })).docs);
    const box = document.querySelector('.react-flow')!.getBoundingClientRect();
    const p = hit!.position as { x: number; y: number };
    const want = { x: box.width / 2 - p.x, y: box.height / 2 - p.y, zoom: 1 };
    const v = useViewStore.getState().viewport;
    if (Math.abs(v.x - want.x) > 1 || Math.abs(v.y - want.y) > 1 || v.zoom !== 1) useViewStore.getState().requestViewportChange(want);
    return { held: Math.abs(v.x - want.x) <= 1 && Math.abs(v.y - want.y) <= 1 && v.zoom === 1, x: box.left + box.width / 2, y: box.top + box.height / 2 };
  }, dossierId);
  await expect.poll(async () => (await centre()).held, { timeout: 15_000 }).toBe(true);
  const at = await centre();
  await expect(page.getByTestId('canvas-mass-layer')).toHaveAttribute('data-mass-mode', 'detail');
  await page.mouse.click(at.x, at.y);
  await expect(page.getByTestId('imported-panel')).toContainText('Abonné 777');
  // A right-click on a point: the DataLake's menu, not the graph's; on nothing: no menu
  await page.mouse.click(at.x, at.y, { button: 'right' });
  const menu = page.getByRole('menu');
  await expect(menu).toContainText(/Ajouter au graphe|Add to graph/);
  await expect(menu).not.toContainText(/Nouvel élément|New element/);
  await page.keyboard.press('Escape');
  await expect(menu).toHaveCount(0);
  await page.mouse.click(at.x + 60, at.y + 60, { button: 'right' });
  await page.waitForTimeout(300);
  await expect(page.getByRole('menu')).toHaveCount(0);

  // The DataLake emptied from its panel, once confirmed: it closes, its tab and panel go, the graph stays
  await page.getByRole('button', { name: /Retour à la recherche|Back to the search/ }).click();
  await page.getByTestId('imported-empty').click();
  await expect(page.getByTestId('datalake-delete-modal')).toContainText(/30.?000/);
  await page.getByRole('button', { name: /^(Annuler|Cancel)$/ }).click();
  await expect(page.getByTestId('datalake-delete-modal')).toHaveCount(0);
  await page.getByTestId('imported-empty').click();
  await page.getByTestId('datalake-delete-confirm').click();
  await expect(page.getByTestId('tab-datalake')).toHaveCount(0);
  await expect(page.getByTestId('imported-panel')).toHaveCount(0);
  await expect(page.locator('button[title="DataLake"]')).toHaveCount(0);
  await expect(page.getByTestId('canvas-mass-layer')).toHaveCount(0);
  await expect(page.locator('.react-flow__node')).toHaveCount(1); // back to the working graph
  // Its collections gone from the base, files with them
  const left = await page.evaluate(async (dossierId) => {
    const [{ withDossierBase }, d] = await Promise.all([import('/src/db/storageSelect.ts'), import('/src/db/importedData.ts')]);
    return withDossierBase(dossierId as never, async (base) => (await base.collections()).map((c) => c.name).filter((n) => [d.IMPORTED_ELEMENTS, d.IMPORTED_LINKS, d.IMPORTED_META].includes(n)));
  }, dossierId);
  expect(left).toEqual([]);
});

test('a pivot imported in mass: linked to the element already in the DataLake that has the value as a property', async ({ page }) => {
  test.setTimeout(180_000);
  await setupCleanEnvironment(page);
  await page.click('[data-testid="import-button"]');
  // Towns first (a small referential, in mass), then 21 000 monuments naming them by their code
  const towns = [{ insee: '29019', nom: 'Brest' }, { insee: '35238', nom: 'Rennes' }];
  const monuments = Array.from({ length: 21_000 }, (_, i) => ({ ref: `PA${i}`, nom: `Monument ${i}`, code: towns[i % 2]!.insee }));
  await page.locator('[data-testid="import-file-input"]').setInputFiles({ name: 'monuments.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(monuments), 'utf-8') });
  const modal = page.locator('[data-testid="json-mapping-modal"]');
  await expect(modal).toBeVisible({ timeout: 30_000 });
  const dossierId = page.url().split('/dossier/')[1]?.split(/[?#/]/)[0] ?? '';
  await page.evaluate(async ([dossierId, towns]) => {
    const [{ withDossierBase }, d] = await Promise.all([import('/src/db/storageSelect.ts'), import('/src/db/importedData.ts')]);
    await withDossierBase(dossierId as never, async (base) => {
      await base.ensureCollection(d.IMPORTED_ELEMENTS);
      await base.putMany(d.IMPORTED_ELEMENTS, (towns as { insee: string; nom: string }[]).map((t) => ({ id: `communes#${t.insee}`, label: t.nom, kind: 'Commune', position: { x: 0, y: 0 }, properties: { insee: t.insee } })) as never);
    });
  }, [dossierId, towns] as const);
  await modal.locator('[data-testid="json-mapping-mass-mass"]').check();
  await modal.locator('[data-testid="json-mapping-target-code"]').selectOption('pivot');
  await modal.locator('[data-testid="json-mapping-pivot-match-code"]').fill('insee');
  await modal.locator('[data-testid="json-mapping-import"]').click();
  await expect(modal).toBeHidden({ timeout: 120_000 });
  const linked = await page.evaluate(async (dossierId) => {
    const [{ withDossierBase }, d] = await Promise.all([import('/src/db/storageSelect.ts'), import('/src/db/importedData.ts')]);
    return withDossierBase(dossierId as never, async (base) => ({
      links: (await base.stats()).collections[d.IMPORTED_LINKS]?.docs ?? 0,
      brest: (await base.adjacent(d.IMPORTED_LINKS, ['communes#29019'])).length,
      elements: (await base.stats()).collections[d.IMPORTED_ELEMENTS]?.docs ?? 0,
    }));
  }, dossierId);
  // Each monument linked to its town, no town made again
  expect(linked).toEqual({ links: 21_000, brest: 10_500, elements: 21_002 });
});
