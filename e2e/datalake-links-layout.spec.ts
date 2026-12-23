import { test, expect, type Page } from './fixtures/test';
import { createTestDossier, keepToTags, setupCleanEnvironment } from './fixtures/test-utils';

/**
 * The DataLake's canvas laid out by its links (« Liens »): computed when the
 * analyst chooses it, then drawn from its own index. Two writers' centres
 * sharing four elements, the shared ones between them; a dot clicked opens its
 * element; a rectangle lists the elements laid out inside it; the tag filter
 * keeps its own; once the DataLake changes, the layout says it is out of date
 * and is computed again only on the button.
 */

const OWN = 20;

async function viewOn(page: Page, p: { x: number; y: number }, zoom: number) {
  const centre = () => page.evaluate(async ({ p, zoom }) => {
    const { useViewStore } = await import('/src/stores/viewStore.ts');
    const box = document.querySelector('.react-flow')!.getBoundingClientRect();
    const want = { x: box.width / 2 - p.x * zoom, y: box.height / 2 - p.y * zoom, zoom };
    const v = useViewStore.getState().viewport;
    const held = Math.abs(v.x - want.x) <= 1 && Math.abs(v.y - want.y) <= 1 && v.zoom === zoom;
    if (!held) useViewStore.getState().requestViewportChange(want);
    return { held, x: box.left + box.width / 2, y: box.top + box.height / 2 };
  }, { p, zoom });
  await expect.poll(async () => (await centre()).held, { timeout: 15_000 }).toBe(true);
  return centre();
}

const placeOf = (page: Page, dossierId: string, id: string) => page.evaluate(async ({ dossierId, id }) => {
  const [{ withExistingDossierBase }, d] = await Promise.all([import('/src/db/storageSelect.ts'), import('/src/db/importedData.ts')]);
  return withExistingDossierBase(dossierId as never, async (base) => {
    const p = (await base.getMany(d.LINKS_LAYOUT_COLLECTION, [id]))[0] as { x: number; y: number } | null;
    return p ? { x: p.x, y: p.y } : undefined;
  });
}, { dossierId, id });

