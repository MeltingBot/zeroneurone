import { test, expect } from '@playwright/test';
import { setupCleanEnvironment, createTestDossier, createElementOnCanvas, navigateHomeViaBackButton, getElementCount, waitForDossierBaseClosed } from './fixtures/test-utils';

/**
 * A small dossier's base holds only its journal (no segment before 50 000
 * rows). A write cut short at its end (the journal ending inside the frame
 * that inserts the last element) is dropped by NeuroneDB without an error: the
 * base loses that row silently. The Y.Doc still has it: opening the dossier
 * shows every element and writes the row back into the base, with no error.
 */

test('a journal cut short: the row lost by the base, given back by the Y.Doc on opening', async ({ page }) => {
  test.setTimeout(120_000);
  const escaped: string[] = [];
  page.on('pageerror', (err) => escaped.push(err.message));
  await setupCleanEnvironment(page);
  await createTestDossier(page, 'Journal coupé');
  await createElementOnCanvas(page, 300, 250);
  await createElementOnCanvas(page, 500, 300);
  // The mirror is written by the safety resync (500 ms after a local edit): the last element in later frames
  await page.waitForTimeout(1500);
  await createElementOnCanvas(page, 400, 420);
  await page.waitForTimeout(1500);
  const dossierId = page.url().split('/dossier/')[1]?.split(/[?#/]/)[0] ?? '';
  const lastId = await page.evaluate(async () => {
    const { useDossierStore } = await import('/src/stores/dossierStore.ts');
    const elements = [...useDossierStore.getState().elements].sort((a, b) => +new Date(a.createdAt) - +new Date(b.createdAt));
    return elements[elements.length - 1]!.id;
  });
  await navigateHomeViaBackButton(page); // its base closes
  await waitForDossierBaseClosed(page, dossierId);

  // The journal (plaintext: [length][JSON + CRC-32] frames after an 8-byte header) cut in the middle
  // of the first frame naming the last element. Its files stay taken until the base closes: tried again.
  const cut = () =>
    page.evaluate(async ({ dossierId, lastId }) => {
      const root = await navigator.storage.getDirectory();
      const dir = await (await root.getDirectoryHandle('neuronedb')).getDirectoryHandle(`zn-${dossierId}`);
      try {
        for await (const [, handle] of dir as unknown as AsyncIterable<[string, FileSystemHandle]>) {
          if (handle.kind !== 'file') continue;
          const bytes = new Uint8Array(await (await (handle as FileSystemFileHandle).getFile()).arrayBuffer());
          if (new TextDecoder().decode(bytes.slice(0, 4)) !== 'NDBJ') continue;
          const view = new DataView(bytes.buffer);
          for (let at = 8; at + 4 <= bytes.length; ) {
            const len = view.getUint32(at, true);
            if (len === 0 || at + 4 + len > bytes.length) break;
            if (new TextDecoder().decode(bytes.subarray(at + 4, at + len)).includes(lastId)) {
              const out = await (handle as FileSystemFileHandle).createWritable();
              await out.write(bytes.slice(0, at + 4 + (len >> 1)));
              await out.close();
              return 'cut';
            }
            at += 4 + len;
          }
          return 'not found';
        }
        return 'no journal';
      } catch (err) {
        if ((err as Error).name === 'NoModificationAllowedError') return 'taken';
        throw err;
      }
    }, { dossierId, lastId });
  await expect.poll(cut, { timeout: 30_000 }).toBe('cut');

  // The base, read before the dossier opens: the cut write dropped, no error
  const inBase = () =>
    page.evaluate(async (id) => {
      const { withExistingDossierBase } = await import('/src/db/storageSelect.ts');
      return withExistingDossierBase(id as never, async (base) => (await base.scan('elements', { limit: 100 })).docs.map((d) => d.id));
    }, dossierId);
  const before = await inBase();
  expect(before).toHaveLength(2);
  expect(before).not.toContain(lastId);

  // Opened: the Y.Doc gives every element, and the row goes back into the base
  await page.locator(`[data-testid="dossier-card-${dossierId}"]`).click();
  await page.locator('.react-flow__pane').waitFor({ state: 'visible', timeout: 30_000 });
  await expect.poll(() => getElementCount(page), { timeout: 15_000 }).toBe(3);
  await expect.poll(async () => (await inBase())?.length, { timeout: 15_000 }).toBe(3);
  expect(await inBase()).toContain(lastId);
  expect(escaped).toEqual([]);
});
