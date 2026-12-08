import { test, expect, type Page } from '@playwright/test';
import { setupCleanEnvironment, createTestDossier, goToHomePage } from './fixtures/test-utils';

/**
 * Corrections of a referential's rows (step 4 of docs/datalake-commun-v1.md): one version of each row for
 * every dossier. A row corrected from the dossier A is read so from the dossier B, in another tab (which
 * writes through the first, holding the base); each write stamps the row (`rev`) and its trace names the
 * dossier it came from. The correction carried to the graph reaches the referential's copy only, not a copy
 * of the dossier's own DataLake under the same id. Undone, the row comes back, stamped again. Imported
 * again with « replace », a corrected row keeps its correction.
 */

const CSV = 'nom,ville\nAlpha,Paris\nBeta,Lyon\nGamma,Nantes\n';

/** The app's own module (the dev server serves an edited one with `?t=…`), in the page. */
const LOADED = `(file) => performance.getEntriesByType('resource').map((e) => e.name).find((n) => new URL(n).pathname === file) ?? file`;

/** A row of the referential, found by its `nom`: its label, town, traces and time of write. */
const row = (p: Page, nom: string) =>
  p.evaluate(async ({ nom, LOADED }) => {
    const loaded = eval(LOADED) as (f: string) => string;
    const s = (await import(/* @vite-ignore */ loaded('/src/db/storageSelect.ts'))) as typeof import('../src/db/storageSelect');
    const d = (await import(/* @vite-ignore */ loaded('/src/db/importedData.ts'))) as typeof import('../src/db/importedData');
    const [ref] = await s.listReferentials();
    const page = await s.withReferentialBase(ref.id, (base) => base.scan(d.IMPORTED_ELEMENTS, { limit: 100 }));
    const doc = page.docs.find((x) => (x.properties as Record<string, unknown> | undefined)?.nom === nom || x.id.endsWith(nom)) as Record<string, unknown>;
    return { id: String(doc.id), ref: ref.id, label: doc.label, ville: (doc.properties as Record<string, unknown>)?.ville, edited: doc.edited ?? null, rev: (doc.rev as number | undefined) ?? null };
  }, { nom, LOADED });

/** The open dossier's id. */
const dossierOf = (p: Page) =>
  p.evaluate(async (LOADED) => {
    const loaded = eval(LOADED) as (f: string) => string;
    const { useDossierStore } = (await import(/* @vite-ignore */ loaded('/src/stores/dossierStore.ts'))) as typeof import('../src/stores/dossierStore');
    return useDossierStore.getState().currentDossier!.id as string;
  }, LOADED);

/** A row's field corrected from the open dossier, carried to its copies in the graph. */
const correct = (p: Page, refId: string, id: string, field: string, value: string) =>
  p.evaluate(async ({ refId, id, field, value, LOADED }) => {
    const loaded = eval(LOADED) as (f: string) => string;
    const h = (await import(/* @vite-ignore */ loaded('/src/services/dataLakeEditHistory.ts'))) as typeof import('../src/services/dataLakeEditHistory');
    await h.saveElementEdit(`ref:${refId}`, id, new Map([[field, value]]), true);
  }, { refId, id, field, value, LOADED });
const relabel = (p: Page, refId: string, id: string, label: string) => correct(p, refId, id, 'label', label);

/** A query on the DataLake shown, typed in the query panel: how many rows it finds. */
async function found(p: Page, text: string): Promise<string> {
  await p.evaluate(async (LOADED) => {
    const loaded = eval(LOADED) as (f: string) => string;
    const [{ useUIStore }, { useQueryStore }] = (await Promise.all([import(/* @vite-ignore */ loaded('/src/stores/uiStore.ts')), import(/* @vite-ignore */ loaded('/src/stores/queryStore.ts'))])) as [typeof import('../src/stores/uiStore'), typeof import('../src/stores/queryStore')];
    useUIStore.getState().setSidePanelTab('query');
    useQueryStore.getState().setEditorMode('text');
  }, LOADED);
  await p.locator('textarea').first().fill(text);
  await expect(p.getByTestId('query-target-mass')).toHaveAttribute('aria-pressed', 'true');
  const scan = p.getByTestId('query-mass-scan');
  if (await scan.isVisible().catch(() => false)) await scan.click();
  let n = '';
  await expect.poll(async () => (n = (await p.getByTestId('query-mass-count').textContent())?.replace(/\D/g, '') ?? ''), { timeout: 30_000 }).toMatch(/^\d+$/);
  return n;
}

