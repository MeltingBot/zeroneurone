import { test, expect } from '@playwright/test';
import { createTestDossier, setupCleanEnvironment } from './fixtures/test-utils';

/**
 * Slot `datalake:rowActions` (contract 2): a community plugin granted
 * `datalake:read` offers an action on the link rows of its own scope. In
 * the DataLake panel's « Voir les liens », the action shows on its links
 * only; clicked, the plugin receives the row as api.datalake reads it back
 * (label, properties, scope) and the dossier. A plugin without the
 * permission registers nothing.
 */

test('a plugin\'s action on a DataLake link receives the row clicked', async ({ page }) => {
  test.setTimeout(120_000);
  await setupCleanEnvironment(page);
  await createTestDossier(page, 'Actions de ligne');
  const dossierId = page.url().split('/dossier/')[1]?.split(/[?#/]/)[0] ?? '';

  await page.evaluate(async (dossierId) => {
    const { createScopedPluginAPI } = await import('/src/plugins/pluginAPI.ts');
    const { buildSandboxedAPI } = await import('/src/plugins/pluginSandbox.ts');
    const writer = buildSandboxedAPI(createScopedPluginAPI('test-writer'), 'community', ['datalake:write']);
    await writer.datalake!.write(dossierId, {
      elements: [[{ id: 't:a', label: 'Alice Martin' }, { id: 't:b', label: 'Bruno Petit' }]],
      links: [[
        { id: 't:l:1', fromId: 't:a', toId: 't:b', at: Date.UTC(2025, 0, 1), type: 'message', label: 'Canal · envoyé · « Bonjour »', properties: { réf: 'M-1' } },
        { id: 't:l:2', fromId: 't:b', toId: 't:a', at: Date.UTC(2025, 0, 2), type: 'message', properties: { réf: 'M-2' } },
      ]],
    }, { scope: 'test-reader:import' });
    // A third link from another writer: the action does not apply to it
    await writer.datalake!.write(dossierId, { links: [[{ id: 'o:l:3', fromId: 't:a', toId: 't:b', at: Date.UTC(2025, 0, 3), type: 'autre' }]] }, { scope: 'other:import' });

    const received: unknown[] = [];
    (window as unknown as { received: unknown[] }).received = received;
    const action = { id: 'test-reader:open', label: 'Ouvrir à la source', icon: 'ExternalLink',
      appliesTo: (row: { scope?: string }, ctx: { rowType: string }) => ctx.rowType === 'link' && row.scope?.startsWith('test-reader:') === true,
      run: (row: unknown, ctx: unknown) => { received.push({ row, ctx }); } };
    const error = console.error;
    console.error = () => {};
    buildSandboxedAPI(createScopedPluginAPI('test-none'), 'community', ['slots:ui']).registerPlugin('datalake:rowActions', { ...action, id: 'test-none:open' });
    console.error = error;
    buildSandboxedAPI(createScopedPluginAPI('test-reader'), 'community', ['datalake:read']).registerPlugin('datalake:rowActions', action);
  }, dossierId);

  await expect(page.getByTestId('tab-datalake')).toBeVisible({ timeout: 30_000 });
  await page.getByTestId('tab-datalake').click();
  await page.evaluate(async () => {
    (await import('/src/stores/uiStore.ts')).useUIStore.getState().setSidePanelTab('imported' as never);
  });
  await page.getByTestId('imported-search').fill('Alice');
  await expect(page.getByTestId('imported-hit')).toHaveCount(1, { timeout: 30_000 });
  // On the result: an element of the writer's scope, so the action (on links of its scope) is not offered
  await expect(page.getByTestId('imported-hit').locator('..').getByTestId('datalake-row-action')).toHaveCount(0);
  await page.getByTestId('imported-hit').click();
  await page.getByTestId('imported-contact-links-toggle').click();
  const links = page.getByTestId('imported-contact-link');
  await expect(links).toHaveCount(3);
  // One action per link of its scope, none on the other writer's, none from the plugin without permission
  await expect(page.locator('[data-testid="imported-contact-link"][data-link-id="o:l:3"]').getByTestId('datalake-row-action')).toHaveCount(0);
  const button = page.locator('[data-testid="imported-contact-link"][data-link-id="t:l:1"]').getByTestId('datalake-row-action');
  await expect(button).toHaveCount(1);
  await expect(button).toHaveAttribute('data-action-id', 'test-reader:open');
  await button.click();

  const received = await page.evaluate(() => (window as unknown as { received: unknown[] }).received);
  expect(received).toEqual([{
    row: { id: 't:l:1', fromId: 't:a', toId: 't:b', at: Date.UTC(2025, 0, 1), type: 'message', label: 'Canal · envoyé · « Bonjour »', properties: { réf: 'M-1' }, scope: 'test-reader:import' },
    ctx: { dossierId, rowType: 'link' },
  }]);
  // The click ran the action only: the link list stays as it was
  await expect(links).toHaveCount(3);
});
