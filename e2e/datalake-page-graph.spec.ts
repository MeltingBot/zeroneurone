import { test, expect, type Page } from './fixtures/test';
import { setupCleanEnvironment, goToHomePage, openDataLakes, openDataLake, runMassQuery } from './fixtures/test-utils';

/**
 * The graph of a shared DataLake's page: the layer of a dossier's canvas (points, links, layouts, tag), read only,
 * on the page's switch beside the table and the map. The layouts of the toolbar (grid, map, links, islands), a point
 * clicked opening its row in the Detail tab, a rectangle (Shift + drag) listing its rows as a place, the tag and the
 * query keeping the layer to their rows, the choice kept after a reload.
 */
test.use({ locale: 'en-US' });

type Row = { id: string; label: string; kind: string; properties: Record<string, unknown>; geo?: { lat: number; lng: number } };
type Edge = { id: string; fromId: string; toId: string };

const seed = (page: Page, name: string, elements: Row[], links: Edge[]) =>
  page.evaluate(async ({ name, elements, links }) => {
    const s = await import('/src/db/storageSelect.ts');
    const d = await import('/src/db/importedData.ts');
    const { writeRows } = await import('/src/services/dataLakeWrite.ts');
    const id = await s.createReferential(name);
    await s.withReferentialBase(id, async (base) => {
      await base.ensureCollection(d.IMPORTED_ELEMENTS);
      await writeRows(base as never, { elements: [elements as never], links: [links as never] });
      await s.setReferentialCounts(id, { elements: elements.length, links: links.length });
    });
    return id;
  }, { name, elements, links });

/** A row's place on the grid */
const gridPlace = (page: Page, lake: string, rowId: string) =>
  page.evaluate(async ({ lake, rowId }) => {
    const s = await import('/src/db/storageSelect.ts');
    const d = await import('/src/db/importedData.ts');
    return s.withReferentialBase(lake, async (base) => {
      const doc = (await base.getMany(d.IMPORTED_ELEMENTS, [rowId]))[0] as { position: { x: number; y: number } };
      return doc.position;
    });
  }, { lake, rowId });

/** The view put on a point of the grid at the given zoom, the screen position of that point */
const viewOn = async (page: Page, p: { x: number; y: number }, zoom: number) => {
  const state = () => page.evaluate(async ({ p, zoom }) => {
    const { useViewStore } = await import('/src/stores/viewStore.ts');
    const el = document.querySelector('[data-testid="datalake-graph"] .react-flow')!;
    const box = el.getBoundingClientRect();
    const [, , , tx, ty] = /matrix\(([-\d.e]+), 0, 0, ([-\d.e]+), ([-\d.e]+), ([-\d.e]+)\)/.exec(
      getComputedStyle(document.querySelector('.react-flow__viewport')!).transform,
    )!.map(Number) as [number, number, number, number, number];
    const want = { x: box.width / 2 - p.x * zoom, y: box.height / 2 - p.y * zoom, zoom };
    const held = Math.abs(tx - want.x) <= 1 && Math.abs(ty - want.y) <= 1;
    if (!held) useViewStore.getState().requestViewportChange(want);
    return { held, x: box.left + box.width / 2, y: box.top + box.height / 2 };
  }, { p, zoom });
  await expect.poll(async () => (await state()).held, { timeout: 15_000 }).toBe(true);
  return state();
};

