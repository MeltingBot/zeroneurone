import { test, expect } from '@playwright/test';
import { setupCleanEnvironment, createTestDossier, goToHomePage } from './fixtures/test-utils';

/**
 * Slot `datalake:rowActions` on a referential's rows (docs/datalake-commun-v1.md §5.6): an action declaring
 * `referentials` is offered on them, its context naming the open dossier and the referential the row is of
 * (`referentialId`, absent for the dossier's own DataLake); one without it, written before, is not.
 */
test('a plugin\'s action on a referential\'s row learns the referential', async ({ page }) => {
  test.setTimeout(120_000);
  await setupCleanEnvironment(page);
  await createTestDossier(page, 'Enquête');
  const dossierUrl = page.url();
  const dossierId = dossierUrl.split('/dossier/')[1]?.split(/[?#/]/)[0] ?? '';
  await goToHomePage(page);
  await page.locator('[data-testid="view-dossiers-link"]').click();
  await page.getByTestId('referentials-button').click();
  await page.getByTestId('referential-name').fill('Sociétés');
  const chooser = page.waitForEvent('filechooser');
  await page.getByTestId('referential-file').click();
  await (await chooser).setFiles({ name: 'societes.csv', mimeType: 'text/csv', buffer: Buffer.from('nom,ville\nAlpha,Paris\nBeta,Lyon\n') });
  await page.getByTestId('json-mapping-import').click();
  await expect(page.getByTestId('referential-row')).toHaveCount(1);

  await page.goto(dossierUrl);
  await page.getByTestId('tab-datalake').click();
  await page.getByTestId('datalake-menu-referential').click();
  await expect(page.getByTestId('tab-datalake')).toContainText('Sociétés');

  const referentialId = await page.evaluate(async () => {
    const loaded = (file: string) => performance.getEntriesByType('resource').map((e) => e.name).find((n) => new URL(n).pathname === file) ?? file;
    const [s, { createScopedPluginAPI }, { buildSandboxedAPI }] = (await Promise.all([
      import(/* @vite-ignore */ loaded('/src/db/storageSelect.ts')),
      import(/* @vite-ignore */ loaded('/src/plugins/pluginAPI.ts')),
      import(/* @vite-ignore */ loaded('/src/plugins/pluginSandbox.ts')),
    ])) as [typeof import('../src/db/storageSelect'), typeof import('../src/plugins/pluginAPI'), typeof import('../src/plugins/pluginSandbox')];
    const received: unknown[] = [];
    (window as unknown as { received: unknown[] }).received = received;
    buildSandboxedAPI(createScopedPluginAPI('test-reader'), 'community', ['datalake:read']).registerPlugin('datalake:rowActions', {
      id: 'test-reader:open',
      label: 'Ouvrir',
      icon: 'ExternalLink',
      appliesTo: (_row: unknown, ctx: { rowType: string }) => ctx.rowType === 'element',
      referentials: true,
      run: (row: unknown, ctx: unknown) => { received.push({ row, ctx }); },
    });
    // Written before referentials: not offered on their rows
    buildSandboxedAPI(createScopedPluginAPI('test-old'), 'community', ['datalake:read']).registerPlugin('datalake:rowActions', {
      id: 'test-old:open',
      label: 'Ancien',
      icon: 'ExternalLink',
      run: (row: unknown, ctx: unknown) => { received.push({ row, ctx }); },
    });
    const [ref] = await s.listReferentials();
    return ref.id;
  });

  await page.evaluate(async () => {
    (await import('/src/stores/uiStore.ts')).useUIStore.getState().setSidePanelTab('imported' as never);
  });
  await page.getByTestId('imported-search').fill('Beta');
  await expect(page.getByTestId('imported-hit')).toHaveCount(1, { timeout: 30_000 });
  const button = page.getByTestId('imported-hit').locator('..').getByTestId('datalake-row-action');
  await expect(button).toHaveCount(1);
  await expect(button).toHaveAttribute('data-action-id', 'test-reader:open');
  await button.click();

  const received = await page.evaluate(() => (window as unknown as { received: { row: { label?: string }; ctx: unknown }[] }).received);
  expect(received).toHaveLength(1);
  expect(received[0].row.label).toBe('Beta');
  expect(received[0].ctx).toEqual({ dossierId, rowType: 'element', referentialId });
});
