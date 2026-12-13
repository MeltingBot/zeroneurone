import { test, expect } from '@playwright/test';
import { setupCleanEnvironment } from './fixtures/test-utils';

/**
 * An index built after the fact on a DataLake with many rows (what a query on a field without an index
 * asks for): the busy mark in the page header becomes a ring whose data-progress rises up to 100, then
 * goes away with the work.
 */
const ROWS = 400_000;

test('the busy mark of the page shows the progress of an index being built', async ({ page }) => {
  test.setTimeout(240_000);
  await setupCleanEnvironment(page);
  const id = await page.evaluate(async (rows) => {
    const s = await import('/src/db/storageSelect.ts');
    const d = await import('/src/db/importedData.ts');
    const { writeRows } = await import('/src/services/dataLakeWrite.ts');
    const ref = await s.createReferential('Gros');
    await s.withReferentialBase(ref, async (base) => {
      await base.ensureCollection(d.IMPORTED_ELEMENTS);
      function* batches() {
        for (let from = 0; from < rows; from += 20_000) {
          yield Array.from({ length: Math.min(20_000, rows - from) }, (_, i) => ({ id: `e${from + i}`, label: `Ligne ${from + i}`, kind: 'Antenne', properties: { code: String((from + i) % 997) } }));
        }
      }
      await writeRows(base as never, { elements: batches(), counts: { elements: rows } }, { canvas: 'none' });
      await s.setReferentialCounts(ref, { elements: rows, links: 0 });
    });
    return ref;
  }, ROWS);

  await page.goto(`/datalake/${id}`);
  const busy = page.getByTestId('datalake-busy');
  await expect(busy).toHaveAttribute('data-busy', 'false');
  // Every value the mark shows, from the page itself (a poll could miss the short ones)
  await page.evaluate(() => {
    const seen: string[] = [];
    (window as unknown as { __progress: string[] }).__progress = seen;
    const el = document.querySelector('[data-testid="datalake-busy"]')!;
    new MutationObserver(() => {
      const v = el.getAttribute('data-progress');
      if (v !== null && seen[seen.length - 1] !== v) seen.push(v);
    }).observe(el, { attributes: true, attributeFilter: ['data-progress'] });
  });
  const build = page.evaluate(async () => {
    const s = await import('/src/db/storageSelect.ts');
    const d = await import('/src/db/importedData.ts');
    await s.withReferentialBase((location.pathname.split('/').pop() as string), (base) => base.ensureIndex(d.IMPORTED_ELEMENTS, 'properties.code'));
  });
  await expect(busy).toHaveAttribute('data-progress', /^\d+$/, { timeout: 60_000 });
  await expect(busy).toHaveAttribute('title', /\d+\s?%/);
  await build;
  await expect(busy).toHaveAttribute('data-busy', 'false');
  const seen = (await page.evaluate(() => (window as unknown as { __progress: string[] }).__progress)).map(Number);
  expect(seen.length).toBeGreaterThan(1);
  expect(seen).toEqual([...seen].sort((a, b) => a - b));
  expect(seen[seen.length - 1]).toBeGreaterThanOrEqual(90);
});
