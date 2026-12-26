import { test, expect, type Page } from './fixtures/test';
import { writeFileSync, mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { setupCleanEnvironment, waitForAppLoad, openImportedDossier } from './fixtures/test-utils';
import { buildLargeDossierJson } from './fixtures/large-dossier';

/**
 * A group in a group: drawn at its place (its position is relative to the
 * outer frame), and moved with it, on the canvas and in the overview.
 */

interface Item { id: string; [key: string]: unknown }

/** `count` elements, then three more: Leaf in Inner in Outer, the innermost created first */
function nestedDossier(count: number, place: { outer: Box; inner: Box; leaf: { x: number; y: number } }): string {
  const data = JSON.parse(buildLargeDossierJson(count)) as { elements: Item[]; links: Item[] };
  const base = data.elements[0];
  const item = (label: string, minute: number, extra: Record<string, unknown>) => ({
    ...base, id: label, label, tags: [], properties: [],
    createdAt: new Date(Date.UTC(2020, 0, 1, 0, minute)).toISOString(), ...extra,
  });
  const frame = (b: Box, childIds: string[]) => ({
    isGroup: true, childIds, position: { x: b.x, y: b.y },
    visual: { ...(base.visual as object), color: '#ffffff', customWidth: b.w, customHeight: b.h },
  });
  data.elements.push(
    item('Leaf', 0, { parentGroupId: 'Inner', position: place.leaf }),
    item('Inner', 1, { parentGroupId: 'Outer', ...frame(place.inner, ['Leaf']) }),
    item('Outer', 2, frame(place.outer, ['Inner'])),
  );
  data.links.push({ ...data.links[0], id: 'leaf-link', fromId: 'Leaf', toId: base.id });
  return JSON.stringify(data);
}
interface Box { x: number; y: number; w: number; h: number }

async function openDossier(page: Page, json: string) {
  const file = join(mkdtempSync(join(tmpdir(), 'zn-nested-')), 'nested.json');
  writeFileSync(file, json);
  await page.click('[data-testid="import-button"]');
  await page.setInputFiles('input[type="file"]', file);
  await openImportedDossier(page);
  await page.waitForSelector('.react-flow__node', { timeout: 60_000 });
}

/** Ids and stored positions of the three, by label (the import gives new ids) */
const stored = (page: Page) => page.evaluate(async () => {
  const { useDossierStore } = await import('/src/stores/dossierStore.ts');
  const els = useDossierStore.getState().elements;
  const pick = (label: string) => { const e = els.find((x) => x.label === label)!; return { id: e.id, position: { ...e.position } }; };
  return { outer: pick('Outer'), inner: pick('Inner'), leaf: pick('Leaf') };
});

const zoomOf = (page: Page) => page.evaluate(() =>
  new DOMMatrix(getComputedStyle(document.querySelector('.react-flow__viewport')!).transform).a);

test('a group in a group is drawn at its place and follows the outer one', async ({ page }) => {
  test.setTimeout(120_000);
  const warnings: string[] = [];
  page.on('console', (m) => { if (/Parent node/.test(m.text())) warnings.push(m.text()); });
  await setupCleanEnvironment(page);
  await waitForAppLoad(page);
  await openDossier(page, nestedDossier(2, {
    outer: { x: 0, y: 300, w: 600, h: 450 }, inner: { x: 200, y: 150, w: 300, h: 200 }, leaf: { x: 60, y: 60 },
  }));
  await page.click('[data-testid="fit-view"]');
  await page.waitForTimeout(800);

  const before = await stored(page);
  const box = async (id: string) => (await page.locator(`.react-flow__node[data-id="${id}"]`).boundingBox())!;
  /** Offsets between frames on screen, in flow units */
  const offsets = async () => {
    const zoom = await zoomOf(page);
    const [o, i, l] = [await box(before.outer.id), await box(before.inner.id), await box(before.leaf.id)];
    return [i.x - o.x, i.y - o.y, l.x - i.x, l.y - i.y].map((v) => Math.round(v / zoom));
  };
  /** Shortest distance on screen between an end of the link and the leaf */
  const linkGap = async () => {
    const l = await box(before.leaf.id);
    return page.evaluate(([x, y, w, h]) => {
      let best = Infinity;
      for (const path of document.querySelectorAll<SVGPathElement>('.react-flow__edge path')) {
        const m = path.getScreenCTM();
        if (!m || path.getTotalLength() === 0) continue;
        for (const at of [0, path.getTotalLength()]) {
          const p = path.getPointAtLength(at).matrixTransform(m);
          best = Math.min(best, Math.hypot(Math.max(x - p.x, 0, p.x - x - w), Math.max(y - p.y, 0, p.y - y - h)));
        }
      }
      return best;
    }, [l.x, l.y, l.width, l.height]);
  };
  /** As stored, to the rounding of the screen */
  const expectInPlace = async () => {
    const got = await offsets();
    [200, 150, 60, 60].forEach((v, i) => expect(Math.abs(got[i] - v), got.join(', ')).toBeLessThanOrEqual(2));
  };
  await expectInPlace();
  await expect.poll(linkGap).toBeLessThan(12);

  // Drag the outer frame by its bottom left corner, off the inner one
  const start = await box(before.outer.id);
  const innerStart = await box(before.inner.id);
  const from = { x: start.x + 25, y: start.y + start.height - 25 };
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x + 30, from.y - 20, { steps: 4 });
  await page.mouse.move(from.x + 80, from.y - 50, { steps: 4 });
  // Still held: everything inside follows, the link too
  await expect.poll(async () => Math.round((await box(before.inner.id)).x - innerStart.x)).toBeGreaterThan(60);
  await expectInPlace();
  await expect.poll(linkGap).toBeLessThan(12);
  await page.mouse.up();

  await expect.poll(async () => (await stored(page)).outer.position.x).toBeGreaterThan(before.outer.position.x);
  const after = await stored(page);
  expect(after.inner.position).toEqual(before.inner.position);
  expect(after.leaf.position).toEqual(before.leaf.position);
  await expectInPlace();

  // Dissolving the inner group leaves the leaf where it is drawn; undone and redone too
  const leafBox = await box(before.leaf.id);
  const sameLeafBox = async () => {
    const b = await box(before.leaf.id);
    return Math.abs(b.x - leafBox.x) < 2 && Math.abs(b.y - leafBox.y) < 2;
  };
  const inner = await box(before.inner.id);
  await page.mouse.click(inner.x + 8, inner.y + inner.height - 8, { button: 'right' });
  await page.getByRole('menuitem', { name: 'Organize' }).hover();
  await page.getByRole('menuitem', { name: /ungroup|dissolve/i }).click();
  const innerNode = page.locator(`.react-flow__node[data-id="${before.inner.id}"]`);
  await expect(innerNode).toHaveCount(0);
  await expect.poll(sameLeafBox).toBe(true);
  await page.keyboard.press('Control+z');
  await expect(innerNode).toHaveCount(1);
  await expect.poll(sameLeafBox).toBe(true);
  await page.keyboard.press('Control+Shift+z');
  await expect(innerNode).toHaveCount(0);
  await expect.poll(sameLeafBox).toBe(true);

  expect(warnings).toEqual([]);
});

