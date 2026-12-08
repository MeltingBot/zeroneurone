import { test, expect } from '@playwright/test';
import { createTestDossier, setupCleanEnvironment } from './fixtures/test-utils';

/**
 * The map opens on what is selected: in the graph, the selected element with
 * a position; in the DataLake, the element open in its panel.
 */

test('the map opens on the selected element, in the graph and in the DataLake', async ({ page }) => {
  test.setTimeout(150_000);
  await setupCleanEnvironment(page);
  await createTestDossier(page, 'Carte sur la sélection');
  const dossierId = page.url().split('/dossier/')[1]?.split(/[?#/]/)[0] ?? '';

  // The graph: two elements far apart, the one in Lyon selected
  await page.evaluate(async () => {
    const [{ useDossierStore }, { useSelectionStore }] = await Promise.all([import('/src/stores/dossierStore.ts'), import('/src/stores/selectionStore.ts')]);
    const s = useDossierStore.getState();
    await s.createElement('Paris', { x: 0, y: 0 }, { geo: { type: 'point', lat: 48.8566, lng: 2.3522 } } as never);
    const lyon = await useDossierStore.getState().createElement('Lyon', { x: 300, y: 0 }, { geo: { type: 'point', lat: 45.764, lng: 4.8357 } } as never);
    useSelectionStore.getState().selectElement(lyon.id, false);
  });
  await page.getByRole('button', { name: /^(Carte|Map)$/ }).first().click();
  // Centred near Lyon: the screen's middle reads Lyon's area, not Paris's
  await expect.poll(async () => page.evaluate(async () => {
    const { useViewStore } = await import('/src/stores/viewStore.ts');
    return useViewStore.getState().displayMode;
  })).toBe('map');
  await expect.poll(async () => {
    const box = await page.locator('.maplibregl-canvas').first().boundingBox();
    const marker = await page.locator('.maplibregl-marker', { hasText: 'Lyon' }).first().boundingBox().catch(() => null);
    if (!box || !marker) return 1e9;
    return Math.hypot(marker.x + marker.width / 2 - (box.x + box.width / 2), marker.y + marker.height / 2 - (box.y + box.height / 2));
  }, { timeout: 20_000 }).toBeLessThan(80);

  // The DataLake: an element open in the panel, the map opened on it
  await page.getByRole('button', { name: /^(Canvas|Canevas)$/ }).first().click();
  await page.evaluate(async (dossierId) => {
    const { createScopedPluginAPI } = await import('/src/plugins/pluginAPI.ts');
    const { buildSandboxedAPI } = await import('/src/plugins/pluginSandbox.ts');
    const dl = buildSandboxedAPI(createScopedPluginAPI('test-map-open'), 'community', ['datalake:write']).datalake!;
    await dl.write(dossierId, { elements: [[
      { id: 'site-a', label: 'Site A', geo: { lat: 43.2965, lng: 5.3698 } },
      { id: 'site-b', label: 'Site B', geo: { lat: 50.6292, lng: 3.0573 } },
    ]] }, { scope: 'test:map-open' });
  }, dossierId);
  await expect(page.getByTestId('tab-datalake')).toBeVisible({ timeout: 30_000 });
  await page.getByTestId('tab-datalake').click();
  await page.locator('button[title="DataLake"]').first().click();
  await page.getByTestId('imported-search').fill('Site A');
  await page.getByTestId('imported-hit').filter({ hasText: 'Site A' }).first().click();
  const camera = () => page.evaluate(async () => (await import('/src/stores/viewStore.ts')).useViewStore.getState().mapCamera);
  await page.getByRole('button', { name: /^(Carte|Map)$/ }).first().click();
  await expect(page.locator('.maplibregl-map').first()).toHaveAttribute('data-mass-flown-to', 'site-a', { timeout: 20_000 });
  // Centred on it, at the zoom the map opened with
  await expect.poll(async () => Math.abs((await camera())!.lat - 43.2965), { timeout: 10_000 }).toBeLessThan(0.001);
  const zoom = (await camera())!.zoom;
  await page.waitForTimeout(800);
  expect((await camera())!.zoom).toBeCloseTo(zoom, 5);
  expect(zoom).toBeLessThan(15);
});
