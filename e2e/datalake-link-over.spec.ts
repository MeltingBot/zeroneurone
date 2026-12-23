import { test, expect } from './fixtures/test';
import { setupCleanEnvironment, createTestDossier } from './fixtures/test-utils';

/**
 * A link that lasted (contract 12, `end`): a line's passage on a cell, unfolded under the cell, opens the line
 * over the passage's own period, to the second: its calls of that moment alone, not those of the rest of the day;
 * back on the cell, the period of before again.
 */
test('a passage opens its line over its own period', async ({ page }) => {
  await setupCleanEnvironment(page);
  await createTestDossier(page, 'Passage');
  const dossierId = page.url().split('/dossier/')[1]?.split(/[?#/]/)[0] ?? '';
  const at = Date.UTC(2026, 10, 15, 3, 26, 16);
  const end = Date.UTC(2026, 10, 15, 3, 29, 0);
  await page.evaluate(async ({ dossierId, at, end }) => {
    const { createScopedPluginAPI } = await import('/src/plugins/pluginAPI.ts');
    const { buildSandboxedAPI } = await import('/src/plugins/pluginSandbox.ts');
    const dl = buildSandboxedAPI(createScopedPluginAPI('test-over'), 'community', ['datalake:write']).datalake!;
    await dl.write(dossierId, {
      elements: [[
        { id: 'tel', label: 'Ligne 06 39 98 00 01', kind: 'ligne' },
        { id: 'cell', label: 'Cellule 4G', kind: 'cellule', canvas: false, geo: { lat: 45, lng: 4 } },
        { id: 'p1', label: 'Correspondant 06 39 98 00 02', kind: 'ligne' },
        { id: 'p2', label: 'Correspondant 06 39 98 00 03', kind: 'ligne' },
      ]],
      links: [[
        { id: 'pass', fromId: 'tel', toId: 'cell', at, end, type: 'cell', label: 'Cellule' },
        // During the passage: at its start and at its end; then the same day, hours later, another one
        { id: 'c1', fromId: 'tel', toId: 'p1', at, type: 'call' },
        { id: 'c2', fromId: 'p1', toId: 'tel', at: end, type: 'call' },
        { id: 'c3', fromId: 'tel', toId: 'p1', at: end + 3 * 3_600_000, type: 'call' },
        { id: 'c4', fromId: 'tel', toId: 'p2', at: end + 4 * 3_600_000, type: 'call' },
      ]],
    }, { scope: 'test:over' });
    const [{ useImportedFocus }, { useUIStore }] = await Promise.all([import('/src/services/importedFocus.ts'), import('/src/stores/uiStore.ts')]);
    useImportedFocus.getState().open({ id: 'cell', label: 'Cellule 4G', kind: 'cellule' });
    useUIStore.getState().setSidePanelTab('imported' as never);
  }, { dossierId, at, end });

  const panel = page.getByTestId('imported-panel');
  const contact = (label: string) => panel.getByTestId('imported-contact').filter({ hasText: label });
  await expect(contact('Ligne 06 39 98 00 01')).toBeVisible({ timeout: 30_000 });
  await contact('Ligne 06 39 98 00 01').getByTestId('imported-contact-links-toggle').click();
  const passage = panel.locator('[data-testid="imported-contact-link"][data-link-id="pass"]');
  // Its end said with its start
  await expect(passage).toContainText('→');
  await passage.getByTestId('imported-contact-link-toggle').click();
  await passage.getByTestId('imported-link-over').click();

  // The line, over the passage: its correspondent of that moment alone, and its two calls then
  await expect(panel.getByTestId('imported-period-exact')).toBeVisible();
  await expect(panel.getByTestId('imported-from')).toHaveCount(0);
  await expect(contact('Correspondant 06 39 98 00 02')).toBeVisible({ timeout: 30_000 });
  await expect(contact('Correspondant 06 39 98 00 03')).toHaveCount(0);
  await contact('Correspondant 06 39 98 00 02').getByTestId('imported-contact-links-toggle').click();
  const calls = panel.getByTestId('imported-contact-links').getByTestId('imported-contact-link');
  await expect(calls).toHaveCount(2);
  expect(await calls.evaluateAll((els) => els.map((e) => e.getAttribute('data-link-id')))).toEqual(['c1', 'c2']);

  // Every date: the calls of the day too
  await panel.getByTestId('imported-all-time').click();
  await expect(panel.getByTestId('imported-period-exact')).toHaveCount(0);
  await expect(contact('Correspondant 06 39 98 00 03')).toBeVisible({ timeout: 30_000 });

  // Over the passage again, then back on the cell: the period of before (every date)
  await panel.getByRole('button', { name: /^(Retour|Back)/ }).first().click();
  await expect(contact('Ligne 06 39 98 00 01')).toBeVisible({ timeout: 30_000 });
  await contact('Ligne 06 39 98 00 01').getByTestId('imported-contact-links-toggle').click();
  await passage.getByTestId('imported-contact-link-toggle').click();
  await passage.getByTestId('imported-link-over').click();
  await expect(panel.getByTestId('imported-period-exact')).toBeVisible();
  await panel.getByRole('button', { name: /^(Retour|Back)/ }).first().click();
  await expect(contact('Ligne 06 39 98 00 01')).toBeVisible({ timeout: 30_000 });
  await expect(panel.getByTestId('imported-period-exact')).toHaveCount(0);
  await expect(panel.getByTestId('imported-from')).toHaveValue('');
});
