import { test, expect, type Page } from '@playwright/test';
import { setupCleanEnvironment } from './fixtures/test-utils';

/**
 * Shift + drag on the DataLake's canvas: the elements of the imported mass
 * inside the rectangle are listed in the side panel (a zone of kind 'box'),
 * counted exactly, to check and add to the graph; on the import grid (the
 * elements' positions) and on the geographic layout (their coordinates). A
 * drag without Shift still pans.
 */

type Ring = [number, number][];

/** 6 400 sites on a 0.01° lattice over [2, 2.79] × [45, 45.79], four transmitters each: past the mass import's threshold. */
const SITES = 6400;
const OPS = ['ORANGE', 'SFR', 'FREE MOBILE', 'BOUYGUES TELECOM'];
const siteAt = (site: number) => ({ lat: 45 + (site % 80) / 100, lng: 2 + Math.floor(site / 80) / 100 });

/** As ZN's pointInPolygon (ray casting). */
function inRing(ring: Ring, [px, py]: [number, number]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i]!;
    const [xj, yj] = ring[j]!;
    if ((yi > py) !== (yj > py) && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/** Transmitters inside a ring of [lng, lat]: four per site inside. */
function onMap(ring: Ring): number {
  let n = 0;
  for (let s = 0; s < SITES; s++) {
    const { lat, lng } = siteAt(s);
    if (inRing(ring, [lng, lat])) n += 4;
  }
  return n;
}

async function numberIn(page: Page, testId: string): Promise<number> {
  const text = (await page.getByTestId(testId).textContent()) ?? '';
  return Number(text.replace(/[^\d]/g, ''));
}
const shownCount = (page: Page) => numberIn(page, 'imported-zone-count');
const elementCount = (page: Page) => page.evaluate(async () => (await import('/src/stores/dossierStore.ts')).useDossierStore.getState().elements.length);
const openZone = (page: Page) => page.evaluate(async () => (await import('/src/services/importedZone.ts')).useImportedZone.getState().zone);

/** Every position of the mass on the grid, read from the base (independent of the zone's tiles). */
const positions = (page: Page, dossierId: string) => page.evaluate(async (dossierId) => {
  const [{ withDossierBase }, d] = await Promise.all([import('/src/db/storageSelect.ts'), import('/src/db/importedData.ts')]);
  return withDossierBase(dossierId as never, async (base) => {
    const all: [number, number][] = [];
    for (let after: string | null = null; ; ) {
      const page: { docs: { position?: { x: number; y: number } }[]; next: string | null } = await base.scan(d.IMPORTED_ELEMENTS, { limit: 10_000, after });
      for (const doc of page.docs) if (doc.position) all.push([doc.position.x, doc.position.y]);
      if ((after = page.next) === null) break;
    }
    return all;
  });
}, dossierId);

/** Shift + drag from `a` to `b`; `during` runs before the release. */
async function shiftDrag(page: Page, a: { x: number; y: number }, b: { x: number; y: number }, during?: () => Promise<void>) {
  await page.keyboard.down('Shift');
  await page.mouse.move(a.x, a.y);
  await page.mouse.down();
  await page.mouse.move((a.x + b.x) / 2, (a.y + b.y) / 2, { steps: 5 });
  await page.mouse.move(b.x, b.y, { steps: 5 });
  if (during) await during();
  await page.mouse.up();
  await page.keyboard.up('Shift');
}

test('Shift + drag on the DataLake canvas lists the elements of the mass inside the rectangle, on the grid and on the geographic layout', async ({ page }) => {
  test.setTimeout(180_000);
  await setupCleanEnvironment(page);
  const rows = ['id;adm_lb_nom;sup_id;commune;coordonnees'];
  for (let i = 0; i < SITES * 4; i++) {
    const site = Math.floor(i / 4);
    const { lat, lng } = siteAt(site);
    rows.push(`${i + 1};${OPS[i % 4]};${30000 + site};Commune ${Math.floor(site / 5)};${lat.toFixed(4)} , ${lng.toFixed(4)}`);
  }
  await page.click('[data-testid="import-button"]');
  await page.locator('[data-testid="import-file-input"]').setInputFiles({ name: 'sites.csv', mimeType: 'text/csv', buffer: Buffer.from(rows.join('\n'), 'utf-8') });
  const modal = page.locator('[data-testid="json-mapping-modal"]');
  await expect(modal).toBeVisible({ timeout: 60_000 });
  await modal.locator('[data-testid="json-mapping-mass-mass"]').check();
  await modal.locator('[data-testid="json-mapping-import"]').click();
  await expect(modal).toBeHidden({ timeout: 120_000 });
  const dossierId = page.url().split('/dossier/')[1]?.split(/[?#/]/)[0] ?? '';

  // The import opened the DataLake on the canvas, laid out on its grid
  const layer = page.getByTestId('canvas-mass-layer');
  await expect(layer).toHaveAttribute('data-mass-layout', 'grid', { timeout: 30_000 });
  await expect.poll(async () => Number(await layer.getAttribute('data-mass-drawn')), { timeout: 15_000 }).toBeGreaterThan(0);
  const pane = (await page.locator('.react-flow').boundingBox())!;
  const cx = pane.x + pane.width / 2;
  const cy = pane.y + pane.height / 2;
  const from = { x: cx - 180, y: cy - 120 };
  const to = { x: cx + 140, y: cy + 100 };

  // A drag without Shift pans: no selection
  const before = await page.evaluate(async () => (await import('/src/stores/viewStore.ts')).useViewStore.getState().viewport);
  await page.mouse.move(cx, cy);
  await page.mouse.down();
  await page.mouse.move(cx + 30, cy + 20, { steps: 5 });
  await page.mouse.up();
  await expect.poll(async () => (await page.evaluate(async () => (await import('/src/stores/viewStore.ts')).useViewStore.getState().viewport)).x).not.toBe(before.x);
  expect(await openZone(page)).toBeNull();

  // A small rectangle (few enough to be added at once): its elements join the points picked, ringed
  await shiftDrag(page, { x: cx - 15, y: cy - 15 }, { x: cx + 15, y: cy + 15 });
  await expect(page.getByTestId('datalake-pick')).toBeVisible({ timeout: 15_000 });
  const picked = await numberIn(page, 'datalake-pick-count');
  expect(picked).toBeGreaterThan(0);
  expect(picked).toBeLessThanOrEqual(500);
  await expect(layer).toHaveAttribute('data-mass-picked', String(picked));
  expect(await openZone(page)).toBeNull();
  await page.getByTestId('datalake-pick-clear').click();
  await expect(layer).toHaveAttribute('data-mass-picked', '0');

  // A large one, more than can be added at once: a dashed rectangle while drawn, then the elements
  // whose position is inside it listed page by page
  await shiftDrag(page, from, to, async () => {
    await expect(page.locator('.react-flow__selection')).toHaveCSS('border-top-style', 'dashed');
  });
  await expect(page.getByTestId('imported-zone')).toBeVisible();
  const box = (await openZone(page))!;
  expect({ kind: box.kind, space: box.space, corners: box.ring.length }).toEqual({ kind: 'box', space: 'canvas', corners: 4 });
  const all = await positions(page, dossierId);
  expect(all.length).toBe(SITES * 4);
  const wantGrid = all.filter((p) => inRing(box.ring, p)).length;
  expect(wantGrid).toBeGreaterThan(0);
  expect(wantGrid).toBeLessThan(SITES * 4);
  await expect.poll(() => shownCount(page), { timeout: 30_000 }).toBe(wantGrid);
  await expect(page.getByTestId('imported-zone-row')).toHaveCount(Math.min(200, wantGrid));
  expect(await page.evaluate(async () => (await import('/src/stores/uiStore.ts')).useUIStore.getState().sidePanelTab)).toBe('imported');
  // The panel's search does not apply to a rectangle
  await page.getByTestId('imported-search').fill('free');
  await expect(page.getByTestId('imported-zone-row')).toHaveCount(Math.min(200, wantGrid));
  await page.getByTestId('imported-search').fill('');

  // Checked and added to the working graph
  await page.getByTestId('imported-zone-all').click();
  await page.getByTestId('imported-zone-add').click();
  await expect(page.getByTestId('imported-zone-note')).toBeVisible();
  expect(await elementCount(page)).toBe(Math.min(500, wantGrid));
  await page.evaluate(async () => (await import('/src/stores/historyStore.ts')).useHistoryStore.getState().undo());
  await expect.poll(() => elementCount(page)).toBe(0);

  // On the geographic layout: the elements whose coordinates the rectangle covers
  await page.getByTestId('mass-layout-geo').click();
  await expect(layer).toHaveAttribute('data-mass-layout', 'geo');
  await expect.poll(async () => Number(await layer.getAttribute('data-mass-drawn')), { timeout: 15_000 }).toBeGreaterThan(0);
  await shiftDrag(page, from, to);
  await expect.poll(async () => (await openZone(page))?.space).toBe('geo');
  const geoBox = (await openZone(page))!;
  expect(geoBox.kind).toBe('box');
  const wantGeo = onMap(geoBox.ring);
  expect(wantGeo).toBeGreaterThan(0);
  expect(wantGeo).toBeLessThan(SITES * 4);
  await expect.poll(() => shownCount(page), { timeout: 30_000 }).toBe(wantGeo);
  await expect(page.getByTestId('imported-zone-row')).toHaveCount(Math.min(200, wantGeo));

  // A rectangle is listed, not drawn on the map; its count in the map's toolbar
  await page.evaluate(async () => {
    (await import('/src/stores/viewStore.ts')).useViewStore.getState().setDisplayMode('map' as never);
  });
  await expect.poll(() => numberIn(page, 'map-zone-chip'), { timeout: 30_000 }).toBe(wantGeo);
  await expect(page.locator('.maplibregl-map').first()).not.toHaveAttribute('data-selection-zone', /.+/);
  await page.getByTestId('imported-zone-close').click();
  await expect(page.getByTestId('imported-zone')).toHaveCount(0);
});
