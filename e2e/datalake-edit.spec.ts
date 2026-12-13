import { test, expect, type Page } from '@playwright/test';
import { setupCleanEnvironment, runMassQuery } from './fixtures/test-utils';

/**
 * Corrections by hand on the DataLake: an element corrected in its card (its
 * label and a property), its copy in the graph corrected too when ticked,
 * the value of origin shown under each field, undone in one step; every
 * element a query found given a property at once, undone in one step.
 */

/** Past the mass import's threshold (MASS_SUGGEST) */
const N = 21_000;

async function numberIn(page: Page, testId: string): Promise<number> {
  const text = (await page.getByTestId(testId).textContent()) ?? '';
  return Number(text.replace(/[^\d]/g, ''));
}

async function ask(page: Page, text: string) {
  const area = page.locator('textarea').first();
  await area.fill('');
  await area.fill(text);
  await runMassQuery(page);
}

const undo = (page: Page) => page.evaluate(async () => (await import('/src/stores/historyStore.ts')).useHistoryStore.getState().undo());

/** The DataLake row of the graph copy, and the copy itself */
const state = (page: Page) =>
  page.evaluate(async () => {
    const [{ useDossierStore }, { withDossierBase }, { IMPORTED_ELEMENTS }] = await Promise.all([
      import('/src/stores/dossierStore.ts'), import('/src/db/storageSelect.ts'), import('/src/db/importedData.ts'),
    ]);
    const el = useDossierStore.getState().elements[0]!;
    const id = String(el.properties.find((p) => p.key === 'DataLake')!.value);
    const dossierId = window.location.pathname.split('/dossier/')[1]!.split('/')[0]!;
    const [doc] = await withDossierBase(dossierId as never, (base) => base.getMany(IMPORTED_ELEMENTS, [id]));
    const d = doc as { label: string; properties: Record<string, unknown>; edited?: Record<string, unknown> };
    return { row: { label: d.label, ville: d.properties.ville, edited: Object.keys(d.edited ?? {}).sort() }, copy: { label: el.label, ville: el.properties.find((p) => p.key === 'ville')?.value } };
  });

