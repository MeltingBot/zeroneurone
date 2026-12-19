import { test, expect } from './fixtures/test';
import { setupCleanEnvironment, createTestDossier } from './fixtures/test-utils';

/**
 * A press on the pane starts a React Flow gesture whose end comes later
 * (150 ms with panOnScroll): the double-click that follows must still create
 * an element, the view having not moved.
 */
test('double-click on the empty canvas creates an element', async ({ page }) => {
  await setupCleanEnvironment(page);
  await createTestDossier(page, 'Double-clic');
  const pane = page.locator('.react-flow__pane');
  await pane.waitFor({ state: 'visible' });
  const box = (await pane.boundingBox())!;
  await page.mouse.dblclick(box.x + box.width / 3, box.y + box.height / 3);
  await expect(page.locator('.react-flow__node')).toHaveCount(1, { timeout: 5_000 });
  await expect(page.getByTestId('element-label-input')).toBeVisible();
});
