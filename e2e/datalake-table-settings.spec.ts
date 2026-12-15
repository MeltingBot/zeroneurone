import { test, expect, type Page } from '@playwright/test';
import { setupCleanEnvironment, createTestDossier } from './fixtures/test-utils';

/**
 * The table of a DataLake page as a continuous list: rows read by chunks as the view moves down, the page size,
 * the way back to the top, memory bounded on a long list, the columns (shown, order, widths) kept in the base of
 * the DataLake across a reload, and the dates shown as dates.
 */
test.use({ locale: 'en-US', timezoneId: 'Europe/Paris' });

const COUNT = 4200;

async function seed(page: Page, count: number): Promise<string> {
  return page.evaluate(async (n) => {
    const s = await import('/src/db/storageSelect.ts');
    const d = await import('/src/db/importedData.ts');
    const { writeRows } = await import('/src/services/dataLakeWrite.ts');
    const ref = await s.createReferential('Annuaire');
    const elements: Array<Record<string, unknown>> = [];
    for (let i = 0; i < n; i++) {
      elements.push({
        id: `e${i}`,
        label: `Ligne ${String(i).padStart(5, '0')}`,
        kind: i % 2 === 0 ? 'Pair' : 'Impair',
        properties: { alpha: `a${i}`, beta: `b${i}`, gamma: `g${i}`, ne: '1987-11-19', instant: '1987-11-18T23:00:00.000Z', moment: '2024-03-05T14:30:00Z' },
      });
    }
    await s.withReferentialBase(ref, async (base) => {
      await base.ensureCollection(d.IMPORTED_ELEMENTS);
      await writeRows(base as never, { elements: [elements as never], links: [[]] }, {});
      await s.setReferentialCounts(ref, { elements: elements.length, links: 0 });
    });
    return ref;
  }, count);
}

const storedSettings = (page: Page, id: string) =>
  page.evaluate(async (ref) => {
    const s = await import('/src/db/storageSelect.ts');
    const l = await import('/src/db/lakeTableDoc.ts');
    return s.withReferentialBase(ref, (base) => l.readTableDoc(base));
  }, id);

async function open(page: Page, count = 300) {
  await setupCleanEnvironment(page);
  await createTestDossier(page, 'Enquête');
  const id = await seed(page, count);
  await page.goto(`/datalake/${id}`);
  await expect(page.getByTestId('datalake-row').first()).toBeVisible();
  return id;
}

const headers = (page: Page) => page.getByTestId('datalake-head');

test('rows load as the view nears the bottom, the marker follows, the page size and the way back to the top', async ({ page }) => {
  const id = await open(page, 300);
  const range = page.getByTestId('datalake-range');
  const table = page.getByTestId('datalake-table');
  const scroller = page.getByTestId('datalake-scroller');
  await expect(range).toHaveText(/^Page 1 \/ 3 · rows 1–\d+$/);
  await expect(table).toHaveAttribute('data-known', '100');
  // Near the bottom of the first chunk: the second is read
  await scroller.evaluate((el) => { el.scrollTop = 1500; });
  await expect(table).toHaveAttribute('data-known', /^(200|300)$/);
  await expect(range).toHaveText(/^Page 1 \/ 3 · rows \d+–\d+$/);
  await expect.poll(async () => { await scroller.evaluate((el) => { el.scrollTop = el.scrollHeight; }); return range.textContent(); }).toMatch(/^Page 3 \/ 3 · rows \d+–300$/);
  // Back to the top
  await page.getByTestId('datalake-top').click();
  await expect(range).toHaveText(/^Page 1 \/ 3 · rows 1–/);
  await expect(page.getByTestId('datalake-row').first()).toContainText('Ligne 00000');
  // A page size of 250: one chunk of 250, two pages
  await page.getByTestId('datalake-page-size').selectOption('250');
  await expect(table).toHaveAttribute('data-known', '250');
  await expect(range).toHaveText(/^Page 1 \/ 2 /);
  await expect.poll(async () => (await storedSettings(page, id))?.pageSize).toBe(250);
});

test('a long list keeps a bounded number of rows and reads them again when scrolled back to', async ({ page }) => {
  await open(page, COUNT);
  const table = page.getByTestId('datalake-table');
  const scroller = page.getByTestId('datalake-scroller');
  const range = page.getByTestId('datalake-range');
  await page.getByTestId('datalake-page-size').selectOption('250');
  await expect(table).toHaveAttribute('data-known', '250');
  let peak = 0;
  await expect.poll(async () => {
    await scroller.evaluate((el) => { el.scrollTop = el.scrollHeight; });
    peak = Math.max(peak, Number(await table.getAttribute('data-loaded')));
    return table.getAttribute('data-known');
  }, { timeout: 60_000 }).toBe(String(COUNT));
  expect(peak).toBeLessThanOrEqual(3000);
  expect(Number(await table.getAttribute('data-loaded'))).toBeLessThanOrEqual(3000);
  await expect(range).toHaveText(/rows [\d,]+–4,200$/);
  // The first rows were dropped: back to the top they are read again from their cursor
  await page.getByTestId('datalake-top').click();
  await expect(page.getByTestId('datalake-row').first()).toContainText('Ligne 00000');
  await expect(range).toHaveText(/^Page 1 \/ 17 · rows 1–/);
});