const graph = (p: Page) =>
  p.evaluate(async (LOADED) => {
    const loaded = eval(LOADED) as (f: string) => string;
    const { useDossierStore } = (await import(/* @vite-ignore */ loaded('/src/stores/dossierStore.ts'))) as typeof import('../src/stores/dossierStore');
    return useDossierStore.getState().elements.map((e) => ({ label: e.label, ref: e.properties.some((x) => x.key === 'DataLakeRef') })).sort((a, b) => a.label.localeCompare(b.label));
  }, LOADED);

/** The referential imported from the home page, `nom` taken as the rows' id; `replace`: rows already there rewritten. */
async function importReferential(page: Page, csv: string, again: boolean, replace = false) {
  const chooser = page.waitForEvent('filechooser');
  if (again) await page.getByTestId('referential-reimport').click();
  else {
    await page.getByTestId('referential-name').fill('Sociétés');
    await page.getByTestId('referential-file').click();
  }
  await (await chooser).setFiles({ name: 'societes.csv', mimeType: 'text/csv', buffer: Buffer.from(csv) });
  const modal = page.locator('[data-testid="json-mapping-modal"]');
  await modal.getByTestId('json-mapping-target-nom').selectOption('id');
  if (replace) await modal.getByTestId('json-mapping-mass-replace').check();
  await modal.getByTestId('json-mapping-import').click();
  await expect(page.getByTestId('referential-row')).toHaveCount(1);
}