test('in the overview, the inner groups follow the outer one', async ({ page }) => {
  test.setTimeout(180_000);
  await setupCleanEnvironment(page);
  await waitForAppLoad(page);
  await page.evaluate(async () => {
    (await import('/src/stores/uiStore.ts')).useUIStore.getState().setCanvasOverviewLayer(true);
  });
  await openDossier(page, nestedDossier(2000, {
    outer: { x: 0, y: -5000, w: 6000, h: 4000 }, inner: { x: 2000, y: 1000, w: 3000, h: 2000 }, leaf: { x: 1000, y: 800 },
  }));
  await page.click('[data-testid="fit-view"]');
  await expect(page.locator('[data-testid="canvas-overview"]')).toHaveAttribute('data-active', 'true');
  await page.waitForTimeout(500);

  const before = await stored(page);
  const at = (x: number, y: number) => page.evaluate(([x, y]) => {
    const m = new DOMMatrix(getComputedStyle(document.querySelector('.react-flow__viewport')!).transform);
    const r = document.querySelector('.react-flow__pane')!.getBoundingClientRect();
    return { x: r.left + m.e + x * m.a, y: r.top + m.f + y * m.d };
  }, [x, y]);
  const selected = () => page.evaluate(async () =>
    [...(await import('/src/stores/selectionStore.ts')).useSelectionStore.getState().selectedElementIds]);

  // The inner frame is found at its absolute place: (2000, -4000), 3000 × 2000
  const inInner = await at(4500, -2400);
  await page.mouse.click(inInner.x, inInner.y);
  await expect.poll(selected).toEqual([before.inner.id]);

  // Outer and leaf selected: the leaf moves with its groups, not twice
  await page.evaluate(async (ids) => {
    (await import('/src/stores/selectionStore.ts')).useSelectionStore.getState().selectElements(ids);
  }, [before.outer.id, before.leaf.id]);
  await page.waitForTimeout(300);
  const from = await at(600, -1500);
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x + 10, from.y, { steps: 3 });
  await page.mouse.move(from.x + 30, from.y, { steps: 3 });
  await page.mouse.up();
  await expect.poll(async () => (await stored(page)).outer.position.x).toBeGreaterThan(before.outer.position.x + 100);
  const after = await stored(page);
  expect(after.inner.position).toEqual(before.inner.position);
  expect(after.leaf.position).toEqual(before.leaf.position);

  // The inner frame is found at its new place
  const dx = after.outer.position.x - before.outer.position.x;
  const moved = await at(4800 + dx, -2400);
  await page.mouse.click(moved.x, moved.y);
  await expect.poll(selected).toEqual([before.inner.id]);
});
