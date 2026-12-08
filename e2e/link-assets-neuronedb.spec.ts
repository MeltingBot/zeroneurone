import { test, expect } from '@playwright/test';
import { createTestDossier, setupCleanEnvironment } from './fixtures/test-utils';

/**
 * Files on links (ZN 2.96) in the NeuroneDB copy: a file attached to a link
 * is kept by the dossier's base (the link's assetIds) and found again after a
 * reload; detached, it leaves the link.
 */

test('a file attached to a link survives a reload, and leaves it once detached', async ({ page }) => {
  test.setTimeout(120_000);
  await setupCleanEnvironment(page);
  await createTestDossier(page, 'Fichiers des liens');

  const linkId = await page.evaluate(async () => {
    const { useDossierStore } = await import('/src/stores/dossierStore.ts');
    const s = useDossierStore.getState();
    const a = await s.createElement('A', { x: 0, y: 0 });
    const b = await s.createElement('B', { x: 300, y: 0 });
    const link = await useDossierStore.getState().createLink(a.id, b.id);
    await useDossierStore.getState().addLinkAsset(link.id, new File(['acte de vente'], 'acte.txt', { type: 'text/plain' }));
    return link.id;
  });
  const state = () => page.evaluate(async (linkId) => {
    const { useDossierStore } = await import('/src/stores/dossierStore.ts');
    const s = useDossierStore.getState();
    const link = s.links.find((l) => l.id === linkId);
    return { assetIds: link?.assetIds ?? [], files: s.assets.map((x) => x.filename) };
  }, linkId);
  await expect.poll(async () => (await state()).assetIds.length).toBe(1);

  // Kept by the base: there again after a reload
  await page.waitForTimeout(1000);
  await page.reload();
  await expect(page.locator('.react-flow')).toBeVisible({ timeout: 30_000 });
  await expect.poll(async () => (await state()).assetIds.length, { timeout: 30_000 }).toBe(1);
  expect((await state()).files).toContain('acte.txt');

  // Detached: the link holds it no more, after a reload too
  const assetId = (await state()).assetIds[0]!;
  await page.evaluate(async ({ linkId, assetId }) => {
    const { useDossierStore } = await import('/src/stores/dossierStore.ts');
    await useDossierStore.getState().removeLinkAsset(linkId, assetId);
  }, { linkId, assetId });
  await expect.poll(async () => (await state()).assetIds.length).toBe(0);
  await page.waitForTimeout(1000);
  await page.reload();
  await expect(page.locator('.react-flow')).toBeVisible({ timeout: 30_000 });
  await expect.poll(async () => (await state()).assetIds.length, { timeout: 30_000 }).toBe(0);
});
