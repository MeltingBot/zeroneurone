import { test, expect } from '@playwright/test';
import { setupCleanEnvironment } from './fixtures/test-utils';

/**
 * A big CSV (read from its bytes, never as one text) with a delimiter the
 * detection does not know: chosen in the mapping, the file is read again
 * from its bytes, and its columns appear; the pipe of a big file is detected.
 */
test('a big CSV: the pipe detected, another delimiter chosen reads the file again from its bytes', async ({ page }) => {
  test.setTimeout(120_000);
  await setupCleanEnvironment(page);
  const big = (sep: string) => {
    const rows = [`appelant${sep}appele${sep}commune`];
    for (let i = 0; i < 40_000; i++) rows.push(`06${String(i).padStart(8, '0')}${sep}07${String(i * 7).padStart(8, '0')}${sep}Commune ${i % 50}`);
    return rows.join('\n');
  };
  const openMapping = async (name: string, content: string) => {
    await page.click('[data-testid="import-button"]');
    await page.locator('[data-testid="import-file-input"]').setInputFiles({ name, mimeType: 'text/csv', buffer: Buffer.from(content, 'utf-8') });
    const modal = page.locator('[data-testid="json-mapping-modal"]');
    await expect(modal).toBeVisible({ timeout: 60_000 });
    return modal;
  };

  // Over a megabyte: read from its bytes; a pipe detected
  let modal = await openMapping('pipe.csv', big('|'));
  await expect(modal.getByTestId('json-mapping-raw-folded')).toBeVisible();
  await expect(modal.locator('[data-testid="json-mapping-delimiter"] option[value="auto"]')).toHaveText(/\|/);
  await expect(modal.locator('[data-testid="json-mapping-target-appele"]')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(modal).toBeHidden();

  // A character of one's own: the file read again from its bytes, its columns there
  modal = await openMapping('diese.csv', big('#'));
  await expect(modal.locator('[data-testid="json-mapping-target-appele"]')).toHaveCount(0);
  await modal.locator('[data-testid="json-mapping-delimiter"]').selectOption('custom');
  // Typed: under WebKit, fill's input event sometimes does not reach React's onChange (cause not
  // established); keys typed and text inserted as a paste always do
  await modal.locator('[data-testid="json-mapping-delimiter-custom"]').pressSequentially('#');
  await expect(modal.locator('[data-testid="json-mapping-target-appele"]')).toBeVisible({ timeout: 30_000 });
  await expect(modal.locator('[data-testid="json-mapping-target-commune"]')).toBeVisible();
});

test('a CSV past the canvas: its mapping shown before it is counted, the count in place once read, every row imported', async ({ page }) => {
  test.setTimeout(240_000);
  await setupCleanEnvironment(page);
  const n = 150_000;
  // No column ZN reads natively: the mapping opens
  const rows = ['appelant;appele;commune'];
  for (let i = 0; i < n; i++) rows.push(`06${String(i).padStart(8, '0')};07${String(i * 7).padStart(8, '0')};Commune ${i % 50}`);
  await page.click('[data-testid="import-button"]');
  await page.locator('[data-testid="import-file-input"]').setInputFiles({ name: 'gros.csv', mimeType: 'text/csv', buffer: Buffer.from(rows.join('\n'), 'utf-8') });
  const modal = page.locator('[data-testid="json-mapping-modal"]');
  await expect(modal).toBeVisible({ timeout: 60_000 });
  // Counted: the file's size, not what was seen to open it
  await expect(modal).toContainText(/150[\s,. ]?000 record/, { timeout: 60_000 });
  await modal.locator('[data-testid="json-mapping-import"]').click();
  // The time left, shown with the progress: a dash until the pace is known, then m:ss
  await expect(page.locator('[data-testid="json-mapping-mass-remaining"]')).toHaveText(/^(–|\d+:\d\d)$/);
  // The window keeps its size while the text and the time change
  const heights = new Set<number>();
  const texts = new Set<string>();
  for (;;) {
    const seen = await page.evaluate(() => {
      const box = document.querySelector('[data-testid="json-mapping-mass-running"] [role="dialog"]');
      if (!box) return null;
      return { h: Math.round(box.getBoundingClientRect().height), text: document.querySelector('[data-testid="json-mapping-mass-progress"]')?.textContent ?? '' };
    });
    if (seen === null) break;
    heights.add(seen.h);
    texts.add(seen.text);
    await page.waitForTimeout(100);
  }
  expect(texts.size).toBeGreaterThan(1);
  expect(heights.size).toBe(1);
  await expect(modal).toBeHidden({ timeout: 180_000 });
  const docs = await page.evaluate(async () => {
    const id = location.pathname.split('/dossier/')[1]!.split('/')[0]!;
    const [{ withExistingDossierBase }, d] = await Promise.all([import('/src/db/storageSelect.ts'), import('/src/db/importedData.ts')]);
    return withExistingDossierBase(id as never, async (base) => (await base.stats()).collections[d.IMPORTED_ELEMENTS]?.docs ?? 0);
  });
  expect(docs).toBe(n);
});

test('a mass import cancelled: the time left stops at once', async ({ page }) => {
  test.setTimeout(240_000);
  await setupCleanEnvironment(page);
  const n = 400_000;
  const rows = ['appelant;appele;commune'];
  for (let i = 0; i < n; i++) rows.push(`06${String(i).padStart(8, '0')};07${String(i * 7).padStart(8, '0')};Commune ${i % 50}`);
  await page.click('[data-testid="import-button"]');
  await page.locator('[data-testid="import-file-input"]').setInputFiles({ name: 'gros.csv', mimeType: 'text/csv', buffer: Buffer.from(rows.join('\n'), 'utf-8') });
  const modal = page.locator('[data-testid="json-mapping-modal"]');
  await expect(modal).toBeVisible({ timeout: 60_000 });
  await modal.locator('[data-testid="json-mapping-import"]').click();
  const remaining = page.getByTestId('json-mapping-mass-remaining');
  // The pace known: a time shown
  await expect(remaining).toHaveText(/^\d+:\d\d$/, { timeout: 60_000 });
  await page.getByTestId('json-mapping-mass-cancel').click();
  await expect(remaining).toHaveText('–');
  // It stays stopped while the import ends its batch
  for (let k = 0; k < 10; k++) {
    const text = await page.evaluate(() => document.querySelector('[data-testid="json-mapping-mass-remaining"]')?.textContent ?? null);
    if (text === null) break;
    expect(text).toBe('–');
    await page.waitForTimeout(200);
  }
  await expect(page.getByTestId('json-mapping-mass-running')).toHaveCount(0, { timeout: 60_000 });
});