test('a DataLake element corrected by hand, with its graph copy, then many at once; each undone in one step', async ({ page }) => {
  test.setTimeout(180_000);
  await setupCleanEnvironment(page);
  const records = Array.from({ length: N }, (_, i) => ({ nom: `Abonné ${i}`, telephone: `+3360${String(i).padStart(7, '0')}`, ville: ['Lyon', 'Lille', 'Brest'][i % 3], vu: new Date(Date.UTC(2024, 0, 1 + (i % 28))).toISOString() }));
  await page.click('[data-testid="import-button"]');
  await page.locator('[data-testid="import-file-input"]').setInputFiles({
    name: 'abonnes.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(records), 'utf-8'),
  });
  const modal = page.locator('[data-testid="json-mapping-modal"]');
  await expect(modal).toBeVisible({ timeout: 30_000 });
  await modal.locator('[data-testid="json-mapping-mass-mass"]').check();
  await modal.locator('[data-testid="json-mapping-import"]').click();
  await expect(modal).toBeHidden({ timeout: 120_000 });
  await expect(page.getByTestId('tab-datalake')).toBeVisible();
  await page.getByTestId('tab-datalake').click();
  await expect.poll(() => page.evaluate(async () => (await import('/src/stores/tabStore.ts')).useTabStore.getState().dataLake?.kind)).toBe('dossier');
  await page.evaluate(async () => {
    const [{ useUIStore }, { useQueryStore }] = await Promise.all([import('/src/stores/uiStore.ts'), import('/src/stores/queryStore.ts')]);
    useUIStore.getState().setSidePanelTab('query');
    useQueryStore.getState().setEditorMode('text');
  });
  await expect(page.getByTestId('query-target-mass')).toHaveAttribute('aria-pressed', 'true');

  // Subscriber 7 (Lille) added to the graph, then opened in its card
  await ask(page, 'nom = "Abonné 7"');
  await expect.poll(() => numberIn(page, 'query-mass-count'), { timeout: 60_000 }).toBe(1);
  const listed = page.getByTestId('query-mass-row');
  await page.getByTestId('query-mass-all').click();
  await page.getByTestId('query-mass-add').click();
  await expect(page.getByTestId('query-mass-note')).toBeVisible();
  await listed.first().getByRole('button', { name: 'Abonné 7' }).click();
  await expect(page.getByTestId('imported-panel')).toBeVisible();

  // Corrected: its label and its town, its copy in the graph too
  await page.getByTestId('imported-edit').click();
  const editor = page.getByTestId('imported-editor');
  // A date property: a date and time picker
  await expect(editor.locator('input[aria-label="vu"]')).toHaveAttribute('type', 'datetime-local');
  // Its place pointed on the map: the map shown, a click fills latitude and longitude
  await editor.getByTestId('imported-edit-point').click();
  const map = page.locator('[data-edit-point]');
  await expect(page.locator('.maplibregl-canvas')).toBeVisible({ timeout: 30_000 });
  await page.locator('.maplibregl-canvas').click({ position: { x: 200, y: 200 } });
  await expect(editor.getByTestId('imported-edit-lat')).not.toHaveValue('');
  await expect(editor.getByTestId('imported-edit-lng')).not.toHaveValue('');
  await expect(map).toHaveAttribute('data-edit-point', /^-?\d/);
  // Not kept: the place emptied again
  await editor.getByTestId('imported-edit-lat').fill('');
  await editor.getByTestId('imported-edit-lng').fill('');
  await editor.getByTestId('imported-edit-label').fill('Abonné sept');
  await editor.getByRole('textbox', { name: 'ville' }).fill('Paris');
  await editor.getByTestId('imported-edit-copy').check();
  await editor.getByTestId('imported-edit-save').click();
  await expect(editor).toHaveCount(0);
  await expect(page.getByTestId('imported-panel')).toContainText('Abonné sept');
  // The value of origin under each field corrected
  const traces = page.getByTestId('imported-trace');
  await expect(traces).toHaveCount(2);
  await expect(traces.first()).toContainText('Abonné 7');
  await expect(traces.nth(1)).toContainText('Lille');
  expect(await state(page)).toEqual({ row: { label: 'Abonné sept', ville: 'Paris', edited: ['label', 'properties.ville'] }, copy: { label: 'Abonné sept', ville: 'Paris' } });

  // One undo: the row and its copy as they were, no trace left
  await undo(page);
  await expect.poll(() => state(page)).toEqual({ row: { label: 'Abonné 7', ville: 'Lille', edited: [] }, copy: { label: 'Abonné 7', ville: 'Lille' } });
  await expect(page.getByTestId('imported-trace')).toHaveCount(0);

  // Every subscriber of Brest given a status at once
  await page.evaluate(async () => (await import('/src/stores/uiStore.ts')).useUIStore.getState().setSidePanelTab('query'));
  await ask(page, 'ville = "Brest"');
  await expect.poll(() => numberIn(page, 'query-mass-count'), { timeout: 60_000 }).toBe(N / 3);
  await page.getByTestId('query-mass-edit').click();
  const bulk = page.getByTestId('datalake-edit-modal');
  await expect(bulk).toContainText(/7.?000/);
  await bulk.getByTestId('datalake-edit-key').fill('statut');
  await bulk.getByTestId('datalake-edit-value').fill('vérifié');
  await page.getByTestId('datalake-edit-confirm').click();
  await expect(bulk).toHaveCount(0, { timeout: 60_000 });
  await ask(page, 'statut = "vérifié"');
  await expect.poll(() => numberIn(page, 'query-mass-count'), { timeout: 60_000 }).toBe(N / 3);

  // One undo: none has it any more, the property gone from the DataLake (only a scan would look for it)
  await undo(page);
  await ask(page, 'ville = "Brest"');
  await expect.poll(() => numberIn(page, 'query-mass-count'), { timeout: 60_000 }).toBe(N / 3);
  await ask(page, 'statut = "vérifié"');
  await expect(page.getByTestId('query-mass-scanonly')).toContainText('statut', { timeout: 60_000 });
});
