import { test, expect } from './fixtures/test';
import {
  setupCleanEnvironment,
  createTestDossier,
  createElementOnCanvas,
  getElementCount,
  goToHomePage,
  navigateHomeViaBackButton,
} from './fixtures/test-utils';

/**
 * Each dossier's data lands in its own NeuroneDB base (OPFS), not in the Dexie
 * tables, and comes back after a reload; two tabs on two dossiers work, the
 * same dossier in a second tab is refused clearly, and opened there on demand.
 */

test('elements go to NeuroneDB and survive a reload', async ({ page }) => {
  const warnings: string[] = [];
  page.on('console', (msg) => {
    if (msg.type() === 'warning' && msg.text().includes('NeuroneDB')) warnings.push(msg.text());
  });

  await setupCleanEnvironment(page);
  await createTestDossier(page, 'NeuroneDB');
  await createElementOnCanvas(page, 300, 250);
  await createElementOnCanvas(page, 500, 300);
  expect(await getElementCount(page)).toBe(2);
  // The mirror is written by the safety resync (500 ms after a local edit)
  await page.waitForTimeout(1500);

  const stored = await page.evaluate(async () => {
    const dexieRows = await new Promise<number>((resolve) => {
      const open = indexedDB.open('zeroneurone');
      open.onsuccess = () => {
        const count = open.result.transaction('elements').objectStore('elements').count();
        count.onsuccess = () => {
          resolve(count.result);
          open.result.close();
        };
      };
    });
    const root = await navigator.storage.getDirectory();
    const bases: string[] = [];
    for await (const [name, handle] of root as unknown as AsyncIterable<[string, FileSystemHandle]>) {
      if (handle.kind === 'directory') bases.push(name);
    }
    return { dexieRows, bases };
  });
  expect(warnings).toEqual([]);
  expect(stored.dexieRows).toBe(0);
  expect(JSON.stringify(stored.bases)).toContain('neuronedb');

  // Reload: the dossier card counts its elements from NeuroneDB
  await goToHomePage(page);
  await page.reload();
  await page.locator('[data-testid="view-dossiers-link"]').click();
  await expect(page.locator('[data-testid^="dossier-card-"]').first().getByText(/^2 (element|élément)/)).toBeVisible();
});

test('two tabs on two dossiers both work; the same dossier in a second tab is refused clearly', async ({ page, context }) => {
  test.setTimeout(90_000);
  await setupCleanEnvironment(page);
  await createTestDossier(page, 'Premier');
  await createElementOnCanvas(page, 300, 250);
  const first = page.url();
  await goToHomePage(page);
  await createTestDossier(page, 'Second');
  await createElementOnCanvas(page, 300, 250);
  const second = page.url();

  // Second tab on the first dossier while the first tab keeps the second one open
  const other = await context.newPage();
  await other.goto(first);
  await other.locator('.react-flow__pane').waitFor({ state: 'visible', timeout: 30_000 });
  await createElementOnCanvas(other, 450, 300);
  expect(await getElementCount(other)).toBe(2);
  await createElementOnCanvas(page, 450, 300);
  expect(await getElementCount(page)).toBe(2);

  // A third tab on the second dossier, already open in the first tab: its base is taken
  const third = await context.newPage();
  await third.goto(second);
  await expect(third.getByText(/open in another tab|ouvert dans un autre onglet/)).toBeVisible({ timeout: 30_000 });
  await expect(third.locator('.react-flow__pane')).toHaveCount(0);
});

test('refused in a second tab, the dossier is opened there on demand: the first tab leaves it, its last edit kept', async ({ page, context }) => {
  test.setTimeout(90_000);
  await setupCleanEnvironment(page);
  await createTestDossier(page, 'Repris');
  await createElementOnCanvas(page, 300, 250);
  await createElementOnCanvas(page, 500, 300);
  const url = page.url();

  const other = await context.newPage();
  await other.goto(url);
  await expect(other.getByText(/open in another tab|ouvert dans un autre onglet/)).toBeVisible({ timeout: 30_000 });

  // "Open here": the first tab goes home, its base closed once its writes are done; the second opens it
  await other.getByTestId('dossier-open-here').click();
  await other.locator('.react-flow__pane').waitFor({ state: 'visible', timeout: 30_000 });
  expect(await getElementCount(other)).toBe(2);
  await expect(page.locator('.react-flow__pane')).toHaveCount(0);
  await expect(page.getByText(/Opened in another tab|Ouvert dans un autre onglet/)).toBeVisible();
  await expect(page).toHaveURL(/\/$/);

  // Written in its new tab, kept: read again after a reload
  await createElementOnCanvas(other, 450, 400);
  await other.waitForTimeout(1500);
  await other.reload();
  await other.locator('.react-flow__pane').waitFor({ state: 'visible', timeout: 30_000 });
  expect(await getElementCount(other)).toBe(3);
});

