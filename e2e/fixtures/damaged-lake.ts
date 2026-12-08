import { expect, type Page } from '@playwright/test';
import { setupCleanEnvironment, createTestDossier, createElementOnCanvas, navigateHomeViaBackButton, waitForDossierBaseClosed } from './test-utils';

/**
 * A dossier whose base opens but a data block of its DataLake is damaged (CORRUPT on its reads), for
 * the e2e of its recovery (docs/corrupt-recuperation-v1.md §7.5).
 */

/** Rows long enough to fill several data blocks: only the first one damaged, the others read */
export const N = 2000;

/** The dossier, its DataLake damaged (first block of `role` in each segment), opened again in a new session. */
export async function openDamagedLake(
  page: Page,
  {
    role = 'bodyBytes',
    at = 'first',
    prepare,
  }: {
    role?: 'bodyBytes' | 'docBytes';
    /** The block damaged: the first one, or one in the middle of the file (the first rows still read) */
    at?: 'first' | 'middle';
    /** Done in the dossier, its DataLake still whole, before it closes and is damaged */
    prepare?: () => Promise<void>;
  } = {},
): Promise<{ dossierId: string; escaped: string[] }> {
  const escaped: string[] = [];
  page.on('pageerror', (err) => escaped.push(err.message));
  await setupCleanEnvironment(page);
  await createTestDossier(page, 'Abîmé');
  await createElementOnCanvas(page, 300, 250);
  // The mirror is written by the safety resync (500 ms after a local edit)
  await page.waitForTimeout(1500);
  const dossierId = page.url().split('/dossier/')[1]?.split(/[?#/]/)[0] ?? '';
  await page.evaluate(async ({ dossierId, n }) => {
    const [{ withDossierBase }, d] = await Promise.all([import('/src/db/storageSelect.ts'), import('/src/db/importedData.ts')]);
    await withDossierBase(dossierId as never, async (base) => {
      await base.ensureCollection(d.IMPORTED_ELEMENTS);
      await base.putMany(d.IMPORTED_ELEMENTS, Array.from({ length: n }, (_, i) => ({ id: `m${i}`, label: `Site ${i}`, note: Array.from(crypto.getRandomValues(new Uint8Array(100)), (x) => x.toString(16).padStart(2, '0')).join(''), position: { x: i * 10, y: 0 } })) as never);
      await base.flush();
    });
  }, { dossierId, n: N });
  await prepare?.();
  await navigateHomeViaBackButton(page);
  await waitForDossierBaseClosed(page, dossierId);
  // The first block of the rows' bodies (bodyBytes, or their ids: docBytes) of each DataLake segment damaged: the base opens, the rows of that block do not read
  const damage = () =>
    page.evaluate(async ({ dossierId, role, at }) => {
      const root = await navigator.storage.getDirectory();
      const dir = await (await root.getDirectoryHandle('neuronedb')).getDirectoryHandle(`zn-${dossierId}`);
      const read = async (name: string) => new Uint8Array(await (await (await dir.getFileHandle(name)).getFile()).arrayBuffer());
      const files = new Set<string>();
      for (const slot of ['manifest-0', 'manifest-1']) {
        const raw = await read(slot).catch(() => null);
        if (raw === null) continue;
        const headerLen = new DataView(raw.buffer).getUint32(4, true);
        const body = JSON.parse(new TextDecoder().decode(raw.subarray(8 + headerLen, raw.length - 32))) as { collections: Record<string, { segments: { files: Record<string, string> }[] }> };
        for (const seg of body.collections.importedElements?.segments ?? []) files.add(seg.files[role]!);
      }
      let n = 0;
      try {
        for (const name of files) {
          const bytes = await read(name).catch(() => null);
          if (bytes === null) continue; // a segment of the older generation, gone since
          bytes[at === 'first' ? 20 : bytes.length >> 1] ^= 0xff;
          const out = await (await dir.getFileHandle(name)).createWritable();
          await out.write(bytes);
          await out.close();
          n++;
        }
      } catch (err) {
        if ((err as Error).name === 'NoModificationAllowedError') return -1; // still taken
        throw err;
      }
      return n;
    }, { dossierId, role, at });
  await expect.poll(damage, { timeout: 30_000 }).toBeGreaterThan(0);
  // A new session: the DataLake's size read again from the base
  await page.reload();
  await page.locator('[data-testid="view-dossiers-link"]').click().catch(() => {});
  await page.locator(`[data-testid="dossier-card-${dossierId}"]`).click();
  await page.locator('.react-flow__pane').waitFor({ state: 'visible', timeout: 30_000 });
  return { dossierId, escaped };
}

/** The DataLake shown: its reads refused, the panel says so and offers the recovery */
export async function showDamagedLake(page: Page) {
  await page.getByTestId('tab-datalake').click({ timeout: 30_000 });
  await expect(page.getByTestId('imported-corrupt')).toBeVisible({ timeout: 30_000 });
}

/** The damaged DataLake opened, shown, its recovery started from its panel */
export async function damagedLake(page: Page, beforeRecover?: (dossierId: string) => Promise<void>, role: 'bodyBytes' | 'docBytes' = 'bodyBytes'): Promise<{ dossierId: string; escaped: string[] }> {
  const { dossierId, escaped } = await openDamagedLake(page, { role });
  await showDamagedLake(page);
  if (process.env.ZN_SHOTS) await page.screenshot({ path: `${process.env.ZN_SHOTS}/recovery-open-panel.png` });
  await beforeRecover?.(dossierId);
  await page.getByTestId('lake-recover').click();
  return { dossierId, escaped };
}

export const bases = (page: Page) =>
  page.evaluate(async () => {
    const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle('neuronedb');
    const names: string[] = [];
    for await (const [name] of dir as unknown as AsyncIterable<[string, FileSystemHandle]>) names.push(name);
    return names.sort();
  });

export const graphElements = (page: Page) => page.evaluate(async () => (await import('/src/stores/dossierStore.ts')).useDossierStore.getState().elements.length);
