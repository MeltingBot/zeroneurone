import { Page, Locator, expect } from '@playwright/test';

/**
 * Clear all IndexedDB databases for a clean test state.
 * Properly awaits each deletion request before returning.
 * Note: This must be called AFTER navigating to the page.
 */
export async function clearIndexedDB(page: Page) {
  await page.evaluate(async () => {
    function deleteDB(name: string): Promise<void> {
      return new Promise((resolve) => {
        const req = indexedDB.deleteDatabase(name);
        req.onsuccess = () => resolve();
        req.onerror = () => resolve();
        req.onblocked = () => resolve();
      });
    }

    // Enumerate and delete all databases (Chrome 73+)
    if ('databases' in indexedDB) {
      try {
        const dbs = await indexedDB.databases();
        await Promise.all(dbs.map(db => db.name ? deleteDB(db.name) : Promise.resolve()));
        return;
      } catch {
        // fall through to known names
      }
    }
    await Promise.all(['zeroneurone', 'zeroneurone-db'].map(deleteDB));
  });
}

/**
 * Wait for the app to be fully loaded
 */
export async function waitForAppLoad(page: Page) {
  // Wait for either the landing page or the dossier list to appear
  await page.waitForSelector('[data-testid="landing-section"], [data-testid="dossier-list"]', {
    timeout: 30000,
  });
}

/**
 * Create a new dossier from the home page
 */
export async function createTestDossier(page: Page, name: string, description = '') {
  // Click new dossier button (handle both landing and list view)
  const newButton = page.locator('[data-testid="new-dossier"]').first();
  await newButton.click();

  // Handle disclaimer modal if it appears (first time users)
  const disclaimerModal = page.locator('[data-testid="disclaimer-accept"]');
  if (await disclaimerModal.isVisible({ timeout: 1000 }).catch(() => false)) {
    await disclaimerModal.click();
    // Wait for create modal to open after accepting disclaimer
    await page.waitForSelector('[data-testid="dossier-name"]');
  }

  // Fill in dossier details
  await page.fill('[data-testid="dossier-name"]', name);
  if (description) {
    await page.fill('[data-testid="dossier-description"]', description);
  }

  // Create the dossier
  await page.click('[data-testid="create-button"]');

  // Wait for navigation to the canvas
  await page.waitForSelector('[data-testid="canvas"]', { timeout: 10000 });
}

/**
 * Navigate to home page and wait for load
 */
export async function goToHomePage(page: Page) {
  await page.goto('/');
  await waitForAppLoad(page);
}

/**
 * Navigate home using the back button (client-side navigation)
 * This preserves IndexedDB state better than page.goto('/')
 */
export async function navigateHomeViaBackButton(page: Page) {
  const backButton = page.locator('[data-testid="back-to-home"]');
  await backButton.click();
  await waitForAppLoad(page);
}

/**
 * Open the search modal (Ctrl+K)
 */
export async function openSearch(page: Page) {
  await page.keyboard.press('Control+k');
  await page.waitForSelector('[data-testid="search-input"]');
}

/**
 * Close search modal
 */
export async function closeSearch(page: Page) {
  await page.keyboard.press('Escape');
}

/**
 * Create an element on the canvas using the 'E' keyboard shortcut.
 * More reliable than double-click in headless mode.
 * Moves the mouse to the target position first so the element lands there.
 */
export async function createElementOnCanvas(page: Page, x: number, y: number) {
  // Wait for React Flow pane to be ready
  const pane = page.locator('.react-flow__pane');
  await pane.waitFor({ state: 'visible', timeout: 10_000 });

  // Move mouse to the desired canvas position so the 'E' handler uses it
  const paneBounds = await pane.boundingBox();
  if (paneBounds) {
    await page.mouse.move(paneBounds.x + x, paneBounds.y + y);
  }

  // Press 'E' — window-level keydown handler creates an element at cursor position
  // The handler skips inputs/textareas, so make sure no input is focused first
  await page.keyboard.press('Escape'); // deselect / blur any active input
  await page.keyboard.press('e');

  // Wait for the label input to appear (element created and selected)
  await page.waitForSelector('[data-testid="element-label-input"]', { timeout: 10_000 });
}

/**
 * Get the count of elements on the canvas
 */
export async function getElementCount(page: Page): Promise<number> {
  return await page.locator('.react-flow__node').count();
}

/**
 * Get the count of edges (links) on the canvas
 */
export async function getLinkCount(page: Page): Promise<number> {
  return await page.locator('.react-flow__edge').count();
}

/**
 * Set up a clean test environment
 */
export async function setupCleanEnvironment(page: Page) {
  // The app alone, even on a reused dev server that serves plugins (through
  // vite.config.local.mjs, for instance). A test that loads its own plugin
  // routes the manifest after this. An empty manifest, not a 404: the loader
  // stops at it the same way, and Chromium logs no failed load in the console
  await page.route('**/plugins/manifest.json', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: '{"plugins":[]}' }));

  // Navigate to the app, started before the reload: WebKit reports the module imports a reload cuts as
  // uncaught errors of the page
  await page.goto('/');
  await waitForAppLoad(page);

  // Clear any existing data
  await clearIndexedDB(page);

  // Reload to ensure clean state
  await page.reload();
  await waitForAppLoad(page);
}

