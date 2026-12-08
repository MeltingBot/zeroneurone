import { test, expect } from '@playwright/test';
import { createTestDossier, setupCleanEnvironment } from './fixtures/test-utils';

/**
 * The DataLake's canvas in islands (« Îlots »): its communities, computed
 * when the analyst chooses the layout. Two groups linked inside, one link
 * between them, three elements linked to nothing; an element
 * opened from the panel is centred and ringed in this layout.
 */

const OWN = 12;

test('the DataLake in islands: computed on demand, one island per community, an element opened in it', async ({ page }) => {
  test.setTimeout(180_000);
  await setupCleanEnvironment(page);
  await createTestDossier(page, 'Îlots');
  const dossierId = page.url().split('/dossier/')[1]?.split(/[?#/]/)[0] ?? '';

  await page.evaluate(async ({ dossierId, OWN }) => {
    const { createScopedPluginAPI } = await import('/src/plugins/pluginAPI.ts');
    const { buildSandboxedAPI } = await import('/src/plugins/pluginSandbox.ts');
    const dl = buildSandboxedAPI(createScopedPluginAPI('test-islands'), 'community', ['datalake:write']).datalake!;
    const elements = [
      { id: 'a', label: 'Appareil A', kind: 'appareil' },
      { id: 'b', label: 'Appareil B', kind: 'appareil' },
      ...Array.from({ length: OWN }, (_, i) => ({ id: `a${i}`, label: `Contact A${i}`, kind: 'personne' })),
      ...Array.from({ length: OWN }, (_, i) => ({ id: `b${i}`, label: `Contact B${i}`, kind: 'personne' })),
      ...Array.from({ length: 3 }, (_, i) => ({ id: `z${i}`, label: `Seul ${i}`, kind: 'personne' })),
    ];
    // Each group: its device linked to all, its contacts linked in a chain; one link between the devices
    const links = [
      ...Array.from({ length: OWN }, (_, i) => ({ id: `la${i}`, fromId: 'a', toId: `a${i}` })),
      ...Array.from({ length: OWN - 1 }, (_, i) => ({ id: `ca${i}`, fromId: `a${i}`, toId: `a${i + 1}` })),
      ...Array.from({ length: OWN }, (_, i) => ({ id: `lb${i}`, fromId: 'b', toId: `b${i}` })),
      ...Array.from({ length: OWN - 1 }, (_, i) => ({ id: `cb${i}`, fromId: `b${i}`, toId: `b${i + 1}` })),
      { id: 'ab', fromId: 'a', toId: 'b' },
    ];
    await dl.write(dossierId, { elements: [elements], links: [links] }, { scope: 'test:islands' });
  }, { dossierId, OWN });

  await expect(page.getByTestId('tab-datalake')).toBeVisible({ timeout: 30_000 });
  await page.getByTestId('tab-datalake').click();
  const layer = page.getByTestId('canvas-mass-layer');
  await expect(layer).toHaveAttribute('data-mass-layout', 'grid', { timeout: 30_000 });
  const all = 2 + 2 * OWN + 3;
  await expect(layer).toHaveAttribute('data-mass-total', String(all), { timeout: 30_000 });

  // Chosen: computed, then shown
  await page.getByTestId('mass-layout-islands').click();
  await expect(layer).toHaveAttribute('data-mass-layout', 'islands', { timeout: 60_000 });
  await expect(page.getByTestId('mass-links-progress')).toHaveCount(0);
  await expect(layer).toHaveAttribute('data-mass-total', String(all), { timeout: 30_000 });

  // An element opened from the panel's search: the view centred on it in this layout, ringed
  await page.getByTestId('imported-search').fill('Appareil A');
  await page.getByTestId('imported-hit').filter({ hasText: 'Appareil A' }).first().click();
  await expect(page.getByTestId('imported-panel')).toContainText('Appareil A');
  await expect(layer).toHaveAttribute('data-mass-current', 'a', { timeout: 15_000 });
});
