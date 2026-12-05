import { test, expect } from '@playwright/test';
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { setupCleanEnvironment, waitForAppLoad } from './fixtures/test-utils';

/**
 * Optional grading of a property and an event, through the badge at the end of
 * their row: kept across a reload (it lives in the Y.Doc) and shown next to
 * them in the synthesis report.
 */
test('a property and an event graded through their badge survive a reload and reach the synthesis', async ({ page }) => {
  test.setTimeout(120_000);
  await setupCleanEnvironment(page);
  await waitForAppLoad(page);
  const now = new Date().toISOString();
  const file = join(mkdtempSync(join(tmpdir(), 'zn-')), 'grading.json');
  writeFileSync(file, JSON.stringify({
    version: '1.0.0',
    elements: [{
      id: 'a', label: 'Alice', notes: '', tags: [],
      properties: [{ key: 'Phone', value: '0600000000', type: 'text' }],
      confidence: null, source: '', date: null, dateRange: null, position: { x: 0, y: 0 }, isPositionLocked: false,
      geo: null, assetIds: [], parentGroupId: null, isGroup: false, isAnnotation: false, childIds: [],
      events: [{ id: 'ev1', date: '2026-01-02T10:00:00.000Z', label: 'Meeting' }],
      visual: { color: '#93c5fd', borderColor: '#a8a29e', shape: 'rectangle', size: 'medium', icon: null, image: null },
      createdAt: now, updatedAt: now,
    }],
    links: [],
  }));
  await page.click('[data-testid="import-button"]');
  await page.setInputFiles('input[type="file"]', file);
  await page.waitForSelector('.react-flow__node');

  const grade = async (rowName: RegExp, value: string) => {
    await page.getByRole('button', { name: rowName }).click();
    await page.getByTestId('grading-confidence').fill(value);
    await page.getByTestId('grading-confidence').press('Enter');
  };
  const openSections = async () => {
    await page.locator('.react-flow__node').first().click();
    await page.getByRole('button', { name: /^(Properties|Propriétés)/i }).first().click();
    await page.getByRole('button', { name: /^(Events|Événements)/i }).first().click();
  };

  await openSections();
  await grade(/ - Phone$/, '70');
  await grade(/ - Meeting$/, '40');
  await expect(page.getByRole('button', { name: / - Phone$/ })).toHaveText('70%');
  await expect(page.getByRole('button', { name: / - Meeting$/ })).toHaveText('40%');

  await page.reload();
  await page.waitForSelector('.react-flow__node');
  await openSections();
  await expect(page.getByRole('button', { name: / - Phone$/ })).toHaveText('70%');
  await expect(page.getByRole('button', { name: / - Meeting$/ })).toHaveText('40%');

  await page.keyboard.press('Escape');
  await page.getByTitle('Summary', { exact: true }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('checkbox', { name: 'Detailed sheets' }).check();
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    dialog.getByRole('button', { name: 'HTML' }).click(),
  ]);
  const html = readFileSync((await download.path())!).toString('utf8');
  expect(html).toMatch(/0600000000\s*<span[^>]*>\(70%\)<\/span>/);
  expect(html).toContain('(40%)');
});