test('the tab holding a dossier keeps it while busy, and lets it go with the text being typed', async ({ page, context }) => {
  test.setTimeout(90_000);
  await setupCleanEnvironment(page);
  await createTestDossier(page, 'Occupé');
  await createElementOnCanvas(page, 300, 250);
  const url = page.url();
  const other = await context.newPage();
  await other.goto(url);
  await expect(other.getByTestId('dossier-open-here')).toBeVisible({ timeout: 30_000 });

  // A long computation runs in the first tab: it keeps the dossier, the second tab is told
  await page.evaluate(async () => {
    const { useProgressStore } = await import(new URL('/src/stores/progressStore.ts', location.href).href);
    useProgressStore.getState().start('zz-long', 'zz');
  });
  await other.getByTestId('dossier-open-here').click();
  await expect(other.getByText(/Other tab busy|Autre onglet occupé/)).toBeVisible({ timeout: 10_000 });
  await expect(page.locator('.react-flow__pane')).toBeVisible();
  await expect(other.getByTestId('dossier-open-here')).toBeEnabled();

  // Done; a description being typed (not left yet) in the first tab: kept when it lets the dossier go
  await page.evaluate(async () => {
    const { useProgressStore } = await import(new URL('/src/stores/progressStore.ts', location.href).href);
    useProgressStore.getState().end('zz-long');
  });
  await page.locator('.react-flow__pane').click({ position: { x: 600, y: 500 } });
  // Shown as text until clicked, then edited in its field
  await page.getByText(/^Markdown:/).first().click();
  const description = page.getByPlaceholder(/^Markdown:/).first();
  await description.click();
  await description.pressSequentially('Texte en cours');
  await other.getByTestId('dossier-open-here').click();
  await other.locator('.react-flow__pane').waitFor({ state: 'visible', timeout: 30_000 });
  await expect(page.locator('.react-flow__pane')).toHaveCount(0);
  await expect.poll(() => other.evaluate(async () => {
    const { useDossierStore } = await import(new URL('/src/stores/dossierStore.ts', location.href).href);
    return useDossierStore.getState().currentDossier?.description;
  })).toBe('Texte en cours');
});

test('a dossier open in another tab: its card keeps its counts, its deletion is refused before anything goes; left by Back, it is free', async ({ page, context }) => {
  test.setTimeout(120_000);
  await setupCleanEnvironment(page);
  await createTestDossier(page, 'Tenu');
  await createElementOnCanvas(page, 300, 250);
  await createElementOnCanvas(page, 500, 300);
  // The mirror is written by the safety resync (500 ms after a local edit)
  await page.waitForTimeout(1500);
  const url = page.url();
  await navigateHomeViaBackButton(page); // its base closes: its counts kept
  // Opened again from its card (in-app navigation, so that Back stays in the app)
  await page.locator('[data-testid^="dossier-card-"]').filter({ hasText: 'Tenu' }).click();
  await page.locator('.react-flow__pane').waitFor({ state: 'visible', timeout: 30_000 });

  const other = await context.newPage();
  await other.goto('/');
  await other.locator('[data-testid="view-dossiers-link"]').click();
  const card = other.locator('[data-testid^="dossier-card-"]').filter({ hasText: 'Tenu' });
  await expect(card.getByText(/^2 (element|élément)/)).toBeVisible({ timeout: 30_000 });

  // Plugins clean up their own data on dossier:deleted: not told of a refused deletion
  await other.evaluate(async () => {
    const loaded = (file: string) => performance.getEntriesByType('resource').map((e) => e.name).find((n) => new URL(n).pathname === file) ?? file;
    const { onPluginEvent } = (await import(/* @vite-ignore */ loaded('/src/plugins/pluginEventBus.ts'))) as typeof import('../src/plugins/pluginEventBus');
    const w = window as unknown as { deletedEvents: number };
    w.deletedEvents = 0;
    onPluginEvent('dossier:deleted', () => void w.deletedEvents++);
  });
  await card.getByTestId('card-menu').click();
  await other.getByTestId('delete-action').click();
  await other.getByTestId('confirm-delete').click();
  await expect(other.getByText(/open in another tab|ouvert dans un autre onglet/).first()).toBeVisible({ timeout: 30_000 });
  await expect(card).toHaveCount(1);
  expect(await other.evaluate(() => (window as unknown as { deletedEvents: number }).deletedEvents)).toBe(0);
  // Its export from the card: refused, the reason said (not a bare "Export error")
  await expect(other.getByText(/open in another tab|ouvert dans un autre onglet/)).toHaveCount(0, { timeout: 15_000 });
  await card.getByTestId('card-menu').click();
  await other.getByTestId('export-action').click();
  await expect(other.getByText(/open in another tab|ouvert dans un autre onglet/).first()).toBeVisible({ timeout: 30_000 });
  // Nothing of it deleted: still listed after a reload
  await other.reload();
  await other.locator('[data-testid="view-dossiers-link"]').click();
  await expect(card).toHaveCount(1, { timeout: 30_000 });
  expect(await getElementCount(page)).toBe(2);

  // The first tab leaves by the browser's Back: the dossier opens in the other one
  await page.goBack();
  await expect(page.locator('.react-flow__pane')).toHaveCount(0);
  await other.goto(url);
  await other.locator('.react-flow__pane').waitFor({ state: 'visible', timeout: 30_000 });
  expect(await getElementCount(other)).toBe(2);
});
