import { test, expect } from '@playwright/test';
import { setupCleanEnvironment } from './fixtures/test-utils';

/**
 * A referential (a DataLake shared by the dossiers, docs/datalake-commun-v1.md) is made from the home
 * page: a name, then a file mapped into it, in mass only. Its base opens shared: a second tab reads it
 * while the first holds it.
 */
test('a referential is made from the home page and read from two tabs at once', async ({ page, context }) => {
  await setupCleanEnvironment(page);
  // From the home page's presentation, before any dossier
  await page.getByTestId('referentials-button').click();
  await expect(page.getByTestId('referentials-modal')).toBeVisible();
  await page.getByTestId('referential-name').fill('Sociétés');
  const chooser = page.waitForEvent('filechooser');
  await page.getByTestId('referential-file').click();
  await (await chooser).setFiles({
    name: 'societes.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from('nom,ville\nAlpha,Paris\nBeta,Lyon\nGamma,Nantes\n'),
  });
  // Mass only: no choice between the graph and the DataLake
  await expect(page.getByTestId('json-mapping-mass-canvas')).toHaveCount(0);
  await page.getByTestId('json-mapping-import').click();
  // Back to the list, with its counts
  const row = page.getByTestId('referential-row');
  await expect(row).toHaveCount(1);
  await expect(row).toContainText('Sociétés');
  await expect(row.locator('td').nth(1)).toHaveText('3');

  const read = async (p: typeof page) =>
    p.evaluate(async () => {
      // The app's own instance of each module: the dev server serves an edited one with `?t=…`
      const loaded = (file: string) => performance.getEntriesByType('resource').map((e) => e.name).find((n) => new URL(n).pathname === file) ?? file;
      const s = (await import(/* @vite-ignore */ loaded('/src/db/storageSelect.ts'))) as typeof import('../src/db/storageSelect');
      const d = (await import(/* @vite-ignore */ loaded('/src/db/importedData.ts'))) as typeof import('../src/db/importedData');
      const [ref] = await s.listReferentials();
      return s.withReferentialBase(ref.id, async (base) => ({
        docs: (await base.stats()).collections[d.IMPORTED_ELEMENTS]?.docs ?? 0,
        meta: await base.get(d.IMPORTED_META, d.REFERENTIAL_DOC),
      }));
    });
  const first = await read(page);
  expect(first.docs).toBe(3);
  expect(first.meta).toMatchObject({ name: 'Sociétés', format: 1 });

  // Imported again: the rows go into the same referential
  const again = page.waitForEvent('filechooser');
  await page.getByTestId('referential-reimport').click();
  await (await again).setFiles({ name: 'societes-2.csv', mimeType: 'text/csv', buffer: Buffer.from('nom,ville\nDelta,Lille\n') });
  await expect(page.getByTestId('json-mapping-mass-canvas')).toHaveCount(0);
  await page.getByTestId('json-mapping-import').click();
  await expect(row.locator('td').nth(1)).toHaveText('4');
  await expect(page.getByTestId('referential-row')).toHaveCount(1);

  // A second tab follows the first one, which keeps the base open
  const other = await context.newPage();
  await other.goto('/');
  await other.waitForLoadState('networkidle');
  await expect.poll(async () => (await read(other)).docs).toBe(4);
  await other.close();
});

test('a referential is renamed in place, in its record and its base, while another tab holds it', async ({ page, context }) => {
  await setupCleanEnvironment(page);
  await page.getByTestId('referentials-button').click();
  await page.getByTestId('referential-name').fill('Sociétés');
  const chooser = page.waitForEvent('filechooser');
  await page.getByTestId('referential-file').click();
  await (await chooser).setFiles({ name: 'societes.csv', mimeType: 'text/csv', buffer: Buffer.from('nom,ville\nAlpha,Paris\n') });
  await page.getByTestId('json-mapping-import').click();
  const row = page.getByTestId('referential-row');
  await expect(row).toContainText('Sociétés');

  const meta = async (p: typeof page) =>
    p.evaluate(async () => {
      const loaded = (file: string) => performance.getEntriesByType('resource').map((e) => e.name).find((n) => new URL(n).pathname === file) ?? file;
      const s = (await import(/* @vite-ignore */ loaded('/src/db/storageSelect.ts'))) as typeof import('../src/db/storageSelect');
      const d = (await import(/* @vite-ignore */ loaded('/src/db/importedData.ts'))) as typeof import('../src/db/importedData');
      const [ref] = await s.listReferentials();
      return { name: ref.name, doc: await s.withReferentialBase(ref.id, (base) => base.get(d.IMPORTED_META, d.REFERENTIAL_DOC)) };
    });

  // Another tab holds the base
  const other = await context.newPage();
  await other.goto('/');
  await other.waitForLoadState('networkidle');
  expect((await meta(other)).name).toBe('Sociétés');

  // Escape: the name only is given up, the dialog stays
  const input = page.getByTestId('referential-rename-input');
  await row.getByTestId('referential-rename').click();
  await input.fill('Autre');
  await input.press('Escape');
  await expect(input).toHaveCount(0);
  await expect(page.getByTestId('referentials-modal')).toBeVisible();
  await expect(row.locator('td').first()).toHaveText('Sociétés');

  // Enter: renamed, in the registry and in the document of its base
  await row.getByTestId('referential-rename').click();
  await input.fill('  Entreprises  ');
  await input.press('Enter');
  await expect(row.locator('td').first()).toHaveText('Entreprises');
  expect(await meta(page)).toMatchObject({ name: 'Entreprises', doc: { name: 'Entreprises', format: 1 } });
  await expect.poll(async () => (await meta(other)).name).toBe('Entreprises');

  // An empty name changes nothing
  await row.getByTestId('referential-rename').click();
  await input.fill('   ');
  await input.press('Enter');
  await expect(row.locator('td').first()).toHaveText('Entreprises');
  await other.close();
});
