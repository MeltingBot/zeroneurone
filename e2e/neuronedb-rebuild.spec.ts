import { test, expect } from '@playwright/test';
import { setupCleanEnvironment, createTestDossier, createElementOnCanvas, navigateHomeViaBackButton, waitForDossierBaseClosed } from './fixtures/test-utils';

/**
 * A dossier whose base has lost both slots of its manifest (CORRUPT): nothing of it can be recovered.
 * From the "unreadable" screen, the recovery fails and says so; the analyst starts again from an empty
 * base: the dossier opens with its graph and its tabs (from its Y.Doc), without its DataLake or its
 * saved queries (kept in the base only), the raw copy of the broken base kept.
 */

const UNREADABLE = /cannot be read on this device|illisibles sur cet appareil/;

test('a dossier whose manifest is lost: recovery fails, an empty base rebuilt from its Y.Doc', async ({ page }) => {
  test.setTimeout(150_000);
  const escaped: string[] = [];
  page.on('pageerror', (err) => escaped.push(err.message));
  await setupCleanEnvironment(page);
  await createTestDossier(page, 'Reconstruit');
  await createElementOnCanvas(page, 300, 250);
  await createElementOnCanvas(page, 500, 300);
  await page.waitForTimeout(1500);
  const dossierId = page.url().split('/dossier/')[1]?.split(/[?#/]/)[0] ?? '';
  await page.evaluate(async () => {
    const { useDossierStore } = await import('/src/stores/dossierStore.ts');
    const { useTabStore } = await import('/src/stores/tabStore.ts');
    const { storage } = await import('/src/db/storage.ts');
    const id = useDossierStore.getState().currentDossier!.id;
    await useTabStore.getState().createTab(id, 'Piste');
    const now = new Date();
    await storage().insertByDossier({ savedQueries: [{ id: crypto.randomUUID(), dossierId: id, name: 'Ma requête', query: 'label = "A"', createdAt: now, updatedAt: now }] as never });
  });
  await page.evaluate(async (dossierId) => {
    const [{ withDossierBase }, d] = await Promise.all([import('/src/db/storageSelect.ts'), import('/src/db/importedData.ts')]);
    await withDossierBase(dossierId as never, async (base) => {
      await base.ensureCollection(d.IMPORTED_ELEMENTS);
      await base.putMany(d.IMPORTED_ELEMENTS, Array.from({ length: 300 }, (_, i) => ({ id: `m${i}`, label: `Site ${i}`, position: { x: i, y: 0 } })) as never);
      await base.flush();
    });
  }, dossierId);
  await navigateHomeViaBackButton(page);
  await waitForDossierBaseClosed(page, dossierId);

  // Both slots of the manifest damaged: retried while the base is still taken
  const damage = () =>
    page.evaluate(async (dossierId) => {
      const dir = await (await (await navigator.storage.getDirectory()).getDirectoryHandle('neuronedb')).getDirectoryHandle(`zn-${dossierId}`);
      let n = 0;
      try {
        for (const slot of ['manifest-0', 'manifest-1']) {
          const handle = await dir.getFileHandle(slot).catch(() => null);
          if (handle === null) continue;
          const bytes = new Uint8Array(await (await handle.getFile()).arrayBuffer());
          bytes[bytes.length - 40] ^= 0xff;
          const out = await handle.createWritable();
          await out.write(bytes);
          await out.close();
          n++;
        }
      } catch (err) {
        if ((err as Error).name === 'NoModificationAllowedError') return -1;
        throw err;
      }
      return n;
    }, dossierId);
  await expect.poll(damage, { timeout: 30_000 }).toBeGreaterThan(0);

  await page.locator(`[data-testid="dossier-card-${dossierId}"]`).click();
  await expect(page.getByText(UNREADABLE).first()).toBeVisible({ timeout: 30_000 });
  await page.getByTestId('recovery-start').click();
  // Nothing to recover: said, and the empty base offered (the Y.Doc holds the graph)
  await expect(page.getByText(/Nothing could be recovered|Rien n'a pu être récupéré/)).toBeVisible({ timeout: 60_000 });
  const empty = page.getByTestId('recovery-empty');
  await expect(empty).toBeVisible({ timeout: 60_000 });
  if (process.env.ZN_SHOTS) await page.screenshot({ path: `${process.env.ZN_SHOTS}/recovery-empty.png` });
  await empty.click();

  await page.locator('.react-flow__pane').waitFor({ state: 'visible', timeout: 30_000 });
  await expect.poll(() => page.evaluate(async () => (await import('/src/stores/dossierStore.ts')).useDossierStore.getState().elements.length), { timeout: 15_000 }).toBe(2);
  await expect(page.getByText('Piste', { exact: true })).toBeVisible({ timeout: 15_000 });
  const inBase = await page.evaluate(async (id) => {
    const [{ withExistingDossierBase }, d, { storage }] = await Promise.all([import('/src/db/storageSelect.ts'), import('/src/db/importedData.ts'), import('/src/db/storage.ts')]);
    const lake = await withExistingDossierBase(id as never, async (base) => (await base.stats()).collections[d.IMPORTED_ELEMENTS]?.docs ?? 0);
    const s = storage().dossier(id as never);
    return { lake, elements: (await s.elements.all()).length, tabs: (await s.canvasTabs.all()).length, queries: (await s.savedQueries.all()).length };
  }, dossierId);
  expect(inBase).toEqual({ lake: 0, elements: 2, tabs: 1, queries: 0 });
  const bases = await page.evaluate(async () => {
    const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle('neuronedb');
    const names: string[] = [];
    for await (const [name] of dir as unknown as AsyncIterable<[string, FileSystemHandle]>) names.push(name);
    return names.sort();
  });
  expect(bases).toEqual([`zn-${dossierId}-b`, `zn-${dossierId}-cassee`]);
  expect(escaped).toEqual([]);
});
