import { test, expect } from '@playwright/test';
import { setupCleanEnvironment, createTestDossier, createElementOnCanvas, closeImportFingerprint } from './fixtures/test-utils';
import { readStore } from './fixtures/stored-rows';

// A phone bill: one row per call. Each row becomes an event of the caller
// and of the called number (a pivot), linked once per pair; a number that
// both calls and is called is one element.
const FADETTE = [
  'appelant;appele;date;duree;lat;lng',
  '0601010101;0602020202;14/03/2020 08:30;42;48.85;2.35',
  '0601010101;0602020202;14/03/2020 09:10;12;48.86;2.34',
  '0601010101;0603030303;15/03/2020 18:05;300;45.76;4.83',
  '0601010101;0603030303;pas de date;5;45.76;4.83',
  '0602020202;0601010101;16/03/2020 11:00;60;48.85;2.35',
].join('\n');

test('CSV without native columns opens the mapping; rows become events and pivots', async ({ page }) => {
  await setupCleanEnvironment(page);

  await page.click('[data-testid="import-button"]');
  await expect(page.locator('[data-testid="import-modal"]')).toBeVisible();
  await page.locator('[data-testid="import-file-input"]').setInputFiles({
    name: 'fadette.csv', mimeType: 'text/csv', buffer: Buffer.from(FADETTE, 'utf-8'),
  });

  // The dossier is created and opens on the mapping assistant
  const modal = page.locator('[data-testid="json-mapping-modal"]');
  await expect(modal).toBeVisible({ timeout: 15000 });

  await modal.locator('[data-testid="json-mapping-record-as"]').selectOption('event');
  await modal.locator('[data-testid="json-mapping-hostField"]').selectOption('appelant');
  await modal.locator('[data-testid="json-mapping-dateField"]').selectOption('date');
  await modal.locator('[data-testid="json-mapping-target-appele"]').selectOption('pivot');
  await modal.locator('[data-testid="json-mapping-import"]').click();

  // Placement: click on the canvas
  await expect(modal).toBeHidden();
  await page.locator('.react-flow__pane').click({ position: { x: 400, y: 300 } });
  await expect(page.locator('.react-flow__node')).toHaveCount(3, { timeout: 10000 });

  // The row without a date is skipped; calls between two numbers, either way, make one link
  await expect.poll(async () => {
    const els = await readStore<{ label: string; events?: unknown[] }>(page, 'elements');
    return els.map((e) => [e.label, e.events?.length ?? 0]).sort();
  }, { timeout: 10000 }).toEqual([['0601010101', 4], ['0602020202', 3], ['0603030303', 1]]);
  expect(await readStore(page, 'links')).toHaveLength(2);

  // The file name is the source of what the import created
  const els = await readStore<{ source: string; events?: { source?: string }[] }>(page, 'elements');
  expect(els.every((e) => e.source === 'fadette.csv')).toBe(true);
  expect(els.flatMap((e) => e.events ?? []).every((ev) => ev.source === 'fadette.csv')).toBe(true);
});

test('a CSV template applies to another file with the same columns', async ({ page }) => {
  await setupCleanEnvironment(page);
  const openMapping = async (name: string) => {
    await page.click('[data-testid="import-button"]');
    await page.locator('[data-testid="import-file-input"]').setInputFiles({
      name, mimeType: 'text/csv', buffer: Buffer.from(FADETTE, 'utf-8'),
    });
    const modal = page.locator('[data-testid="json-mapping-modal"]');
    await expect(modal).toBeVisible({ timeout: 15000 });
    return modal;
  };

  // Set up and save a template on a first file
  let modal = await openMapping('fadette-mars.csv');
  await modal.locator('[data-testid="json-mapping-record-as"]').selectOption('event');
  await modal.locator('[data-testid="json-mapping-hostField"]').selectOption('appele');
  await modal.locator('[data-testid="json-mapping-target-duree"]').selectOption('notes');
  await modal.locator('[data-testid="json-mapping-save-template"]').click();
  await modal.locator('[data-testid="json-mapping-template-name"]').fill('Fadette');
  await modal.locator('[data-testid="json-mapping-template-name"]').press('Enter');
  await expect(modal.locator('[data-testid="json-mapping-template"] option', { hasText: 'Fadette' })).toHaveCount(1);
  await page.keyboard.press('Escape');
  await expect(modal).toBeHidden();
  // Nothing imported: back to the home page, the empty dossier deleted
  await expect(page.locator('[data-testid="landing-section"]')).toBeVisible({ timeout: 10000 });

  // A file with another name: the template restores every setting
  modal = await openMapping('fadette-avril.csv');
  const tplId = await modal.locator('[data-testid="json-mapping-template"] option', { hasText: 'Fadette' }).getAttribute('value');
  await modal.locator('[data-testid="json-mapping-template"]').selectOption(tplId!);
  await expect(modal.locator('[data-testid="json-mapping-record-as"]')).toHaveValue('event');
  await expect(modal.locator('[data-testid="json-mapping-hostField"]')).toHaveValue('appele');
  await expect(modal.locator('[data-testid="json-mapping-target-duree"]')).toHaveValue('notes');
});

