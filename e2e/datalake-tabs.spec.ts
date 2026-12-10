import { test, expect, type Page } from '@playwright/test';
import { setupCleanEnvironment, createTestDossier, goToHomePage, openDataLakes, openDataLake, waitForAppLoad } from './fixtures/test-utils';

/**
 * A shared DataLake read in a tab is released by it: 5 s after its last read, or as soon as the tab goes to the
 * background. Meanwhile another tab cannot delete it (refused, nothing deleted); once released, it can.
 */

const seed = (page: Page) =>
  page.evaluate(async () => {
    const s = await import('/src/db/storageSelect.ts');
    const d = await import('/src/db/importedData.ts');
    const { writeRows } = await import('/src/services/dataLakeWrite.ts');
    const id = await s.createReferential('Partagé');
    await s.withReferentialBase(id, async (base) => {
      await base.ensureCollection(d.IMPORTED_ELEMENTS);
      await writeRows(base as never, { elements: [[{ id: '1', label: 'Antenne', kind: 'Antenne' } as never]], links: [[]] });
      await s.setReferentialCounts(id, { elements: 1, links: 0 });
    });
    return id;
  });

/** Deletes the DataLake from this tab: the error code when refused, 'ok' when deleted. */
const drop = (page: Page, id: string) =>
  page.evaluate(async (id) => {
    const s = await import('/src/db/storageSelect.ts');
    try {
      await s.dropReferential(id);
      return 'ok';
    } catch (err) {
      return (err as { code?: string }).code ?? String(err);
    }
  }, id);

test('a tab going to the background releases the DataLake it read: another tab can then delete it', async ({ page, context }) => {
  await setupCleanEnvironment(page);
  await createTestDossier(page, 'Enquête');
  const id = await seed(page);
  await goToHomePage(page);
  await openDataLakes(page);
  await openDataLake(page, 'Partagé');
  await expect(page.getByTestId('datalake-row')).toHaveCount(1);

  const other = await context.newPage();
  await other.route('**/plugins/manifest.json', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: '{"plugins":[]}' }));
  await other.goto('/');
  await waitForAppLoad(other);

  // Still in the foreground, just read: this tab holds it
  expect(await drop(other, id)).toBe('REFERENTIAL_BUSY');
  expect(await other.evaluate(async () => (await (await import('/src/db/storageSelect.ts')).listReferentials()).length)).toBe(1);

  // The first tab goes to the background
  await page.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await expect.poll(() => drop(other, id), { timeout: 10_000 }).toBe('ok');
  expect(await other.evaluate(async () => (await (await import('/src/db/storageSelect.ts')).listReferentials()).length)).toBe(0);
});
