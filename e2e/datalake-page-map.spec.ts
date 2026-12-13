import { test, expect, type Page } from '@playwright/test';
import { setupCleanEnvironment, goToHomePage, openDataLakes, openDataLake, runMassQuery } from './fixtures/test-utils';

/**
 * The map of a shared DataLake's page: a switch in the header between the table and the map (disabled without
 * placed rows), the layer of a dossier's DataLake map (points, tag, label on hover), the tag and the query of the page
 * keeping it to their rows, a point clicked opening its row in the Detail tab (read only, closed by its cross), the
 * rows drawn on top of each other listed first.
 */
test.use({ locale: 'en-US' });

type Row = { id: string; label: string; kind: string; properties: Record<string, unknown>; geo?: { lat: number; lng: number } };

const seed = (page: Page, name: string, elements: Row[]) =>
  page.evaluate(async ({ name, elements }) => {
    const s = await import('/src/db/storageSelect.ts');
    const d = await import('/src/db/importedData.ts');
    const { writeRows } = await import('/src/services/dataLakeWrite.ts');
    const id = await s.createReferential(name);
    await s.withReferentialBase(id, async (base) => {
      await base.ensureCollection(d.IMPORTED_ELEMENTS);
      await writeRows(base as never, { elements: [elements as never], links: [[]] });
      await s.setReferentialCounts(id, { elements: elements.length, links: 0 });
    });
    return id;
  }, { name, elements });

const open = async (page: Page, name: string) => {
  await goToHomePage(page);
  await openDataLakes(page);
  await openDataLake(page, name);
};

/** The point under the middle of the map (the rows are framed so that the middle one is there) */
const middle = async (page: Page) => {
  const box = (await page.locator('.maplibregl-canvas').first().boundingBox())!;
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
};

const hovered = async (page: Page) => {
  const at = await middle(page);
  // Off the point first: a popup stays until the pointer leaves, even when its point has gone
  await page.mouse.move(at.x + 150, at.y + 100);
  await page.mouse.move(at.x + 1, at.y);
  await page.mouse.move(at.x, at.y);
  return page.evaluate(() => document.querySelector('.imported-mass-popup')?.textContent ?? '');
};

/** The point labelled `label` on the middle line of the map, found by hovering along it */
const pointOf = async (page: Page, label: string) => {
  const at = await middle(page);
  const box = (await page.locator('.maplibregl-canvas').first().boundingBox())!;
  for (let dx = 4; dx < box.width / 2; dx += 4) {
    for (const x of [at.x + dx, at.x - dx]) {
      await page.mouse.move(x, at.y);
      const text = await page.evaluate(() => document.querySelector('.imported-mass-popup')?.textContent ?? '');
      if (text.includes(label)) return { x, y: at.y };
    }
  }
  throw new Error(`no point ${label}`);
};

