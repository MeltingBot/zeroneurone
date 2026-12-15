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
 * A tag family with an icon and an icon colour: an element tagged with it
 * takes both (they travel with the dossier), and the display option draws it
 * as its icon, its name under it. The element's appearance changes or clears it.
 */
test('an element tagged is drawn as its tag icon, in the colour of the tag', async ({ page }) => {
  await exposeImporter(page);
  await setupCleanEnvironment(page);
  await createTestDossier(page, 'Tag icons');

  const visual = await page.evaluate(async () => {
    const { useTagSetStore } = await window.__znImport('/src/stores/tagSetStore.ts');
    const { useDossierStore } = await window.__znImport('/src/stores/dossierStore.ts');
    await useTagSetStore.getState().create({
      name: 'Cible e2e', description: '', suggestedProperties: [], isBuiltIn: false,
      defaultVisual: { color: '#fde68a', shape: 'rectangle', icon: 'User', iconColor: '#dc2626' },
    });
    const el = await useDossierStore.getState().createElement('Durand', { x: 300, y: 200 }, { tags: ['Cible e2e'] });
    // A built-in family names its icon by a Lucide alias (AlertCircle)
    const builtIn = useTagSetStore.getState().getByName('Suspect');
    await useDossierStore.getState().createElement('Martin', { x: 600, y: 200 }, { tags: ['Suspect'] });
    if (!builtIn?.defaultVisual.icon) throw new Error('no built-in family with an icon');
    return el.visual;
  });
  expect(visual).toMatchObject({ icon: 'User', iconColor: '#dc2626', shape: 'rectangle' });

  const node = page.locator('.react-flow__node').filter({ hasText: 'Durand' });
  await expect(node).toContainText('Durand');
  const icon = node.getByTestId('element-icon');
  await expect(icon).toHaveCount(0);

  await page.getByRole('button', { name: 'Views' }).click();
  await page.getByRole('switch', { name: 'Tag icons' }).click();
  await expect(icon).toHaveCount(1);
  await expect(icon.locator('svg')).toHaveCSS('color', 'rgb(220, 38, 38)');
  await expect(page.locator('.react-flow__node').filter({ hasText: 'Martin' }).getByTestId('element-icon').locator('svg')).toHaveCount(1);
  // A rectangle drawn as its icon is a square, like an image, also sized by links
  await page.getByRole('switch', { name: 'Element size by number of links' }).click();
  const box = (await node.boundingBox())!;
  expect(Math.abs(box.width - box.height)).toBeLessThan(2);
  await page.getByRole('switch', { name: 'Element size by number of links' }).click();
  // Its name stays, under the icon
  await expect(node).toContainText('Durand');

  // Changed then cleared from the element's appearance
  await node.click();
  await page.getByRole('button', { name: 'Detail', exact: true }).click();
  await page.getByRole('button', { name: 'Appearance' }).click();
  await page.getByRole('button', { name: '#3b82f6' }).click();
  await expect(icon.locator('svg')).toHaveCSS('color', 'rgb(59, 130, 246)');
  await page.getByRole('button', { name: 'Automatic' }).click();
  // Automatic: dark on the light yellow of the element
  await expect(icon.locator('svg')).toHaveCSS('color', 'rgb(17, 24, 39)');

  // Off again: drawn as usual
  await page.getByRole('button', { name: 'Views' }).click();
  await page.getByRole('switch', { name: 'Tag icons' }).click();
  await expect(icon).toHaveCount(0);
});

/**
 * An element tagged before its tag had an icon never got a copy of it: it
 * shows its tag's icon, in Appearance too, until its icon is removed there.
 */
test("an element tagged before its tag had an icon shows the tag's, until removed in Appearance", async ({ page }) => {
  await exposeImporter(page);
  await setupCleanEnvironment(page);
  await createTestDossier(page, 'Tag icons later');

  const own = await page.evaluate(async () => {
    const { useTagSetStore } = await window.__znImport('/src/stores/tagSetStore.ts');
    const { useDossierStore } = await window.__znImport('/src/stores/dossierStore.ts');
    await useTagSetStore.getState().create({
      name: 'Personne e2e', description: '', suggestedProperties: [], isBuiltIn: false,
      defaultVisual: { color: null, shape: null, icon: null },
    });
    const el = await useDossierStore.getState().createElement('Prokoshev', { x: 300, y: 200 }, { tags: ['Personne e2e'] });
    // The icon comes to the tag afterwards
    const tagSet = useTagSetStore.getState().getByName('Personne e2e');
    await useTagSetStore.getState().update(tagSet.id, { defaultVisual: { ...tagSet.defaultVisual, icon: 'User' } });
    return el.visual.icon;
  });
  expect(own).toBeNull();

  const node = page.locator('.react-flow__node').filter({ hasText: 'Prokoshev' });
  const icon = node.getByTestId('element-icon');
  await page.getByRole('button', { name: 'Views' }).click();
  await page.getByRole('switch', { name: 'Tag icons' }).click();
  await expect(icon).toHaveCount(1);

  await node.click();
  await page.getByRole('button', { name: 'Detail', exact: true }).click();
  await page.getByRole('button', { name: 'Appearance' }).click();
  const picker = page.getByRole('button', { name: 'User' });
  await expect(picker).toBeVisible();
  await picker.locator('button').click();
  await expect(icon).toHaveCount(0);
  const stored = await page.evaluate(async () => {
    const { useDossierStore } = await window.__znImport('/src/stores/dossierStore.ts');
    return useDossierStore.getState().elements.find((e: { label: string }) => e.label === 'Prokoshev')?.visual.icon;
  });
  expect(stored).toBe('');
});
