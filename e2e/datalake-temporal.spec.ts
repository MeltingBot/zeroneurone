import { test, expect } from '@playwright/test';
import { createTestDossier, setupCleanEnvironment } from './fixtures/test-utils';

/**
 * The DataLake's temporal navigator, on its canvas and its map: the graph's
 * toggle and bar over the DataLake's own dates. Over a window, the mass is
 * faded and the elements active in it drawn on top: those dated in it (GPS
 * fixes) and both ends of the links dated in it (calls).
 */

const DAY = 86_400_000;
const T0 = Date.UTC(2024, 0, 1);
const FIXES = 30;

test('the DataLake navigator: the elements active over its window, on the canvas and the map', async ({ page }) => {
  test.setTimeout(180_000);
  await setupCleanEnvironment(page);
  await createTestDossier(page, 'Temporel');
  const dossierId = page.url().split('/dossier/')[1]?.split(/[?#/]/)[0] ?? '';

  await page.evaluate(async ({ dossierId, T0, DAY, FIXES }) => {
    const { createScopedPluginAPI } = await import('/src/plugins/pluginAPI.ts');
    const { buildSandboxedAPI } = await import('/src/plugins/pluginSandbox.ts');
    const dl = buildSandboxedAPI(createScopedPluginAPI('test-temporal'), 'community', ['datalake:write']).datalake!;
    // A phone, two correspondents called on day 0 and day 20; a GPS fix a day for FIXES days
    const elements = [
      { id: 'tel', label: 'Téléphone', kind: 'device' },
      { id: 'p1', label: 'Correspondant 1', kind: 'personne' },
      { id: 'p2', label: 'Correspondant 2', kind: 'personne' },
      ...Array.from({ length: FIXES }, (_, i) => ({ id: `g${i}`, label: `GPS ${i}`, kind: 'gps', canvas: false, geo: { lat: 45 + i / 100, lng: 2 + i / 100 }, t: T0 + i * DAY })),
    ];
    const links = [
      { id: 'c1', fromId: 'tel', toId: 'p1', at: T0, type: 'call' },
      { id: 'c2', fromId: 'tel', toId: 'p2', at: T0 + 20 * DAY, type: 'call' },
    ];
    await dl.write(dossierId, { elements: [elements], links: [links] }, { scope: 'test:temporal' });
  }, { dossierId, T0, DAY, FIXES });

  // Canvas: the toggle, the bar at its first step (the oldest: day 0)
  await expect(page.getByTestId('tab-datalake')).toBeVisible({ timeout: 30_000 });
  await page.getByTestId('tab-datalake').click();
  const layer = page.getByTestId('canvas-mass-layer');
  // Opened framed on the mass: its three elements on the canvas (the fixes are on the map only)
  await expect(layer).toHaveAttribute('data-mass-total', '3', { timeout: 30_000 });
  await page.getByRole('button', { name: /^(Temporel|Temporal)$/ }).click();
  const bar = page.getByRole('slider').first();
  await expect(bar).toBeVisible();
  // First step: day 0 holds the call to Correspondant 1 (the phone, him) and the fix of that day
  await bar.focus();
  await page.keyboard.press('Home');
  await expect(layer).toHaveAttribute('data-mass-active', /^[1-9]\d*$/, { timeout: 15_000 });
  const first = Number(await layer.getAttribute('data-mass-active'));
  expect(first).toBeLessThan(3 + FIXES);
  // Off: nothing faded
  await page.getByRole('button', { name: /^(Temporel|Temporal)$/ }).click();
  await expect(layer).not.toHaveAttribute('data-mass-active', /.*/);

  // Map: the same navigator, the fixes of the window on top of the faded mass
  await page.getByRole('button', { name: /^(Carte|Map)$/ }).first().click();
  const map = page.locator('.maplibregl-map').first();
  await expect(map).toHaveAttribute('data-mass-mode', /density|detail/, { timeout: 30_000 });
  // Opened framed on the elements: every fix in view
  await expect(map).toHaveAttribute('data-mass-total', String(FIXES), { timeout: 30_000 });
  await page.getByRole('button', { name: /^(Temporel|Temporal)$/ }).click();
  await page.getByRole('slider').first().focus();
  await page.keyboard.press('Home');
  await expect(map).toHaveAttribute('data-mass-active', /^[1-9]\d*$/, { timeout: 15_000 });
  expect(Number(await map.getAttribute('data-mass-active'))).toBeLessThan(FIXES);

  // A GPS fix opened in the panel: its date to the second, in ZN's time (as the links' dates)
  await page.getByRole('button', { name: /^(Temporel|Temporal)$/ }).click();
  await page.locator('button[title="DataLake"]').first().click();
  await page.getByTestId('imported-search').fill('GPS 1');
  await page.getByTestId('imported-hit').filter({ hasText: /^GPS 1$/ }).first().click();
  // Written without a day marker, a date at UTC midnight sharp is an instant: shown with its time, in the viewer's zone
  const when = new Date(T0 + DAY).toLocaleString('en', { dateStyle: 'short', timeStyle: 'medium' });
  const quand = new Date(T0 + DAY).toLocaleString('fr', { dateStyle: 'short', timeStyle: 'medium' });
  await expect(page.getByTestId('imported-date')).toHaveText(new RegExp(`^(${when.replace(/[/:]/g, '.')}|${quand.replace(/[/:]/g, '.')})$`));
});
