import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { parquetWriteBuffer } from 'hyparquet-writer';
import { setupCleanEnvironment } from './fixtures/test-utils';

/**
 * A Parquet file (simulated sites, written by pyarrow: Snappy, typed columns)
 * imported into the DataLake: chosen in the import dialog, its columns in the
 * field mapping, imported in mass, found by a field. A file that is not
 * Parquet: the mapping says why.
 */
test('a Parquet file into the DataLake: mapped, imported in mass, searched', async ({ page }) => {
  test.setTimeout(180_000);
  await setupCleanEnvironment(page);
  await page.click('[data-testid="import-button"]');
  await page.locator('[data-testid="import-file-input"]').setInputFiles({
    name: 'sites.parquet', mimeType: 'application/octet-stream', buffer: readFileSync(new URL('./fixtures/parquet/sites.parquet', import.meta.url)),
  });
  const modal = page.locator('[data-testid="json-mapping-modal"]');
  await expect(modal).toBeVisible({ timeout: 60_000 });
  await expect(modal.getByTestId('json-mapping-raw-folded')).toContainText('sites.parquet');
  await modal.locator('[data-testid="json-mapping-mass-mass"]').check();
  await expect(modal.getByTestId('json-mapping-mass-searched')).toContainText('sup_id');
  await expect(modal.getByTestId('json-mapping-mass-geo')).toContainText('lat');
  await modal.locator('[data-testid="json-mapping-import"]').click();
  await expect(modal).toBeHidden({ timeout: 120_000 });

  await page.locator('button[title="DataLake"]').first().click();
  await page.getByTestId('imported-search').fill('30007');
  await expect(page.getByTestId('imported-hit')).toHaveCount(4);
  await page.getByTestId('imported-hit-toggle').first().click();
  await expect(page.getByTestId('imported-hit-properties').first()).toContainText('2010-01-08');
});

test('a Parquet file bigger than the canvas holds: a sample mapped, the file read again into the DataLake', async ({ page }) => {
  test.setTimeout(240_000);
  await setupCleanEnvironment(page);
  await page.click('[data-testid="import-button"]');
  await page.locator('[data-testid="import-file-input"]').setInputFiles({
    name: 'sites-150k.parquet', mimeType: 'application/octet-stream', buffer: readFileSync(new URL('./fixtures/parquet/sites-150k.parquet', import.meta.url)),
  });
  const modal = page.locator('[data-testid="json-mapping-modal"]');
  await expect(modal).toBeVisible({ timeout: 60_000 });
  // Its size is the file's, not the sample's: the mass is required
  await expect(modal).toContainText(/150[\s,. ]?000/);
  await expect(modal.getByTestId('json-mapping-mass-searched')).toContainText('sup_id');
  await modal.locator('[data-testid="json-mapping-import"]').click();
  await expect(modal).toBeHidden({ timeout: 180_000 });
  const docs = await page.evaluate(async () => {
    const id = location.pathname.split('/dossier/')[1]!.split('/')[0]!;
    const [{ withExistingDossierBase }, d] = await Promise.all([import('/src/db/storageSelect.ts'), import('/src/db/importedData.ts')]);
    return withExistingDossierBase(id as never, async (base) => (await base.stats()).collections[d.IMPORTED_ELEMENTS]?.docs ?? 0);
  });
  expect(docs).toBe(150_000);
  // The last rows, never held by the mapping, are found
  await page.locator('button[title="DataLake"]').first().click();
  await page.getByTestId('imported-search').fill('67499');
  await expect(page.getByTestId('imported-hit')).toHaveCount(4);
});

test('a file named .parquet that is not one: the mapping says it cannot be read', async ({ page }) => {
  await setupCleanEnvironment(page);
  await page.click('[data-testid="import-button"]');
  await page.locator('[data-testid="import-file-input"]').setInputFiles({
    name: 'faux.parquet', mimeType: 'application/octet-stream', buffer: Buffer.from('id;label\n1;un\n'),
  });
  const modal = page.locator('[data-testid="json-mapping-modal"]');
  await expect(modal).toBeVisible({ timeout: 30_000 });
  await expect(modal).toContainText(/Parquet/);
});