test('hidden columns, their order and their widths are kept in the base of the DataLake', async ({ page, browserName }) => {
  const id = await open(page, 60);
  const names = () => headers(page).allTextContents();
  await expect.poll(names).toEqual(expect.arrayContaining(['Label', 'Tag', 'alpha', 'beta', 'gamma']));

  // Hide a column
  await page.getByTestId('datalake-columns').click();
  await page.getByTestId('datalake-columns-menu').locator('label', { hasText: /^gamma$/ }).getByRole('checkbox').uncheck();
  await expect(headers(page).filter({ hasText: 'gamma' })).toHaveCount(0);
  await page.keyboard.press('Escape');

  // Reorder: alpha dropped on beta's place; resize beta
  const before = (await names()).indexOf('alpha');
  await headers(page).filter({ hasText: /^alpha$/ }).locator('div[draggable="true"]').dragTo(headers(page).filter({ hasText: /^beta$/ }));
  await expect.poll(async () => (await names()).indexOf('alpha')).toBeGreaterThan(before);
  // WebKit keeps the button pressed after a dragTo: the next press would be a chorded move, not a pointerdown
  if (browserName === 'webkit') {
    await page.mouse.down();
    await page.mouse.up();
  }
  const beta = headers(page).filter({ hasText: /^beta$/ });
  const w0 = (await beta.boundingBox())!.width;
  const edge = beta.getByTestId('datalake-resize');
  const box = (await edge.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 + 80, box.y + box.height / 2, { steps: 5 });
  await page.mouse.up();
  await expect.poll(async () => (await beta.boundingBox())!.width).toBeGreaterThan(w0 + 60);
  const w1 = (await beta.boundingBox())!.width;

  // Written to the base, encrypted with it, and the statistics left as they are
  await expect.poll(async () => (await storedSettings(page, id))?.hidden).toEqual(['gamma']);
  const stored = await storedSettings(page, id);
  expect(stored!.widths['beta']).toBeGreaterThan(w0 + 60);
  expect(await page.evaluate(() => Object.keys(localStorage).some((k) => localStorage.getItem(k)?.includes('gamma')))).toBe(false);
  const orderBefore = await names();

  await page.reload();
  await expect(page.getByTestId('datalake-row').first()).toBeVisible();
  await expect.poll(names).toEqual(orderBefore);
  await expect(headers(page).filter({ hasText: 'gamma' })).toHaveCount(0);
  expect(Math.abs((await headers(page).filter({ hasText: /^beta$/ }).boundingBox())!.width - w1)).toBeLessThan(2);

  // Double-click on the edge: back to the width that fits
  await headers(page).filter({ hasText: /^beta$/ }).getByTestId('datalake-resize').dblclick();
  await expect.poll(async () => (await headers(page).filter({ hasText: /^beta$/ }).boundingBox())!.width).toBeLessThan(w1 - 40);
  await expect.poll(async () => (await storedSettings(page, id))?.widths['beta']).toBeUndefined();

  // The page size is kept too
  await page.getByTestId('datalake-page-size').selectOption('500');
  await expect.poll(async () => (await storedSettings(page, id))?.pageSize).toBe(500);
  await page.reload();
  await expect(page.getByTestId('datalake-page-size')).toHaveValue('500');
});

test('dates: an instant in local time, a date-only value as it is, the raw value in the title', async ({ page }) => {
  await open(page, 20);
  const row = page.getByTestId('datalake-row').first();
  const order = await headers(page).allTextContents();
  const at = (name: string) => row.locator('td').nth(order.indexOf(name));
  // 1987-11-18T23:00Z is midnight in Paris: the date alone
  await expect(at('instant')).toHaveText('11/19/1987');
  await expect(at('instant')).toHaveAttribute('title', '1987-11-18T23:00:00.000Z');
  await expect(at('ne')).toHaveText('11/19/1987');
  await expect(at('ne')).toHaveAttribute('title', '1987-11-19');
  await expect(at('moment')).toContainText('03/05/2024');
  await expect(at('moment')).toContainText('15:30');
  await expect(at('alpha')).toHaveText('a0');
});

test('columns move and resize from the keyboard', async ({ page }) => {
  await open(page, 60);
  const names = () => headers(page).allTextContents();
  await expect.poll(names).toEqual(expect.arrayContaining(['alpha', 'beta']));
  const at = (await names()).indexOf('beta');

  // Move a column up from the menu
  await page.getByTestId('datalake-columns').click();
  await page.getByTestId('datalake-columns-menu').locator('li', { hasText: /^beta$/ }).getByTestId('datalake-column-up').click();
  await expect.poll(async () => (await names()).indexOf('beta')).toBe(at - 1);
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('datalake-columns-menu')).toHaveCount(0);
  await expect(page.getByTestId('datalake-columns')).toBeFocused();

  // Alt + arrow on a focused header
  await headers(page).filter({ hasText: /^beta$/ }).locator('div[draggable="true"]').focus();
  await page.keyboard.press('Alt+ArrowRight');
  await expect.poll(async () => (await names()).indexOf('beta')).toBe(at);

  // Arrows on the edge resize, Enter fits again
  const beta = headers(page).filter({ hasText: /^beta$/ });
  const w0 = (await beta.boundingBox())!.width;
  await beta.getByTestId('datalake-resize').focus();
  for (let i = 0; i < 4; i++) await page.keyboard.press('Shift+ArrowRight');
  await expect.poll(async () => (await beta.boundingBox())!.width).toBeGreaterThan(w0 + 150);
  await page.keyboard.press('Enter');
  await expect.poll(async () => Math.abs((await beta.boundingBox())!.width - w0)).toBeLessThan(2);
});
