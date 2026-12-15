import { test, expect } from '@playwright/test';
import { setupCleanEnvironment, waitForAppLoad } from './fixtures/test-utils';

/**
 * The move of the dossiers from before to NeuroneDB, when the storage left would not hold it: said before the
 * agreement, the move refused, the dossier left in the former storage as it was.
 */
test('a move the storage left cannot hold is refused before the agreement', async ({ page }) => {
  await setupCleanEnvironment(page);
  await page.evaluate(async () => {
    localStorage.removeItem('zn:storage:moveConsent');
    const { db } = await import('/src/db/database.ts');
    const id = crypto.randomUUID();
    const now = new Date();
    await db.dossiers.add({ id, name: 'Ancien', description: '', createdAt: now, updatedAt: now } as never);
    await db.elements.add({
      id: crypto.randomUUID(), dossierId: id, label: 'Élément', notes: '', tags: [], properties: [], confidence: null,
      source: '', date: null, dateRange: null, position: { x: 0, y: 0 }, isPositionLocked: false, geo: null, events: [],
      visual: { color: '#ffffff', borderColor: '#333333', shape: 'rectangle', size: 'medium', icon: null, image: null },
      assetIds: [], parentGroupId: null, isGroup: false, isAnnotation: false, childIds: [], createdAt: now, updatedAt: now,
    } as never);
  });
  // A nearly full storage: 10 MiB left
  // On the prototype: WebKit runs the script before the page's own navigator.storage, a change to the instance is lost
  await page.addInitScript(() => {
    const estimate = StorageManager.prototype.estimate;
    StorageManager.prototype.estimate = async function (this: StorageManager) {
      const real = await estimate.call(this);
      return { ...real, quota: (real.usage ?? 0) + 10 * 2 ** 20 };
    };
  });
  await page.reload();
  await waitForAppLoad(page);

  await expect(page.getByTestId('storage-move')).toBeVisible();
  const room = page.getByTestId('storage-move-room');
  await expect(room).toHaveAttribute('data-no-room', 'true');
  await expect(room).toContainText(/10 MB|10 Mo/);
  await expect(page.getByTestId('storage-move-confirm')).toBeDisabled();
  expect(await page.evaluate(async () => {
    const { db } = await import('/src/db/database.ts');
    return db.elements.count();
  })).toBe(1);
});
