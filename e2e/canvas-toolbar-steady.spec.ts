import { test, expect, type Page } from '@playwright/test';
import { setupCleanEnvironment, createTestDossier, createElementOnCanvas } from './fixtures/test-utils';

/**
 * The canvas toolbar keeps one line when a selection is made or cleared: its count shows on the left,
 * shortened when the room runs short, and the canvas under it does not move (a click aimed just after a
 * selection would otherwise land 28 px off). The widths include the band (1180 px) where the right side,
 * on one line without a selection, used to wrap once a count showed on the left.
 */

/** The counts and the right side's first button: the counts never go under the buttons */
const countsClear = (page: Page) => page.evaluate(() => {
  const bar = [...document.querySelectorAll('div')].find((d) => d.classList.contains('min-h-10') && d.classList.contains('border-b'))!;
  const counts = bar.querySelector('.lucide-box')!.parentElement!.parentElement!.getBoundingClientRect();
  const right = bar.lastElementChild!.getBoundingClientRect();
  return counts.width > 0 && counts.right <= right.left;
});

const paneTop = (page: Page) => page.evaluate(() => document.querySelector('.react-flow__pane')!.getBoundingClientRect().top);

for (const width of [1280, 1180, 1100, 1024]) {
  test(`a selection made and cleared leaves the canvas where it is (window ${width} px)`, async ({ page }) => {
    await page.setViewportSize({ width, height: 720 });
    await setupCleanEnvironment(page);
    await createTestDossier(page, 'Barre');
    await createElementOnCanvas(page, 300, 250);
    await page.evaluate(async () => (await import('/src/stores/selectionStore.ts')).useSelectionStore.getState().clearSelection());
    // The side panel open, as when an element is selected
    await page.evaluate(async () => (await import('/src/stores/uiStore.ts')).useUIStore.getState().setSidePanelTab('detail'));
    await page.waitForTimeout(300);
    const before = await paneTop(page);
    await page.locator('.react-flow__node').first().click();
    await expect.poll(() => page.evaluate(async () => (await import('/src/stores/selectionStore.ts')).useSelectionStore.getState().selectedElementIds.size)).toBe(1);
    await page.waitForTimeout(300);
    expect(await paneTop(page)).toBe(before);
    expect(await countsClear(page)).toBe(true);
    if (width >= 1280) {
      // With room enough, the count shows whole and its button clears the selection
      const count = page.getByText('1 element', { exact: true });
      await expect(count).toBeVisible();
      expect(await count.evaluate((e) => e.clientWidth > 0 && e.scrollWidth <= e.clientWidth)).toBe(true);
      await page.getByTitle('Deselect', { exact: true }).click();
      await expect(count).toHaveCount(0);
    } else {
      await page.evaluate(async () => (await import('/src/stores/selectionStore.ts')).useSelectionStore.getState().clearSelection());
    }
    await page.waitForTimeout(300);
    expect(await paneTop(page)).toBe(before);
    expect(await countsClear(page)).toBe(true);
  });
}
