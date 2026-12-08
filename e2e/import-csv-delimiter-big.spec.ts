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
  await modal.locator('[data-testid="json-mapping-delimiter-custom"]').fill('#');
  await expect(modal.locator('[data-testid="json-mapping-target-appele"]')).toBeVisible({ timeout: 30_000 });
  await expect(modal.locator('[data-testid="json-mapping-target-commune"]')).toBeVisible();
});
