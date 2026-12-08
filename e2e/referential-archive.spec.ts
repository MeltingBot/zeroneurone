import { test, expect, type Page } from '@playwright/test';
import JSZip from 'jszip';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setupCleanEnvironment, createTestDossier, goToHomePage } from './fixtures/test-utils';

/**
 * A referential exported, deleted and imported back (step 6 of docs/datalake-commun-v1.md, §6, §11): its
 * archive names it, so that it comes back under its id and the dossiers' copies find it again; one of
 * this id here is replaced only when confirmed; a deletion names the dossiers using it and is refused
 * while another tab holds it; its archive is refused into a dossier. A dossier's ZIP names its
 * referentials: imported where one is missing, it says so; its copies, once the referential is back,
 * are signalled only where they differ.
 */

const CSV = 'nom,ville\nAlpha,Paris\nBeta,Lyon\nGamma,Nantes\n';

/** The app's own module (the dev server serves an edited one with `?t=…`), in the page. */
const LOADED = `(file) => performance.getEntriesByType('resource').map((e) => e.name).find((n) => new URL(n).pathname === file) ?? file`;

/** The registry: each referential's id, name and rows in its base; the copies' entries of each dossier. */
const registry = (p: Page) =>
  p.evaluate(async (LOADED) => {
    const loaded = eval(LOADED) as (f: string) => string;
    const s = (await import(/* @vite-ignore */ loaded('/src/db/storageSelect.ts'))) as typeof import('../src/db/storageSelect');
    const d = (await import(/* @vite-ignore */ loaded('/src/db/importedData.ts'))) as typeof import('../src/db/importedData');
    const { storageDb } = (await import(/* @vite-ignore */ loaded('/src/db/storageDatabase.ts'))) as typeof import('../src/db/storageDatabase');
    const refs = await s.listReferentials();
    const out = [];
    for (const r of refs) {
      const rows = await s.withReferentialBase(r.id, async (base) => (await base.stats()).collections[d.IMPORTED_ELEMENTS]?.docs ?? 0);
      out.push({ id: r.id, name: r.name, rows });
    }
    const copies = (await storageDb.referentialCopies.toArray()).map((c) => c.alignedAt);
    return { refs: out, copies };
  }, LOADED);

/** A row of the only referential, by its `nom`: its id. */
const rowId = (p: Page, nom: string) =>
  p.evaluate(async ({ nom, LOADED }) => {
    const loaded = eval(LOADED) as (f: string) => string;
    const s = (await import(/* @vite-ignore */ loaded('/src/db/storageSelect.ts'))) as typeof import('../src/db/storageSelect');
    const d = (await import(/* @vite-ignore */ loaded('/src/db/importedData.ts'))) as typeof import('../src/db/importedData');
    const [ref] = await s.listReferentials();
    const page = await s.withReferentialBase(ref.id, (base) => base.scan(d.IMPORTED_ELEMENTS, { limit: 100 }));
    return { ref: ref.id, id: page.docs.find((x) => x.id.endsWith(nom))!.id };
  }, { nom, LOADED });

async function download(page: Page, click: () => Promise<void>) {
  const [file] = await Promise.all([page.waitForEvent('download'), click()]);
  const path = join(mkdtempSync(join(tmpdir(), 'zn-')), file.suggestedFilename());
  await file.saveAs(path);
  return { name: file.suggestedFilename(), path };
}

/** The referentials window, from the dossiers list. */
async function referentials(page: Page) {
  await goToHomePage(page);
  await page.locator('[data-testid="view-dossiers-link"]').click();
  await page.getByTestId('referentials-button').click();
  await expect(page.getByTestId('referentials-modal')).toBeVisible();
}

/** The referential « Sociétés » made from its CSV, `nom` its rows' id. */
async function makeReferential(page: Page) {
  await referentials(page);
  const chooser = page.waitForEvent('filechooser');
  await page.getByTestId('referential-name').fill('Sociétés');
  await page.getByTestId('referential-file').click();
  await (await chooser).setFiles({ name: 'societes.csv', mimeType: 'text/csv', buffer: Buffer.from(CSV) });
  await page.locator('[data-testid="json-mapping-modal"]').getByTestId('json-mapping-target-nom').selectOption('id');
  await page.getByTestId('json-mapping-import').click();
  await expect(page.getByTestId('referential-row')).toHaveCount(1);
}

