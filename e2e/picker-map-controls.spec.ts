import { test, expect, type Page } from './fixtures/test';
import { setupCleanEnvironment, waitForAppLoad, createTestDossier } from './fixtures/test-utils';

// The zoom and reset buttons of the position dialogs. The zoom is read from the tiles asked for, served blank here

const PIXEL = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');

/** The app open on a dossier; `zooms`: the zoom of each tile asked for */
async function openApp(page: Page) {
  const zooms: number[] = [];
  await page.route('https://tile.openstreetmap.org/**', (route) => {
    zooms.push(Number(new URL(route.request().url()).pathname.split('/')[1]));
    return route.fulfill({ contentType: 'image/png', body: PIXEL, headers: { 'access-control-allow-origin': '*' } });
  });
  // Import an app module as the app loaded it (a reused dev server adds `?t=`)
  await page.addInitScript(() => {
    (window as unknown as { __znImport: unknown }).__znImport = (path: string) => {
      const loaded = performance.getEntriesByType('resource').map((e) => e.name).filter((name) => new URL(name).pathname === path);
      return import(/* @vite-ignore */ loaded.length > 0 ? loaded[loaded.length - 1] : new URL(path, location.href).href);
    };
  });
  await setupCleanEnvironment(page);
  await waitForAppLoad(page);
  await createTestDossier(page, 'Position');
  return zooms;
}

/** How far the marker is from the middle of the map, in pixels */
const offCentre = (page: Page) =>
  page.evaluate(() => {
    const map = document.querySelector('.maplibregl-canvas')!.getBoundingClientRect();
    const marker = document.querySelector('.maplibregl-marker')!.getBoundingClientRect();
    // The marker's tip is on the point: its box is above it
    return Math.hypot(marker.x + marker.width / 2 - (map.x + map.width / 2), marker.y + marker.height / 2 - (map.y + map.height / 2));
  });

async function checkControls(page: Page, zooms: number[]) {
  await expect(page.getByTestId('picker-map-zoom')).toBeVisible();
  await expect(page.locator('.maplibregl-marker')).toBeVisible();
  await expect.poll(() => zooms.length).toBeGreaterThan(0);
  await page.waitForTimeout(500);
  const opened = Math.max(...zooms);
  await expect.poll(() => offCentre(page)).toBeLessThan(40);

  await page.getByTestId('picker-map-zoom-in').click();
  await expect.poll(() => Math.max(...zooms)).toBe(opened + 1);
  await page.waitForTimeout(400);
  zooms.length = 0;
  await page.getByTestId('picker-map-zoom-out').click();
  await page.waitForTimeout(400);
  await page.getByTestId('picker-map-zoom-out').click();
  await expect.poll(() => zooms.includes(opened - 1)).toBe(true);
  await page.waitForTimeout(400);

  // Away from the marker, then back on it
  const box = (await page.locator('.maplibregl-canvas').boundingBox())!;
  const [x, y] = [box.x + box.width / 3, box.y + box.height / 3];
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 60, y + 40, { steps: 4 });
  await page.mouse.move(x + 150, y + 90, { steps: 6 });
  await page.mouse.up();
  await expect.poll(() => offCentre(page)).toBeGreaterThan(100);
  await page.getByTestId('picker-map-reset').click();
  await expect.poll(() => offCentre(page)).toBeLessThan(40);
}

for (const [name, open] of [['position picker', 'openGeoPicker'], ['location preview', 'showLocation']] as const) {
  test(`${name}: zoom in, zoom out, back on the marker`, async ({ page }) => {
    const zooms = await openApp(page);
    await page.evaluate(async (open) => {
      const ui = await (window as unknown as { __znImport(path: string): Promise<Record<string, (p: object) => unknown>> }).__znImport('/src/plugins/pluginUi.ts');
      void ui[open]({ lat: 48.8566, lng: 2.3522 });
    }, open);
    await checkControls(page, zooms);
  });
}

test('radius picker: zoom in, zoom out, back on the marker', async ({ page }) => {
  const zooms = await openApp(page);
  await page.evaluate(async () => {
    const load = (window as unknown as { __znImport(path: string): Promise<Record<string, { getState(): Record<string, (v: unknown) => void> }>> }).__znImport;
    (await load('/src/stores/uiStore.ts')).useUIStore.getState().setSidePanelTab('query');
    (await load('/src/stores/queryStore.ts')).useQueryStore.getState().setAst({ type: 'condition', field: 'geo', operator: 'near', value: '48.8566,2.3522,10' });
  });
  await page.getByTitle('Pick on map').click();
  await checkControls(page, zooms);
});

test('position picker without a position: reset goes back to France', async ({ page }) => {
  const zooms = await openApp(page);
  await page.evaluate(async () => {
    const ui = await (window as unknown as { __znImport(path: string): Promise<Record<string, () => unknown>> }).__znImport('/src/plugins/pluginUi.ts');
    void ui.openGeoPicker();
  });
  await expect.poll(() => zooms.length).toBeGreaterThan(0);
  await page.waitForTimeout(500);
  const opened = Math.max(...zooms);
  await page.getByTestId('picker-map-zoom-in').click();
  await expect.poll(() => Math.max(...zooms)).toBe(opened + 1);
  await page.waitForTimeout(400);
  await page.getByTestId('picker-map-zoom-in').click();
  await expect.poll(() => Math.max(...zooms)).toBe(opened + 2);
  await page.waitForTimeout(400);
  await page.getByTestId('picker-map-reset').click();
  await page.waitForTimeout(600);
  zooms.length = 0;
  // Back at the opening zoom: one step out asks for the level below
  await page.getByTestId('picker-map-zoom-out').click();
  await expect.poll(() => zooms.includes(opened - 1)).toBe(true);
  await expect(page.locator('.maplibregl-marker')).toHaveCount(0);
});
