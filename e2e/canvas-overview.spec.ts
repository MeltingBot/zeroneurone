import { test, expect, type Page } from '@playwright/test';
import { writeFileSync, mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { setupCleanEnvironment, waitForAppLoad, openImportedDossier } from './fixtures/test-utils';
import { buildLargeDossierJson } from './fixtures/large-dossier';

/**
 * Canvas overview layer (flag canvasOverviewLayer): zoomed far out on a large
 * board, React Flow's nodes are hidden and one <canvas> draws every node and
 * link. Clicks, Shift+box and double-click are hit-tested on that canvas.
 */

/** Above the 1 500 nodes on screen that switch to the overview once fitted. */
const COUNT = 2000;

test.describe.configure({ mode: 'serial', timeout: 3 * 60 * 1000 });

/** Labels of the selected elements (the import gives elements new ids). */
async function selectedLabels(page: Page): Promise<string[]> {
  return page.evaluate(async () => {
    const { useSelectionStore } = await import('/src/stores/selectionStore.ts');
    const { useDossierStore } = await import('/src/stores/dossierStore.ts');
    const ids = useSelectionStore.getState().selectedElementIds;
    return useDossierStore.getState().elements.filter((e) => ids.has(e.id)).map((e) => e.label).sort();
  });
}

/** Screen point of a flow point, from React Flow's current transform. */
async function toScreen(page: Page, fx: number, fy: number) {
  return page.evaluate(([x, y]) => {
    const viewport = document.querySelector('.react-flow__viewport') as HTMLElement;
    const m = new DOMMatrix(getComputedStyle(viewport).transform);
    const r = document.querySelector('.react-flow__pane')!.getBoundingClientRect();
    return { x: r.left + m.e + x * m.a, y: r.top + m.f + y * m.d };
  }, [fx, fy]);
}

test('the overview layer draws the whole graph and keeps selection working', async ({ page }) => {
  const consoleErrors: string[] = [];
  page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text()); });

  await setupCleanEnvironment(page);
  await waitForAppLoad(page);
  await page.evaluate(async () => {
    const { useUIStore } = await import('/src/stores/uiStore.ts');
    useUIStore.getState().setCanvasOverviewLayer(true);
  });

  const json = buildLargeDossierJson(COUNT, 0);
  const expectedLinks = (JSON.parse(json).links as unknown[]).length;
  const dir = mkdtempSync(join(tmpdir(), 'zn-overview-'));
  const file = join(dir, 'overview.json');
  writeFileSync(file, json);

  await page.click('[data-testid="import-button"]');
  await page.setInputFiles('input[type="file"]', file);
  await openImportedDossier(page);
  await page.waitForSelector('.react-flow__node', { timeout: 60_000 });

  // Whole graph on screen: far below the overview threshold
  await page.click('[data-testid="fit-view"]');
  const overview = page.locator('[data-testid="canvas-overview"]');
  await expect(overview).toHaveAttribute('data-active', 'true');
  await expect(page.locator('.react-flow__node')).toHaveCount(0);
  await expect(page.locator('.react-flow__edge')).toHaveCount(0);
  await expect(overview).toHaveAttribute('data-scene-nodes', String(COUNT));
  await expect(overview).toHaveAttribute('data-scene-links', String(expectedLinks));
  // Every link drawn, not the 800 React Flow would get
  await expect.poll(async () => Number(await overview.getAttribute('data-links-drawn'))).toBe(expectedLinks);

  // Click on the first element (a rectangle whose top-left corner is the flow origin). Each point read
  // again before it is used: the toolbar wraps onto two lines while elements are selected (their count
  // shown), which moves the canvas down
  let p0 = await toScreen(page, 20, 20);
  await page.mouse.click(p0.x, p0.y);
  await expect.poll(() => selectedLabels(page)).toEqual(['Jean Dupont 0']);

  // A click on empty canvas clears it
  let empty = await toScreen(page, -600, -600);
  await page.mouse.click(empty.x, empty.y);
  await expect.poll(() => selectedLabels(page)).toEqual([]);

  // Shift+box from empty canvas over the first two elements (x 0 and 180): ended within the second (at
  // this zoom 20 flow units are under a pixel, and Firefox moves the pointer by whole pixels)
  empty = await toScreen(page, -600, -600);
  const end = await toScreen(page, 260, 100);
  await page.keyboard.down('Shift');
  await page.mouse.move(empty.x, empty.y);
  await page.mouse.down();
  await page.mouse.move((empty.x + end.x) / 2, (empty.y + end.y) / 2, { steps: 4 });
  await page.mouse.move(end.x, end.y, { steps: 4 });
  await page.mouse.up();
  await page.keyboard.up('Shift');
  await expect.poll(() => selectedLabels(page)).toEqual(['Jean Dupont 0', 'Marie Martin 1']);

  // Right-click on an element of the selection: the element menu, for the selection
  p0 = await toScreen(page, 20, 20);
  await page.mouse.click(p0.x, p0.y, { button: 'right' });
  const menu = page.locator('[role="menu"]').first();
  await expect(menu).toBeVisible();
  await expect(menu).toContainText('Jean Dupont 0, Marie Martin 1');
  await page.keyboard.press('Escape');
  await expect(page.locator('[role="menu"]')).toHaveCount(0);
  // Right-click on empty canvas: the canvas menu, selection untouched
  empty = await toScreen(page, -600, -600);
  await page.mouse.click(empty.x, empty.y, { button: 'right' });
  await expect(menu).toBeVisible();
  await expect(menu).not.toContainText('Jean Dupont 0, Marie Martin 1');
  await page.keyboard.press('Escape');
  await expect.poll(() => selectedLabels(page)).toEqual(['Jean Dupont 0', 'Marie Martin 1']);

  // Drag the selection (first two elements) by 20 screen px right: both move, once undone both return
  const positions = () => page.evaluate(async () => {
    const { useDossierStore } = await import('/src/stores/dossierStore.ts');
    const els = useDossierStore.getState().elements;
    const pick = (label: string) => els.find((e) => e.label === label)!.position;
    return { a: pick('Jean Dupont 0'), b: pick('Marie Martin 1'), c: pick('Pierre Bernard 50') };
  });
  const before = await positions();
  const zoom = await page.evaluate(async () => (await import('/src/stores/viewStore.ts')).useViewStore.getState().viewport.zoom);
  p0 = await toScreen(page, 20, 20);
  await page.mouse.move(p0.x, p0.y);
  await page.mouse.down();
  await page.mouse.move(p0.x + 10, p0.y, { steps: 3 });
  await page.mouse.move(p0.x + 20, p0.y, { steps: 3 });
  await page.mouse.up();
  await expect.poll(async () => Math.round((await positions()).a.x - before.a.x)).toBe(Math.round(20 / zoom));
  const moved = await positions();
  expect(Math.round(moved.b.x - before.b.x)).toBe(Math.round(20 / zoom));
  expect(moved.c).toEqual(before.c);
  // The drag did not change the selection, nor pan the view
  await expect.poll(() => selectedLabels(page)).toEqual(['Jean Dupont 0', 'Marie Martin 1']);
  await page.keyboard.press('Control+z');
  await expect.poll(async () => (await positions()).a).toEqual(before.a);
  expect((await positions()).b).toEqual(before.b);

  // A press near an unselected element, not on it, pans the view: in a dense
  // view the click reach covers most of the screen. Far from the selection,
  // whose elements keep that reach.
  const nearC = await toScreen(page, 9020, 0);
  const viewBefore = await page.evaluate(() =>
    getComputedStyle(document.querySelector('.react-flow__viewport') as HTMLElement).transform);
  await page.mouse.move(nearC.x, nearC.y - 2);
  await page.mouse.down();
  await page.mouse.move(nearC.x + 15, nearC.y + 10, { steps: 3 });
  await page.mouse.move(nearC.x + 30, nearC.y + 20, { steps: 3 });
  await page.mouse.up();
  await expect.poll(() => page.evaluate(() =>
    getComputedStyle(document.querySelector('.react-flow__viewport') as HTMLElement).transform)).not.toBe(viewBefore);
  expect((await positions()).c).toEqual(before.c);

  // The minimap stays, drawn from the overview scene; a click moves the view there
  const minimap = page.locator('[data-testid="overview-minimap"]');
  await expect(minimap).toBeVisible();
  const transformBefore = await page.evaluate(() =>
    getComputedStyle(document.querySelector('.react-flow__viewport') as HTMLElement).transform);
  const mapBox = (await minimap.boundingBox())!;
  await page.mouse.click(mapBox.x + mapBox.width * 0.8, mapBox.y + mapBox.height * 0.3);
  await expect.poll(() => page.evaluate(() =>
    getComputedStyle(document.querySelector('.react-flow__viewport') as HTMLElement).transform)).not.toBe(transformBefore);
  await expect(overview).toHaveAttribute('data-active', 'true');
  await page.click('[data-testid="fit-view"]');
  await page.waitForTimeout(800);

  // Double-click zooms in: React Flow's nodes come back, the canvas goes
  const mid = await toScreen(page, 9000, 700);
  await page.mouse.dblclick(mid.x, mid.y);
  await expect(overview).toHaveAttribute('data-active', 'false', { timeout: 5000 });
  await expect.poll(() => page.locator('.react-flow__node').count()).toBeGreaterThan(0);
  // The canvas minimap stays (React Flow's would cost one component per node)
  await expect(page.locator('[data-testid="overview-minimap"]')).toBeVisible();
  await expect(page.locator('.react-flow__minimap')).toHaveCount(0);

  // Zoomed out over a few hundred nodes, React Flow stays: they can be dragged and linked
  await page.evaluate(async () => {
    const { useViewStore } = await import('/src/stores/viewStore.ts');
    useViewStore.getState().requestViewportChange({ x: 20, y: 20, zoom: 0.3 });
  });
  await page.waitForTimeout(1000);
  await expect(overview).toHaveAttribute('data-active', 'false');
  await expect.poll(() => page.locator('.react-flow__node').count()).toBeGreaterThan(50);
  // Zooming in creates nothing
  const elementCount = await page.evaluate(async () => {
    const { useDossierStore } = await import('/src/stores/dossierStore.ts');
    return useDossierStore.getState().elements.length;
  });
  expect(elementCount).toBe(COUNT);

  expect(consoleErrors).toEqual([]);
});