test('the map shows the rows placed, kept to the tag and the query, and a point opens its row in the Detail tab', async ({ page }) => {
  test.setTimeout(120_000);
  await setupCleanEnvironment(page);
  // Three rows on a line: the framing puts the middle one (a town hall) under the middle of the map
  await seed(page, 'Carte', [
    { id: '1', label: 'Antenne Glenay', kind: 'Antenne', properties: { ville: 'Glenay' }, geo: { lat: 46, lng: 0 } },
    { id: '2', label: 'Mairie Faye', kind: 'Mairie', properties: { ville: 'Faye', maj: '2026-10-22T14:10:11.000Z' }, geo: { lat: 46, lng: 0.001 } },
    { id: '3', label: 'Antenne Thouars', kind: 'Antenne', properties: { ville: 'Thouars' }, geo: { lat: 46, lng: 0.002 } },
    { id: '4', label: 'Sans lieu', kind: 'Mairie', properties: { ville: 'Nulle part' } },
  ]);
  await open(page, 'Carte');

  // The table first; the map one click away, and kept
  await expect(page.getByTestId('datalake-row')).toHaveCount(4);
  await expect(page.getByTestId('datalake-view-table')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByTestId('datalake-view-map')).toBeEnabled();
  await page.getByTestId('datalake-view-map').click();
  await expect(page.getByTestId('datalake-view-map')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByTestId('datalake-row')).toHaveCount(0);
  const map = page.getByTestId('datalake-map');
  await expect(map.locator('canvas.maplibregl-canvas')).toBeVisible();
  await expect(map).toHaveAttribute('data-mass-total', '3', { timeout: 60_000 });
  await expect(map).toHaveAttribute('data-mass-mode', 'detail');

  // Zoom in and out, the map dragged away: the reset frames the rows again (the middle one under the middle)
  await page.getByTestId('datalake-map-zoom-in').click();
  await page.getByTestId('datalake-map-zoom-out').click();
  const centre = await middle(page);
  await page.mouse.move(centre.x, centre.y);
  await page.mouse.down();
  await page.mouse.move(centre.x + 250, centre.y + 150, { steps: 8 });
  await page.mouse.up();
  await page.mouse.move(centre.x, centre.y);
  await expect.poll(() => hovered(page), { timeout: 10_000 }).not.toBe('Mairie Faye');
  await page.getByTestId('datalake-map-reset').click();

  // The label on hover, then the row in the Detail tab
  await expect.poll(() => hovered(page), { timeout: 20_000 }).toBe('Mairie Faye');
  const at = await middle(page);
  await page.mouse.click(at.x, at.y);
  const card = page.getByTestId('datalake-row-card');
  await expect(card).toBeVisible();
  await expect(page.getByTestId('datalake-row-card-label')).toHaveText('Mairie Faye');
  await expect(page.getByTestId('datalake-row-card-tag')).toHaveText('Mairie');
  await expect(page.getByTestId('datalake-row-card-fields')).toContainText('Faye');
  await expect(page.getByTestId('datalake-row-card-fields')).toContainText('46.00000, 0.00100');
  // A date property as the table shows it, not its stored form
  await expect(page.getByTestId('datalake-row-card-fields')).toContainText('2026');
  await expect(page.getByTestId('datalake-row-card-fields')).not.toContainText('2026-10-22T');
  await expect(page.getByTestId('datalake-tab-detail')).toHaveAttribute('aria-selected', 'true');
  // The card takes the place of the DataLake's figures; the trail leads back to them
  await expect(page.getByTestId('referential-elements-count')).toHaveCount(0);
  await page.getByTestId('datalake-selection-back').click();
  await expect(card).toHaveCount(0);
  await expect(page.getByTestId('referential-elements-count')).toBeVisible();

  // A tag's dot opens its TagSet, made with the tag's name when missing: its colour is the dot's
  const look = page.locator('[data-testid="datalake-tag-look"][data-tag="Mairie"]');
  await look.click();
  const editor = page.getByRole('dialog');
  await expect(editor.locator('input').first()).toHaveValue('Mairie');
  const swatch = editor.locator('button[title^="#"]').first();
  const chosen = (await swatch.getAttribute('title'))!;
  await swatch.click();
  await editor.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(editor).toHaveCount(0);
  await expect(look).toHaveAttribute('style', /background-color/);
  expect(chosen).toMatch(/^#/);

  // The tag chosen under the Detail tab keeps the map to its rows: the middle one is gone
  await page.getByTestId('datalake-tag-bar').filter({ hasText: 'Antenne' }).click();
  await expect(map).toHaveAttribute('data-mass-total', '2', { timeout: 30_000 });
  await expect.poll(() => hovered(page), { timeout: 5_000 }).toBe('');
  // The same bar again lifts it
  await page.getByTestId('datalake-tag-bar').filter({ hasText: 'Antenne' }).click();
  await expect(map).toHaveAttribute('data-mass-total', '3', { timeout: 30_000 });

  // A query keeps it to the rows found
  await page.getByTestId('datalake-tab-query').click();
  const panel = page.getByTestId('datalake-query-panel');
  await panel.getByRole('button', { name: 'Text', exact: true }).click();
  await panel.locator('textarea').fill('tag = "Antenne"');
  await runMassQuery(page);
  await expect(map).toHaveAttribute('data-mass-total', '2', { timeout: 30_000 });
  await expect.poll(() => hovered(page), { timeout: 5_000 }).toBe('');
  await page.getByTestId('datalake-query-clear').click();
  await expect(map).toHaveAttribute('data-mass-total', '3', { timeout: 30_000 });
  await panel.locator('textarea').fill('ville = "Nulle part"');
  await runMassQuery(page);
  await expect(map).toHaveAttribute('data-mass-total', '0', { timeout: 30_000 });
  await page.getByTestId('datalake-query-clear').click();
  await expect(map).toHaveAttribute('data-mass-total', '3', { timeout: 30_000 });

  // A point clicked, then another: the second card in place of the first
  await page.getByTestId('datalake-tab-detail').click();
  const faye = await middle(page);
  await page.mouse.click(faye.x, faye.y);
  await expect(page.getByTestId('datalake-row-card-label')).toHaveText('Mairie Faye');
  const thouars = await pointOf(page, 'Antenne Thouars');
  await page.mouse.click(thouars.x, thouars.y);
  await expect(page.getByTestId('datalake-row-card-label')).toHaveText('Antenne Thouars');

  // The card stays from one view to another; the map and the graph open on its row
  await page.getByTestId('datalake-view-table').click();
  await expect(page.getByTestId('datalake-row-card-label')).toHaveText('Antenne Thouars');
  // In the table, its row pinned under the header and marked where it stands
  await expect(page.getByTestId('datalake-row-pinned')).toContainText('Antenne Thouars');
  await expect(page.locator('[data-testid="datalake-row"][data-pinned]')).toContainText('Antenne Thouars');
  await page.getByTestId('datalake-view-graph').click();
  await expect(page.getByTestId('datalake-row-card-label')).toHaveText('Antenne Thouars');
  await expect(page.getByTestId('canvas-mass-layer')).toHaveAttribute('data-mass-current', '3', { timeout: 30_000 });
  await page.getByTestId('datalake-view-map').click();
  await expect(page.getByTestId('datalake-row-card-label')).toHaveText('Antenne Thouars');
  await expect(map).toHaveAttribute('data-mass-mode', 'detail', { timeout: 30_000 });
  await expect.poll(() => hovered(page), { timeout: 20_000 }).toBe('Antenne Thouars');

  // The choice is kept on this device, back to the table with its button
  await page.reload();
  await expect(page.getByTestId('datalake-view-map')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByTestId('datalake-map')).toBeVisible();
  await page.getByTestId('datalake-view-table').click();
  await expect(page.getByTestId('datalake-row')).toHaveCount(4);
  await expect(page.getByTestId('datalake-map')).toHaveCount(0);
});

test('rows on top of each other are listed, and the map is not offered without a place', async ({ page }) => {
  test.setTimeout(120_000);
  await setupCleanEnvironment(page);
  await seed(page, 'Superposés', [
    { id: '1', label: 'Opérateur A', kind: 'Antenne', properties: { operateur: 'A' }, geo: { lat: 46, lng: 0 } },
    { id: '2', label: 'Opérateur B', kind: 'Antenne', properties: { operateur: 'B' }, geo: { lat: 46, lng: 0 } },
  ]);
  await seed(page, 'Sans lieux', [{ id: '1', label: 'Seul', kind: 'Mairie', properties: {} }]);
  await open(page, 'Superposés');
  await page.getByTestId('datalake-view-map').click();
  const map = page.getByTestId('datalake-map');
  await expect(map).toHaveAttribute('data-mass-total', '2', { timeout: 60_000 });
  await expect.poll(() => hovered(page), { timeout: 20_000 }).toContain('(+1)');
  const at = await middle(page);
  await page.mouse.click(at.x, at.y);
  const rows = page.getByTestId('datalake-place-row');
  await expect(rows).toHaveCount(2);
  // The place is drawn on the map while its rows are listed
  await expect(map).toHaveAttribute('data-selection-place');
  await rows.filter({ hasText: 'Opérateur B' }).click();
  await expect(page.getByTestId('datalake-row-card-label')).toHaveText('Opérateur B');
  await expect(page.getByTestId('datalake-row-card-fields')).toContainText('operateur');
  // The arrows go through the place's rows
  const other = (await page.getByTestId('datalake-row-position').textContent()) === '1/2' ? 'datalake-row-next' : 'datalake-row-prev';
  await page.getByTestId(other).click();
  await expect(page.getByTestId('datalake-row-card-label')).toHaveText('Opérateur A');
  // The trail gives the list back, then the DataLake's figures
  await page.getByTestId('datalake-place-back').click();
  await expect(rows).toHaveCount(2);
  await page.getByTestId('datalake-selection-back').click();
  await expect(page.getByTestId('datalake-selection')).toHaveCount(0);
  await expect(map).not.toHaveAttribute('data-selection-place');
  await expect(page.getByTestId('referential-elements-count')).toBeVisible();

  await page.getByTestId('datalake-back').click();
  await openDataLake(page, 'Sans lieux');
  await expect(page.getByTestId('datalake-view-map')).toBeDisabled();
  await expect(page.getByTestId('datalake-view-map')).toHaveAttribute('title', 'No location');
  // Chosen on another DataLake, the map falls back to the table here
  await expect(page.getByTestId('datalake-row')).toHaveCount(1);
  await expect(page.getByTestId('datalake-map')).toHaveCount(0);
});
