import { test, expect } from '@playwright/test';
import { createTestDossier, setupCleanEnvironment } from './fixtures/test-utils';

/**
 * The DataLake panel's search over links (contract 2): a plugin writes two
 * rows and 80 dated links between them, more than the panel lists, with a
 * searchable text and a label on some. A word found only in one link's text
 * shows it under « Liens », with its ends; clicked, one end opens with its
 * links to the other unfolded on that link, though it is the newest (past
 * the 50 listed), its properties shown.
 */

test('a word of a link found by the panel\'s search: clicked, its end opens on that link, unfolded', async ({ page }) => {
  test.setTimeout(120_000);
  await setupCleanEnvironment(page);
  await createTestDossier(page, 'Liens cherchés');
  const dossierId = page.url().split('/dossier/')[1]?.split(/[?#/]/)[0] ?? '';

  await page.evaluate(async (dossierId) => {
    const { createScopedPluginAPI } = await import('/src/plugins/pluginAPI.ts');
    const { buildSandboxedAPI } = await import('/src/plugins/pluginSandbox.ts');
    const api = buildSandboxedAPI(createScopedPluginAPI('test-links'), 'community', ['datalake:write']);
    const dl = api.datalake!;
    const T0 = Date.UTC(2025, 0, 1);
    const links = Array.from({ length: 80 }, (_, i) => ({
      id: `t:l:${i}`,
      fromId: i % 2 ? 't:b' : 't:a',
      toId: i % 2 ? 't:a' : 't:b',
      at: T0 + i * 60_000,
      type: 'message',
      ...(i % 3 === 0 && i !== 78 ? { label: `Canal · message ${i}` } : {}),
      properties: { texte: i === 78 ? 'On se retrouve au belvédère à 18h ?' : `bonjour ${i}`, détail: { canal: 'test', rang: i } },
    }));
    await dl.write(dossierId, {
      elements: [[{ id: 't:a', label: 'Alice Martin', kind: 'personne' }, { id: 't:b', label: 'Bruno Petit', kind: 'personne' }]],
      links: [links],
    }, { scope: 'test:links', searchable: { links: ['properties.texte'] } });
  }, dossierId);

  await expect(page.getByTestId('tab-datalake')).toBeVisible({ timeout: 30_000 });
  await page.getByTestId('tab-datalake').click();
  await page.evaluate(async () => {
    (await import('/src/stores/uiStore.ts')).useUIStore.getState().setSidePanelTab('imported' as never);
  });

  // A word of the text of one link only: no element, one link, under « Liens »
  await page.getByTestId('imported-search').fill('belvedere');
  await expect(page.getByTestId('imported-group-links')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId('imported-hit')).toHaveCount(0);
  const hit = page.getByTestId('imported-link-hit');
  await expect(hit).toHaveCount(1);
  await expect(hit).toContainText('Alice Martin');
  await expect(hit).toContainText('Bruno Petit');
  await expect(hit).toContainText('message');
  await expect(page.getByTestId('imported-link-hit-excerpt')).toContainText('belvédère');

  // A word of a label: found too
  await page.getByTestId('imported-search').fill('canal message 33');
  await expect(page.getByTestId('imported-link-hit').filter({ hasText: 'Canal · message 33' })).toHaveCount(1, { timeout: 30_000 });

  // Clicked: Alice opened, her links with Bruno unfolded on the one found, its properties shown
  await page.getByTestId('imported-search').fill('belvedere');
  await expect(page.getByTestId('imported-link-hit-excerpt')).toContainText('belvédère', { timeout: 30_000 });
  await expect(page.getByTestId('imported-link-hit')).toHaveCount(1);
  await page.getByTestId('imported-link-hit').click();
  await expect(page.getByRole('button', { name: /Back to the search|Retour à la recherche/ }).locator('..')).toContainText('Alice Martin');
  const found = page.locator('[data-testid="imported-contact-link"][data-link-id="t:l:78"]');
  await expect(found).toHaveCount(1, { timeout: 30_000 });
  await expect(found).toHaveAttribute('data-focused', '1');
  const props = found.getByTestId('imported-contact-link-properties');
  await expect(props).toContainText('belvédère');
  await expect(props).toContainText('"rang": 78');
  // The others stay folded, a label in place of the type
  await expect(page.getByTestId('imported-contact-link-properties')).toHaveCount(1);
  await expect(page.locator('[data-testid="imported-contact-link"][data-link-id="t:l:3"]')).toContainText('Canal · message 3');
});