test('the mapping opens from the home page, in a new dossier', async ({ page }) => {
  await setupCleanEnvironment(page);
  await page.click('[data-testid="import-button"]');
  await expect(page.locator('[data-testid="import-modal"]')).toBeVisible();
  await page.click('[data-testid="import-open-mapping"]');

  await expect(page).toHaveURL(/\/dossier\//);
  const modal = page.locator('[data-testid="json-mapping-modal"]');
  await expect(modal).toBeVisible({ timeout: 15000 });
  // Given up: the empty dossier made for it is deleted, back to the home page
  await page.keyboard.press('Escape');
  await expect(modal).toBeHidden();
  await expect(page.locator('[data-testid="landing-section"]')).toBeVisible({ timeout: 10000 });
  expect(await readStore(page, 'dossiers')).toHaveLength(0);
});

test('a CSV import cancelled at placement leaves no dossier', async ({ page }) => {
  await setupCleanEnvironment(page);
  await page.click('[data-testid="import-button"]');
  await page.locator('[data-testid="import-file-input"]').setInputFiles({
    name: 'fadette.csv', mimeType: 'text/csv', buffer: Buffer.from(FADETTE, 'utf-8'),
  });
  const modal = page.locator('[data-testid="json-mapping-modal"]');
  await expect(modal).toBeVisible({ timeout: 15000 });
  await modal.locator('[data-testid="json-mapping-import"]').click();
  await expect(modal).toBeHidden();
  // Placement cancelled
  await page.click('[data-testid="import-placement-cancel"]');
  await expect(page.locator('[data-testid="landing-section"]')).toBeVisible({ timeout: 10000 });
  expect(await readStore(page, 'dossiers')).toHaveLength(0);
});

test('a placement cancelled in an existing dossier leaves the dossier alone', async ({ page }) => {
  await setupCleanEnvironment(page);
  await createTestDossier(page, 'Existant');
  await createElementOnCanvas(page, 400, 300);
  await page.waitForTimeout(600);
  const before = await readStore<{ id: string }>(page, 'dossiers');
  expect(before).toHaveLength(1);

  // Paste-free route: the mapping of the open dossier, through its import modal
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('zn:json-mapping-paste', {
    detail: { text: JSON.stringify([{ nom: 'A', ville: 'Paris' }, { nom: 'B', ville: 'Lyon' }]) },
  })));
  const modal = page.locator('[data-testid="json-mapping-modal"]');
  await expect(modal).toBeVisible({ timeout: 10000 });
  await modal.locator('[data-testid="json-mapping-import"]').click();
  await expect(modal).toBeHidden();
  await page.click('[data-testid="import-placement-cancel"]');
  await expect(page.locator('[data-testid="import-placement-cancel"]')).toBeHidden();

  await expect(page).toHaveURL(/\/dossier\//);
  expect((await readStore<{ id: string }>(page, 'dossiers')).map((d) => d.id)).toEqual(before.map((d) => d.id));
  expect(await readStore(page, 'elements')).toHaveLength(1);
});