test('a referential\'s rows corrected from one dossier are read so from another, undone, and kept at a re-import', async ({ page, context }) => {
  test.setTimeout(180_000);
  await setupCleanEnvironment(page);
  await createTestDossier(page, 'Enquête A');
  const urlA = page.url();
  await goToHomePage(page);
  await page.locator('[data-testid="view-dossiers-link"]').click();
  await createTestDossier(page, 'Enquête B');
  const urlB = page.url();
  await goToHomePage(page);
  await page.locator('[data-testid="view-dossiers-link"]').click();
  await page.getByTestId('referentials-button').click();
  await importReferential(page, CSV, false);

  // Dossier A: the referential shown, Beta copied into the graph; a copy of the dossier's own DataLake under the same id
  await page.goto(urlA);
  await page.getByTestId('tab-datalake').click();
  await page.getByTestId('datalake-menu-referential').click();
  await page.evaluate(async (LOADED) => {
    const loaded = eval(LOADED) as (f: string) => string;
    const { useViewStore } = (await import(/* @vite-ignore */ loaded('/src/stores/viewStore.ts'))) as typeof import('../src/stores/viewStore');
    useViewStore.getState().setDisplayMode('matrix');
  }, LOADED);
  const table = page.getByTestId('datalake-matrix');
  const betaRow = table.getByTestId('datalake-row').filter({ hasText: 'Beta' });
  await betaRow.getByTestId('datalake-check').check();
  await page.getByTestId('datalake-add').click();
  await expect(betaRow.getByTestId('datalake-carried')).toHaveCount(1);
  const beta = await row(page, 'Beta');
  expect(beta.rev).not.toBeNull();
  await page.evaluate(async ({ id, LOADED }) => {
    const loaded = eval(LOADED) as (f: string) => string;
    const { useDossierStore } = (await import(/* @vite-ignore */ loaded('/src/stores/dossierStore.ts'))) as typeof import('../src/stores/dossierStore');
    await useDossierStore.getState().createElement('Beta du dossier', { x: 500, y: 0 }, { properties: [{ key: 'DataLake', value: id, type: 'text' }] });
  }, { id: beta.id, LOADED });
  const dossierA = await dossierOf(page);

  // The card's pencil is offered on a referential's row
  await page.evaluate(async ({ id, LOADED }) => {
    const loaded = eval(LOADED) as (f: string) => string;
    const [{ useImportedFocus }, { useUIStore }] = (await Promise.all([
      import(/* @vite-ignore */ loaded('/src/services/importedFocus.ts')),
      import(/* @vite-ignore */ loaded('/src/stores/uiStore.ts')),
    ])) as [typeof import('../src/services/importedFocus'), typeof import('../src/stores/uiStore')];
    useImportedFocus.getState().open({ id, label: 'Beta', kind: null });
    useUIStore.getState().setSidePanelTab('imported');
  }, { id: beta.id, LOADED });
  await expect(page.getByTestId('imported-edit')).toBeVisible();

  // Dossier B in a second tab, the referential shown and queried before any correction
  const other = await context.newPage();
  await other.goto(urlB);
  await other.waitForLoadState('networkidle');
  await other.getByTestId('tab-datalake').click();
  await other.getByTestId('datalake-menu-referential').click();
  expect(await found(other, 'ville = "Lyon"')).toBe('1');

  // Corrected from A, carried to the graph: the referential's copy follows, the dossier's own copy does not
  await relabel(page, beta.ref, beta.id, 'Beta SA');
  const corrected = await row(page, 'Beta');
  expect(corrected.label).toBe('Beta SA');
  expect(corrected.edited).toEqual({ label: { before: 'Beta', at: expect.any(Number), dossierId: dossierA } });
  expect(corrected.rev!).toBeGreaterThan(beta.rev!);
  await expect.poll(() => graph(page)).toEqual([{ label: 'Beta du dossier', ref: false }, { label: 'Beta SA', ref: true }]);
  // A town corrected from A: a query of B, open since before, finds the row by its new value
  await correct(page, beta.ref, beta.id, 'properties.ville', 'Lille');
  expect(await found(other, 'ville = "Lille"')).toBe('1');
  expect(await found(other, 'ville = "Lyon"')).toBe('0');

  // From B, in the second tab (its base reached through the first): the correction read, and one of its own written
  expect((await row(other, 'Beta')).label).toBe('Beta SA');
  const dossierB = await dossierOf(other);
  const gamma = await row(other, 'Gamma');
  await relabel(other, gamma.ref, gamma.id, 'Gamma corrigée');
  const fromB = await row(page, 'Gamma');
  expect(fromB.label).toBe('Gamma corrigée');
  expect(fromB.edited).toEqual({ label: { before: 'Gamma', at: expect.any(Number), dossierId: dossierB } });
  await other.close();

  // Both undone in A: the row and its copy come back, the row stamped again
  await page.evaluate(async (LOADED) => {
    const loaded = eval(LOADED) as (f: string) => string;
    const { useHistoryStore } = (await import(/* @vite-ignore */ loaded('/src/stores/historyStore.ts'))) as typeof import('../src/stores/historyStore');
    // The town, then the label
    await useHistoryStore.getState().undo();
    await useHistoryStore.getState().undo();
  }, LOADED);
  await expect.poll(async () => (await row(page, 'Beta')).label).toBe('Beta');
  const undone = await row(page, 'Beta');
  expect(undone.edited).toBeNull();
  expect(undone.ville).toBe('Lyon');
  expect(undone.rev!).toBeGreaterThan(corrected.rev!);
  await expect.poll(() => graph(page)).toEqual([{ label: 'Beta', ref: true }, { label: 'Beta du dossier', ref: false }]);

  // Imported again with « replace »: Gamma takes its new town, keeps the label corrected from B; the
  // value imported becomes its value of origin
  await goToHomePage(page);
  await page.locator('[data-testid="view-dossiers-link"]').click();
  await page.getByTestId('referentials-button').click();
  await importReferential(page, 'nom,ville\nGamma,Rennes\n', true, true);
  await expect.poll(async () => (await row(page, 'Gamma')).ville).toBe('Rennes');
  const kept = await row(page, 'Gamma');
  expect(kept.label).toBe('Gamma corrigée');
  expect(kept.edited).toEqual({ label: { before: 'Gamma', at: fromB.edited!.label.at, dossierId: dossierB } });
  expect(kept.rev!).toBeGreaterThan(fromB.rev!);
});
