import { test, expect, type Page } from './fixtures/test';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import JSZip from 'jszip';
import { setupCleanEnvironment, createTestDossier, goToHomePage, openImportedDossier } from './fixtures/test-utils';

/**
 * The DataLake apart from the dossier ZIP: left out of the ZIP unless its box
 * is checked, exported on its own (blocked while « Redact » is checked), read
 * back into the open dossier without placement, refused into a dossier that
 * already has one, and into a new dossier from the home page.
 */

const idOf = (page: Page) => page.url().split('/dossier/')[1]?.split(/[?#/]/)[0] ?? '';

/** A DataLake of 1500 sites and 300 dated calls in the open dossier. */
async function fillDataLake(page: Page, dossierId: string) {
  await page.evaluate(async (dossierId) => {
    const [{ withDossierBase }, d, { dossierMassChanged }] = await Promise.all([
      import('/src/db/storageSelect.ts'), import('/src/db/importedData.ts'), import('/src/hooks/useDossierMass.ts'),
    ]);
    await withDossierBase(dossierId as never, async (base) => {
      await base.ensureCollection(d.IMPORTED_ELEMENTS);
      await base.ensurePointIndex(d.IMPORTED_ELEMENTS, d.CANVAS_INDEX, { x: 'position.x', y: 'position.y' });
      await base.putMany(d.IMPORTED_ELEMENTS, Array.from({ length: 1500 }, (_, i) => ({ id: `m${i}`, label: `Site ${i}`, position: { x: (i % 50) * 100, y: Math.floor(i / 50) * 100 } })) as never);
      await base.ensureCollection(d.IMPORTED_LINKS, { edges: d.IMPORTED_EDGES } as never);
      await base.putMany(d.IMPORTED_LINKS, Array.from({ length: 300 }, (_, i) => ({ id: `c${i}`, fromId: `m${i}`, toId: `m${i + 1}`, at: Date.UTC(1965, 0, 1) + i * 60_000 })) as never);
    });
    dossierMassChanged(dossierId);
  }, dossierId);
}

async function massOf(page: Page, dossierId: string) {
  return page.evaluate(async (dossierId) => {
    const [{ withExistingDossierBase }, { massSize }] = await Promise.all([import('/src/db/storageSelect.ts'), import('/src/services/massView.ts')]);
    return withExistingDossierBase(dossierId as never, (base) => massSize(base));
  }, dossierId);
}

async function openExport(page: Page) {
  await page.getByTitle('Export', { exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Export' });
  await dialog.getByRole('button', { name: 'Backup' }).click();
  return dialog;
}

async function download(page: Page, click: () => Promise<void>) {
  const [file] = await Promise.all([page.waitForEvent('download'), click()]);
  // Saved under its own name: the import goes by the extension
  const path = join(mkdtempSync(join(tmpdir(), 'zn-')), file.suggestedFilename());
  await file.saveAs(path);
  return { name: file.suggestedFilename(), path };
}

test('the DataLake travels apart from the dossier ZIP', async ({ page }) => {
  test.setTimeout(120_000);
  await setupCleanEnvironment(page);
  await createTestDossier(page, 'Source');
  const source = idOf(page);
  await fillDataLake(page, source);

  // The dossier ZIP: no DataLake unless its box is checked
  let dialog = await openExport(page);
  await dialog.getByText('ZIP (complete)', { exact: true }).click();
  const box = dialog.getByLabel('Include the DataLake', { exact: true });
  await expect(box).not.toBeChecked();
  if (process.env.ZN_SHOTS) await dialog.screenshot({ path: `${process.env.ZN_SHOTS}/export-zip.png` });
  const zip = await download(page, () => dialog.getByRole('button', { name: 'Export', exact: true }).click());
  // The fingerprint shown after the export: closed
  await page.keyboard.press('Escape');
  const graph = await JSZip.loadAsync(readFileSync(zip.path));
  expect(graph.file('dossier.json')).not.toBeNull();
  expect(graph.file('imported/manifest.json')).toBeNull();

  // The DataLake alone: blocked while « Redact » is checked
  dialog = await openExport(page);
  await dialog.getByRole('radiogroup', { name: 'Backup' }).getByText('DataLake', { exact: true }).click();
  await dialog.getByLabel('Redact').check();
  await expect(dialog.getByTestId('export-datalake-redacted')).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Export', exact: true })).toBeDisabled();
  if (process.env.ZN_SHOTS) await dialog.screenshot({ path: `${process.env.ZN_SHOTS}/export-datalake-redacted.png` });
  await dialog.getByLabel('Redact').uncheck();
  const lake = await download(page, () => dialog.getByRole('button', { name: 'Export', exact: true }).click());
  expect(lake.name).toMatch(/^Source_datalake_.*\.zip$/);
  const archive = await JSZip.loadAsync(readFileSync(lake.path));
  expect(archive.file('datalake.json')).not.toBeNull();
  expect(archive.file('dossier.json')).toBeNull();
  expect(archive.file('imported/manifest.json')).not.toBeNull();

  // Into another open dossier: no placement, the DataLake shown at once
  await goToHomePage(page);
  await createTestDossier(page, 'Cible');
  const target = idOf(page);
  await page.getByTitle('Import', { exact: true }).click();
  const modal = page.getByRole('dialog', { name: 'Import into dossier' });
  await modal.locator('input[type="file"]').setInputFiles(lake.path);
  await expect(modal).toHaveCount(0);
  await expect.poll(() => massOf(page, target)).toMatchObject({ elements: 1500, links: 300 });

  // Again into the same dossier: refused, the DataLake as it was
  await page.getByTitle('Import', { exact: true }).click();
  await modal.locator('input[type="file"]').setInputFiles(lake.path);
  await expect(modal.getByText('This dossier already has a DataLake')).toBeVisible();
  expect(await massOf(page, target)).toMatchObject({ elements: 1500, links: 300 });

  // From the home page: a new dossier holding the DataLake
  await goToHomePage(page);
  await page.click('[data-testid="import-button"]');
  await page.locator('[data-testid="import-file-input"]').setInputFiles(lake.path);
  await openImportedDossier(page);
  await page.waitForURL(/\/dossier\//, { timeout: 30_000 });
  const fresh = idOf(page);
  expect(fresh).not.toBe(source);
  expect(fresh).not.toBe(target);
  await expect.poll(() => massOf(page, fresh)).toMatchObject({ elements: 1500, links: 300 });
});

test('the dossier ZIP takes its DataLake and its fingerprints by their own boxes', async ({ page }) => {
  test.setTimeout(120_000);
  await setupCleanEnvironment(page);
  await createTestDossier(page, 'Source');
  await fillDataLake(page, idOf(page));
  const exportZip = async (withDataLake: boolean, withSums: boolean) => {
    const dialog = await openExport(page);
    await dialog.getByText('ZIP (complete)', { exact: true }).click();
    await dialog.getByLabel('Include the DataLake', { exact: true }).setChecked(withDataLake);
    await dialog.getByLabel('Include the SHA fingerprint').setChecked(withSums);
    const zip = await download(page, () => dialog.getByRole('button', { name: 'Export', exact: true }).click());
    await page.keyboard.press('Escape');
    return JSZip.loadAsync(readFileSync(zip.path));
  };

  // Both: the DataLake in the archive, and the fingerprints cover its files
  let archive = await exportZip(true, true);
  expect(archive.file('imported/manifest.json')).not.toBeNull();
  const sums = await archive.file('SHA256SUMS')!.async('string');
  expect(sums).toMatch(/ {2}dossier\.json$/m);
  expect(sums).toMatch(/ {2}imported\/manifest\.json$/m);

  // The DataLake without the fingerprints, then the fingerprints without the DataLake
  archive = await exportZip(true, false);
  expect(archive.file('imported/manifest.json')).not.toBeNull();
  expect(archive.file('SHA256SUMS')).toBeNull();
  archive = await exportZip(false, true);
  expect(archive.file('imported/manifest.json')).toBeNull();
  expect(archive.file('SHA256SUMS')).not.toBeNull();
});

test('the open dossier import stays blocked while a DataLake loads, and Cancel leaves none', async ({ page }) => {
  test.setTimeout(180_000);
  await setupCleanEnvironment(page);
  await createTestDossier(page, 'Source');
  const source = idOf(page);
  await fillDataLake(page, source);

  // Its archive, with 400 000 sites in place of 1500: long enough to load
  const exported = await page.evaluate(async (dossierId) => {
    const [{ withExistingDossierBase }, { exportDataLake }] = await Promise.all([import('/src/db/storageSelect.ts'), import('/src/services/dataLakeArchive.ts')]);
    const blob = await withExistingDossierBase(dossierId as never, (base) => exportDataLake(base as never, 'Source'));
    const bytes = new Uint8Array(await blob!.arrayBuffer());
    let text = '';
    for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return btoa(text);
  }, source);
  const archive = await JSZip.loadAsync(Buffer.from(exported, 'base64'));
  const manifest = JSON.parse(await archive.file('imported/manifest.json')!.async('string'));
  const sites = manifest.collections.find((c: { name: string }) => c.name === 'importedElements');
  for (const file of sites.files) archive.remove(file);
  const lines = Array.from({ length: 400_000 }, (_, i) => JSON.stringify({ id: `m${i}`, label: `Site ${i}`, position: { x: (i % 600) * 100, y: Math.floor(i / 600) * 100 } })).join('\n');
  sites.files = ['imported/importedElements/0001.ndjson.gz'];
  sites.docs = 400_000;
  archive.file(sites.files[0], gzipSync(lines), { binary: true });
  archive.file('imported/manifest.json', JSON.stringify(manifest));
  const path = join(mkdtempSync(join(tmpdir(), 'zn-')), 'Source_datalake_big.zip');
  writeFileSync(path, await archive.generateAsync({ type: 'nodebuffer', compression: 'STORE' }));

  await goToHomePage(page);
  await createTestDossier(page, 'Cible');
  const target = idOf(page);
  await page.getByTitle('Import', { exact: true }).click();
  const modal = page.getByRole('dialog', { name: 'Import into dossier' });
  await modal.locator('input[type="file"]').setInputFiles(path);

  // Blocked: no close, no Escape, no other zone; the progress and Cancel only
  const running = modal.getByTestId('import-running');
  await expect(running).toBeVisible();
  await expect(running.getByTestId('import-progress')).toContainText('DataLake');
  await expect(modal.getByRole('button', { name: 'Close' })).toBeDisabled();
  await page.keyboard.press('Escape');
  await expect(modal).toBeVisible();
  await expect(modal.getByTestId('import-drop-zone')).toHaveCount(0);
  if (process.env.ZN_SHOTS) await modal.screenshot({ path: `${process.env.ZN_SHOTS}/import-datalake-running.png` });

  await running.getByRole('button', { name: 'Cancel' }).click();
  await expect(running).toHaveCount(0, { timeout: 60_000 });
  await expect(modal.getByTestId('import-drop-zone')).toBeVisible();
  expect(await massOf(page, target)).toBeNull();
});