test('a second file adds to the numbers already in the dossier; one undo takes it back', async ({ page }) => {
  await setupCleanEnvironment(page);
  await page.click('[data-testid="import-button"]');
  await page.locator('[data-testid="import-file-input"]').setInputFiles({
    name: 'fadette.csv', mimeType: 'text/csv', buffer: Buffer.from(FADETTE, 'utf-8'),
  });
  let modal = page.locator('[data-testid="json-mapping-modal"]');
  const asEvents = async () => {
    await modal.locator('[data-testid="json-mapping-record-as"]').selectOption('event');
    await modal.locator('[data-testid="json-mapping-hostField"]').selectOption('appelant');
    await modal.locator('[data-testid="json-mapping-dateField"]').selectOption('date');
    await modal.locator('[data-testid="json-mapping-target-appele"]').selectOption('pivot');
  };
  await expect(modal).toBeVisible({ timeout: 15000 });
  await asEvents();
  await modal.locator('[data-testid="json-mapping-import"]').click();
  await page.locator('.react-flow__pane').click({ position: { x: 400, y: 300 } });
  await closeImportFingerprint(page);
  await expect(page.locator('.react-flow__node')).toHaveCount(3, { timeout: 10000 });

  // Second file: two numbers of the dossier, and a new one
  const second = [
    'appelant;appele;date;duree;lat;lng',
    '0601010101;0602020202;17/03/2020 10:00;30;48.85;2.35',
    '0601010101;0604040404;18/03/2020 10:00;30;48.85;2.35',
  ].join('\n');
  await page.evaluate((text) => window.dispatchEvent(new CustomEvent('zn:json-mapping-paste', { detail: { text } })), second);
  modal = page.locator('[data-testid="json-mapping-modal"]');
  await expect(modal).toBeVisible({ timeout: 10000 });
  await asEvents();
  await modal.locator('[data-testid="json-mapping-attach-existing"]').check();
  await modal.locator('[data-testid="json-mapping-import"]').click();
  await page.locator('.react-flow__pane').click({ position: { x: 200, y: 200 } });
  await closeImportFingerprint(page);

  const counts = async () => {
    const els = await readStore<{ label: string; events?: unknown[] }>(page, 'elements');
    return els.map((e) => [e.label, e.events?.length ?? 0]).sort();
  };
  await expect.poll(counts, { timeout: 10000 }).toEqual([
    ['0601010101', 6], ['0602020202', 4], ['0603030303', 1], ['0604040404', 1],
  ]);
  expect(await readStore(page, 'links')).toHaveLength(3);

  // One undo: the new number goes, the added events too
  await page.locator('.react-flow__pane').click({ position: { x: 50, y: 50 } });
  await page.keyboard.press('Control+z');
  await expect.poll(counts, { timeout: 10000 }).toEqual([
    ['0601010101', 4], ['0602020202', 3], ['0603030303', 1],
  ]);
});

test('two writings of a number stay two elements (Insights offers to merge them)', async ({ page }) => {
  await setupCleanEnvironment(page);
  const text = [
    'appelant;appele;date',
    '06 01 01 01 01;0602020202;17/03/2020 10:00',
    '0601010101;06 02 02 02 02;18/03/2020 10:00',
  ].join('\n');
  await page.click('[data-testid="import-button"]');
  await page.locator('[data-testid="import-file-input"]').setInputFiles({ name: 'ecritures.csv', mimeType: 'text/csv', buffer: Buffer.from(text, 'utf-8') });
  const modal = page.locator('[data-testid="json-mapping-modal"]');
  await expect(modal).toBeVisible({ timeout: 15000 });
  await modal.locator('[data-testid="json-mapping-record-as"]').selectOption('event');
  await modal.locator('[data-testid="json-mapping-hostField"]').selectOption('appelant');
  await modal.locator('[data-testid="json-mapping-dateField"]').selectOption('date');
  await modal.locator('[data-testid="json-mapping-target-appele"]').selectOption('pivot');
  await modal.locator('[data-testid="json-mapping-import"]').click();
  await page.locator('.react-flow__pane').click({ position: { x: 400, y: 300 } });
  await closeImportFingerprint(page);
  await expect.poll(async () => (await readStore(page, 'elements')).length, { timeout: 10000 }).toBe(4);
});

