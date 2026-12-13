import { test, expect } from '@playwright/test';
import { createTestDossier, setupCleanEnvironment, runMassQuery } from './fixtures/test-utils';

/**
 * The query panel's guided search on the DataLake: What, Who, Where, When
 * filled without writing a query; the ZNQuery they make shown, run, its links
 * listed.
 */

const MIN = 60_000;
const T0 = Date.UTC(2024, 2, 12, 10, 0);

test('the guided search: messages sent by a phone on a day, its ZNQuery shown and run', async ({ page }) => {
  test.setTimeout(180_000);
  await setupCleanEnvironment(page);
  await createTestDossier(page, 'Recherche guidée');
  const dossierId = page.url().split('/dossier/')[1]?.split(/[?#/]/)[0] ?? '';

  await page.evaluate(async ({ dossierId, T0, MIN }) => {
    const { createScopedPluginAPI } = await import('/src/plugins/pluginAPI.ts');
    const { buildSandboxedAPI } = await import('/src/plugins/pluginSandbox.ts');
    const dl = buildSandboxedAPI(createScopedPluginAPI('test-guided'), 'community', ['datalake:write']).datalake!;
    const elements = [
      { id: 'A', label: 'Téléphone A', kind: 'device' },
      { id: 'p', label: 'Correspondant', kind: 'personne' },
    ];
    const links = [
      { id: 'm1', fromId: 'A', toId: 'p', at: T0 + 5 * MIN, type: 'message', label: 'Bonjour' },
      { id: 'm2', fromId: 'p', toId: 'A', at: T0 + 6 * MIN, type: 'message', label: 'Salut' },
      { id: 'c1', fromId: 'A', toId: 'p', at: T0 + 7 * MIN, type: 'call', label: 'Appel' },
      { id: 'm3', fromId: 'A', toId: 'p', at: T0 + 2 * 86_400_000, type: 'message', label: 'Plus tard' },
    ];
    await dl.write(dossierId, { elements: [elements], links: [links] }, { scope: 'test:guided' });
  }, { dossierId, T0, MIN });

  await expect(page.getByTestId('tab-datalake')).toBeVisible({ timeout: 30_000 });
  await page.getByTestId('tab-datalake').click();
  await page.evaluate(async () => {
    const { useUIStore } = await import('/src/stores/uiStore.ts');
    useUIStore.getState().setSidePanelTab('query');
  });
  await expect(page.getByTestId('query-target-mass')).toHaveAttribute('aria-pressed', 'true');
  await page.getByTestId('query-mode-guided').click();
  await expect(page.getByTestId('query-guided')).toBeVisible();

  // What: the messages; alone (neither Who, Where nor When), run: every message
  await page.getByTestId('guided-what-kind').selectOption('message');
  await runMassQuery(page);
  await expect(page.getByTestId('query-mass-link')).toHaveCount(3, { timeout: 15_000 });
  // Who: found by its name, then the messages it sent
  await page.getByTestId('guided-who-search').fill('Télé');
  await page.getByTestId('guided-who-hit').filter({ hasText: 'Téléphone A' }).click();
  await expect(page.getByTestId('guided-who')).toHaveText('Téléphone A');
  await page.getByTestId('guided-direction-out').click();
  // When: that day
  await page.getByTestId('guided-when-from').fill('2024-03-12');
  await page.getByTestId('guided-when-to').fill('2024-03-12');

  await expect(page.getByTestId('guided-text')).toHaveText('type = "link" AND label = "message" AND from.label = "Téléphone A" AND date >= 2024-03-12 AND date < 2024-03-13');
  const rows = page.getByTestId('query-mass-link');
  // Not run while built: the last answer stays until the run button
  await expect(rows).toHaveCount(3);
  await expect(page.getByTestId('query-run')).toBeEnabled();
  await runMassQuery(page);
  await expect(rows).toHaveCount(1, { timeout: 15_000 });
  await expect(page.getByTestId('query-run')).toBeDisabled();
  await expect(rows.first()).toHaveAttribute('data-link-id', 'm1');
  if (process.env.ZN_SHOTS) await page.screenshot({ path: `${process.env.ZN_SHOTS}/guided.png` });

  // Both directions: the message received too
  await page.getByTestId('guided-direction-both').click();
  await runMassQuery(page);
  await expect(rows).toHaveCount(2, { timeout: 15_000 });

  // Where, a point: the map opens, a click places it, drawn there with its radius
  await page.getByTestId('guided-where-pick').click();
  const map = page.locator('.maplibregl-map').first();
  await expect(map).toBeVisible({ timeout: 30_000 });
  const box = (await page.locator('.maplibregl-canvas').first().boundingBox())!;
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height / 2;
  await page.waitForTimeout(500);
  await page.mouse.click(cx, cy);
  await expect(page.getByTestId('guided-where')).toBeVisible();
  await expect(map).toHaveAttribute('data-guided-where', 'point');
  await expect(page.getByTestId('guided-text')).toContainText('geo NEAR');

  // Where, a point typed by hand
  await page.getByTestId('guided-where-lat').fill('48.85');
  await page.getByTestId('guided-where-lng').fill('-2.35');
  await expect(page.getByTestId('guided-text')).toContainText('geo NEAR 48.85,-2.35');

  // Where, a zone: drawn at once on the map (its last click on the first vertex closes it), drawn there
  await page.getByTestId('guided-where-zone').click();
  const clicks: [number, number][] = [[-120, -80], [120, -80], [120, 80], [-120, 80]];
  for (const [dx, dy] of clicks) await page.mouse.click(cx + dx, cy + dy);
  await page.mouse.click(cx + clicks[0]![0], cy + clicks[0]![1]);
  await expect(map).toHaveAttribute('data-guided-where', 'zone');
  await expect(page.getByTestId('guided-text')).toContainText('geo INSIDE');
  if (process.env.ZN_SHOTS) await page.screenshot({ path: `${process.env.ZN_SHOTS}/guided-zone.png` });
});
