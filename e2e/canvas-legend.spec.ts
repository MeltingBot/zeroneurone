import { test, expect, type Page } from '@playwright/test';
import { writeFileSync, mkdtempSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { setupCleanEnvironment, waitForAppLoad, openImportedDossier } from './fixtures/test-utils';
import { buildLargeDossierJson } from './fixtures/large-dossier';

/** Import a small dossier whose archive carries a legend line */
async function openDossierWithLegend(page: Page) {
  await setupCleanEnvironment(page);
  await waitForAppLoad(page);
  const data = JSON.parse(buildLargeDossierJson(10));
  // Swatch colour absent from the graph, to find it in the exported image
  data.dossier = { options: { showLegend: true }, legend: [{ target: 'element', color: '#0000ff', label: 'Suspect' }] };
  const file = join(mkdtempSync(join(tmpdir(), 'zn-')), 'legend.json');
  writeFileSync(file, JSON.stringify(data));
  await page.click('[data-testid="import-button"]');
  await page.setInputFiles('input[type="file"]', file);
  await openImportedDossier(page);
  await page.waitForSelector('.react-flow__node');
}

async function exportFile(page: Page, format: string) {
  await page.getByTitle('Export', { exact: true }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('button', { name: 'Image' }).click();
  await dialog.getByText(format).click();
  if (format.startsWith('PNG')) await dialog.getByRole('button', { name: '1x', exact: true }).click();
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    dialog.getByRole('button', { name: 'Export', exact: true }).click(),
  ]);
  return readFileSync((await download.path())!);
}

/**
 * Dossier legend: imported with the archive, completed from the visuals in
 * use, kept across a reload, and drawn in the exports while it is shown.
 */
test('dossier legend: import, edit from the visuals in use, exports', async ({ page }) => {
  test.setTimeout(120_000);
  await openDossierWithLegend(page);
  const canvas = page.locator('[data-report-capture="canvas"]');
  await expect(canvas.getByText('Suspect')).toBeVisible();

  // Edited in the dossier detail, opened by the pencil of the box: add a visual in use and give it a meaning
  const section = page.locator('button', { hasText: 'Legend' }).locator('..');
  await canvas.getByTitle('Edit the legend').click();
  await section.getByRole('button', { name: /^Element/ }).first().click();
  const input = section.getByPlaceholder('Meaning').last();
  // Typing in the legend does not reach the canvas shortcuts (view keys, delete)
  const nodes = await page.locator('.react-flow__node').count();
  await input.click();
  await input.pressSequentially('Zone 2x');
  await input.press('Backspace');
  await expect(page.locator('.react-flow__node')).toHaveCount(nodes);
  await expect(input).toHaveValue('Zone 2');
  await input.fill('Witness');
  await input.press('Enter');
  await expect(canvas.getByText('Witness')).toBeVisible();

  // Stored with the dossier
  await page.reload();
  await page.waitForSelector('.react-flow__node');
  await expect(canvas.getByText('Witness')).toBeVisible();

  // Shown: in the SVG; hidden: neither in the SVG nor on the canvas
  const shownSvg = (await exportFile(page, 'SVG (vector)')).toString('utf8');
  expect(shownSvg).toContain('<g id="legend">');
  expect(shownSvg).toContain('Witness');
  await page.keyboard.press('Escape');

  await canvas.getByTitle('Hide legend').click();
  await expect(canvas.getByText('Witness')).toHaveCount(0);
  const hiddenSvg = (await exportFile(page, 'SVG (vector)')).toString('utf8');
  expect(hiddenSvg).not.toContain('id="legend"');
});

/** Pure blue pixels in a PNG (the legend swatch colour) */
const bluePixels = (page: Page, bytes: Buffer) =>
  page.evaluate(async (b64) => {
    const bitmap = await createImageBitmap(await (await fetch(`data:image/png;base64,${b64}`)).blob());
    const canvas = document.createElement('canvas');
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const ctx = canvas.getContext('2d')!;
    ctx.drawImage(bitmap, 0, 0);
    const { data } = ctx.getImageData(0, 0, bitmap.width, bitmap.height);
    let n = 0;
    for (let i = 0; i < data.length; i += 4) if (data[i] < 10 && data[i + 1] < 10 && data[i + 2] > 245) n++;
    return n;
  }, bytes.toString('base64'));

/** PNG export: the legend box is in the image while the option is on, not after */
test('dossier legend is drawn in the PNG export', async ({ page }) => {
  test.setTimeout(120_000);
  await openDossierWithLegend(page);
  const canvas = page.locator('[data-report-capture="canvas"]');
  await expect(canvas.getByText('Suspect')).toBeVisible();
  expect(await bluePixels(page, await exportFile(page, 'PNG (canvas image)'))).toBeGreaterThan(20);
  await page.keyboard.press('Escape');
  await canvas.getByTitle('Hide legend').click();
  await expect(canvas.getByText('Suspect')).toHaveCount(0);
  expect(await bluePixels(page, await exportFile(page, 'PNG (canvas image)'))).toBe(0);
});

/** Synthesis report: the legend is drawn under the graph image, the box is not in the capture */
test('dossier legend is drawn under the graph in the synthesis report', async ({ page }) => {
  test.setTimeout(120_000);
  await openDossierWithLegend(page);
  await expect(page.locator('[data-report-capture="canvas"]').getByText('Suspect')).toBeVisible();
  await page.getByTitle('Summary', { exact: true }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('checkbox', { name: 'Graph capture' }).check();
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    dialog.getByRole('button', { name: 'HTML' }).click(),
  ]);
  const html = readFileSync((await download.path())!).toString('utf8');
  const legend = html.match(/data:image\/svg\+xml;charset=utf-8,([^"]+)/)?.[1];
  expect(decodeURIComponent(legend ?? '')).toContain('Suspect');
  const png = html.match(/data:image\/png;base64,([^"]+)/)![1];
  expect(await bluePixels(page, Buffer.from(png, 'base64'))).toBe(0);
});
