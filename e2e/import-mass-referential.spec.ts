import { test, expect } from './fixtures/test';
import { setupCleanEnvironment } from './fixtures/test-utils';

/**
 * A referential of sites (one row per transmitter, a few operators, the
 * coordinates in one "lat , lng" field, as the ANFR export) imported in mass:
 * the form says which fields are searched and that the elements go on the map;
 * the map draws them from the base; the panel finds a site by its support
 * number and shows its position; added to the graph, it is a located element.
 */
test('a referential of sites in mass: searched by its fields, drawn on the map, added to the graph with its place', async ({ page }) => {
  test.setTimeout(180_000);
  await setupCleanEnvironment(page);
  const N = 24_000;
  const ops = ['ORANGE', 'SFR', 'FREE MOBILE', 'BOUYGUES TELECOM'];
  const rows = ['id;adm_lb_nom;sup_id;sta_nm_anfr;commune;statut;coordonnees'];
  for (let i = 0; i < N; i++) {
    const site = Math.floor(i / 4);
    rows.push(`${i + 1};${ops[i % 4]};${30000 + site};00${32750000 + site};Commune ${Math.floor(site / 5)};En service;${(45 + (site % 300) / 100).toFixed(4)} , ${(2 + Math.floor(site / 300) / 100).toFixed(4)}`);
  }
  // 39 sites overseas (Réunion), far from the mainland ones (framed together: zoomed out), and one site alone
  for (let k = 0; k < 39; k++) rows.push(`${N + k + 1};ORANGE;${40000 + k};00${42750000 + k};Saint-Denis;En service;${(-20.9 - k / 1000).toFixed(4)} , 55.4500`);
  rows.push(`${N + 40};SFR;50000;0052750000;Isolée;En service;44.5000 , 2.5000`);

  // The tag the sites take, with a colour of its own
  await page.evaluate(async () => {
    const { useTagSetStore } = await import('/src/stores/tagSetStore.ts');
    await useTagSetStore.getState().create({ name: 'Relais', description: '', defaultVisual: { color: '#e11d48', shape: null, icon: null }, suggestedProperties: [], isBuiltIn: false });
  });
  await page.click('[data-testid="import-button"]');
  await page.locator('[data-testid="import-file-input"]').setInputFiles({
    name: 'sites.csv', mimeType: 'text/csv', buffer: Buffer.from(rows.join('\n'), 'utf-8'),
  });
  const modal = page.locator('[data-testid="json-mapping-modal"]');
  await expect(modal).toBeVisible({ timeout: 60_000 });
  await modal.locator('[data-testid="json-mapping-mass-mass"]').check();
  const searched = modal.getByTestId('json-mapping-mass-searched');
  await expect(searched).toContainText('sup_id');
  await expect(searched).toContainText('commune');
  await expect(searched).not.toContainText('adm_lb_nom');
  await expect(modal.getByTestId('json-mapping-mass-geo')).toContainText('coordonnees');
  const tag = modal.getByRole('combobox', { name: /^(Tag|Étiquette)$/ }).or(modal.getByLabel(/^(Tag|Étiquette)$/)).first();
  await tag.fill('Relais');
  await modal.getByTestId('json-mapping-mass').click({ position: { x: 5, y: 5 } });
  await modal.locator('[data-testid="json-mapping-import"]').click();
  await expect(modal).toBeHidden({ timeout: 120_000 });

  // The map draws the sites from the base: their density over the whole of them
  await page.evaluate(async () => {
    (await import('/src/stores/viewStore.ts')).useViewStore.getState().setDisplayMode('map' as never);
  });
  const map = page.locator('.maplibregl-map').first();
  await expect(map).toHaveAttribute('data-mass-mode', /density|detail/, { timeout: 30_000 });
  // The toolbar counts the mass on the map, not the working graph's (none yet)
  await expect(page.getByText(/24[\s,. ]?040 (dans le DataLake|in the DataLake)/)).toBeVisible();

  // Found by its support number, opened with its position
  await page.locator('button[title="DataLake"]').first().click();
  await page.getByTestId('imported-search').fill('30007');
  await expect(page.getByTestId('imported-hit')).toHaveCount(4);
  // Their tag's colour before their label
  await expect(page.getByTestId('imported-tag-dot').first()).toHaveCSS('background-color', 'rgb(225, 29, 72)');
  // A result unfolded in place: its properties
  await page.getByTestId('imported-hit-toggle').first().click();
  await expect(page.getByTestId('imported-hit-properties').first()).toContainText('30007');
  await page.getByTestId('imported-hit-toggle').first().click();
  await expect(page.getByTestId('imported-hit-properties')).toHaveCount(0);
  // Checked and added to the graph at once, one undo step
  await page.getByTestId('imported-hits-all').check();
  await expect(page.getByTestId('imported-hits-add')).toContainText('4');
  await page.getByTestId('imported-hits-add').click();
  await expect(page.getByTestId('imported-hits-note')).toBeVisible();
  expect(await page.evaluate(async () => (await import('/src/stores/dossierStore.ts')).useDossierStore.getState().elements.length)).toBe(4);
  await page.evaluate(async () => (await import('/src/stores/historyStore.ts')).useHistoryStore.getState().undo());
  await expect.poll(() => page.evaluate(async () => (await import('/src/stores/dossierStore.ts')).useDossierStore.getState().elements.length)).toBe(0);
  // Nothing left selected of what was undone
  expect(await page.evaluate(async () => (await import('/src/stores/selectionStore.ts')).useSelectionStore.getState().selectedElementIds.size)).toBe(0);
  const camera = () => page.evaluate(async () => (await import('/src/stores/viewStore.ts')).useViewStore.getState().mapCamera);
  // The map framed on the DataLake first (the mainland and the overseas sites: zoomed out), its animation over
  await expect.poll(async () => (await camera())!.zoom, { timeout: 10_000 }).toBeLessThan(4);
  const zoomBefore = (await camera())!.zoom;
  await page.getByTestId('imported-hit').first().click();
  // Opened: the map moves to it, at the zoom it had
  await expect(page.locator('.maplibregl-map').first()).toHaveAttribute('data-mass-flown-to', /.+/);
  await expect.poll(async () => Math.abs((await camera())!.lat - 45.07), { timeout: 10_000 }).toBeLessThan(0.01);
  expect((await camera())!.zoom).toBeCloseTo(zoomBefore, 5);
  const props = page.getByTestId('imported-properties');
  await expect(props).toContainText('45.07000');
  await expect(props).toContainText('0032750007');
  await expect(page.getByTestId('imported-source')).toHaveText('sites.csv'); // metadata, not a property
  await expect(page.getByTestId('imported-failed')).toHaveCount(0);

  // The position clicked: the DataLake's elements at this place, in the query panel
  await page.getByTestId('imported-same-place').click();
  await expect(page.locator('textarea').first()).toHaveValue(/^geo NEAR 45\.07\d*,-?[\d.]+ 25m$/);
  await expect.poll(async () => Number(((await page.getByTestId('query-mass-count').textContent()) ?? '').replace(/[^\d]/g, '')), { timeout: 30_000 }).toBeGreaterThan(0);
  // Back to the panel: the element opened again from the search
  await page.evaluate(async () => (await import('/src/stores/uiStore.ts')).useUIStore.getState().setSidePanelTab('imported'));
  await page.getByTestId('imported-search').fill('30007');
  await page.getByTestId('imported-hit').first().click();
  await expect(props).toContainText('0032750007');

  // A value clicked: the DataLake's elements sharing it, in the query panel, to check and add
  await page.getByTestId('imported-same-value').filter({ hasText: /^30007$/ }).click();
  await expect(page.locator('textarea').first()).toHaveValue('sup_id = "30007"');
  await expect.poll(async () => Number(((await page.getByTestId('query-mass-count').textContent()) ?? '').replace(/[^\d]/g, '')), { timeout: 30_000 }).toBe(4);
  await expect(page.getByTestId('query-mass-row')).toHaveCount(4);
  await page.getByTestId('query-mass-all').check();
  await expect(page.getByTestId('query-mass-add')).toContainText('4');
  await page.evaluate(async () => {
    const [{ useQueryStore }, { useUIStore }] = await Promise.all([import('/src/stores/queryStore.ts'), import('/src/stores/uiStore.ts')]);
    useQueryStore.getState().clear();
    useUIStore.getState().setSidePanelTab('imported');
  });

  // A word of a field with few values (the operator) filters the search on it (the panel, back, shows the search)
  const back = page.getByRole('button', { name: /Retour à la recherche|Back to the search/ });
  if (await back.isVisible()) await back.click();
  await page.getByTestId('imported-search').fill('commune 7 free');
  // The label is the operator (the first text field): every hit says FREE MOBILE once the new results are in
  await expect(page.getByTestId('imported-hit').first()).toContainText('FREE MOBILE');
  expect(new Set(await page.getByTestId('imported-hit').allTextContents())).toEqual(new Set(['FREE MOBILE']));
  await expect(page.getByTestId('imported-filters')).toContainText('adm_lb_nom');
  await page.getByTestId('imported-hit').first().click();
  await expect(props).toContainText('FREE MOBILE');

  // The DataLake's canvas laid out geographically: the sites where their coordinates place them
  await page.evaluate(async () => {
    (await import('/src/stores/viewStore.ts')).useViewStore.getState().setDisplayMode('canvas' as never);
  });
  const layer = page.getByTestId('canvas-mass-layer');
  await page.getByTestId('mass-layout-geo').click();
  await expect(layer).toHaveAttribute('data-mass-layout', 'geo');
  await expect(layer).toHaveAttribute('data-mass-mode', /density|detail/);
  // Framed on every site, the mainland and Réunion together
  await expect.poll(async () => Number(await layer.getAttribute('data-mass-drawn')), { timeout: 15_000 }).toBeGreaterThan(0);
  // Far away, then « fit » and « reset »: back on the DataLake, in each layout
  const away = () => page.evaluate(async () => (await import('/src/stores/viewStore.ts')).useViewStore.getState().requestViewportChange({ x: 5_000_000, y: 5_000_000, zoom: 1 }));
  for (const [button, layout] of [['fit-view', 'geo'], ['reset-view', 'geo'], ['fit-view', 'grid'], ['reset-view', 'grid']] as const) {
    await page.getByTestId(`mass-layout-${layout}`).click();
    await away();
    await expect.poll(async () => Number(await layer.getAttribute('data-mass-drawn'))).toBe(0);
    await page.getByTestId(button).click();
    await expect.poll(async () => Number(await layer.getAttribute('data-mass-drawn')), { timeout: 15_000 }).toBeGreaterThan(0);
  }
  await page.getByTestId('mass-layout-geo').click();
  // Up close on site 7 (lng 2.00, lat 45.07): each site drawn (no links in this mass), a click opens it
  const at = await page.evaluate(async () => {
    const [{ project }, { useViewStore }] = await Promise.all([import('/src/services/massGeoLayout.ts'), import('/src/stores/viewStore.ts')]);
    const p = project(2, 45.07);
    const box = document.querySelector('.react-flow')!.getBoundingClientRect();
    useViewStore.getState().requestViewportChange({ x: box.width / 2 - p.x * 2, y: box.height / 2 - p.y * 2, zoom: 2 });
    return { x: box.left + box.width / 2, y: box.top + box.height / 2 };
  });
  await expect.poll(() => page.evaluate(async () => (await import('/src/stores/viewStore.ts')).useViewStore.getState().viewport.zoom)).toBe(2);
  await expect(layer).toHaveAttribute('data-mass-mode', 'detail', { timeout: 15_000 });
  await expect.poll(async () => Number(await layer.getAttribute('data-mass-labels'))).toBeGreaterThan(0);
  // The points in their tag's colour
  await expect(layer).toHaveAttribute('data-mass-colors', '#e11d48');
  // A point under the pointer: the pointer cursor
  const pane = page.locator('.react-flow__pane');
  await page.mouse.move(at.x + 1, at.y);
  await page.mouse.move(at.x, at.y);
  await expect.poll(() => pane.evaluate((el) => (el as HTMLElement).style.cursor)).toBe('pointer');
  // Out, then back in: the labels again (the points read for the wide view serve the close one)
  const zoomTo = (zoom: number) => page.evaluate(async (zoom) => {
    const [{ project }, { useViewStore }] = await Promise.all([import('/src/services/massGeoLayout.ts'), import('/src/stores/viewStore.ts')]);
    const p = project(2, 45.07);
    const box = document.querySelector('.react-flow')!.getBoundingClientRect();
    useViewStore.getState().requestViewportChange({ x: box.width / 2 - p.x * zoom, y: box.height / 2 - p.y * zoom, zoom });
  }, zoom);
  await zoomTo(0.6);
  await expect.poll(async () => Number(await layer.getAttribute('data-mass-labels'))).toBe(0);
  // Far out, the density cells in the colour of the tag that holds them
  await zoomTo(0.01);
  await expect(layer).toHaveAttribute('data-mass-mode', 'density', { timeout: 15_000 });
  await expect.poll(async () => Number(await layer.getAttribute('data-mass-colored-cells')), { timeout: 30_000 }).toBeGreaterThan(0);
  // Kept to one tag: the tags of the DataLake offered, its elements drawn from its own index
  const tagFilter = page.getByTestId('datalake-tag-filter').first();
  await expect(tagFilter.locator('option', { hasText: 'Relais' })).toHaveCount(1);
  await tagFilter.selectOption('Relais');
  await expect.poll(async () => Number(await layer.getAttribute('data-mass-colored-cells')), { timeout: 30_000 }).toBeGreaterThan(0);
  await tagFilter.selectOption('');
  await zoomTo(2);
  await expect.poll(async () => Number(await layer.getAttribute('data-mass-labels'))).toBeGreaterThan(0);
  // Site 7's four transmitters at one place: a click lists them
  await page.mouse.click(at.x, at.y);
  await expect(page.getByTestId('imported-zone')).toContainText(/À proximité|Nearby/);
  await expect(page.getByTestId('imported-zone-row')).toHaveCount(4);
  // One of them opened: ringed on the canvas, as long as the panel shows it
  await page.getByTestId('imported-zone-row').first().getByRole('button').first().click();
  await expect(layer).toHaveAttribute('data-mass-current', /.+/);
  await page.getByRole('button', { name: /Retour à la recherche|Back to the search/ }).click();
  await expect(layer).not.toHaveAttribute('data-mass-current', /.+/);
  await page.getByTestId('imported-zone-close').click();
  await page.getByTestId('mass-layout-grid').click();
  await expect(layer).toHaveAttribute('data-mass-layout', 'grid');
  await page.evaluate(async () => {
    (await import('/src/stores/viewStore.ts')).useViewStore.getState().setDisplayMode('map' as never);
  });

  // Four transmitters on one support, drawn on top of each other: a click lists them, told apart by their operator; the place drawn (its point ringed, its disc)
  const dossierId = page.url().split('/dossier/')[1]?.split(/[?#/]/)[0] ?? '';
  await page.evaluate(async (dossierId) => {
    // Framed close on site 7 (lng 2.00, lat 45.07) by a zone opened then closed
    const { useImportedZone } = await import('/src/services/importedZone.ts');
    useImportedZone.getState().open(dossierId, [[1.9995, 45.0695], [2.0005, 45.0695], [2.0005, 45.0705], [1.9995, 45.0705]], { fit: true });
  }, dossierId);
  await expect(map).toHaveAttribute('data-selection-zone', /\d+/);
  await page.getByTestId('map-zone-close').click();
  await expect(map).toHaveAttribute('data-mass-mode', 'detail', { timeout: 15_000 });
  const canvasBox = (await page.locator('.maplibregl-canvas').first().boundingBox())!;
  const middle = { x: canvasBox.x + canvasBox.width / 2, y: canvasBox.y + canvasBox.height / 2 };
  await expect.poll(async () => {
    await page.mouse.move(middle.x + 1, middle.y);
    await page.mouse.move(middle.x, middle.y);
    // Bounded: a pointer moved before the map stopped shows nothing, moved again on the next try
    return page.locator('.imported-mass-popup').textContent({ timeout: 1_000 }).catch(() => '');
  }, { timeout: 15_000 }).toContain('(+3)');
  await page.mouse.click(middle.x, middle.y);
  await expect(page.getByTestId('imported-zone')).toContainText(/À proximité|Nearby/);
  await expect(map).toHaveAttribute('data-selection-place', '25');
  const stacked = page.getByTestId('imported-zone-row');
  await expect(stacked).toHaveCount(4);
  expect(new Set(await stacked.allTextContents()).size).toBe(4);
  await expect(stacked.filter({ hasText: 'FREE MOBILE' })).toHaveCount(1);
  // Within 25 m of the point clicked by default (its support); a wider radius takes what is around too
  await expect(page.getByTestId('imported-zone-radius')).toHaveValue('25');
  await page.getByTestId('imported-zone-radius').selectOption('1000');
  await expect(page.getByTestId('imported-zone-radius')).toHaveValue('1000');
  await expect.poll(async () => stacked.count(), { timeout: 15_000 }).toBeGreaterThanOrEqual(4);
  await expect(map).toHaveAttribute('data-selection-place', '1000');
  await expect(map).not.toHaveAttribute('data-selection-zone', /.+/);
  await page.getByTestId('imported-zone-close').click();
  await expect(map).not.toHaveAttribute('data-selection-place', /.+/);

  // The site alone: a click opens its element
  await page.evaluate(async (dossierId) => {
    const { useImportedZone } = await import('/src/services/importedZone.ts');
    useImportedZone.getState().open(dossierId, [[2.4995, 44.4995], [2.5005, 44.4995], [2.5005, 44.5005], [2.4995, 44.5005]], { fit: true });
  }, dossierId);
  await expect(map).toHaveAttribute('data-selection-zone', /\d+/);
  await page.getByTestId('map-zone-close').click();
  await expect(map).toHaveAttribute('data-mass-mode', 'detail', { timeout: 15_000 });
  // Once the map has stopped on it: the point under the pointer shows its label (the map measured again: its toolbar may have wrapped since)
  const siteBox = (await page.locator('.maplibregl-canvas').first().boundingBox())!;
  const centre = { x: siteBox.x + siteBox.width / 2, y: siteBox.y + siteBox.height / 2 };
  await expect.poll(async () => {
    await page.mouse.move(centre.x + 1, centre.y);
    await page.mouse.move(centre.x, centre.y);
    // Bounded: a pointer moved before the map stopped shows nothing, moved again on the next try
    return page.locator('.imported-mass-popup').textContent({ timeout: 1_000 }).catch(() => '');
  }, { timeout: 15_000 }).toBe('SFR');
  await page.mouse.click(centre.x, centre.y);
  await expect(props).toContainText('50000');
  // A right-click on it: the DataLake's menu
  await page.mouse.click(centre.x, centre.y, { button: 'right' });
  await expect(page.getByRole('menu')).toContainText(/Ajouter au graphe|Add to graph/);
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: /Retour à la recherche|Back to the search/ }).click();

  // A point clicked on the map opens its element in the panel (as the click does)
  await page.evaluate(async (dossierId) => {
    const [{ withDossierBase }, { searchImported }, { useImportedFocus }] = await Promise.all([
      import('/src/db/storageSelect.ts'), import('/src/services/importedPromotion.ts'), import('/src/services/importedFocus.ts'),
    ]);
    const [hit] = await withDossierBase(dossierId as never, (base) => searchImported(base, '30002'));
    useImportedFocus.getState().open(hit!);
  }, dossierId);
  await expect(props).toContainText('30002');

  // Added to the graph: a located element, with its properties
  await page.getByTestId('imported-add').click();
  await expect(page.getByTestId('imported-note')).toBeVisible();
  const added = await page.evaluate(async () => {
    const el = (await import('/src/stores/dossierStore.ts')).useDossierStore.getState().elements[0]!;
    return { geo: el.geo, sup: el.properties.find((p) => p.key === 'sup_id')?.value, source: el.source, sourceProperty: el.properties.some((p) => p.key === 'source') };
  });
  expect(added).toEqual({ geo: { type: 'point', lat: 45.02, lng: 2 }, sup: '30002', source: 'sites.csv', sourceProperty: false });
});
