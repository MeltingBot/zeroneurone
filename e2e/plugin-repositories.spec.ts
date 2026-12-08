import { test, expect } from '@playwright/test';
import { setupCleanEnvironment, createTestDossier, createElementOnCanvas, goToHomePage, getElementCount } from './fixtures/test-utils';

/**
 * Writes of a plugin through `api.repositories` reach the dossier's Y.Doc, the
 * reference: at once when the dossier is open, at its next opening when it is
 * closed. Before, they stayed in the copy, and opening a dossier that already
 * had a Y.Doc dropped them (an additive import into a closed dossier).
 */

async function nodeLabels(page: import('@playwright/test').Page): Promise<string[]> {
  return page.evaluate(async () => {
    const { useDossierStore } = await import('/src/stores/dossierStore.ts');
    return useDossierStore.getState().elements.map((e) => e.label).sort();
  });
}

test('a plugin writes into a closed dossier: the rows are there at its next opening, and stay', async ({ page }) => {
  await setupCleanEnvironment(page);
  await createTestDossier(page, 'Fermé');
  const dossierUrl = page.url();
  const dossierId = dossierUrl.split('/dossier/')[1]?.split(/[?#/]/)[0] ?? '';
  await createElementOnCanvas(page, 300, 250);
  await page.waitForTimeout(1000);
  const existing = await page.evaluate(async () => {
    const { useDossierStore } = await import('/src/stores/dossierStore.ts');
    return useDossierStore.getState().elements[0].id;
  });
  await goToHomePage(page);

  // The plugin, with the dossier closed: one element added, the existing one renamed
  await page.evaluate(async ({ dossierId, existing }) => {
    const { pluginAPI } = await import('/src/plugins/pluginAPI.ts');
    const repos = pluginAPI.repositories;
    await repos.elementRepository.create(dossierId as never, 'Ajouté par le plugin', { x: 500, y: 300 });
    await repos.elementRepository.update(existing as never, { label: 'Renommé par le plugin' });
  }, { dossierId, existing });

  await page.goto(dossierUrl);
  await page.locator('.react-flow__pane').waitFor({ state: 'visible' });
  await expect.poll(() => nodeLabels(page)).toEqual(['Ajouté par le plugin', 'Renommé par le plugin']);

  // Closed and opened again: still there (the copy check no longer drops them)
  await goToHomePage(page);
  await page.goto(dossierUrl);
  await page.locator('.react-flow__pane').waitFor({ state: 'visible' });
  await page.waitForTimeout(1000);
  expect(await nodeLabels(page)).toEqual(['Ajouté par le plugin', 'Renommé par le plugin']);
});

test('a plugin writes into the open dossier: the canvas shows it at once', async ({ page }) => {
  await setupCleanEnvironment(page);
  await createTestDossier(page, 'Ouvert');
  const dossierId = page.url().split('/dossier/')[1]?.split(/[?#/]/)[0] ?? '';
  await createElementOnCanvas(page, 300, 250);
  await page.evaluate(async (dossierId) => {
    const { pluginAPI } = await import('/src/plugins/pluginAPI.ts');
    const a = await pluginAPI.repositories.elementRepository.create(dossierId as never, 'Du plugin', { x: 500, y: 300 });
    const first = (await pluginAPI.storage.dossier(dossierId as never).elements.all()).find((e) => e.id !== a.id)!;
    await pluginAPI.repositories.linkRepository.create(dossierId as never, first.id, a.id, { label: 'relie' });
  }, dossierId);
  await expect.poll(() => getElementCount(page)).toBe(2);
  // The link itself, drawn (an id on the edge: React Flow adds helper edges without one)
  await expect(page.locator('.react-flow__edge[data-id]')).toHaveCount(1);
  expect(await page.evaluate(async () => (await import('/src/stores/dossierStore.ts')).useDossierStore.getState().links.map((l) => l.label))).toEqual(['relie']);
});
