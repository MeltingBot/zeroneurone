import { test, expect } from '@playwright/test';
import { createTestDossier, setupCleanEnvironment } from './fixtures/test-utils';

/**
 * api.datalake.locate (contract 4), as a plugin calls it: nothing while the
 * graph is shown; in the DataLake, the side panel left as it is: an element
 * ringed in the view (ready in the DataLake panel once opened), a link's end
 * so (the link unfolded there), a place centred on the map.
 */

test('a plugin shows rows and places in the DataLake views, only when they are shown', async ({ page }) => {
  test.setTimeout(180_000);
  await setupCleanEnvironment(page);
  await createTestDossier(page, 'Localiser');
  const dossierId = page.url().split('/dossier/')[1]?.split(/[?#/]/)[0] ?? '';
  await page.evaluate(async (dossierId) => {
    const { createScopedPluginAPI } = await import('/src/plugins/pluginAPI.ts');
    const { buildSandboxedAPI } = await import('/src/plugins/pluginSandbox.ts');
    const dl = buildSandboxedAPI(createScopedPluginAPI('test-locate'), 'community', ['datalake:write']).datalake!;
    await dl.write(dossierId, {
      elements: [[
        { id: 'A', label: 'Téléphone A', kind: 'device' },
        { id: 'p', label: 'Correspondant', kind: 'personne' },
        { id: 'fix', label: 'GPS', canvas: false, geo: { lat: 48.8566, lng: 2.3522 }, t: Date.UTC(2024, 2, 12) + 120_000, of: 'A' },
      ]],
      links: [[{ id: 'm1', fromId: 'A', toId: 'p', at: Date.UTC(2024, 2, 12), type: 'message', label: 'Bonjour' }]],
    }, { scope: 'test:locate' });
    (window as unknown as { __dl: typeof dl }).__dl = dl;
  }, dossierId);
  const locate = (target: unknown) => page.evaluate(async ({ dossierId, target }) =>
    (window as unknown as { __dl: { locate(d: string, t: unknown): Promise<boolean> } }).__dl.locate(dossierId, target), { dossierId, target });

  // On the graph: nothing done, the plugin shows it its own way
  expect(await locate({ element: 'p' })).toBe(false);

  await page.getByTestId('tab-datalake').click();
  await expect(page.getByTestId('canvas-mass-layer')).toHaveAttribute('data-mass-total', /\d+/, { timeout: 30_000 });
  // The panel the plugin shows (here the query panel) stays
  await page.evaluate(async () => (await import('/src/stores/uiStore.ts')).useUIStore.getState().setSidePanelTab('query'));
  // An element: ringed in the view, the panel left as it is
  expect(await locate({ element: 'p' })).toBe(true);
  await expect(page.getByTestId('canvas-mass-layer')).toHaveAttribute('data-mass-current', 'p', { timeout: 15_000 });
  await expect(page.getByTestId('imported-panel')).toHaveCount(0);
  // A link: its first end ringed; this link unfolded in the DataLake panel once opened
  expect(await locate({ link: 'm1' })).toBe(true);
  await expect(page.getByTestId('canvas-mass-layer')).toHaveAttribute('data-mass-current', 'A', { timeout: 15_000 });
  // The link itself drawn on the canvas, between its ends
  await expect(page.getByTestId('canvas-mass-layer')).toHaveAttribute('data-mass-current-link', 'm1', { timeout: 15_000 });
  if (process.env.ZN_SHOTS) await page.waitForTimeout(1000);
  if (process.env.ZN_SHOTS) await page.screenshot({ path: `${process.env.ZN_SHOTS}/locate-canvas.png` });
  await page.evaluate(async () => (await import('/src/stores/uiStore.ts')).useUIStore.getState().setSidePanelTab('imported'));
  await expect(page.locator('[data-testid="imported-contact-link"][data-link-id="m1"]')).toHaveAttribute('data-focused', '1', { timeout: 15_000 });
  // A row not there: false
  expect(await locate({ element: 'nobody' })).toBe(false);

  // The message on the timeline: the links around it, its line marked
  await page.getByRole('button', { name: /^(Timeline|Chronologie)$/ }).first().click();
  await expect(page.locator('[data-testid="datalake-time-item"][data-shown="1"]')).toHaveCount(1, { timeout: 30_000 });
  if (process.env.ZN_SHOTS) await page.waitForTimeout(1000);
  if (process.env.ZN_SHOTS) await page.screenshot({ path: `${process.env.ZN_SHOTS}/locate-timeline.png` });
  // On the map: at its device's position nearest in time (it has no place of its own)
  await page.getByRole('button', { name: /^(Carte|Map)$/ }).first().click();
  await expect(page.locator('.maplibregl-map').first()).toHaveAttribute('data-mass-current-link', 'm1', { timeout: 30_000 });
  await expect(page.locator('.imported-mass-popup')).toContainText('Bonjour');
  // Without a place of its own: the area where its device was around it, not a point
  await expect(page.locator('.maplibregl-map').first()).toHaveAttribute('data-mass-current-link-area', '1');
  // With the gap to that position: 2 minutes after the message
  await expect(page.locator('.imported-mass-popup')).toContainText('GPS +2 min');
  // The positions it was made of, ringed: here the only one within the margin
  await expect(page.locator('.maplibregl-map').first()).toHaveAttribute('data-mass-current-link-fixes', '1');
  if (process.env.ZN_SHOTS) await page.waitForTimeout(1000);
  if (process.env.ZN_SHOTS) await page.screenshot({ path: `${process.env.ZN_SHOTS}/locate-map.png` });

  // A place, on the map: centred on it
  const map = page.locator('.maplibregl-map').first();
  await expect(map).toHaveAttribute('data-mass-mode', /density|detail/, { timeout: 30_000 });
  const camera = () => page.evaluate(async () => (await import('/src/stores/viewStore.ts')).useViewStore.getState().mapCamera);
  // The map zoomed out (as a saved view opened would), then still
  await page.evaluate(async () => {
    const { useViewStore } = await import('/src/stores/viewStore.ts');
    useViewStore.setState({ pendingMapCamera: { lng: 2, lat: 46, zoom: 9, pitch: 0, bearing: 0 } });
  });
  await expect.poll(async () => (await camera())!.zoom).toBeCloseTo(9, 5);
  let last = -1;
  await expect.poll(async () => {
    const z = (await camera())!.zoom;
    const still = z === last;
    last = z;
    return still;
  }, { timeout: 10_000, intervals: [500] }).toBe(true);
  const zoomBefore = last;
  expect(await locate({ point: { lat: 48.8566, lng: 2.3522 } })).toBe(true);
  await expect(map).toHaveAttribute('data-mass-flown-to-point', '48.8566,2.3522', { timeout: 15_000 });
  // At the zoom the map had
  await expect.poll(async () => Math.abs((await camera())!.lat - 48.8566), { timeout: 10_000 }).toBeLessThan(0.001);
  expect((await camera())!.zoom).toBeCloseTo(zoomBefore, 5);
});
