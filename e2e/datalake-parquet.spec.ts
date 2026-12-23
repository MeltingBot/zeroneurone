import { test, expect, type Page } from './fixtures/test';
import { mkdtempSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import JSZip from 'jszip';
import { parquetReadObjects } from 'hyparquet';
import { BlobReader, BlobWriter, ZipReader } from '@zip.js/zip.js';
import { setupCleanEnvironment, createTestDossier } from './fixtures/test-utils';

/**
 * The DataLake exported as Parquet from the export window (Data): a ZIP
 * holding elements.parquet and links.parquet, read back here: every row, its
 * fixed columns and one column per property; offered only when the dossier
 * has a DataLake, never redacted; its progress bar moving while the DataLake
 * is read. Encrypted, a standard ZIP in AES-256 (opened outside ZN), not a
 * .znzip.
 */

const idOf = (page: Page) => page.url().split('/dossier/')[1]?.split(/[?#/]/)[0] ?? '';

async function fillDataLake(page: Page, dossierId: string) {
  await page.evaluate(async (dossierId) => {
    const [{ withDossierBase }, d, { dossierMassChanged }] = await Promise.all([
      import('/src/db/storageSelect.ts'), import('/src/db/importedData.ts'), import('/src/hooks/useDossierMass.ts'),
    ]);
    await withDossierBase(dossierId as never, async (base) => {
      await base.ensureCollection(d.IMPORTED_ELEMENTS);
      await base.ensurePointIndex(d.IMPORTED_ELEMENTS, d.CANVAS_INDEX, { x: 'position.x', y: 'position.y' });
      await base.putMany(d.IMPORTED_ELEMENTS, Array.from({ length: 1500 }, (_, i) => ({
        id: `m${i}`, label: `Site ${i}`, kind: 'Site', position: { x: (i % 50) * 100, y: Math.floor(i / 50) * 100 },
        geo: { lat: 45 + i / 1000, lng: 4 }, properties: { ville: ['Lyon', 'Lille'][i % 2], hauteur: i % 40 },
      })) as never);
      await base.ensureCollection(d.IMPORTED_LINKS, { edges: d.IMPORTED_EDGES } as never);
      await base.putMany(d.IMPORTED_LINKS, Array.from({ length: 300 }, (_, i) => ({ id: `c${i}`, fromId: `m${i}`, toId: `m${i + 1}`, at: Date.UTC(2024, 0, 1) + i * 60_000, properties: { durée: i } })) as never);
    });
    dossierMassChanged(dossierId);
  }, dossierId);
}

const fileOf = (bytes: Uint8Array) => ({ byteLength: bytes.byteLength, slice: async (s: number, e?: number) => bytes.slice(s, e).buffer as ArrayBuffer });

test('the DataLake as Parquet: its elements and links, one column per property', async ({ page }) => {
  test.setTimeout(120_000);
  await setupCleanEnvironment(page);
  await createTestDossier(page, 'Sites');
  await fillDataLake(page, idOf(page));

  await page.getByTitle('Export', { exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Export' });
  await dialog.getByRole('button', { name: 'Data' }).click();
  await dialog.getByText('DataLake (Parquet)', { exact: true }).click();
  // Never redacted: blocked while « Redact » is checked
  await dialog.getByLabel('Redact').check();
  await expect(dialog.getByTestId('export-datalake-redacted')).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Export', exact: true })).toBeDisabled();
  await dialog.getByLabel('Redact').uncheck();

  // The progress window's text and bar, noted as they change
  await page.evaluate(() => {
    const seen: string[] = [];
    (window as unknown as { __bar: string[] }).__bar = seen;
    new MutationObserver(() => {
      const modal = document.querySelector('[data-testid="export-progress-modal"]');
      const bar = modal?.querySelector('[data-testid="export-progress-bar"]');
      if (!modal || !bar) return;
      const note = `${modal.querySelector('p')?.textContent ?? ''}|${bar.getAttribute('aria-valuenow')}`;
      if (seen.at(-1) !== note) seen.push(note);
    }).observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ['aria-valuenow'] });
  });
  const [file] = await Promise.all([page.waitForEvent('download'), dialog.getByRole('button', { name: 'Export', exact: true }).click()]);
  // While the DataLake was read: its share shown, in the text and on the bar
  const notes = await page.evaluate(() => (window as unknown as { __bar: string[] }).__bar);
  const reading = notes.map((n) => /^DataLake: (\d+)%\|(\d+)$/.exec(n)).filter((m) => m !== null).map((m) => [Number(m![1]), Number(m![2])]);
  expect(reading.some(([text, bar]) => text > 0 && text < 100 && text === bar)).toBe(true);
  // Going up, never back, while it is read
  expect(reading.every(([v], i) => i === 0 || v! >= reading[i - 1]![0]!)).toBe(true);
  expect(file.suggestedFilename()).toMatch(/^Sites_datalake_parquet_.*\.zip$/);
  const path = join(mkdtempSync(join(tmpdir(), 'zn-')), file.suggestedFilename());
  await file.saveAs(path);
  const zip = await JSZip.loadAsync(readFileSync(path));

  const elements = await parquetReadObjects({ file: fileOf(await zip.file('elements.parquet')!.async('uint8array')) });
  expect(elements).toHaveLength(1500);
  const site7 = elements.find((r) => r.id === 'm7')!;
  expect(site7).toMatchObject({ label: 'Site 7', tag: 'Site', ville: 'Lille', hauteur: 7, lng: 4 });
  expect(site7.lat).toBeCloseTo(45.007, 6);

  const links = await parquetReadObjects({ file: fileOf(await zip.file('links.parquet')!.async('uint8array')) });
  expect(links).toHaveLength(300);
  expect(links.find((r) => r.id === 'c3')).toMatchObject({ from: 'm3', to: 'm4', durée: 3 });

  // Encrypted: a standard ZIP in AES-256 (opened by 7-Zip…), not a .znzip, read with its password
  await page.getByTitle('Export', { exact: true }).click();
  await dialog.getByRole('button', { name: 'Data' }).click();
  await dialog.getByText('DataLake (Parquet)', { exact: true }).click();
  await dialog.getByRole('checkbox', { name: /Encrypt with a password/ }).check();
  await dialog.locator('input[aria-label="Password"]').fill('s3cret');
  await dialog.locator('input[aria-label="Confirm password"]').fill('s3cret');
  const [aes] = await Promise.all([page.waitForEvent('download'), dialog.getByRole('button', { name: 'Export', exact: true }).click()]);
  expect(aes.suggestedFilename()).toMatch(/^Sites_datalake_parquet_.*\.zip$/);
  const aesPath = join(mkdtempSync(join(tmpdir(), 'zn-')), aes.suggestedFilename());
  await aes.saveAs(aesPath);
  const reader = new ZipReader(new BlobReader(new Blob([readFileSync(aesPath)])), { useWebWorkers: false, password: 's3cret' });
  const entry = (await reader.getEntries()).find((e) => e.filename === 'elements.parquet')!;
  expect(entry.encrypted).toBe(true);
  const bytes = new Uint8Array(await (await entry.getData!(new BlobWriter())).arrayBuffer());
  await reader.close();
  expect(await parquetReadObjects({ file: fileOf(bytes) })).toHaveLength(1500);
});