/** The referential shown in the matrix of the open dossier, the rows `names` copied into the graph. */
async function copyRows(p: Page, names: string[]) {
  await p.getByTestId('tab-datalake').click();
  await p.getByTestId('datalake-menu-referential').click();
  await p.evaluate(async (LOADED) => {
    const loaded = eval(LOADED) as (f: string) => string;
    const { useViewStore } = (await import(/* @vite-ignore */ loaded('/src/stores/viewStore.ts'))) as typeof import('../src/stores/viewStore');
    useViewStore.getState().setDisplayMode('matrix');
  }, LOADED);
  const table = p.getByTestId('datalake-matrix');
  for (const name of names) await table.getByTestId('datalake-row').filter({ hasText: name }).getByTestId('datalake-check').check();
  await p.getByTestId('datalake-add').click();
  for (const name of names) await expect(table.getByTestId('datalake-row').filter({ hasText: name }).getByTestId('datalake-carried')).toHaveCount(1);
}

/** The referential exported from its window: plain, or encrypted with `password`. */
async function exportReferential(page: Page, password?: string) {
  await page.getByTestId('referential-row').getByTestId('referential-export').click();
  const modal = page.getByTestId('referential-export-modal');
  if (password) {
    await modal.getByTestId('referential-export-encrypted').check();
    await modal.getByTestId('referential-export-password').fill(password);
    await modal.getByTestId('referential-export-password-confirm').fill(password);
  } else await modal.getByTestId('referential-export-plain').check();
  return download(page, () => page.getByTestId('referential-export-go').click());
}

const importArchive = (page: Page, path: string) => page.getByTestId('referential-import-file').setInputFiles(path);