/**
 * Wait for a toast message to appear
 */
export async function waitForToast(page: Page, textMatch?: string | RegExp) {
  const toast = page.locator('[data-testid="toast"]');
  await expect(toast).toBeVisible();
  if (textMatch) {
    await expect(toast).toContainText(textMatch);
  }
}

/**
 * Waits until no tab holds a NeuroneDB base of the dossier (its Web Lock released): closing, the base
 * writes its last manifest, which would overwrite damage done before it ends.
 */
export async function waitForDossierBaseClosed(page: Page, dossierId: string) {
  await expect
    .poll(
      () => page.evaluate(async (id) => ((await navigator.locks.query()).held ?? []).some((l) => l.name?.startsWith(`neuronedb:zn-${id}`)), dossierId),
      { timeout: 30_000 },
    )
    .toBe(false);
}

/**
 * Opens the DataLakes tab of the home page: the tab when the list is shown, the button of the presentation
 * otherwise (no dossier, or the link to the list not followed).
 */
export async function openDataLakes(page: Page) {
  const tab = page.getByTestId('home-tab-datalakes');
  const landing = page.getByTestId('referentials-button');
  await expect(tab.or(landing)).toBeVisible();
  if (await tab.isVisible()) await tab.click();
  else await landing.click();
  await expect(page.getByTestId('datalakes-tab')).toBeVisible();
}

/** The card of a DataLake by its name (all the cards without a name). */
export function dataLakeCard(page: Page, name?: string) {
  const cards = page.getByTestId('referential-row');
  return name === undefined ? cards : cards.filter({ hasText: name });
}

/** The page of a DataLake, opened by a click on its card (the only one when no name). */
export async function openDataLake(page: Page, name?: string) {
  await dataLakeCard(page, name).getByTestId('referential-open').click();
  await expect(page.getByTestId('datalake-page')).toBeVisible();
}

/** An action of a DataLake card's menu: `rename`, `reimport`, `export`, `merge` or `delete`. */
export async function dataLakeAction(card: Locator, action: 'rename' | 'reimport' | 'export' | 'merge' | 'delete') {
  await card.getByTestId('referential-card-menu').click();
  await card.getByTestId(`referential-${action}`).click();
}

/**
 * A DataLake made from the DataLakes tab: its name, then its file (`beforeImport` runs on the mapping, before
 * the import). Resolves once its card is in the list.
 */
export async function createDataLake(
  page: Page,
  name: string,
  file: { name: string; mimeType: string; buffer: Buffer },
  beforeImport?: () => Promise<void>,
) {
  await page.getByTestId('new-datalake').click();
  await page.getByTestId('referential-name').fill(name);
  const chooser = page.waitForEvent('filechooser');
  await page.getByTestId('referential-file').click();
  await (await chooser).setFiles(file);
  if (beforeImport) await beforeImport();
  await page.getByTestId('json-mapping-import').click();
  const card = dataLakeCard(page, name);
  await expect(card).toHaveCount(1);
  return card;
}

/**
 * Runs the query typed on a DataLake: there it runs on demand (the run button), not while typed. Nothing when the
 * button is absent (a query on the graph) or disabled (nothing new to run, a text that does not read).
 */
export async function runMassQuery(page: Page): Promise<void> {
  const run = page.getByTestId('query-run');
  // Shown once the panel knows the DataLake has rows, enabled once the text typed is read: a moment after the fill
  const ready = await expect(run).toBeEnabled({ timeout: 2000 }).then(() => true, () => false);
  if (ready) await run.click();
}

/**
 * After an import from the home page: the import window stays on the result
 * (warnings, SHA-256 of the file) and the dossier opens on demand. Formats
 * that open on the field mapping go to the dossier at once: nothing to click.
 */
export async function openImportedDossier(page: Page) {
  const button = page.getByTestId('import-open-dossier');
  await Promise.race([
    button.waitFor({ timeout: 60_000 }).catch(() => {}),
    page.waitForURL(/\/dossier\//, { timeout: 60_000 }).catch(() => {}),
  ]);
  if (await button.isVisible()) await button.click();
}

/** After an import placed on the canvas: close the window that shows the SHA-256 of the file. */
export async function closeImportFingerprint(page: Page) {
  const dialog = page.getByRole('dialog', { name: 'SHA-256 fingerprint' });
  await dialog.waitFor({ timeout: 10_000 }).catch(() => {});
  if (await dialog.isVisible()) await dialog.getByRole('button', { name: 'Close', exact: true }).click();
}

/**
 * The DataLake's views kept to these tags (none: every tag), from the tag filter of a dossier's DataLake
 * (its list of checkboxes): every tag first, then each one checked, the list closed.
 */
export async function keepToTags(page: Page, tags: readonly string[]): Promise<void> {
  const button = page.getByTestId('datalake-tag-filter').first();
  await button.click();
  await page.getByTestId('datalake-tag-all').click();
  for (const tag of tags) await page.locator(`[data-testid="datalake-tag-option"][data-tag="${tag}"]`).click();
  await button.click();
  await expect(page.getByTestId('datalake-tag-all')).toHaveCount(0);
}
