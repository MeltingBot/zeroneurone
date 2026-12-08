import { test, expect, type Locator } from '@playwright/test';
import { setupCleanEnvironment } from './fixtures/test-utils';

/**
 * The DataLake's matrix: a mass of 30 000 subscribers imported from the home
 * page, the DataLake opened by the import, the matrix shown. Its rows are read
 * from the dossier's base page by page as the table scrolls, a bounded window
 * kept (the pages above dropped, read again when the table comes back up);
 * a search reads the text index; a checked row is added to the working graph
 * (one undo step) and highlighted; a label opens its element in the panel.
 */
test('the DataLake matrix reads the mass page by page, searches it and adds a row to the graph', async ({ page }) => {
  test.setTimeout(420_000);
  await setupCleanEnvironment(page);
  const N = 30_000;
  const records = Array.from({ length: N }, (_, i) => ({ nom: `Abonné ${i}`, telephone: `+3360${String(i).padStart(7, '0')}`, ville: ['Lyon', 'Lille', 'Brest'][i % 3] }));

  await page.click('[data-testid="import-button"]');
  await page.locator('[data-testid="import-file-input"]').setInputFiles({
    name: 'abonnes.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(records), 'utf-8'),
  });
  const modal = page.locator('[data-testid="json-mapping-modal"]');
  await expect(modal).toBeVisible({ timeout: 30_000 });
  await modal.locator('[data-testid="json-mapping-mass-mass"]').check();
  await modal.locator('[data-testid="json-mapping-import"]').click();
  await expect(modal).toBeHidden({ timeout: 120_000 });
  await expect(page.getByTestId('tab-datalake')).toBeVisible();

  // The matrix, in the DataLake: the mass, not the working graph's table
  await page.evaluate(async () => (await import('/src/stores/viewStore.ts')).useViewStore.getState().setDisplayMode('matrix'));
  const table = page.getByTestId('datalake-matrix');
  await expect(table).toBeVisible();
  await expect(page.getByTestId('matrix-elements')).toBeHidden();
  await expect(page.getByTestId('datalake-count')).toContainText(/30.?000/);
  const rows = table.getByTestId('datalake-row');
  await expect(rows.first()).toBeVisible({ timeout: 30_000 });
  await expect(table).toHaveAttribute('data-rows-to', '200');
  await expect(table.getByRole('columnheader')).toContainText(['telephone', 'ville']);
  await expect(page.getByTestId('datalake-failed')).toHaveCount(0);

  const grid = table.getByRole('grid');
  const bounds = async (t: Locator) => ({ from: Number(await t.getAttribute('data-rows-from')), to: Number(await t.getAttribute('data-rows-to')) });
  // Scrolled to the bottom: the next page read, again and again; past ten pages, those above dropped
  for (let k = 0; k < 12; k++) {
    const before = (await bounds(table)).to;
    await grid.evaluate((el) => { el.scrollTop = el.scrollHeight; });
    await expect.poll(async () => (await bounds(table)).to, { timeout: 15_000 }).toBeGreaterThan(before);
  }
  const deep = await bounds(table);
  expect(deep.to).toBe(13 * 200);
  expect(deep.from).toBeGreaterThan(1);
  expect(deep.to - deep.from + 1).toBeLessThanOrEqual(2000);
  // Every row drawn was read once, in the order of the ids: no hole, no repeat
  const ids = await rows.evaluateAll((els) => els.map((e) => e.getAttribute('data-id')));
  expect(new Set(ids).size).toBe(ids.length);

  // Back to the top: the pages dropped are read again from their cursors
  for (let k = 0; k < 12 && (await bounds(table)).from > 1; k++) {
    const before = (await bounds(table)).from;
    await grid.evaluate((el) => { el.scrollTop = 0; });
    await expect.poll(async () => (await bounds(table)).from, { timeout: 15_000 }).toBeLessThan(before);
  }
  expect((await bounds(table)).from).toBe(1);

  // The search: the text index, one subscriber
  await page.getByTestId('datalake-search').fill('Abonné 12345');
  await expect(rows).toHaveCount(1, { timeout: 15_000 });
  const hit = rows.first();
  await expect(hit).toContainText('+33600012345');
  await expect(hit).toHaveAttribute('data-carried', 'false');

  // Checked, added to the graph: the element alone, then highlighted
  await hit.getByTestId('datalake-check').check();
  await page.getByTestId('datalake-add').click();
  await expect(page.getByTestId('datalake-added')).toBeVisible();
  await expect(hit).toHaveAttribute('data-carried', 'true');
  await expect(hit.getByTestId('datalake-carried')).toBeVisible();
  const graph = () => page.evaluate(async () => {
    const s = (await import('/src/stores/dossierStore.ts')).useDossierStore.getState();
    return { elements: s.elements.map((e) => [e.label, e.properties.find((p) => p.key === 'DataLake')?.value !== undefined, e.properties.find((p) => p.key === 'telephone')?.value]), links: s.links.length };
  });
  expect(await graph()).toEqual({ elements: [['Abonné 12345', true, '+33600012345']], links: 0 });

  // One undo removes it, and the mark goes
  await page.evaluate(async () => (await import('/src/stores/historyStore.ts')).useHistoryStore.getState().undo());
  await expect.poll(async () => (await graph()).elements.length).toBe(0);
  await expect(hit).toHaveAttribute('data-carried', 'false');

  // A label clicked opens its element in the side panel
  await hit.getByTestId('datalake-open').click();
  await expect(page.getByTestId('imported-panel')).toContainText('Abonné 12345');
  await expect(page.getByTestId('imported-properties')).toContainText('+33600012345');

  // Column filters: a query on the mass (CONTAINS, AND between columns), the search off meanwhile
  const found = page.getByTestId('datalake-found');
  const foundCount = async () => Number(await found.getAttribute('data-found'));
  await page.getByTestId('datalake-search').fill('');
  await expect.poll(async () => (await bounds(table)).to, { timeout: 15_000 }).toBe(200);
  const villeFilter = table.getByTestId('datalake-filter-p:ville');
  await villeFilter.fill('Lyon');
  await expect(page.getByTestId('datalake-search')).toBeDisabled();
  // The trigram index built on its own, then the count: every third subscriber
  const lyon = records.filter((r) => r.ville.toLowerCase().includes('lyon'));
  expect(lyon.length).toBe(10_000);
  await expect(found).toBeVisible({ timeout: 90_000 });
  expect(await foundCount()).toBe(lyon.length);
  await expect(found).toContainText(/10.?000/);
  await expect(table).toHaveAttribute('data-rows-to', '200');
  const villeCell = (await table.getByRole('columnheader').allTextContents()).indexOf('ville') - 1;
  const cities = async () => new Set(await rows.evaluateAll((els, i) => els.map((e) => e.querySelectorAll('[role="gridcell"]')[i]?.textContent ?? ''), villeCell));
  expect(await cities()).toEqual(new Set(['Lyon']));
  const firstId = await rows.first().getAttribute('data-id');
  const firstLabel = await rows.first().getByTestId('datalake-open').textContent();
  // Paged as the table scrolls, in the order of the ids
  await grid.evaluate((el) => { el.scrollTop = el.scrollHeight; });
  await expect.poll(async () => (await bounds(table)).to, { timeout: 15_000 }).toBe(400);
  expect(await cities()).toEqual(new Set(['Lyon']));
  await grid.evaluate((el) => { el.scrollTop = 0; });

  // A row found, added to the graph
  const firstFound = table.locator(`[data-testid="datalake-row"][data-id="${firstId}"]`);
  await expect(firstFound).toBeVisible();
  const firstRecord = records.find((r) => r.nom === firstLabel)!;
  expect(firstRecord.ville).toBe('Lyon');
  await firstFound.getByTestId('datalake-check').check();
  await page.getByTestId('datalake-add').click();
  await expect(firstFound).toHaveAttribute('data-carried', 'true');
  expect((await graph()).elements).toEqual([[firstRecord.nom, true, firstRecord.telephone]]);

  // Two filters: both met
  await table.getByTestId('datalake-filter-p:telephone').fill('+336000012');
  const both = records.filter((r) => r.ville.includes('Lyon') && r.telephone.includes('+336000012'));
  await expect.poll(foundCount, { timeout: 90_000 }).toBe(both.length);
  await expect.poll(async () => bounds(table), { timeout: 15_000 }).toEqual({ from: 1, to: both.length });
  // The rows drawn at the top, then at the bottom: every one found, none else
  const labels = () => rows.evaluateAll((els) => els.map((e) => e.querySelector('[data-testid="datalake-open"]')?.textContent ?? ''));
  const seen = new Set(await labels());
  await grid.evaluate((el) => { el.scrollTop = el.scrollHeight; });
  await expect.poll(async () => {
    for (const l of await labels()) seen.add(l);
    return seen.size;
  }).toBe(both.length);
  await grid.evaluate((el) => { el.scrollTop = 0; });
  expect([...seen].sort()).toEqual(both.map((r) => r.nom).sort());

  // Too short a text for the trigrams: the mass read step by step, to its end
  await page.evaluate(async () => { (await import('/src/services/dataLakeFilter.ts')).dataLakeFilterSettings.scanBudget = 5_000; });
  await table.getByTestId('datalake-filter-p:telephone').fill('');
  await villeFilter.fill('Ly');
  await expect(page.getByTestId('datalake-filter-status')).toHaveAttribute('data-phase', 'scanning', { timeout: 15_000 });
  await expect.poll(foundCount, { timeout: 90_000 }).toBe(10_000);
  await expect(rows.first()).toContainText(firstRecord.nom);
  // Stopped: what was found so far
  await page.evaluate(async () => { (await import('/src/services/dataLakeFilter.ts')).dataLakeFilterSettings.scanBudget = 50; });
  await villeFilter.fill('Li');
  await page.getByTestId('datalake-filter-stop').click();
  await expect(found).toBeVisible({ timeout: 30_000 });
  await expect(found).toContainText(/arrêté|stopped/);
  expect(await foundCount()).toBeLessThan(10_000);

  // Filters emptied: the matrix as it was, the search back
  await villeFilter.fill('');
  await expect(found).toHaveCount(0);
  await expect(page.getByTestId('datalake-search')).toBeEnabled();
  await expect.poll(async () => (await bounds(table)).to, { timeout: 15_000 }).toBe(200);
  await expect(page.getByTestId('datalake-failed')).toHaveCount(0);
});
