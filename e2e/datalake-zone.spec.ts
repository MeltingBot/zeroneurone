import { test, expect, type Page } from '@playwright/test';
import { setupCleanEnvironment } from './fixtures/test-utils';

/**
 * "Every element in this zone": a referential of sites imported in mass, a
 * zone of selection drawn on the DataLake's map (not an element of the graph)
 * lists the sites inside it in the side panel, counted exactly, kept to the
 * words of the search; the ones checked go to the graph in one undo step. A
 * zone of the working graph (an element whose place is a polygon) opens the
 * same list from its context menu.
 */

type Ring = [number, number][];

/** 6 400 sites on a 0.01° lattice over [2, 2.79] × [45, 45.79], four transmitters each (one per operator): past the mass import's threshold. */
const SITES = 6400;
const OPS = ['ORANGE', 'SFR', 'FREE MOBILE', 'BOUYGUES TELECOM'];
const siteAt = (site: number) => ({ lat: 45 + (site % 80) / 100, lng: 2 + Math.floor(site / 80) / 100 });

/** As ZN's pointInPolygon (ray casting, [lng, lat]). */
function inRing(ring: Ring, [px, py]: [number, number]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i]!;
    const [xj, yj] = ring[j]!;
    if ((yi > py) !== (yj > py) && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/** Transmitters inside the ring: four per site inside. */
function expected(ring: Ring): number {
  let n = 0;
  for (let s = 0; s < SITES; s++) {
    const { lat, lng } = siteAt(s);
    if (inRing(ring, [lng, lat])) n += 4;
  }
  return n;
}

/** The number a text shows (the count of the panel or of the map's toolbar). */
async function numberIn(page: Page, testId: string): Promise<number> {
  const text = (await page.getByTestId(testId).textContent()) ?? '';
  return Number(text.replace(/[^\d]/g, ''));
}
const shownCount = (page: Page) => numberIn(page, 'imported-zone-count');

const elementCount = (page: Page) => page.evaluate(async () => (await import('/src/stores/dossierStore.ts')).useDossierStore.getState().elements.length);

test('every element in a zone: drawn on the DataLake map or a zone of the graph, counted, listed, added in one undo step', async ({ page, browserName }) => {
  test.skip(browserName === 'firefox', 'no WebGL map in headless Firefox');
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

  // The DataLake's map, framed on the sites (a zone opened by the store, then closed). Half a step
  // around the lattice: a site on the edge is inside or out as ray casting decides.
  await page.evaluate(async () => {
    (await import('/src/stores/viewStore.ts')).useViewStore.getState().setDisplayMode('map' as never);
  });
  const map = page.locator('.maplibregl-map').first();
  await expect(map).toHaveAttribute('data-mass-mode', /density|detail/, { timeout: 30_000 });
  await page.evaluate(async (dossierId) => {
    const { useImportedZone } = await import('/src/services/importedZone.ts');
    useImportedZone.getState().open(dossierId, [[1.995, 44.995], [2.795, 44.995], [2.795, 45.795], [1.995, 45.795]], { fit: true });
  }, dossierId);
  await expect(map).toHaveAttribute('data-selection-zone', /\d+/);
  await expect.poll(() => numberIn(page, 'map-zone-chip'), { timeout: 30_000 }).toBe(SITES * 4);
  await page.getByTestId('map-zone-close').click();
  await expect(page.getByTestId('map-zone-chip')).toHaveCount(0);
  await expect(map).not.toHaveAttribute('data-selection-zone', /.+/);

  // A concave zone drawn by clicks (the last on the first vertex closes it): a selection, not an element
  await page.getByTestId('map-zone-draw').click();
  const box = (await page.locator('.maplibregl-canvas').first().boundingBox())!;
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height / 2;
  const clicks: [number, number][] = [[-160, -120], [40, -120], [40, 0], [160, 0], [160, 120], [-160, 120]];
  for (const [dx, dy] of clicks) await page.mouse.click(cx + dx, cy + dy);
  await page.mouse.click(cx + clicks[0]![0], cy + clicks[0]![1]);
  await expect(page.getByTestId('imported-zone')).toBeVisible();
  const drawn = await page.evaluate(async () => (await import('/src/services/importedZone.ts')).useImportedZone.getState().zone);
  expect(drawn!.ring.length).toBe(6);
  expect(drawn!.label).toBeNull();
  expect(await elementCount(page)).toBe(0);
  const want = expected(drawn!.ring);
  expect(want).toBeGreaterThan(200);
  await expect.poll(() => shownCount(page), { timeout: 30_000 }).toBe(want);
  expect(await numberIn(page, 'map-zone-chip')).toBe(want);
  await expect(map).toHaveAttribute('data-selection-zone', String(drawn!.id));

  // Listed page by page: the first 200, then the rest
  const listed = page.getByTestId('imported-zone-row');
  await expect(listed).toHaveCount(200);
  await page.getByTestId('imported-zone-more').click();
  await expect(listed).toHaveCount(Math.min(400, want));

  // Checked and added: one undo step takes them all back
  await page.getByTestId('imported-zone-all').click();
  await expect(page.getByTestId('imported-zone-add')).toContainText(String(Math.min(500, want)));
  await page.getByTestId('imported-zone-add').click();
  await expect(page.getByTestId('imported-zone-note')).toBeVisible();
  expect(await elementCount(page)).toBe(Math.min(500, want));
  const carried = await page.evaluate(async () => {
    const el = (await import('/src/stores/dossierStore.ts')).useDossierStore.getState().elements[0]!;
    return { geo: el.geo?.type, imported: el.properties.some((p) => p.key === 'DataLake') };
  });
  expect(carried).toEqual({ geo: 'point', imported: true });
  await expect(listed.filter({ hasText: /dans le graphe|in the graph/ })).toHaveCount(Math.min(500, want));
  await page.evaluate(async () => (await import('/src/stores/historyStore.ts')).useHistoryStore.getState().undo());
  await expect.poll(() => elementCount(page)).toBe(0);

  // The search keeps the zone to its words
  await page.getByTestId('imported-search').fill('free');
  await expect(listed.first()).toContainText('FREE MOBILE');
  expect(new Set((await listed.allTextContents()).map((s) => s.includes('FREE MOBILE')))).toEqual(new Set([true]));
  // Whole pages of the search kept to the zone: 200 at least when there are, never more than inside
  const found = await listed.count();
  expect(found).toBeGreaterThanOrEqual(Math.min(200, want / 4));
  expect(found).toBeLessThanOrEqual(want / 4);
  await page.getByTestId('imported-search').fill('');

  // Closed from the panel: gone from the map too
  await page.getByTestId('imported-zone-close').click();
  await expect(page.getByTestId('imported-zone')).toHaveCount(0);
  await expect(page.getByTestId('map-zone-chip')).toHaveCount(0);
  await expect(map).not.toHaveAttribute('data-selection-zone', /.+/);

  // A zone of the working graph, concave, and a place: out of the DataLake, on the canvas
  const sector: Ring = [[2.055, 45.055], [2.255, 45.055], [2.255, 45.155], [2.155, 45.155], [2.155, 45.305], [2.055, 45.305]];
  const ids = await page.evaluate(async (sector) => {
    const [{ useTabStore }, { useViewStore }, { useDossierStore }] = await Promise.all([
      import('/src/stores/tabStore.ts'), import('/src/stores/viewStore.ts'), import('/src/stores/dossierStore.ts'),
    ]);
    useTabStore.getState().setDataLake(null);
    useViewStore.getState().setDisplayMode('canvas' as never);
    const store = useDossierStore.getState();
    const zone = await store.createElement('Secteur nord', { x: 0, y: 0 }, { geo: { type: 'polygon', coordinates: sector, center: { lng: 2.15, lat: 45.15 } } });
    const place = await store.createElement('Lieu', { x: 400, y: 0 }, { geo: { type: 'point', lng: 2.1, lat: 45.1 } });
    return { zone: zone.id, place: place.id };
  }, sector);
  const entry = page.getByRole('menuitem', { name: /Données importées dans cette zone|Imported data in this zone/ });
  await page.locator(`.react-flow__node[data-id="${ids.place}"]`).click({ button: 'right' });
  const copy = page.getByRole('menuitem', { name: /^(Copier|Copy) Ctrl/ });
  await expect(copy).toBeVisible();
  await expect(entry).toHaveCount(0);
  await copy.hover();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('menu')).toHaveCount(0);
  await page.locator(`.react-flow__node[data-id="${ids.zone}"]`).click({ button: 'right' });
  await entry.click();
  await expect.poll(() => page.evaluate(async () => {
    const [{ useTabStore }, { useViewStore }] = await Promise.all([import('/src/stores/tabStore.ts'), import('/src/stores/viewStore.ts')]);
    return { dataLake: useTabStore.getState().dataLake?.kind, mode: useViewStore.getState().displayMode };
  })).toEqual({ dataLake: 'dossier', mode: 'map' });
  await expect(page.getByTestId('imported-zone')).toContainText('Secteur nord');
  await expect.poll(() => shownCount(page), { timeout: 30_000 }).toBe(expected(sector));
  await expect(page.locator('.maplibregl-map').first()).toHaveAttribute('data-selection-zone', /\d+/);

  // Leaving the DataLake closes the zone
  await page.evaluate(async () => (await import('/src/stores/tabStore.ts')).useTabStore.getState().setDataLake(null));
  await expect.poll(() => page.evaluate(async () => (await import('/src/services/importedZone.ts')).useImportedZone.getState().zone)).toBeNull();
});
