import { test, expect } from '@playwright/test';
import { setupCleanEnvironment } from './fixtures/test-utils';

/**
 * A DataLake imported without dates (its date column kept as text): the
 * Timeline offers to date its elements from a property that reads as dates,
 * without re-importing; then it shows them.
 */
test('an undated DataLake dated from a property, from its Timeline', async ({ page }) => {
  test.setTimeout(180_000);
  await setupCleanEnvironment(page);
  const N = 25_000;
  const records = Array.from({ length: N }, (_, i) => ({ nom: `Relais ${i}`, mise_en_service: `${String(1 + (i % 28)).padStart(2, '0')}/${String(1 + (i % 12)).padStart(2, '0')}/${2000 + (i % 20)}` }));
  await page.click('[data-testid="import-button"]');
  await page.locator('[data-testid="import-file-input"]').setInputFiles({ name: 'relais.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(records), 'utf-8') });
  const modal = page.locator('[data-testid="json-mapping-modal"]');
  await expect(modal).toBeVisible({ timeout: 30_000 });
  await modal.locator('[data-testid="json-mapping-mass-mass"]').check();
  // A column whose values all read as dates is mapped as one from the start: kept as text here
  const target = modal.locator('[data-testid="json-mapping-target-mise_en_service"]');
  await expect(target).toHaveValue('date');
  await target.selectOption('property');
  // At the import already: a column that reads as dates offered to date the elements, when none is mapped as one
  const by = modal.getByTestId('json-mapping-mass-date-by');
  await expect(by.locator('option', { hasText: 'mise_en_service' })).toHaveCount(1);
  await by.selectOption('mise_en_service');
  await expect(modal.getByTestId('json-mapping-mass-time')).toContainText('mise_en_service');
  await modal.locator('[data-testid="json-mapping-import"]').click();
  await expect(modal).toBeHidden({ timeout: 120_000 });
  const dossierId = page.url().split('/dossier/')[1]?.split(/[?#/]/)[0] ?? '';

  // Whatever the mapping read: no element dated, as after an import with the date kept as text
  await page.evaluate(async (dossierId) => {
    const [{ withDossierBase }, d] = await Promise.all([import('/src/db/storageSelect.ts'), import('/src/db/importedData.ts')]);
    await withDossierBase(dossierId as never, async (base) => {
      for (let after: string | null = null; ; ) {
        const page: { docs: Record<string, unknown>[]; next: string | null } = await base.scan(d.IMPORTED_ELEMENTS, { limit: 5_000, after });
        await base.putMany(d.IMPORTED_ELEMENTS, page.docs.map(({ t: _t, ...rest }) => ({ ...rest, properties: { ...(rest.properties as object), mise_en_service: (rest.properties as { mise_en_service?: unknown })?.mise_en_service ?? '' } })) as never);
        if ((after = page.next) === null) break;
      }
    });
  }, dossierId);

  await page.evaluate(async () => (await import('/src/stores/viewStore.ts')).useViewStore.getState().setDisplayMode('timeline' as never));
  await expect(page.getByTestId('datalake-time-none')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId('datalake-time-key')).toHaveValue('mise_en_service');
  await page.getByTestId('datalake-time-date').click();
  await expect(page.getByTestId('datalake-time-none')).toHaveCount(0, { timeout: 60_000 });
  await expect(page.getByTestId('datalake-time-bar').first()).toBeVisible();
});