test('a ZeroNeurone Parquet export imported again: date_only rows are days, instants stay instants', async ({ page }) => {
  test.setTimeout(120_000);
  const day = Date.UTC(1987, 10, 19);
  const instant = Date.UTC(2024, 2, 13, 8, 30, 0);
  // Past the size from which the mass import is offered
  const fill = Array.from({ length: 20_100 }, (_, i) => i);
  const buffer = Buffer.from(parquetWriteBuffer({
    columnData: [
      { name: 'id', data: ['a', 'b', ...fill.map((i) => `f${i}`)], type: 'STRING' },
      { name: 'label', data: ['Jour', 'Instant', ...fill.map((i) => `Fill ${i}`)], type: 'STRING' },
      { name: 'date', data: [new Date(day), new Date(instant), ...fill.map((i) => new Date(instant + (i + 1) * 60_000))], type: 'TIMESTAMP' },
      { name: 'date_only', data: [true, null, ...fill.map(() => null)], type: 'BOOLEAN' },
    ],
  }));
  await setupCleanEnvironment(page);
  await page.click('[data-testid="import-button"]');
  await page.locator('[data-testid="import-file-input"]').setInputFiles({ name: 'export.parquet', mimeType: 'application/octet-stream', buffer });
  const modal = page.locator('[data-testid="json-mapping-modal"]');
  await expect(modal).toBeVisible({ timeout: 60_000 });
  await modal.locator('[data-testid="json-mapping-mass-mass"]').check();
  await modal.locator('[data-testid="json-mapping-import"]').click();
  await expect(modal).toBeHidden({ timeout: 60_000 });
  const docs = await page.evaluate(async () => {
    const id = location.pathname.split('/dossier/')[1]!.split('/')[0]!;
    const [{ withExistingDossierBase }, d] = await Promise.all([import('/src/db/storageSelect.ts'), import('/src/db/importedData.ts')]);
    return withExistingDossierBase(id as never, async (base) => {
      const find = async (text: string) => (await base.search(d.IMPORTED_ELEMENTS, d.IMPORTED_TEXT, text, { limit: 10 })).docs as Record<string, unknown>[];
      return [...(await find('Jour')), ...(await find('Instant'))];
    });
  });
  const jour = docs.find((d) => d.label === 'Jour')!;
  const inst = docs.find((d) => d.label === 'Instant')!;
  expect(jour).toMatchObject({ t: day, tDay: true });
  expect(jour.properties).toMatchObject({ date: '1987-11-19' });
  expect(inst.t).toBe(instant);
  expect(inst.tDay).toBeUndefined();
  for (const d of docs) expect(Object.keys((d.properties as object) ?? {})).not.toContain('date_only');
});

test('a filter on a file read again: the Sample column searches the whole file, the import keeps the rows past the sample', async ({ page }) => {
  test.setTimeout(240_000);
  // Past the canvas: read again at the import; the rows with a code only at the end, never in the sample
  const n = 101_000;
  const rows = Array.from({ length: n }, (_, i) => i);
  const buffer = Buffer.from(parquetWriteBuffer({
    columnData: [
      { name: 'id', data: rows.map((i) => `r${i}`), type: 'STRING' },
      { name: 'label', data: rows.map((i) => `Row ${i}`), type: 'STRING' },
      { name: 'code', data: rows.map((i) => (i >= 100_000 ? `C${i}` : null)), type: 'STRING' },
    ],
  }));
  await setupCleanEnvironment(page);
  await page.click('[data-testid="import-button"]');
  await page.locator('[data-testid="import-file-input"]').setInputFiles({ name: 'late.parquet', mimeType: 'application/octet-stream', buffer });
  const modal = page.locator('[data-testid="json-mapping-modal"]');
  await expect(modal).toBeVisible({ timeout: 60_000 });
  // Empty all over the sample: not mapped until checked
  await modal.getByTestId('json-mapping-enabled-code').check();
  await modal.getByTestId('json-mapping-filter-add').click();
  await modal.getByTestId('json-mapping-filter-field').selectOption('code');
  await modal.getByTestId('json-mapping-filter-op').selectOption('nonempty');
  await expect(modal.getByTestId('json-mapping-sample-at')).toHaveText('1/1000', { timeout: 60_000 });
  await expect(modal.getByTestId('json-mapping-sample-code')).toHaveText('C100000');
  // The count is that of the rows passing, over the whole file
  await expect(modal).toContainText(/\b1[\s,. ]?000 record/);
  await expect(modal).not.toContainText(/101[\s,. ]?000 record/);
  await modal.getByTestId('json-mapping-sample-next').click();
  await expect(modal.getByTestId('json-mapping-sample-label')).toHaveText('Row 100001');
  // The fields searched read on the rows found, not on the sample's start (no code there)
  await expect(modal.getByTestId('json-mapping-mass-searched')).toContainText('code');
  await modal.locator('[data-testid="json-mapping-import"]').click();
  await expect(modal).toBeHidden({ timeout: 180_000 });
  const docs = await page.evaluate(async () => {
    const id = location.pathname.split('/dossier/')[1]!.split('/')[0]!;
    const [{ withExistingDossierBase }, d] = await Promise.all([import('/src/db/storageSelect.ts'), import('/src/db/importedData.ts')]);
    return withExistingDossierBase(id as never, async (base) => (await base.stats()).collections[d.IMPORTED_ELEMENTS]?.docs ?? 0);
  });
  expect(docs).toBe(1000);
  // Found by its code
  await page.locator('button[title="DataLake"]').first().click();
  await page.getByTestId('imported-search').fill('C100500');
  await expect(page.getByTestId('imported-hit')).toHaveCount(1);
});