test('the DataLake laid out by its links: computed on demand, clicked, selected, filtered, computed again on the button', async ({ page }) => {
  test.setTimeout(180_000);
  await setupCleanEnvironment(page);
  await createTestDossier(page, 'Disposition par liens');
  const dossierId = page.url().split('/dossier/')[1]?.split(/[?#/]/)[0] ?? '';

  await page.evaluate(async ({ dossierId, OWN }) => {
    const { createScopedPluginAPI } = await import('/src/plugins/pluginAPI.ts');
    const { buildSandboxedAPI } = await import('/src/plugins/pluginSandbox.ts');
    const dl = buildSandboxedAPI(createScopedPluginAPI('test-layout'), 'community', ['datalake:write']).datalake!;
    const elements = [
      { id: 'a', label: 'Appareil A', kind: 'appareil' },
      { id: 'b', label: 'Appareil B', kind: 'appareil' },
      ...Array.from({ length: OWN }, (_, i) => ({ id: `a${i}`, label: `Contact A${i}`, kind: 'personne' })),
      ...Array.from({ length: OWN }, (_, i) => ({ id: `b${i}`, label: `Contact B${i}`, kind: 'personne' })),
      ...Array.from({ length: 4 }, (_, i) => ({ id: `s${i}`, label: `Commun ${i}`, kind: 'groupe' })),
      ...Array.from({ length: 3 }, (_, i) => ({ id: `z${i}`, label: `Seul ${i}`, kind: 'personne' })),
      // Off the grid (kept for the map), linked to A: laid out by its links all the same
      { id: 'c0', label: 'Cellule 0', kind: 'cellule', canvas: false, geo: { lat: 45, lng: 4 } },
    ];
    const links = [
      ...Array.from({ length: OWN }, (_, i) => ({ id: `la${i}`, fromId: 'a', toId: `a${i}` })),
      ...Array.from({ length: OWN }, (_, i) => ({ id: `lb${i}`, fromId: 'b', toId: `b${i}` })),
      ...Array.from({ length: 4 }, (_, i) => [{ id: `sa${i}`, fromId: 'a', toId: `s${i}` }, { id: `sb${i}`, fromId: 'b', toId: `s${i}` }]).flat(),
      { id: 'c0a', fromId: 'a', toId: 'c0' },
    ];
    await dl.write(dossierId, { elements: [elements], links: [links] }, { scope: 'test:layout' });
  }, { dossierId, OWN });

  await expect(page.getByTestId('tab-datalake')).toBeVisible({ timeout: 30_000 });
  await page.getByTestId('tab-datalake').click();
  const layer = page.getByTestId('canvas-mass-layer');
  await expect(layer).toHaveAttribute('data-mass-layout', 'grid', { timeout: 30_000 });
  const all = 2 + 2 * OWN + 4 + 3;
  await expect(layer).toHaveAttribute('data-mass-total', String(all), { timeout: 30_000 });

  // Chosen: computed (its progress said), then shown, framed on its elements
  await page.getByTestId('mass-layout-links').click();
  await expect(layer).toHaveAttribute('data-mass-layout', 'links', { timeout: 60_000 });
  await expect(page.getByTestId('mass-links-progress')).toHaveCount(0);
  await expect(layer).toHaveAttribute('data-mass-total', String(all + 1), { timeout: 30_000 });
  await expect(page.getByTestId('mass-links-stale')).toHaveCount(0);
  const [pa, pb, ps] = [await placeOf(page, dossierId, 'a'), await placeOf(page, dossierId, 'b'), await placeOf(page, dossierId, 's0')];
  expect(pa).toEqual({ x: 0, y: 0 });
  const d = (p: { x: number; y: number }, q: { x: number; y: number }) => Math.hypot(p.x - q.x, p.y - q.y);
  // The shared element between the two centres
  expect(d(ps!, pa!)).toBeLessThan(d(pa!, pb!));
  expect(d(ps!, pb!)).toBeLessThan(d(pa!, pb!));

  // A dot clicked: its element in the panel
  const at = await viewOn(page, pa!, 1);
  await expect(layer).toHaveAttribute('data-mass-mode', 'detail');
  await page.waitForTimeout(400);
  await page.mouse.click(at.x, at.y);
  await expect(page.getByTestId('imported-panel')).toContainText('Appareil A', { timeout: 15_000 });

  // A rectangle around centre A: its elements in this layout
  await page.keyboard.down('Shift');
  await page.mouse.move(at.x - 60, at.y - 60);
  await page.mouse.down();
  await page.mouse.move(at.x, at.y, { steps: 4 });
  await page.mouse.move(at.x + 60, at.y + 60, { steps: 4 });
  await page.mouse.up();
  await page.keyboard.up('Shift');
  // Few enough to be added at once: they join the points picked, read on this layout's places
  await expect(page.getByTestId('datalake-pick')).toBeVisible({ timeout: 15_000 });
  await expect(layer).not.toHaveAttribute('data-mass-picked', '0');
  await page.getByTestId('datalake-pick-clear').click();

  // The tag filter keeps its own, in this layout
  await keepToTags(page, ['groupe']);
  await viewOn(page, ps!, 0.5);
  await expect(layer).toHaveAttribute('data-mass-total', '4', { timeout: 30_000 });
  // A tag off the grid: its elements laid out here too
  await keepToTags(page, ['cellule']);
  await viewOn(page, (await placeOf(page, dossierId, 'c0'))!, 0.5);
  await expect(layer).toHaveAttribute('data-mass-total', '1', { timeout: 30_000 });
  // Two tags checked: the elements of both
  await keepToTags(page, ['groupe', 'cellule']);
  await viewOn(page, pa!, 0.1);
  await expect(layer).toHaveAttribute('data-mass-total', '5', { timeout: 30_000 });
  // The matrix lists the rows of both
  await page.evaluate(async () => (await import('/src/stores/viewStore.ts')).useViewStore.getState().setDisplayMode('matrix'));
  await expect(page.getByTestId('datalake-found')).toHaveAttribute('data-found', '5', { timeout: 90_000 });
  await page.evaluate(async () => (await import('/src/stores/viewStore.ts')).useViewStore.getState().setDisplayMode('canvas'));
  await expect(layer).toHaveAttribute('data-mass-layout', 'links', { timeout: 30_000 });
  await keepToTags(page, []);

  // The DataLake changes: said out of date, nothing moves until the button
  await page.evaluate(async (dossierId) => {
    const { pluginAPI } = await import('/src/plugins/pluginAPI.ts');
    await pluginAPI.datalake.write(dossierId, { links: [[{ id: 'new', fromId: 'z0', toId: 'a' }]] }, { scope: 'test:layout' });
  }, dossierId);
  await expect(page.getByTestId('mass-links-stale')).toBeVisible({ timeout: 30_000 });
  const before = await placeOf(page, dossierId, 'z0');
  await page.getByTestId('mass-links-recompute').click();
  // The stale note gives way to the progress, then nothing once written
  await expect(page.getByTestId('mass-links-progress')).toHaveCount(0, { timeout: 60_000 });
  await expect(page.getByTestId('mass-links-stale')).toHaveCount(0, { timeout: 60_000 });
  // z0 now linked to A: on A's rings, no longer in the block of the unlinked
  await expect.poll(() => placeOf(page, dossierId, 'z0'), { timeout: 30_000 }).not.toEqual(before);
  const after = await placeOf(page, dossierId, 'z0');
  expect(d(after!, pa!)).toBeLessThan(d(before!, pa!));

  // Back on the grid and again on links: no computing (up to date), the view kept
  await page.getByTestId('mass-layout-grid').click();
  await expect(layer).toHaveAttribute('data-mass-layout', 'grid');
  await page.getByTestId('mass-layout-links').click();
  await expect(layer).toHaveAttribute('data-mass-layout', 'links');
  await expect(page.getByTestId('mass-links-progress')).toHaveCount(0);
});
