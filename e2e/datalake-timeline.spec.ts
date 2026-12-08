import { test, expect } from '@playwright/test';
import { setupCleanEnvironment } from './fixtures/test-utils';

/**
 * The DataLake's timeline: a dated file imported in mass from the home page,
 * the DataLake opened by the import; the timeline counts the elements per
 * slice of time from the base, a bar clicked narrows the period to a list,
 * an item opens in the side panel, and one carried to the graph is marked.
 */
test('the DataLake timeline: histogram from the base, a bar narrows to a list, items open and carried ones are marked', async ({ page }) => {
  test.setTimeout(180_000);
  await setupCleanEnvironment(page);
  const N = 25_000;
  const day = (i: number) => new Date(Date.UTC(2024, 0, 1) + (i % 300) * 86_400_000).toISOString().slice(0, 10);
  const records = Array.from({ length: N }, (_, i) => ({ nom: `Site ${i}`, commune: `Commune ${i % 700}`, date_service: day(i), date_export: '2026-10-22' }));

  await page.click('[data-testid="import-button"]');
  await page.locator('[data-testid="import-file-input"]').setInputFiles({ name: 'sites.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(records), 'utf-8') });
  const modal = page.locator('[data-testid="json-mapping-modal"]');
  await expect(modal).toBeVisible({ timeout: 30_000 });
  await modal.locator('[data-testid="json-mapping-mass-mass"]').check();
  // The form says which field dates the elements (not the export date, the same on every record)
  await expect(modal.getByTestId('json-mapping-mass-time')).toContainText('date_service');
  await expect(modal.getByTestId('json-mapping-mass-time')).not.toContainText('date_export');
  await modal.locator('[data-testid="json-mapping-import"]').click();
  await expect(modal).toBeHidden({ timeout: 120_000 });
  await expect(page.getByTestId('tab-datalake')).toBeVisible();

  await page.evaluate(async () => {
    (await import('/src/stores/viewStore.ts')).useViewStore.getState().setDisplayMode('timeline' as never);
  });
  const timeline = page.getByTestId('datalake-timeline');
  await expect(timeline).toBeVisible();
  // Every site dated by its service date (the export date, the same everywhere, dates nothing)
  await expect(page.getByTestId('datalake-time-elements')).toContainText(/25[\s,. ]?000/);
  await expect(page.getByTestId('datalake-time-items')).toHaveCount(0);

  // A bar clicked: a period of a few days, listed by date
  const bars = page.getByTestId('datalake-time-elements').getByTestId('datalake-time-bar');
  await expect(bars).toHaveCount(120);
  await bars.nth(10).click();
  const items = page.getByTestId('datalake-time-item');
  await expect(items.first()).toBeVisible({ timeout: 30_000 });
  const n = await items.count();
  expect(n).toBeGreaterThan(50);
  expect(n).toBeLessThan(2001);

  // An item opens in the panel; added to the graph, it is marked in the list
  const first = items.first();
  const label = (await first.locator('button').first().textContent())!.trim();
  await first.locator('button').first().click();
  await expect(page.getByTestId('imported-panel')).toContainText(label);
  await page.getByTestId('imported-add').click();
  await expect(page.getByTestId('imported-note')).toBeVisible();
  await expect(page.locator('[data-testid="datalake-time-item"][data-carried="1"]')).toHaveCount(1);
  // The one carried cannot be checked; two others checked, added at once from the list
  await expect(first.getByTestId('datalake-time-check')).toBeDisabled();
  await items.nth(1).getByTestId('datalake-time-check').check();
  await items.nth(2).getByTestId('datalake-time-check').check();
  await expect(page.getByTestId('datalake-time-add')).toContainText('2');
  await page.getByTestId('datalake-time-add').click();
  await expect(page.getByTestId('datalake-time-note')).toBeVisible();
  await expect(page.locator('[data-testid="datalake-time-item"][data-carried="1"]')).toHaveCount(3);
  // The bars stay in place while the list scrolls
  const barsTop = await page.getByTestId('datalake-time-elements').boundingBox();
  await page.getByTestId('datalake-time-items').evaluate((ul) => { ul.scrollTop = ul.scrollHeight; });
  expect((await page.getByTestId('datalake-time-elements').boundingBox())?.y).toBe(barsTop?.y);
  await expect(page.getByTestId('datalake-time-elements')).toBeInViewport();

  // Back to the whole period
  await page.getByTestId('datalake-time-all').click();
  await expect(page.getByTestId('datalake-time-items')).toHaveCount(0);
});
