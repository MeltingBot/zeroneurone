import { test, expect } from '@playwright/test';
import { setupCleanEnvironment, createTestDossier, createElementOnCanvas, navigateHomeViaBackButton, waitForDossierBaseClosed } from './fixtures/test-utils';

/**
 * A dossier whose base can no longer be read (CORRUPT): its segments damaged on
 * the disk (one byte of each sealed file flipped, so its check refuses it). ZN
 * opens no canvas and says the base is unreadable, in the analyst's language,
 * with a way back home; nothing of the dossier is deleted, and no error escapes
 * unhandled.
 */

const UNREADABLE = /cannot be read on this device|illisibles sur cet appareil/;

test('a dossier whose base is damaged: unreadable said, no canvas, the dossier kept', async ({ page }) => {
  test.setTimeout(120_000);
  const escaped: string[] = [];
  page.on('pageerror', (err) => escaped.push(err.message));
  await setupCleanEnvironment(page);
  await createTestDossier(page, 'Abîmé');
  await createElementOnCanvas(page, 300, 250);
  await createElementOnCanvas(page, 500, 300);
  // The mirror is written by the safety resync (500 ms after a local edit)
  await page.waitForTimeout(1500);
  const dossierId = page.url().split('/dossier/')[1]?.split(/[?#/]/)[0] ?? '';

  // A DataLake, then the journal emptied into segments: the base has sealed files
  await page.evaluate(async (dossierId) => {
    const [{ withDossierBase }, d] = await Promise.all([import('/src/db/storageSelect.ts'), import('/src/db/importedData.ts')]);
    await withDossierBase(dossierId as never, async (base) => {
      await base.ensureCollection(d.IMPORTED_ELEMENTS);
      await base.putMany(d.IMPORTED_ELEMENTS, Array.from({ length: 300 }, (_, i) => ({ id: `m${i}`, label: `Site ${i}`, position: { x: i, y: 0 } })) as never);
      await base.flush();
    });
  }, dossierId);
  await navigateHomeViaBackButton(page); // its base closes
  await waitForDossierBaseClosed(page, dossierId);

  // Each sealed file (segments and their indexes) damaged once; manifests and journal left. The base
  // closes a moment after: its files stay taken until then, so tried again (each file damaged once).
  const damage = () =>
    page.evaluate(async (dossierId) => {
      const w = window as unknown as { damagedFiles?: Set<string> };
      const done = (w.damagedFiles ??= new Set());
      const root = await navigator.storage.getDirectory();
      const dir = await (await root.getDirectoryHandle('neuronedb')).getDirectoryHandle(`zn-${dossierId}`);
      try {
        for await (const [name, handle] of dir as unknown as AsyncIterable<[string, FileSystemHandle]>) {
          if (handle.kind !== 'file' || done.has(name)) continue;
          const bytes = new Uint8Array(await (await (handle as FileSystemFileHandle).getFile()).arrayBuffer());
          if (new TextDecoder().decode(bytes.slice(-8)) !== 'NDBSEAL3') continue;
          bytes[0] ^= 0xff;
          const out = await (handle as FileSystemFileHandle).createWritable();
          await out.write(bytes);
          await out.close();
          done.add(name);
        }
      } catch (err) {
        if ((err as Error).name === 'NoModificationAllowedError') return -1; // still taken
        throw err;
      }
      return done.size;
    }, dossierId);
  await expect.poll(damage, { timeout: 30_000 }).toBeGreaterThan(0);

  // Opened from its card: unreadable said, no canvas
  const card = page.locator(`[data-testid="dossier-card-${dossierId}"]`);
  await card.click();
  await expect(page.getByText(UNREADABLE)).toBeVisible({ timeout: 30_000 });
  await expect(page.locator('.react-flow__pane')).toHaveCount(0);

  // Back home: the dossier is still listed, still unreadable when opened again
  await page.getByRole('button', { name: /Back to home|Retour à l'accueil/ }).click();
  await expect(card).toHaveCount(1, { timeout: 30_000 });
  await card.click();
  await expect(page.getByText(UNREADABLE)).toBeVisible({ timeout: 30_000 });
  await page.waitForTimeout(1000);
  expect(escaped).toEqual([]);
});
