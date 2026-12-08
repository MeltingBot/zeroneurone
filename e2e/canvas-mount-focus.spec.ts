import { test, expect, type Page } from '@playwright/test';
import { setupCleanEnvironment, createTestDossier } from './fixtures/test-utils';

/**
 * The canvas takes the focus once shown (for the keyboard after a view switch), but never from a field
 * being typed in: the dossier's title, opened meanwhile, would close on losing it.
 */

const canvasFocused = (page: Page) => page.evaluate(() => document.activeElement?.getAttribute('data-testid') === 'canvas');
const view = (page: Page, mode: string) =>
  page.evaluate(async (mode) => (await import('/src/stores/viewStore.ts')).useViewStore.getState().setDisplayMode(mode as never), mode);

test('the canvas shown while the title is being typed leaves the field open', async ({ page }) => {
  await setupCleanEnvironment(page);
  await createTestDossier(page, 'Titre');
  await view(page, 'map');
  await expect(page.locator('[data-testid="canvas"]')).toHaveCount(0);
  await page.locator('[data-testid="dossier-title"]').dblclick();
  const input = page.locator('[data-testid="dossier-title-input"]');
  await expect(input).toBeFocused();
  // Back to the canvas, the field still focused: past the canvas's own focus (100 ms), the field stays
  await view(page, 'canvas');
  await page.locator('[data-testid="canvas"]').waitFor();
  await page.waitForTimeout(400);
  await expect(input).toBeFocused();
  await input.fill('Nouveau titre');
  await page.keyboard.press('Enter');
  await expect(page.locator('[data-testid="dossier-title"]')).toHaveText('Nouveau titre');
});

test('the canvas takes the focus after a view switch from the header', async ({ page }) => {
  await setupCleanEnvironment(page);
  await createTestDossier(page, 'Vues');
  await page.getByRole('button', { name: 'Map', exact: true }).click();
  await expect(page.locator('[data-testid="canvas"]')).toHaveCount(0);
  await page.getByRole('button', { name: 'Canvas', exact: true }).click();
  await page.locator('[data-testid="canvas"]').waitFor();
  await expect.poll(() => canvasFocused(page)).toBe(true);
});
