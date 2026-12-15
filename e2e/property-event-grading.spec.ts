import { test, expect, type Page } from '@playwright/test';
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { setupCleanEnvironment, waitForAppLoad, openImportedDossier } from './fixtures/test-utils';

declare global {
  interface Window {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    __znImport(path: string): Promise<any>;
  }
}

/**
 * Optional grading of a property and an event, through the badge at the end of
 * their row: kept across a reload (it lives in the Y.Doc), shown next to them
 * in the synthesis report and kept by a ZeroNeurone archive.
 */

/** A dossier with one element: a "Phone" property and a "Meeting" event, ungraded */
async function openDossier(page: Page, evaluationModel?: string) {
  // Import an app module as the app loaded it (a reused dev server adds `?t=`)
  await page.addInitScript(() => {
    window.__znImport = (path: string) => {
      const loaded = performance.getEntriesByType('resource').map((e) => e.name)
        .filter((name) => new URL(name).pathname === path);
      // Absolute: WebKit resolves a path imported from an init script against no page
      return import(/* @vite-ignore */ loaded.length > 0 ? loaded[loaded.length - 1] : new URL(path, location.href).href);
    };
  });
  await setupCleanEnvironment(page);
  await waitForAppLoad(page);
  const now = new Date().toISOString();
  const file = join(mkdtempSync(join(tmpdir(), 'zn-')), 'grading.json');
  writeFileSync(file, JSON.stringify({
    version: '1.0.0',
    ...(evaluationModel ? { dossier: { name: 'grading', evaluationModel } } : {}),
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
  await openImportedDossier(page);
  await page.waitForSelector('.react-flow__node');
}

async function openSections(page: Page) {
  await page.locator('.react-flow__node').first().click();
  await page.getByRole('button', { name: /^(Properties|Propriétés)/i }).first().click();
  await page.getByRole('button', { name: /^(Events|Événements)/i }).first().click();
}

async function expectBadges(page: Page, phone: string, meeting: string) {
  await expect(page.getByRole('button', { name: / - Phone$/ })).toHaveText(phone);
  await expect(page.getByRole('button', { name: / - Meeting$/ })).toHaveText(meeting);
}

/** HTML synthesis with the detailed sheets, where events are listed */
async function synthesisHtml(page: Page) {
  await page.keyboard.press('Escape');
  await page.getByTitle('Summary', { exact: true }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('checkbox', { name: 'Detailed sheets' }).check();
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    dialog.getByRole('button', { name: 'HTML' }).click(),
  ]);
  return readFileSync((await download.path())!).toString('utf8');
}

test('a confidence graded through the badge survives a reload, the synthesis and an archive', async ({ page }) => {
  test.setTimeout(120_000);
  await openDossier(page);

  const grade = async (row: RegExp, value: string) => {
    await page.getByRole('button', { name: row }).click();
    await page.getByTestId('grading-confidence').fill(value);
    await page.getByTestId('grading-confidence').press('Enter');
  };
  await openSections(page);
  await grade(/ - Phone$/, '70');
  await grade(/ - Meeting$/, '40');
  await expectBadges(page, '70%', '40%');

  await page.reload();
  await page.waitForSelector('.react-flow__node');
  await openSections(page);
  await expectBadges(page, '70%', '40%');

  const html = await synthesisHtml(page);
  expect(html).toMatch(/0600000000\s*<span[^>]*>\(70%\)<\/span>/);
  expect(html).toContain('(40%)');

  const reimported = await page.evaluate(async () => {
    const { useDossierStore } = await window.__znImport('/src/stores/dossierStore.ts');
    const { exportService } = await window.__znImport('/src/services/exportService.ts');
    const { importService } = await window.__znImport('/src/services/importService.ts');
    const { db } = await window.__znImport('/src/db/database.ts');
    const { currentDossier, elements, links } = useDossierStore.getState();
    const blob = await exportService.exportToZip(currentDossier, elements, links, []);
    const id = crypto.randomUUID();
    const now = new Date();
    await db.dossiers.add({ id, name: 'copy', description: '', createdAt: now, updatedAt: now });
    await importService.importFromZip(new File([blob], 'grading.zip'), id);
    // The elements of a dossier are in its NeuroneDB base, not in Dexie's elements table
    const { storage } = await window.__znImport('/src/db/storage.ts');
    const [el] = await storage().dossier(id).elements.all();
    return { property: el?.properties[0]?.confidence, event: el?.events[0]?.confidence };
  });
  expect(reimported).toEqual({ property: 70, event: 40 });
});

test('a Europol grading picked in the badge survives a reload and reaches the synthesis', async ({ page }) => {
  test.setTimeout(120_000);
  await openDossier(page, 'europol');

  const grade = async (row: RegExp, source: string, info: string) => {
    await page.getByRole('button', { name: row }).click();
    const popover = page.getByTestId('grading-popover');
    await popover.getByLabel('Source reliability').selectOption(source);
    await popover.getByLabel('Information accuracy').selectOption(info);
    await page.keyboard.press('Escape');
  };
  await openSections(page);
  await grade(/ - Phone$/, 'B', '2');
  await grade(/ - Meeting$/, 'A', '3');
  await expectBadges(page, 'B2', 'A3');

  await page.reload();
  await page.waitForSelector('.react-flow__node');
  await openSections(page);
  await expectBadges(page, 'B2', 'A3');

  const html = await synthesisHtml(page);
  expect(html).toMatch(/0600000000\s*<span[^>]*>\(B2\)<\/span>/);
  expect(html).toContain('(A3)');
});