test('a referential exported, deleted, imported back under its id, replaced on confirmation, refused into a dossier', async ({ page, context }) => {
  test.setTimeout(180_000);
  await setupCleanEnvironment(page);
  await createTestDossier(page, 'Enquête A');
  const urlA = page.url();
  await makeReferential(page);
  await page.goto(urlA);
  await page.waitForLoadState('networkidle');
  await copyRows(page, ['Beta']);
  const made = await registry(page);
  expect(made.refs).toEqual([{ id: expect.any(String), name: 'Sociétés', rows: 3 }]);
  const id = made.refs[0]!.id;

  // Exported: its marker names it; encrypted, a .znzip
  await referentials(page);
  const plain = await exportReferential(page);
  expect(plain.name).toMatch(/^Soci_t_s_referential_.*\.zip$/);
  const zip = await JSZip.loadAsync(readFileSync(plain.path));
  expect(JSON.parse(await zip.file('datalake.json')!.async('string'))).toMatchObject({ name: 'Sociétés', kind: 'referential', referentialId: id });
  expect(zip.file('dossier.json')).toBeNull();
  const locked = await exportReferential(page, 'secret-1');
  expect(locked.name).toMatch(/\.znzip$/);

  // Its archive into a dossier: refused, the dossier left without DataLake
  await page.goto(urlA);
  await page.waitForLoadState('networkidle');
  await page.getByTitle('Import', { exact: true }).click();
  const into = page.getByRole('dialog', { name: 'Import into dossier' });
  await into.locator('input[type="file"]').setInputFiles(plain.path);
  await expect(into.getByText(/shared DataLake's archive/)).toBeVisible();
  await into.getByRole('button', { name: 'Close' }).first().click().catch(() => {});

  // Deleted while another tab holds it: refused, nothing deleted
  const other = await context.newPage();
  await other.goto('/');
  await other.waitForLoadState('networkidle');
  expect((await registry(other)).refs).toHaveLength(1); // the base opened, held by this tab
  await referentials(page);
  await page.getByTestId('referential-row').getByTestId('referential-delete').click();
  await expect(page.getByTestId('referential-delete-uses')).toContainText('Enquête A: 1 copy');
  await page.getByTestId('confirm-delete').click();
  await expect(page.getByTestId('toast').filter({ hasText: 'open in another tab' })).toBeVisible();
  expect((await registry(page)).refs).toEqual([{ id, name: 'Sociétés', rows: 3 }]);
  await other.close();

  // Deleted alone: gone, the copy left in A's graph
  await referentials(page);
  await page.getByTestId('referential-row').getByTestId('referential-delete').click();
  await page.getByTestId('confirm-delete').click();
  // The list back once the deletion is done
  await expect(page.getByTestId('referentials-modal')).toBeVisible();
  await expect(page.getByTestId('referential-row')).toHaveCount(0);
  expect(await registry(page)).toEqual({ refs: [], copies: [] });

  // Imported back: the same id, its rows
  await importArchive(page, plain.path);
  await expect(page.getByTestId('referential-row')).toHaveCount(1);
  await expect(page.getByTestId('referential-row').locator('td').nth(1)).toHaveText('3');
  expect((await registry(page)).refs).toEqual([{ id, name: 'Sociétés', rows: 3 }]);
  // A's copy finds it again: its entry at A's opening, checked and aligned
  await page.goto(urlA);
  await page.waitForLoadState('networkidle');
  await expect.poll(async () => (await registry(page)).copies).toEqual([expect.any(Number)]);
  expect((await registry(page)).copies[0]).toBeGreaterThan(0);

  // Its archive again: the one here named; cancelled, nothing changes
  await referentials(page);
  await importArchive(page, plain.path);
  await expect(page.getByRole('dialog', { name: 'Replace the shared DataLake' })).toContainText('Sociétés');
  await page.getByRole('dialog', { name: 'Replace the shared DataLake' }).getByRole('button', { name: 'Cancel' }).click();
  expect((await registry(page)).refs).toEqual([{ id, name: 'Sociétés', rows: 3 }]);

  // The encrypted one: a wrong password said, the right one opens it; replaced on confirmation
  await referentials(page);
  await importArchive(page, locked.path);
  await page.getByTestId('referential-import-password').fill('wrong');
  await page.getByTestId('referential-import-unlock').click();
  await expect(page.getByText('Wrong password')).toBeVisible();
  await page.getByTestId('referential-import-password').fill('secret-1');
  await page.getByTestId('referential-import-unlock').click();
  await page.getByRole('dialog', { name: 'Replace the shared DataLake' }).getByTestId('confirm-delete').click();
  await expect(page.getByTestId('referentials-modal')).toBeVisible();
  await expect(page.getByTestId('referential-row')).toHaveCount(1);
  expect(await registry(page)).toEqual({ refs: [{ id, name: 'Sociétés', rows: 3 }], copies: [0] });
});

test('a dossier\'s ZIP names its referentials: a missing one said, its copies signalled only where they differ', async ({ page }) => {
  test.setTimeout(180_000);
  await setupCleanEnvironment(page);
  await createTestDossier(page, 'Enquête A');
  const urlA = page.url();
  await makeReferential(page);
  await page.goto(urlA);
  await page.waitForLoadState('networkidle');
  await copyRows(page, ['Alpha', 'Beta']);
  const { ref } = await rowId(page, 'Beta');

  // The dossier's ZIP: the referential named, not included
  await page.getByTitle('Export', { exact: true }).first().click();
  const dialog = page.getByRole('dialog', { name: 'Export' });
  await dialog.getByRole('button', { name: 'Backup' }).click();
  await dialog.getByText('ZIP (complete)', { exact: true }).click();
  const dossierZip = await download(page, () => dialog.getByRole('button', { name: 'Export', exact: true }).click());
  const json = JSON.parse(await (await JSZip.loadAsync(readFileSync(dossierZip.path))).file('dossier.json')!.async('string'));
  expect(json.referentials).toEqual([{ id: ref, name: 'Sociétés' }]);

  // The referential exported, then deleted
  await referentials(page);
  const archive = await exportReferential(page);
  await page.getByTestId('referential-row').getByTestId('referential-delete').click();
  await page.getByTestId('confirm-delete').click();
  // The list back once the deletion is done
  await expect(page.getByTestId('referentials-modal')).toBeVisible();
  await expect(page.getByTestId('referential-row')).toHaveCount(0);

  // The dossier imported where its referential is missing: said, by its name
  await goToHomePage(page);
  await page.click('[data-testid="import-button"]');
  await page.locator('[data-testid="import-file-input"]').setInputFiles(dossierZip.path);
  await expect(page.getByText('Shared DataLake missing from this browser: Sociétés')).toBeVisible();
  await page.waitForURL(/\/dossier\//, { timeout: 30_000 });
  const urlC = page.url();
  expect(urlC).not.toBe(urlA);

  // The referential back, Beta corrected since (out of any dossier)
  await referentials(page);
  await importArchive(page, archive.path);
  await expect(page.getByTestId('referential-row')).toHaveCount(1);
  const beta = await rowId(page, 'Beta');
  expect(beta.ref).toBe(ref);
  await page.evaluate(async ({ ref, id, LOADED }) => {
    const loaded = eval(LOADED) as (f: string) => string;
    const h = (await import(/* @vite-ignore */ loaded('/src/services/dataLakeEditHistory.ts'))) as typeof import('../src/services/dataLakeEditHistory');
    await h.saveElementEdit(`ref:${ref}`, id, new Map([['label', 'Beta SA']]), false);
  }, { ref, id: beta.id, LOADED });

  // The imported dossier opened: its copies found, Beta's only signalled
  await page.goto(urlC);
  await page.waitForLoadState('networkidle');
  const signal = page.getByTestId('toast').filter({ has: page.getByTestId('toast-action') });
  await expect(signal).toHaveCount(1);
  await signal.getByTestId('toast-action').click();
  const rows = page.getByTestId('referential-align-modal').getByTestId('referential-align-row');
  await expect(rows).toHaveCount(1);
  await expect(rows).toContainText('Beta SA');
});
