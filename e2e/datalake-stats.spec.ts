import { test, expect, type Page } from '@playwright/test';
import { setupCleanEnvironment, goToHomePage, openDataLakes, openDataLake, createDataLake } from './fixtures/test-utils';

/**
 * The statistics of a DataLake (tags, fill rate and distinct values per property), counted over the whole lake
 * while it is imported and stored in its base: shown at once by its page. Any later write to its rows marks them
 * stale (an icon), recomputing clears the mark; a DataLake from before them computes them as its page opens.
 */

const CSV = 'nom,ville\nAlpha,Paris\nBeta,Lyon\nGamma,Paris\nDelta,\n';
const FILE = { name: 'societes.csv', mimeType: 'text/csv', buffer: Buffer.from(CSV) };

/** The stored statistics of the only referential. */
const stored = (p: Page) =>
  p.evaluate(async () => {
    const s = await import('/src/db/storageSelect.ts');
    const { readStatsDoc } = await import('/src/db/lakeStatsDoc.ts');
    const [ref] = await s.listReferentials();
    const doc = await s.withReferentialBase(ref.id, (base) => readStatsDoc(base));
    return doc && { at: doc.at ?? null, total: doc.total ?? null, stale: doc.stale ?? false, ville: doc.properties?.find((x) => x.field === 'ville') ?? null };
  });

/** A write to the rows, from outside the page: a correction of a field of the first row, or the deletion of it. */
const write = (p: Page, how: 'edit' | 'delete' | 'forget') =>
  p.evaluate(async (how) => {
    const s = await import('/src/db/storageSelect.ts');
    const d = await import('/src/db/importedData.ts');
    const [ref] = await s.listReferentials();
    if (how === 'edit') {
      const { saveElementEdit } = await import('/src/services/dataLakeEditHistory.ts');
      // Alpha (Paris, like Gamma): the distinct count goes 2 -> 3 whichever order the rows come in
      const first = await s.withReferentialBase(ref.id, async (base) => (await base.scan(d.IMPORTED_ELEMENTS, { limit: 10, after: null })).docs.find((x: { label?: string }) => x.label === 'Alpha')!.id);
      await saveElementEdit(`ref:${ref.id}`, first, new Map([['properties.ville', 'Nice']]), false);
    } else if (how === 'delete') {
      const { deleteFromDataLake } = await import('/src/services/dataLakeEmpty.ts');
      await s.withReferentialBase(ref.id, async (base) => {
        const first = (await base.scan(d.IMPORTED_ELEMENTS, { limit: 1, after: null })).docs[0]!.id;
        await deleteFromDataLake(base, [first]);
      });
    } else {
      // A DataLake from before the statistics
      await s.withReferentialBase(ref.id, (base) => base.deleteMany(d.IMPORTED_META, [d.STATS_DOC]));
    }
  }, how);

test('statistics are written at the import, marked stale by a write to the rows, and recomputed on demand', async ({ page }) => {
  test.setTimeout(120_000);
  await setupCleanEnvironment(page);
  await goToHomePage(page);
  await openDataLakes(page);
  await createDataLake(page, 'Sociétés', FILE, async () => {
    // The tag the rows take
    const modal = page.getByTestId('json-mapping-modal');
    const tag = modal.getByRole('combobox', { name: /^(Tag|Étiquette)$/ }).or(modal.getByLabel(/^(Tag|Étiquette)$/)).first();
    await tag.fill('Société');
    await modal.getByTestId('json-mapping-mass').click({ position: { x: 5, y: 5 } });
  });

  // Written by the import itself: complete, fresh
  expect(await stored(page)).toMatchObject({ total: 4, stale: false, ville: { field: 'ville', filled: 3, distinct: 2 } });

  await openDataLake(page, 'Sociétés');
  await expect(page.getByTestId('datalake-stats-at')).not.toHaveText('–');
  await expect(page.getByTestId('datalake-stats-computing')).toHaveCount(0);
  await expect(page.getByTestId('datalake-stats-stale')).toHaveCount(0);
  await expect(page.getByTestId('datalake-tag-bar')).toHaveCount(1);
  await expect(page.getByTestId('datalake-tag-count')).toHaveText('4');
  const ville = page.locator('[data-testid="datalake-profile-field"][data-field="ville"]');
  await expect(ville.getByTestId('datalake-profile-distinct')).toHaveText('2');
  await expect(ville.getByTestId('datalake-profile-filled')).toHaveText(/75/);
  // A click on a tag bar still limits the table
  await page.getByTestId('datalake-tag-bar').click();
  await expect(page.getByTestId('datalake-row')).toHaveCount(4);
  await page.getByTestId('datalake-tag-bar').click();

  // A correction of a row: the statistics stay shown, marked
  await page.getByTestId('datalake-back').click();
  await write(page, 'edit');
  expect(await stored(page)).toMatchObject({ stale: true, total: 4 });
  await openDataLake(page, 'Sociétés');
  await expect(page.getByTestId('datalake-stats-stale')).toBeVisible();
  await expect(page.getByTestId('datalake-tag-bar')).toHaveCount(1);
  await expect(ville.getByTestId('datalake-profile-distinct')).toHaveText('2');
  // Recomputed: the mark goes, the figures follow the rows
  await page.getByTestId('datalake-stats-recompute').click();
  await expect(page.getByTestId('datalake-stats-stale')).toHaveCount(0);
  await expect(ville.getByTestId('datalake-profile-distinct')).toHaveText('3');
  expect(await stored(page)).toMatchObject({ stale: false, total: 4 });

  // A deletion: marked too, and the recompute counts what is left
  await page.getByTestId('datalake-back').click();
  await write(page, 'delete');
  await openDataLake(page, 'Sociétés');
  await expect(page.getByTestId('datalake-stats-stale')).toBeVisible();
  await page.getByTestId('datalake-stats-recompute').click();
  await expect(page.getByTestId('datalake-stats-stale')).toHaveCount(0);
  await expect(page.getByTestId('datalake-tag-count')).toHaveText('3');
  expect(await stored(page)).toMatchObject({ stale: false, total: 3 });

  // A DataLake from before the statistics: computed once as its page opens
  await page.getByTestId('datalake-back').click();
  await write(page, 'forget');
  expect(await stored(page)).toBeNull();
  await openDataLake(page, 'Sociétés');
  await expect(page.getByTestId('datalake-tag-count')).toHaveText('3');
  await expect(page.getByTestId('datalake-stats-at')).not.toHaveText('–');
  expect(await stored(page)).toMatchObject({ stale: false, total: 3 });
});