test('CSV delimiter: a pipe is detected, any other character can be chosen', async ({ page }) => {
  await setupCleanEnvironment(page);
  const openMapping = async (name: string, content: string) => {
    await page.click('[data-testid="import-button"]');
    await page.locator('[data-testid="import-file-input"]').setInputFiles({
      name, mimeType: 'text/csv', buffer: Buffer.from(content, 'utf-8'),
    });
    const modal = page.locator('[data-testid="json-mapping-modal"]');
    await expect(modal).toBeVisible({ timeout: 15000 });
    return modal;
  };

  // A pipe: detected, the columns are read
  let modal = await openMapping('pipe.csv', 'appelant|appele\n0601|0602\n0601|0603');
  await expect(modal.locator('[data-testid="json-mapping-delimiter"]')).toHaveValue('auto');
  await expect(modal.locator('[data-testid="json-mapping-delimiter"] option[value="auto"]')).toHaveText(/\|/);
  await expect(modal.locator('[data-testid="json-mapping-target-appele"]')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(modal).toBeHidden();
  await expect(page.locator('[data-testid="landing-section"]')).toBeVisible({ timeout: 10000 });

  // A character detection does not know: chosen, the file is read again
  modal = await openMapping('diese.csv', 'appelant#appele\n0601#0602\n0601#0603');
  await expect(modal.locator('[data-testid="json-mapping-target-appele"]')).toHaveCount(0);
  await modal.locator('[data-testid="json-mapping-delimiter"]').selectOption('custom');
  await modal.locator('[data-testid="json-mapping-delimiter-custom"]').fill('#');
  await expect(modal.locator('[data-testid="json-mapping-target-appele"]')).toBeVisible();
  await expect(modal.locator('[data-testid="json-mapping-target-appelant"]')).toBeVisible();
});

test('the Sample column browses the records one by one, the filter applied', async ({ page }) => {
  await setupCleanEnvironment(page);
  await page.click('[data-testid="import-button"]');
  await page.locator('[data-testid="import-file-input"]').setInputFiles({
    name: 'fadette.csv', mimeType: 'text/csv', buffer: Buffer.from(FADETTE, 'utf-8'),
  });
  const modal = page.locator('[data-testid="json-mapping-modal"]');
  await expect(modal).toBeVisible({ timeout: 15000 });

  const at = modal.getByTestId('json-mapping-sample-at');
  const date = modal.getByTestId('json-mapping-sample-date');
  await expect(at).toHaveText('1/5');
  await expect(date).toHaveText('14/03/2020 08:30');
  await expect(modal.getByTestId('json-mapping-sample-prev')).toBeDisabled();
  await modal.getByTestId('json-mapping-sample-next').click();
  await modal.getByTestId('json-mapping-sample-next').click();
  await modal.getByTestId('json-mapping-sample-next').click();
  await expect(at).toHaveText('4/5');
  await expect(date).toHaveText('pas de date');
  await expect(modal.getByTestId('json-mapping-sample-appele').first()).toHaveText('0603030303');
});

test('coordinates in Web Mercator metres: x/y mapped as longitude/latitude with their projection, the places in degrees', async ({ page }) => {
  await setupCleanEnvironment(page);
  const csv = [
    'imb_code;imb_x;imb_y;commune',
    'IMB/61391/X/00QO;-63457.490106547186;6234556.336672695;Saint-Georges-des-Groseillers',
    'IMB/61391/X/00SW;-64251.786493132546;6234179.697614059;Saint-Georges-des-Groseillers',
  ].join('\n');
  await page.click('[data-testid="import-button"]');
  await page.locator('[data-testid="import-file-input"]').setInputFiles({ name: 'imb.csv', mimeType: 'text/csv', buffer: Buffer.from(csv, 'utf-8') });
  const modal = page.locator('[data-testid="json-mapping-modal"]');
  await expect(modal).toBeVisible({ timeout: 15000 });
  // Named x/y and placed in France by Web Mercator: mapped as such when the import opens
  await expect(modal.locator('[data-testid="json-mapping-target-imb_x"]')).toHaveValue('lng');
  await expect(modal.locator('[data-testid="json-mapping-target-imb_y"]')).toHaveValue('lat');
  await expect(modal.getByTestId('json-mapping-crs-imb_y')).toHaveValue('webmercator');
  await expect(modal.getByTestId('json-mapping-crs-imb_x')).toHaveValue('webmercator');
  await modal.locator('[data-testid="json-mapping-import"]').click();
  await expect(modal).toBeHidden();
  await page.locator('.react-flow__pane').click({ position: { x: 400, y: 300 } });
  await expect.poll(async () => {
    const els = await readStore<{ geo?: { lat: number; lng: number } | null }>(page, 'elements');
    return els.map((e) => (e.geo ? `${e.geo.lat.toFixed(2)} ${e.geo.lng.toFixed(2)}` : null)).sort();
  }, { timeout: 10000 }).toEqual(['48.76 -0.57', '48.76 -0.58']);
});