test('the graph shows the rows and links, in the layouts of the canvas, and a point opens its row in the Detail tab', async ({ page }) => {
  test.setTimeout(180_000);
  await setupCleanEnvironment(page);
  const lake = await seed(page, 'Graphe', [
    { id: '1', label: 'Antenne Glenay', kind: 'Antenne', properties: { ville: 'Glenay' }, geo: { lat: 46, lng: 0 } },
    { id: '2', label: 'Mairie Faye', kind: 'Mairie', properties: { ville: 'Faye' }, geo: { lat: 46, lng: 0.001 } },
    { id: '3', label: 'Antenne Thouars', kind: 'Antenne', properties: { ville: 'Thouars' }, geo: { lat: 46, lng: 0.002 } },
    { id: '4', label: 'Sans lieu', kind: 'Mairie', properties: { ville: 'Nulle part' } },
  ], [
    { id: 'l1', fromId: '1', toId: '2' },
    { id: 'l2', fromId: '2', toId: '3' },
    { id: 'l3', fromId: '3', toId: '4' },
  ]);
  await goToHomePage(page);
  await openDataLakes(page);
  await openDataLake(page, 'Graphe');

  // The table first; the graph one click away
  await expect(page.getByTestId('datalake-row')).toHaveCount(4);
  await expect(page.getByTestId('datalake-view-graph')).toBeEnabled();
  await page.getByTestId('datalake-view-graph').click();
  await expect(page.getByTestId('datalake-view-graph')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByTestId('datalake-row')).toHaveCount(0);
  const layer = page.getByTestId('canvas-mass-layer');
  await expect(layer).toHaveAttribute('data-mass-total', '4', { timeout: 60_000 });
  await expect(layer).toHaveAttribute('data-mass-mode', 'detail');
  await expect(layer).toHaveAttribute('data-mass-layout', 'grid');
  await expect(page.getByTestId('datalake-graph-toolbar')).toBeVisible();

  // The layouts of the canvas: the map, the links, the islands (computed on demand)
  await page.getByTestId('mass-layout-geo').click();
  await expect(layer).toHaveAttribute('data-mass-layout', 'geo', { timeout: 30_000 });
  await expect(layer).toHaveAttribute('data-mass-total', '3', { timeout: 30_000 });
  await page.getByTestId('mass-layout-links').click();
  await expect(layer).toHaveAttribute('data-mass-layout', 'links', { timeout: 60_000 });
  await expect(layer).toHaveAttribute('data-mass-total', '4', { timeout: 30_000 });
  await page.getByTestId('mass-layout-islands').click();
  await expect(layer).toHaveAttribute('data-mass-layout', 'islands', { timeout: 60_000 });
  await expect(layer).toHaveAttribute('data-mass-total', '4', { timeout: 30_000 });
  await page.getByTestId('mass-layout-grid').click();
  await expect(layer).toHaveAttribute('data-mass-layout', 'grid', { timeout: 30_000 });
  await expect(layer).toHaveAttribute('data-mass-total', '4', { timeout: 30_000 });

  // A point clicked: its row in the Detail tab, ringed in the layer, the DataLake's figures gone
  const faye = await gridPlace(page, lake, '2');
  const at = await viewOn(page, faye, 1);
  await expect(layer).toHaveAttribute('data-mass-total', '4');
  await page.mouse.click(at.x, at.y);
  await expect(page.getByTestId('datalake-row-card-label')).toHaveText('Mairie Faye');
  await expect(page.getByTestId('datalake-row-card-tag')).toHaveText('Mairie');
  await expect(page.getByTestId('datalake-tab-detail')).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByTestId('referential-elements-count')).toHaveCount(0);
  await expect(layer).toHaveAttribute('data-mass-current', '2');
  await page.getByTestId('datalake-selection-back').click();
  await expect(page.getByTestId('datalake-row-card')).toHaveCount(0);
  await expect(page.getByTestId('referential-elements-count')).toBeVisible();

  // Shift + drag: the rows of the rectangle listed as a zone, nothing picked for a dossier
  const centre = await viewOn(page, faye, 1);
  await page.keyboard.down('Shift');
  await page.mouse.move(centre.x - 60, centre.y - 60);
  await page.mouse.down();
  await page.mouse.move(centre.x + 60, centre.y + 60, { steps: 6 });
  await page.mouse.up();
  await page.keyboard.up('Shift');
  await expect(page.getByTestId('datalake-place')).toBeVisible({ timeout: 15_000 });
  await expect(page.getByTestId('datalake-place')).toContainText('Selection zone');
  await expect(page.getByTestId('datalake-place-row').filter({ hasText: 'Mairie Faye' })).toHaveCount(1);
  await expect(layer).toHaveAttribute('data-mass-zone');
  await expect(page.getByTestId('datalake-pick')).toHaveCount(0);
  await page.getByTestId('datalake-selection-back').click();
  await expect(page.getByTestId('datalake-selection')).toHaveCount(0);
  await expect(layer).not.toHaveAttribute('data-mass-zone');

  // The tag under the Detail tab keeps the layer to its rows, and so does a query
  await page.getByTestId('datalake-tag-bar').filter({ hasText: 'Antenne' }).click();
  await expect(layer).toHaveAttribute('data-mass-total', '2', { timeout: 30_000 });
  await page.getByTestId('datalake-tag-bar').filter({ hasText: 'Antenne' }).click();
  await expect(layer).toHaveAttribute('data-mass-total', '4', { timeout: 30_000 });
  await page.getByTestId('datalake-tab-query').click();
  const panel = page.getByTestId('datalake-query-panel');
  await panel.getByRole('button', { name: 'Text', exact: true }).click();
  await panel.locator('textarea').fill('ville = "Nulle part"');
  await runMassQuery(page);
  await expect(layer).toHaveAttribute('data-mass-active', '1', { timeout: 30_000 });
  await page.getByTestId('datalake-query-clear').click();
  await expect(layer).not.toHaveAttribute("data-mass-active", /.*/, { timeout: 30_000 });

  // The choice is kept on this device, back to the table with its button
  // Zoom in, zoom out, and the view back on the whole DataLake
  const zoom = () => page.evaluate(() => Number(/matrix\(([-\d.e]+)/.exec(getComputedStyle(document.querySelector('[data-testid="datalake-graph"] .react-flow__viewport')!).transform)![1]));
  await page.getByTestId('datalake-graph-reset').click();
  await page.waitForTimeout(500);
  const framed = await zoom();
  await page.getByTestId('datalake-graph-zoom-in').click();
  await expect.poll(zoom).toBeGreaterThan(framed * 1.1);
  // Each step once the one before has ended (a click during the animation zooms from where it stands)
  await page.waitForTimeout(400);
  await page.getByTestId('datalake-graph-zoom-out').click();
  await page.waitForTimeout(400);
  await page.getByTestId('datalake-graph-zoom-out').click();
  await expect.poll(zoom).toBeLessThan(framed * 0.9);
  await page.getByTestId('datalake-graph-reset').click();
  await expect.poll(zoom).toBeCloseTo(framed, 2);

  await page.reload();
  await expect(page.getByTestId('datalake-view-graph')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByTestId('canvas-mass-layer')).toHaveAttribute('data-mass-total', '4', { timeout: 60_000 });
  await page.getByTestId('datalake-view-table').click();
  await expect(page.getByTestId('datalake-row')).toHaveCount(4);
  await expect(page.getByTestId('datalake-graph')).toHaveCount(0);
});

