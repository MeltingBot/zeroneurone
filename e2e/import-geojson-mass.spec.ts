import { test, expect } from '@playwright/test';
import { setupCleanEnvironment } from './fixtures/test-utils';

const point = (lng: number, lat: number, properties: Record<string, unknown>) =>
  ({ type: 'Feature', geometry: { type: 'Point', coordinates: [lng, lat] }, properties });

/**
 * A GeoJSON of more features than the mass import is offered for, from the
 * home page: it opens on the field mapping (not the GeoJSON options), its
 * coordinates read from the geometry; in mass, every feature is written,
 * the located ones on the map, those without geometry kept unlocated.
 */
test('a big GeoJSON goes to the mass import, every feature kept', async ({ page }) => {
  test.setTimeout(180_000);
  await setupCleanEnvironment(page);
  const N = 25_000;
  const features: unknown[] = Array.from({ length: N }, (_, i) =>
    i % 10 === 9
      ? { type: 'Feature', geometry: null, properties: { reference: `PA${i}`, titre: `Monument ${i}`, region: 'Bretagne' } }
      : point(-4 + (i % 100) / 100, 48 + Math.floor(i / 100) / 1000, { reference: `PA${i}`, titre: `Monument ${i}`, region: ['Bretagne', 'Normandie'][i % 2] }));

  await page.click('[data-testid="import-button"]');
  await page.locator('[data-testid="import-file-input"]').setInputFiles({
    name: 'monuments.geojson', mimeType: 'application/geo+json',
    buffer: Buffer.from(JSON.stringify({ type: 'FeatureCollection', features }), 'utf-8'),
  });
  const modal = page.locator('[data-testid="json-mapping-modal"]');
  await expect(modal).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId('geojson-label-field')).toHaveCount(0);
  // Coordinates from the geometry, as named columns
  await expect(modal.getByTestId('json-mapping-target-latitude')).toHaveValue('lat');
  await expect(modal.getByTestId('json-mapping-target-longitude')).toHaveValue('lng');
  // A reference set and different on every feature: the id, so that a later version finds its elements again
  await expect(modal.getByTestId('json-mapping-target-reference')).toHaveValue('id');

  const mass = modal.locator('[data-testid="json-mapping-mass-mass"]');
  await expect(mass).toBeVisible();
  await mass.check();
  await modal.locator('[data-testid="json-mapping-import"]').click();
  await expect(modal).toBeHidden({ timeout: 120_000 });

  const dossierId = page.url().split('/dossier/')[1]?.split(/[?#/]/)[0] ?? '';
  const found = await page.evaluate(async (dossierId) => {
    const [{ withDossierBase }, d, store] = await Promise.all([
      import('/src/db/storageSelect.ts'), import('/src/db/importedData.ts'), import('/src/stores/dossierStore.ts'),
    ]);
    return withDossierBase(dossierId as never, async (base) => {
      const imported = (await base.stats()).collections[d.IMPORTED_ELEMENTS]?.docs ?? 0;
      const located = (await base.gridCount(d.IMPORTED_ELEMENTS, d.GEO_INDEX, { minX: -180, minY: -90, maxX: 180, maxY: 90 }, { cols: 1, rows: 1 })).total;
      const hit = async (q: string) => (await base.search(d.IMPORTED_ELEMENTS, d.IMPORTED_TEXT, q, { limit: 1 })).docs[0] as { label?: string; geo?: { lat: number; lng: number } } | undefined;
      const located123 = await hit('Monument 123');
      const unlocated = await hit('Monument 129');
      return {
        imported, located, graph: store.useDossierStore.getState().elements.length,
        geo123: located123?.geo, unlocated: unlocated ? { label: unlocated.label, geo: unlocated.geo ?? null } : null,
      };
    });
  }, dossierId);
  expect(found.imported).toBe(N);
  expect(found.located).toBe(N - N / 10);
  expect(found.graph).toBe(0);
  expect(found.geo123?.lat).toBeCloseTo(48.001);
  expect(found.geo123?.lng).toBeCloseTo(-3.77);
  // Label: the first text field by default (reference), as for a CSV
  expect(found.unlocated).toEqual({ label: 'PA129', geo: null });
  await expect(page.getByTestId('tab-datalake')).toBeVisible();

  // The next version of the same file, into this dossier: one notice changed and moved, one feature added.
  // Replaced, the elements found again take the new content; nothing is doubled
  const v2 = features.map((f, i) => (i === 123 ? point(5.4, 43.5, { reference: 'PA123', titre: 'Abbaye 123', region: 'Provence' }) : f));
  v2.push(point(1, 47, { reference: 'PA999999', titre: 'Moulin neuf', region: 'Centre' }));
  await page.locator('button[title="Importer"], button[title="Import"]').first().click();
  await page.locator('input[type="file"][accept*=".anb"]').last().setInputFiles({
    name: 'monuments.geojson', mimeType: 'application/geo+json',
    buffer: Buffer.from(JSON.stringify({ type: 'FeatureCollection', features: v2 }), 'utf-8'),
  });
  await expect(modal).toBeVisible({ timeout: 30_000 });
  await expect(modal.getByTestId('json-mapping-target-reference')).toHaveValue('id');
  await modal.locator('[data-testid="json-mapping-mass-mass"]').check();
  const replace = modal.getByTestId('json-mapping-mass-replace');
  await expect(replace).toBeVisible({ timeout: 15_000 });
  await replace.check();
  await modal.locator('[data-testid="json-mapping-import"]').click();
  await expect(modal).toBeHidden({ timeout: 120_000 });

  const after = await page.evaluate(async (dossierId) => {
    const [{ withDossierBase }, d] = await Promise.all([import('/src/db/storageSelect.ts'), import('/src/db/importedData.ts')]);
    return withDossierBase(dossierId as never, async (base) => {
      const ids = async (q: string) => (await base.search(d.IMPORTED_ELEMENTS, d.IMPORTED_TEXT, q, { limit: 5 })).docs.map((x) => x.id as string);
      const abbey = (await base.search(d.IMPORTED_ELEMENTS, d.IMPORTED_TEXT, 'Abbaye 123', { limit: 1 })).docs[0] as { id: string; geo?: { lat: number; lng: number }; properties?: Record<string, unknown> } | undefined;
      return {
        imported: (await base.stats()).collections[d.IMPORTED_ELEMENTS]?.docs ?? 0,
        abbey: abbey ? { id: abbey.id, geo: abbey.geo, reference: abbey.properties?.reference } : null,
        byReference: await ids('PA123'),
        oldTitle: await ids('Monument 123'),
      };
    });
  }, dossierId);
  expect(after.imported).toBe(N + 1);
  expect(after.abbey).toEqual({ id: 'monuments#PA123', geo: { lat: 43.5, lng: 5.4 }, reference: 'PA123' });
  expect(after.byReference).toContain('monuments#PA123'); // the last word a prefix: PA1230… too
  expect(after.oldTitle).not.toContain('monuments#PA123');
});

/** A small GeoJSON keeps its own options step (label, fields, tag), as before. */
test('a small GeoJSON still opens the GeoJSON options', async ({ page }) => {
  await setupCleanEnvironment(page);
  const features = [point(2.35, 48.85, { nom: 'Paris' }), point(4.83, 45.76, { nom: 'Lyon' })];
  await page.click('[data-testid="import-button"]');
  await page.locator('[data-testid="import-file-input"]').setInputFiles({
    name: 'villes.geojson', mimeType: 'application/geo+json',
    buffer: Buffer.from(JSON.stringify({ type: 'FeatureCollection', features }), 'utf-8'),
  });
  await expect(page.getByTestId('geojson-label-field')).toBeVisible({ timeout: 30_000 });
  await expect(page.locator('[data-testid="json-mapping-modal"]')).toHaveCount(0);
});
