import { test, expect, type Page } from '@playwright/test';
import { createTestDossier, setupCleanEnvironment, runMassQuery } from './fixtures/test-utils';

/**
 * A query on the DataLake's links (`type = "link"`), in the query panel:
 * the messages sent near a place over a period, near by the link's own place
 * or by a position of its device within the margin of NEAR; listed by date,
 * added to the graph. With neither, read page by page.
 */

const MIN = 60_000;
const T0 = Date.UTC(2024, 2, 12, 10, 0);
const PARIS = { lat: 48.8566, lng: 2.3522 };
const LYON = { lat: 45.764, lng: 4.8357 };

async function ask(page: Page, text: string) {
  const area = page.locator('textarea').first();
  await area.fill('');
  await area.fill(text);
  await runMassQuery(page);
}

test('a link query on the DataLake: near a place by the device\'s track or the link\'s own place, over a period', async ({ page }) => {
  test.setTimeout(180_000);
  await setupCleanEnvironment(page);
  await createTestDossier(page, 'Requête liens');
  const dossierId = page.url().split('/dossier/')[1]?.split(/[?#/]/)[0] ?? '';

  await page.evaluate(async ({ dossierId, T0, MIN, PARIS, LYON }) => {
    const { createScopedPluginAPI } = await import('/src/plugins/pluginAPI.ts');
    const { buildSandboxedAPI } = await import('/src/plugins/pluginSandbox.ts');
    const dl = buildSandboxedAPI(createScopedPluginAPI('test-link-query'), 'community', ['datalake:write']).datalake!;
    const elements = [
      { id: 'A', label: 'Téléphone A', kind: 'device' },
      { id: 'p', label: 'Correspondant', kind: 'personne' },
      { id: 'fix', label: 'GPS', canvas: false, geo: PARIS, t: T0, of: 'A' },
    ];
    const links = [
      { id: 'm1', fromId: 'A', toId: 'p', at: T0 + 5 * MIN, type: 'message' },
      { id: 'm2', fromId: 'A', toId: 'p', at: T0 + 30 * MIN, type: 'message' },
      { id: 'm3', fromId: 'A', toId: 'p', at: T0 + 2 * MIN, type: 'message', geo: LYON },
      { id: 'c1', fromId: 'p', toId: 'A', at: T0 + 1 * MIN, type: 'call' },
    ];
    await dl.write(dossierId, { elements: [elements], links: [links] }, { scope: 'test:link-query' });
  }, { dossierId, T0, MIN, PARIS, LYON });

  await expect(page.getByTestId('tab-datalake')).toBeVisible({ timeout: 30_000 });
  await page.getByTestId('tab-datalake').click();
  await page.evaluate(async () => {
    const { useUIStore } = await import('/src/stores/uiStore.ts');
    useUIStore.getState().setSidePanelTab('query');
  });
  await page.getByRole('button', { name: /^(Text|Texte)$/ }).click();
  await expect(page.getByTestId('query-target-mass')).toHaveAttribute('aria-pressed', 'true');

  // Neither a period, a place nor an end: the links read page by page, every message here
  await ask(page, 'type = "link" AND label = "message"');
  await expect(page.getByTestId('query-mass-link')).toHaveCount(3, { timeout: 15_000 });

  // Messages sent from the phone near Paris that day: m1 by its track (m2 past the margin, m3 placed in Lyon, c1 a call)
  const near = `geo NEAR ${PARIS.lat},${PARIS.lng} 500m`;
  await ask(page, `type = "link" AND label = "message" AND from.tag = "device" AND ${near} AND date >= 2024-03-12 AND date < 2024-03-13`);
  const rows = page.getByTestId('query-mass-link');
  await expect(rows).toHaveCount(1, { timeout: 15_000 });
  await expect(rows.first()).toHaveAttribute('data-link-id', 'm1');
  // A wider margin takes m2 too
  await ask(page, `type = "link" AND label = "message" AND ${near} 45min`);
  await expect(rows).toHaveCount(2, { timeout: 15_000 });

  // Checked and added: the phone and its correspondent
  await page.getByTestId('query-mass-links-all').check();
  await page.getByTestId('query-mass-links-add').click();
  await expect(page.getByTestId('query-mass-links-note')).toBeVisible();
});
