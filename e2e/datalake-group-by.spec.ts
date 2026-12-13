import { test, expect, type Page } from '@playwright/test';
import { setupCleanEnvironment, runMassQuery } from './fixtures/test-utils';

/**
 * The elements a query found on the DataLake grouped by a field (GROUP BY …
 * COUNT, through the field's index): its values, the most frequent first,
 * with their numbers, on the elements found only; a value clicked narrows
 * the query to it.
 */

/** Past the mass import's threshold (MASS_SUGGEST) */
const N = 21_000;

async function numberIn(page: Page, testId: string): Promise<number> {
  const text = (await page.getByTestId(testId).textContent()) ?? '';
  return Number(text.replace(/[^\d]/g, ''));
}

async function ask(page: Page, text: string) {
  const area = page.locator('textarea').first();
  await area.fill('');
  await area.fill(text);
  await runMassQuery(page);
}

test('the elements found grouped by a field, the most frequent first; a value narrows the query', async ({ page }) => {
  test.setTimeout(180_000);
  await setupCleanEnvironment(page);
  // Lyon on 1 row in 2, Lille on 1 in 3 (of the others, written « LILLE » on 1 in 9), Brest on the rest
  const town = (i: number) => (i % 2 === 0 ? 'Lyon' : i % 9 === 0 ? 'LILLE' : i % 3 === 0 ? 'Lille' : 'Brest');
  const records = Array.from({ length: N }, (_, i) => ({ nom: `Abonné ${i}`, ville: town(i), forfait: i % 5 === 0 ? 'pro' : 'perso' }));
  await page.click('[data-testid="import-button"]');
  await page.locator('[data-testid="import-file-input"]').setInputFiles({
    name: 'abonnes.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(records), 'utf-8'),
  });
  const modal = page.locator('[data-testid="json-mapping-modal"]');
  await expect(modal).toBeVisible({ timeout: 30_000 });
  await modal.locator('[data-testid="json-mapping-mass-mass"]').check();
  await modal.locator('[data-testid="json-mapping-import"]').click();
  await expect(modal).toBeHidden({ timeout: 120_000 });
  await expect(page.getByTestId('tab-datalake')).toBeVisible();
  await page.getByTestId('tab-datalake').click();
  await expect.poll(() => page.evaluate(async () => (await import('/src/stores/tabStore.ts')).useTabStore.getState().dataLake?.kind)).toBe('dossier');
  await page.evaluate(async () => {
    const [{ useUIStore }, { useQueryStore }] = await Promise.all([import('/src/stores/uiStore.ts'), import('/src/stores/queryStore.ts')]);
    useUIStore.getState().setSidePanelTab('query');
    useQueryStore.getState().setEditorMode('text');
  });
  await expect(page.getByTestId('query-target-mass')).toHaveAttribute('aria-pressed', 'true');

  // The « perso » subscribers, grouped by town: on them only
  await ask(page, 'forfait = "perso"');
  const perso = records.filter((r) => r.forfait === 'perso');
  await expect.poll(() => numberIn(page, 'query-mass-count'), { timeout: 60_000 }).toBe(perso.length);
  // As a query compares text: « Lille » and « LILLE » one value
  const wantPerso = { lyon: 0, lille: 0, brest: 0 } as Record<string, number>;
  perso.forEach((r) => wantPerso[r.ville.toLowerCase()]!++);
  await page.getByTestId('query-mass-group-toggle').click();
  await page.getByTestId('query-mass-group-field').selectOption('properties.ville');
  const groups = page.getByTestId('query-mass-group');
  await expect(groups).toHaveCount(3, { timeout: 60_000 });
  await expect(page.getByTestId('query-mass-group-distinct')).toContainText('3');
  const order = Object.entries(wantPerso).sort((a, b) => b[1] - a[1]);
  for (const [i, [name, n]] of order.entries()) {
    await expect(groups.nth(i)).toContainText(new RegExp(name, 'i'));
    expect(Number(((await groups.nth(i).textContent()) ?? '').replace(/[^\d]/g, ''))).toBe(n);
  }

  // A town clicked: the query narrowed to it, finding the number its group showed
  await groups.filter({ hasText: /lille/i }).getByRole('button').click();
  await expect(page.locator('textarea').first()).toHaveValue(/forfait = "perso" AND ville = "(Lille|LILLE)"/);
  await expect.poll(() => numberIn(page, 'query-mass-count'), { timeout: 60_000 }).toBe(wantPerso.lille);
});
