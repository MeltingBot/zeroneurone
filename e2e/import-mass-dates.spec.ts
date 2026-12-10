import { test, expect } from '@playwright/test';
import { setupCleanEnvironment, openDataLakes, dataLakeCard } from './fixtures/test-utils';

/**
 * Dates of a mass import into a DataLake: a date without time is a calendar day (stored "YYYY-MM-DD",
 * shown unshifted whatever the zone), a date with a time an instant, read in the one zone chosen for the
 * import when the file gives none. The browser runs in Paris, the import in Tokyo.
 */
test.use({ locale: 'en-US', timezoneId: 'Europe/Paris' });

test('a day stays that day, a zone-less date-time is read in the zone chosen for the import', async ({ page }) => {
  await setupCleanEnvironment(page);
  await openDataLakes(page);
  await page.getByTestId('new-datalake').click();
  await page.getByTestId('referential-name').fill('Personnes');
  const chooser = page.waitForEvent('filechooser');
  await page.getByTestId('referential-file').click();
  await (await chooser).setFiles({
    name: 'personnes.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from('nom,ne,vu,exact\nAlice,19/11/1987,2024-03-05 14:30:00,2024-03-05T14:30:00Z\nBob,02/01/1990,2024-03-06 00:00:00,2024-03-06T00:00:00+02:00\nCarol,03/02/1991,2024-03-06T00:00:00Z,2024-03-07T00:00:00Z\n'),
  });
  for (const key of ['ne', 'vu', 'exact']) await page.getByTestId(`json-mapping-target-${key}`).selectOption('date');
  // One zone for the whole file, saved with the mapping
  const zone = page.getByTestId('json-mapping-timezone');
  await zone.getByRole('button').click();
  await page.getByRole('textbox').last().fill('tokyo');
  await page.getByRole('button', { name: 'Asia/Tokyo' }).click();
  await expect(zone).toContainText('Tokyo');
  await page.getByTestId('json-mapping-import').click();
  await expect(dataLakeCard(page, 'Personnes')).toHaveCount(1);

  // As stored
  const stored = await page.evaluate(async () => {
    const s = await import('/src/db/storageSelect.ts');
    const d = await import('/src/db/importedData.ts');
    const [ref] = await s.listReferentials();
    return s.withReferentialBase(ref.id, async (base) => ({
      id: ref.id,
      rows: (await base.scan(d.IMPORTED_ELEMENTS, { limit: 10, after: null })).docs.map((r: Record<string, unknown>) => ({ ...(r.properties as object), __t: r.t, __tDay: r.tDay })),
    }));
  });
  const byName = Object.fromEntries((stored.rows as Record<string, unknown>[] as Record<string, string>[]).map((p) => [p.nom, p]));
  expect(byName.Alice).toMatchObject({ ne: '1987-11-19', vu: '2024-03-05T05:30:00.000Z', exact: '2024-03-05T14:30:00.000Z' });
  expect(byName.Bob).toMatchObject({ ne: '1990-01-02', vu: '2024-03-05T15:00:00.000Z', exact: '2024-03-05T22:00:00.000Z' });
  // An instant at exactly 00:00:00.000 UTC is stored as the file said, unshifted
  expect(byName.Carol).toMatchObject({ ne: '1991-02-03', vu: '2024-03-06T00:00:00.000Z', exact: '2024-03-07T00:00:00.000Z' });
  // The row's date is a day: its UTC midnight, with the marker beside it
  for (const name of ['Alice', 'Bob', 'Carol']) expect(byName[name]).toMatchObject({ __t: Date.parse(`${byName[name]!.ne}T00:00:00Z`), __tDay: true });

  // As shown: the day unshifted, the instants in the browser's zone (Paris)
  await page.goto(`/datalake/${stored.id}`);
  const rows = page.getByTestId('datalake-row');
  await expect(rows).toHaveCount(3);
  const alice = rows.filter({ hasText: 'Alice' });
  await expect(alice).toContainText('11/19/1987');
  await expect(alice).toContainText('06:30');
  await expect(alice).toContainText('15:30');
  await expect(rows.filter({ hasText: 'Bob' })).toContainText('01/02/1990');
});
