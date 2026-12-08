import { test, expect } from '@playwright/test';
import { setupCleanEnvironment, createTestDossier, createElementOnCanvas, navigateHomeViaBackButton, getElementCount, waitForDossierBaseClosed } from './fixtures/test-utils';

/**
 * Recovery of a dossier whose base cannot be read (CORRUPT): only the Bloom filters of its DataLake
 * segments damaged, so that the base no longer opens while every row is still readable. From the
 * "unreadable" screen, the analyst asks for the recovery, reads the report (every DataLake row back,
 * against the count kept at the last closing), keeps it: the dossier opens with its graph and its
 * DataLake, on its other base name, the raw copy of the broken base kept.
 */

const UNREADABLE = /cannot be read on this device|illisibles sur cet appareil/;

test('a dossier whose DataLake base is damaged: recovered, kept, opened again with every row', async ({ page }) => {
  test.setTimeout(150_000);
  const escaped: string[] = [];
  page.on('pageerror', (err) => escaped.push(err.message));
  await setupCleanEnvironment(page);
  await createTestDossier(page, 'Récupéré');
  await createElementOnCanvas(page, 300, 250);
  await createElementOnCanvas(page, 500, 300);
  // The mirror is written by the safety resync (500 ms after a local edit)
  await page.waitForTimeout(1500);
  const dossierId = page.url().split('/dossier/')[1]?.split(/[?#/]/)[0] ?? '';

  // A tab and a saved query: kept in the base, nothing rebuilds them
  await page.evaluate(async () => {
    const { useDossierStore } = await import('/src/stores/dossierStore.ts');
    const { useTabStore } = await import('/src/stores/tabStore.ts');
    const { storage } = await import('/src/db/storage.ts');
    const id = useDossierStore.getState().currentDossier!.id;
    await useTabStore.getState().createTab(id, 'Piste');
    const now = new Date();
    await storage().insertByDossier({ savedQueries: [{ id: crypto.randomUUID(), dossierId: id, name: 'Ma requête', query: 'label = "A"', createdAt: now, updatedAt: now }] as never });
  });
  // A DataLake, then the journal emptied into segments
  await page.evaluate(async (dossierId) => {
    const [{ withDossierBase }, d] = await Promise.all([import('/src/db/storageSelect.ts'), import('/src/db/importedData.ts')]);
    await withDossierBase(dossierId as never, async (base) => {
      await base.ensureCollection(d.IMPORTED_ELEMENTS);
      await base.putMany(d.IMPORTED_ELEMENTS, Array.from({ length: 300 }, (_, i) => ({ id: `m${i}`, label: `Site ${i}`, position: { x: i, y: 0 } })) as never);
      await base.flush();
    });
  }, dossierId);
  await navigateHomeViaBackButton(page); // its base closes, its counts kept (300 DataLake rows)
  await waitForDossierBaseClosed(page, dossierId);

  // The Bloom filter of each DataLake segment, as the manifest lists them (plaintext: [NDBM][header
  // length][header][JSON][SHA-256]), damaged. The files stay taken until the base closes: tried again.
  const damage = () =>
    page.evaluate(async (dossierId) => {
      const root = await navigator.storage.getDirectory();
      const dir = await (await root.getDirectoryHandle('neuronedb')).getDirectoryHandle(`zn-${dossierId}`);
      const read = async (name: string) => new Uint8Array(await (await (await dir.getFileHandle(name)).getFile()).arrayBuffer());
      const blooms = new Set<string>();
      for (const slot of ['manifest-0', 'manifest-1']) {
        const raw = await read(slot).catch(() => null);
        if (raw === null) continue;
        const headerLen = new DataView(raw.buffer).getUint32(4, true);
        const body = JSON.parse(new TextDecoder().decode(raw.subarray(8 + headerLen, raw.length - 32))) as { collections: Record<string, { segments: { files: { bloom: string } }[] }> };
        for (const seg of body.collections.importedElements?.segments ?? []) blooms.add(seg.files.bloom);
      }
      let n = 0;
      try {
        for (const name of blooms) {
          const bytes = await read(name).catch(() => null);
          if (bytes === null) continue; // a segment of the older generation, gone since
          bytes[0] ^= 0xff;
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
    }, dossierId);
  await expect.poll(damage, { timeout: 30_000 }).toBeGreaterThan(0);

  // Opened: unreadable, the recovery offered
  const card = page.locator(`[data-testid="dossier-card-${dossierId}"]`);
  await card.click();
  await expect(page.getByText(UNREADABLE)).toBeVisible({ timeout: 30_000 });
  await page.getByTestId('recovery-start').click();
  const report = page.getByTestId('recovery-report');
  await expect(report).toBeVisible({ timeout: 60_000 });
  await expect(report).toContainText(/300 (of|sur) 300/);
  await expect(report).not.toContainText(/Unreadable rows|Lignes illisibles/);
  await expect(report).toContainText(/(Saved queries recovered|Requêtes enregistrées récupérées)\s?: 1/);
  if (process.env.ZN_SHOTS) await page.screenshot({ path: `${process.env.ZN_SHOTS}/recovery-report.png` });

  // Kept: the dossier opens, with its elements and its DataLake
  await page.getByTestId('recovery-keep').click();
  await page.locator('.react-flow__pane').waitFor({ state: 'visible', timeout: 30_000 });
  await expect(page.getByText('Piste', { exact: true })).toBeVisible({ timeout: 15_000 }); // its tabs read again, without reopening
  // Its tabs read, the first one is active (as at any opening): every element shown under "All"
  await page.getByRole('button', { name: 'All', exact: true }).click();
  await expect.poll(() => getElementCount(page), { timeout: 15_000 }).toBe(2);
  const lake = await page.evaluate(async (id) => {
    const [{ withExistingDossierBase }, d] = await Promise.all([import('/src/db/storageSelect.ts'), import('/src/db/importedData.ts')]);
    return withExistingDossierBase(id as never, async (base) => (await base.stats()).collections[d.IMPORTED_ELEMENTS]?.docs ?? 0);
  }, dossierId);
  expect(lake).toBe(300);

  // On its other base name; the broken base gone, its raw copy kept
  const bases = await page.evaluate(async () => {
    const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle('neuronedb');
    const names: string[] = [];
    for await (const [name] of dir as unknown as AsyncIterable<[string, FileSystemHandle]>) names.push(name);
    return names.sort();
  });
  expect(bases).toEqual([`zn-${dossierId}-b`, `zn-${dossierId}-cassee`]);
  expect(escaped).toEqual([]);
});