test('the graph is not offered for an empty DataLake', async ({ page }) => {
  test.setTimeout(60_000);
  await setupCleanEnvironment(page);
  await seed(page, 'Vide', [], []);
  await goToHomePage(page);
  await openDataLakes(page);
  await openDataLake(page, 'Vide');
  await expect(page.getByTestId('datalake-view-graph')).toBeDisabled();
});

test('without links, place or tag, the graph shows no empty toolbar; a table row clicked opens its row in the Detail tab', async ({ page }) => {
  test.setTimeout(90_000);
  await setupCleanEnvironment(page);
  // More rows than the table shows: it scrolls
  const count = 60;
  await seed(page, 'Plat', Array.from({ length: count }, (_, i) => ({ id: String(i + 1), label: `Ligne ${i + 1}`, kind: '', properties: { rang: String(i + 1) } })), []);
  await goToHomePage(page);
  await openDataLakes(page);
  await openDataLake(page, 'Plat');

  // A row clicked: its card in the Detail tab, the row pinned; another row in its place
  const row = (label: string) => page.getByTestId('datalake-row').filter({ has: page.getByTitle(label, { exact: true }) });
  await expect(row('Ligne 12')).toBeVisible();
  const at = async (label: string) => (await row(label).boundingBox())!.y;
  const before = await at('Ligne 12');
  await row('Ligne 12').click();
  await expect(page.getByTestId('datalake-row-card-label')).toHaveText('Ligne 12');
  await expect(page.getByTestId('datalake-row-pinned')).toContainText('Ligne 12');
  // The row clicked stays under the pointer, the pin above it; another row clicked, nothing moves
  expect(Math.abs((await at('Ligne 12')) - before)).toBeLessThanOrEqual(1);
  const next = await at('Ligne 15');
  await row('Ligne 15').click();
  await expect(page.getByTestId('datalake-row-card-label')).toHaveText('Ligne 15');
  await expect(page.getByTestId('datalake-row-pinned')).toContainText('Ligne 15');
  expect(Math.abs((await at('Ligne 15')) - next)).toBeLessThanOrEqual(1);

  // From the keyboard: the arrows go from the row clicked to the next, Enter opens it
  const focused = () => page.evaluate(() => {
    const el = document.activeElement as HTMLElement | null;
    return el?.dataset.testid === 'datalake-row' ? { rank: Number(el.dataset.rank), label: el.querySelector('td')?.title ?? '' } : null;
  });
  await page.keyboard.press('ArrowDown');
  await expect.poll(focused).toEqual({ rank: 7, label: 'Ligne 16' });
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('datalake-row-card-label')).toHaveText('Ligne 16');
  // Further down than the view: the table scrolls with the focus, the row shown whole
  for (let n = 0; n < 30; n++) await page.keyboard.press('ArrowDown');
  await expect.poll(focused).toEqual({ rank: 37, label: expect.stringMatching(/^Ligne /) as unknown as string });
  const { label } = (await focused())!;
  expect(await page.getByTestId('datalake-scroller').evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
  const scrollerBox = (await page.getByTestId('datalake-scroller').boundingBox())!;
  const rowBox = (await row(label).boundingBox())!;
  expect(rowBox.y + rowBox.height).toBeLessThanOrEqual(scrollerBox.y + scrollerBox.height + 1);
  await page.keyboard.press('ArrowUp');
  await expect.poll(async () => (await focused())?.rank).toBe(36);
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('datalake-row-card-label')).not.toHaveText('Ligne 16');
  await expect(page.getByTestId('datalake-row-pinned')).toContainText((await focused())!.label);

  // A single layout and no tag: nothing in the toolbar, which is not drawn
  await page.getByTestId('datalake-view-graph').click();
  await expect(page.getByTestId('canvas-mass-layer')).toHaveAttribute('data-mass-total', String(count), { timeout: 60_000 });
  await expect(page.getByTestId('mass-toolbar')).toBeAttached();
  await expect(page.getByTestId('datalake-graph-toolbar')).toBeHidden();
});
