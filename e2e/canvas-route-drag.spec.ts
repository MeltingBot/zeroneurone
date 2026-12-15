import { test, expect, type Page } from '@playwright/test';
import { setupCleanEnvironment, createTestDossier } from './fixtures/test-utils';

declare global {
  interface Window {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    __znImport(path: string): Promise<any>;
  }
}

/** Import an app module as the app loaded it (a reused dev server adds `?t=`) */
const exposeImporter = (page: Page) =>
  page.addInitScript(() => {
    window.__znImport = (path: string) => {
      const loaded = performance
        .getEntriesByType('resource')
        .map((e) => e.name)
        .filter((name) => new URL(name).pathname === path);
      // Absolute: WebKit resolves a path imported from an init script against no page
      return import(/* @vite-ignore */ loaded.length > 0 ? loaded[loaded.length - 1] : new URL(path, location.href).href);
    };
  });

/**
 * A link whose route was drawn by hand, its two ends dragged together: its
 * corners move along during the drag, and the drop leaves the line where it
 * was drawn (they used to stay put, then jump on release).
 */
for (const mode of ['orthogonal', 'straight'] as const) {
  test(`hand-drawn corners follow a dragged selection (${mode})`, async ({ page }) => {
    await exposeImporter(page);
    await setupCleanEnvironment(page);
    await createTestDossier(page, 'Corners');
    const linkId: string = await page.evaluate(async (mode) => {
      const { useDossierStore } = await window.__znImport('/src/stores/dossierStore.ts');
      const s = useDossierStore.getState();
      await s.setLinkCurveMode(mode);
      const a = await s.createElement('Bea', { x: 100, y: 300 }, { visual: { shape: 'rectangle' } });
      const b = await s.createElement('Joe', { x: 600, y: 200 });
      const link = await s.createLink(a.id, b.id, mode === 'orthogonal'
        ? { label: 'Connait', orthogonalRoute: { first: 'x', positions: [250, 150, 330] } }
        : { label: 'Connait', bendPoints: [{ x: 250, y: 150 }, { x: 330, y: 150 }] });
      return link.id;
    }, mode);
    const path = page.locator(`path[id="${linkId}"]`);
    await expect(path).toHaveCount(1);
    const before = await path.getAttribute('d');

    await page.locator('.react-flow__pane').click({ position: { x: 20, y: 20 } });
    await page.keyboard.press('Control+a');
    const box = (await page.locator('.react-flow__node').filter({ hasText: 'Bea' }).boundingBox())!;
    const x = box.x + box.width / 2;
    const y = box.y + box.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + 60, y + 80, { steps: 10 });
    await expect(path).not.toHaveAttribute('d', before!);
    const during = await path.getAttribute('d');
    await page.mouse.up();

    // Moved in the store with the elements, drawn where it was during the drag
    await expect.poll(() => page.evaluate(async (id) => {
      const { useDossierStore } = await window.__znImport('/src/stores/dossierStore.ts');
      const link = useDossierStore.getState().links.find((l: { id: string }) => l.id === id);
      return JSON.stringify(link.orthogonalRoute ?? link.bendPoints);
    }, linkId)).not.toContain('250');
    await expect(path).toHaveAttribute('d', during!);
  });
}
