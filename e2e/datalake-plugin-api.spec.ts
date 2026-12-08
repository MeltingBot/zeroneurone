import { test, expect, type Page } from '@playwright/test';
import { createTestDossier, setupCleanEnvironment } from './fixtures/test-utils';

/**
 * api.datalake from a plugin's side: a community plugin granted
 * `datalake:write` (the API object the loader would hand it, pluginSandbox)
 * writes 100 000 rows into the open dossier's DataLake — 20 000 elements
 * (dated, on the map, half kept off the canvas) and 80 000 dated links, by
 * batches from an async generator. ZN's own views then show them: the
 * DataLake tab appears, the map counts the elements of a zone, the timeline
 * counts elements and links, and the DataLake panel's search finds a row,
 * kept off the canvas, which goes to the graph. A re-analysis of a part
 * (replaceScope) removes what it no longer has; removing the scope with
 * pruneOrphans takes the shared row no link touches any more.
 */

const ELEMENTS = 20_000;
const LINKS = 80_000;
/** Elements on a 0.01° lattice over [2, 3.99] × [45, 45.99] */
const at = (i: number) => ({ lat: 45 + (i % 100) / 100, lng: 2 + Math.floor(i / 100) / 100 });

async function numberIn(page: Page, testId: string): Promise<number> {
  const text = (await page.getByTestId(testId).textContent()) ?? '';
  return Number(text.replace(/[^\d]/g, ''));
}

test('a plugin writes 100 000 rows: the DataLake tab, map, timeline and search show them', async ({ page, browserName }) => {
  test.skip(browserName === 'firefox', 'no WebGL map in headless Firefox');
  test.setTimeout(300_000);
  await setupCleanEnvironment(page);
  await createTestDossier(page, 'Lac du plugin');
  const dossierId = page.url().split('/dossier/')[1]?.split(/[?#/]/)[0] ?? '';
  await expect(page.getByTestId('tab-datalake')).toHaveCount(0);

  const written = await page.evaluate(async ({ dossierId, ELEMENTS, LINKS }) => {
    const { createScopedPluginAPI } = await import('/src/plugins/pluginAPI.ts');
    const { buildSandboxedAPI } = await import('/src/plugins/pluginSandbox.ts');
    const api = buildSandboxedAPI(createScopedPluginAPI('test-lake'), 'community', ['datalake:write']);
    const dl = api.datalake!;
    const T0 = Date.UTC(2025, 0, 1);
    const place = (i: number) => ({ lat: 45 + (i % 100) / 100, lng: 2 + Math.floor(i / 100) / 100 });
    async function* elements() {
      for (let s = 0; s < ELEMENTS; s += 5000) {
        yield Array.from({ length: Math.min(5000, ELEMENTS - s) }, (_, k) => {
          const i = s + k;
          return { id: `test:e:${i}`, label: `Antenne ${i}`, kind: 'antenne', geo: place(i), t: T0 + i * 60_000, ...(i % 2 ? { canvas: false as const } : {}), properties: { code: `C${i}` } };
        });
      }
    }
    async function* links() {
      for (let s = 0; s < LINKS; s += 10_000) {
        yield Array.from({ length: Math.min(10_000, LINKS - s) }, (_, k) => {
          const i = s + k;
          return { id: `test:l:${i}`, fromId: `test:e:${i % ELEMENTS}`, toId: `test:e:${(i * 7 + 1) % ELEMENTS}`, at: T0 + i * 30_000, type: 'lien', properties: { body: `trace ${i}` } };
        });
      }
    }
    const phases = new Set<string>();
    const t0 = performance.now();
    const res = await dl.write(dossierId, { elements: elements(), links: links(), counts: { elements: ELEMENTS, links: LINKS } }, {
      scope: 'test:import',
      searchable: { links: ['properties.body'] },
      onProgress: (p) => phases.add(p.phase),
    });
    return { res, ms: Math.round(performance.now() - t0), phases: [...phases], state: await dl.available(dossierId) };
  }, { dossierId, ELEMENTS, LINKS });
  test.info().annotations.push({ type: 'write 100 000 rows (ms)', description: String(written.ms) });
  expect(written.res).toMatchObject({ elements: ELEMENTS, links: LINKS, existing: 0, skippedLinks: 0, duplicateIds: 0 });
  expect(written.phases).toEqual(expect.arrayContaining(['elements', 'links', 'done']));
  expect(written.state).toBe('ready');

  // ZN's views are told: the DataLake tab appears without a reload
  await expect(page.getByTestId('tab-datalake')).toBeVisible({ timeout: 30_000 });
  await page.getByTestId('tab-datalake').click();

  // The map: every element in a zone over the lattice
  await page.evaluate(async () => {
    (await import('/src/stores/viewStore.ts')).useViewStore.getState().setDisplayMode('map' as never);
  });
  const map = page.locator('.maplibregl-map').first();
  await expect(map).toHaveAttribute('data-mass-mode', /density|detail/, { timeout: 30_000 });
  await page.evaluate(async (dossierId) => {
    const { useImportedZone } = await import('/src/services/importedZone.ts');
    useImportedZone.getState().open(dossierId, [[1.995, 44.995], [4.005, 44.995], [4.005, 46.005], [1.995, 46.005]], { fit: true });
  }, dossierId);
  await expect.poll(() => numberIn(page, 'map-zone-chip'), { timeout: 60_000 }).toBe(ELEMENTS);
  expect(at(ELEMENTS - 1)).toEqual({ lat: 45.99, lng: 3.99 });
  await page.getByTestId('map-zone-close').click();
  // The zone tool selects rows of the DataLake there: named so
  await expect(page.getByTestId('map-zone-draw')).toHaveText(/Sélection|Selection/);

  // The map's density, on the DataLake's places: their heatmap, counted per cell, kept to a tag when one is chosen
  // Its button in the Views panel, which keeps the map's settings on the DataLake (ZN 2.97 moved them there)
  const density = page.getByRole('button', { name: /^(Heatmap des positions du DataLake|Heatmap of the DataLake's places)/ });
  await page.getByRole('button', { name: /^(Vues|Views)$/ }).click();
  await density.click();
  await expect(map).toHaveAttribute('data-mass-mode', 'heat', { timeout: 30_000 });
  await expect(map).toHaveAttribute('data-mass-total', String(ELEMENTS));
  await expect(page.getByRole('button', { name: /^(Éléments|Elements)$/ })).toHaveCount(0);
  // Relative to the view, and said so: the densest cell's count under the legend
  await expect(page.getByTestId('map-density-scale')).toContainText(/\d/);
  await page.locator('select').filter({ hasText: /Tous les tags|Every tag/ }).first().selectOption({ label: 'antenne' });
  await expect(map).toHaveAttribute('data-mass-mode', 'heat');
  await expect(map).toHaveAttribute('data-mass-total', String(ELEMENTS), { timeout: 30_000 });
  await density.click();
  await expect(map).toHaveAttribute('data-mass-mode', /density|detail/, { timeout: 30_000 });
  await page.locator('select').filter({ hasText: /Tous les tags|Every tag/ }).first().selectOption({ index: 0 });

  // The timeline: elements and links counted from the base
  await page.evaluate(async () => {
    (await import('/src/stores/viewStore.ts')).useViewStore.getState().setDisplayMode('timeline' as never);
  });
  await expect(page.getByTestId('datalake-timeline')).toBeVisible();
  await expect(page.getByTestId('datalake-time-elements')).toContainText(/20[\s,. ]?000/, { timeout: 30_000 });
  await expect(page.getByTestId('datalake-time-links')).toContainText(/80[\s,. ]?000/, { timeout: 30_000 });

  // The DataLake panel's search finds a row by its label
  await page.evaluate(async () => {
    (await import('/src/stores/uiStore.ts')).useUIStore.getState().setSidePanelTab('imported' as never);
  });
  await page.getByTestId('imported-search').fill('Antenne 12345');
  await expect(page.getByTestId('imported-hit').first()).toContainText('Antenne 12345', { timeout: 30_000 });
  // A row kept off the canvas (odd ids: canvas false) opens and goes to the graph, with its origin
  await page.getByTestId('imported-hit').first().click();
  await expect(page.getByTestId('imported-panel')).toContainText('Antenne 12345');
  await page.getByTestId('imported-add').click();
  await expect(page.getByTestId('imported-note')).toBeVisible({ timeout: 30_000 });
  const copied = await page.evaluate(async () => {
    const { useDossierStore } = await import('/src/stores/dossierStore.ts');
    const { pluginAPI } = await import('/src/plugins/pluginAPI.ts');
    return useDossierStore.getState().elements.map((e) => ({ label: e.label, origin: pluginAPI.datalake.originOf(e), geo: !!e.geo }));
  });
  expect(copied).toEqual([{ label: 'Antenne 12345', origin: 'test:e:12345', geo: true }]);

  // The plugin reads back: a link searched by its body, the links between two rows, oldest first
  const read = await page.evaluate(async (dossierId) => {
    const { pluginAPI } = await import('/src/plugins/pluginAPI.ts');
    const dl = pluginAPI.datalake;
    const found = await dl.search(dossierId, 'trace 4242', { in: 'links', limit: 3 });
    const between = await dl.linksBetween(dossierId, 'test:e:0', 'test:e:1', { limit: 10 });
    return { hit: found.hits[0]?.id, between: between.links.map((l) => l.id), count: await dl.count(dossierId, { scope: 'test:import' }) };
  }, dossierId);
  expect(read.hit).toBe('test:l:4242');
  expect(read.between).toEqual(['test:l:0', 'test:l:20000', 'test:l:40000', 'test:l:60000']);
  expect(read.count).toEqual({ elements: ELEMENTS, links: LINKS });

  // A re-analysis of a part: what it no longer has goes; a row shared with other origins stays out of the scope
  const again = await page.evaluate(async (dossierId) => {
    const { pluginAPI } = await import('/src/plugins/pluginAPI.ts');
    const dl = pluginAPI.datalake;
    const rows = [
      ...Array.from({ length: 10 }, (_, i) => ({ id: `test:e:${i}`, label: `Antenne ${i}`, kind: 'antenne' })),
      { id: 'test:common', label: 'Commun', shared: true },
    ];
    const res = await dl.write(dossierId, { elements: [rows], links: [[{ id: 'test:l:common', fromId: 'test:e:0', toId: 'test:common' }]] }, { scope: 'test:import', replaceScope: true });
    const after = await dl.count(dossierId);
    // The scope removed: its rows, then the shared row no link touches any more
    const gone = await dl.remove(dossierId, { scope: 'test:import', pruneOrphans: true });
    return { removed: res.removed, after, gone, left: await dl.count(dossierId), state: await dl.available(dossierId) };
  }, dossierId);
  expect(again.removed).toEqual({ elements: ELEMENTS - 10, links: LINKS });
  expect(again.after).toEqual({ elements: 11, links: 1 });
  expect(again.gone).toEqual({ elements: 11, links: 1 });
  expect(again.left).toEqual({ elements: 0, links: 0 });
  expect(again.state).toBe('empty');
});
