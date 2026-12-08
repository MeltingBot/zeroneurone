import { test, expect, type Page } from '@playwright/test';
import { setupCleanEnvironment, createTestDossier, goToHomePage } from './fixtures/test-utils';

/**
 * Copies of a referential's rows in other dossiers (step 5 of docs/datalake-commun-v1.md, §7, §11): a
 * row copied into A and into B, corrected from A; at B's opening a signal counts 1, its list shows the
 * field, the copy's value then the row's, and the dossier the correction came from; realigned, the copy
 * takes the row's values in one undoable step, and the next opening signals nothing. A dossier holding
 * copies it has no entry for (as one imported from a ZIP) is signalled only for those that differ; one
 * ignored is left as it is and not signalled again. A copy just made, opened again, is not signalled.
 */

const CSV = 'nom,ville\nAlpha,Paris\nBeta,Lyon\nGamma,Nantes\n';

/** The app's own module (the dev server serves an edited one with `?t=…`), in the page. */
const LOADED = `(file) => performance.getEntriesByType('resource').map((e) => e.name).find((n) => new URL(n).pathname === file) ?? file`;

/** A row of the referential, found by its `nom`: its id, its referential, its label and time of write. */
const row = (p: Page, nom: string) =>
  p.evaluate(async ({ nom, LOADED }) => {
    const loaded = eval(LOADED) as (f: string) => string;
    const s = (await import(/* @vite-ignore */ loaded('/src/db/storageSelect.ts'))) as typeof import('../src/db/storageSelect');
    const d = (await import(/* @vite-ignore */ loaded('/src/db/importedData.ts'))) as typeof import('../src/db/importedData');
    const [ref] = await s.listReferentials();
    const page = await s.withReferentialBase(ref.id, (base) => base.scan(d.IMPORTED_ELEMENTS, { limit: 100 }));
    const doc = page.docs.find((x) => x.id.endsWith(nom)) as Record<string, unknown>;
    return { id: String(doc.id), ref: ref.id, label: doc.label, rev: (doc.rev as number | undefined) ?? null };
  }, { nom, LOADED });

/** The open dossier's id. */
const dossierOf = (p: Page) =>
  p.evaluate(async (LOADED) => {
    const loaded = eval(LOADED) as (f: string) => string;
    const { useDossierStore } = (await import(/* @vite-ignore */ loaded('/src/stores/dossierStore.ts'))) as typeof import('../src/stores/dossierStore');
    return useDossierStore.getState().currentDossier!.id as string;
  }, LOADED);

/** The open dossier's copies of the referential: label and town, by label. */
const graph = (p: Page) =>
  p.evaluate(async (LOADED) => {
    const loaded = eval(LOADED) as (f: string) => string;
    const { useDossierStore } = (await import(/* @vite-ignore */ loaded('/src/stores/dossierStore.ts'))) as typeof import('../src/stores/dossierStore');
    return useDossierStore.getState().elements
      .filter((e) => e.properties.some((x) => x.key === 'DataLakeRef'))
      .map((e) => ({ label: e.label, ville: e.properties.find((x) => x.key === 'ville')?.value ?? null }))
      .sort((a, b) => a.label.localeCompare(b.label));
  }, LOADED);

/** The registry's entries of the dossier `dossierId`: row id → alignedAt. */
const entries = (p: Page, dossierId: string) =>
  p.evaluate(async ({ dossierId, LOADED }) => {
    const loaded = eval(LOADED) as (f: string) => string;
    const { storageDb } = (await import(/* @vite-ignore */ loaded('/src/db/storageDatabase.ts'))) as typeof import('../src/db/storageDatabase');
    const list = await storageDb.referentialCopies.where('dossierId').equals(dossierId).toArray();
    return Object.fromEntries(list.map((e) => [e.rowId, e.alignedAt]));
  }, { dossierId, LOADED });

/** The open dossier's copies checked again, as at its opening: how many differ. */
const drifts = (p: Page) =>
  p.evaluate(async (LOADED) => {
    const loaded = eval(LOADED) as (f: string) => string;
    const [{ useDossierStore }, a] = (await Promise.all([
      import(/* @vite-ignore */ loaded('/src/stores/dossierStore.ts')),
      import(/* @vite-ignore */ loaded('/src/services/referentialAlign.ts')),
    ])) as [typeof import('../src/stores/dossierStore'), typeof import('../src/services/referentialAlign')];
    const s = useDossierStore.getState();
    return (await a.findDrifts(s.currentDossier!.id, s.elements)).drifts.length;
  }, LOADED);

/** The referential shown in the matrix of the open dossier, the rows `names` copied into the graph. */
async function copyRows(p: Page, names: string[]) {
  await p.getByTestId('tab-datalake').click();
  await p.getByTestId('datalake-menu-referential').click();
  await p.evaluate(async (LOADED) => {
    const loaded = eval(LOADED) as (f: string) => string;
    const { useViewStore } = (await import(/* @vite-ignore */ loaded('/src/stores/viewStore.ts'))) as typeof import('../src/stores/viewStore');
    useViewStore.getState().setDisplayMode('matrix');
  }, LOADED);
  const table = p.getByTestId('datalake-matrix');
  for (const name of names) await table.getByTestId('datalake-row').filter({ hasText: name }).getByTestId('datalake-check').check();
  await p.getByTestId('datalake-add').click();
  for (const name of names) await expect(table.getByTestId('datalake-row').filter({ hasText: name }).getByTestId('datalake-carried')).toHaveCount(1);
}

/** The dossier at `url` opened anew, its copies checked once its opening is done. */
async function open(p: Page, url: string) {
  await p.goto(url);
  await p.waitForLoadState('networkidle');
}

const signal = (p: Page) => p.getByTestId('toast').filter({ has: p.getByTestId('toast-action') });

test('copies of a corrected row are signalled at another dossier\'s opening, realigned or ignored', async ({ page }) => {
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
  const chooser = page.waitForEvent('filechooser');
  await page.getByTestId('referential-name').fill('Sociétés');
  await page.getByTestId('referential-file').click();
  await (await chooser).setFiles({ name: 'societes.csv', mimeType: 'text/csv', buffer: Buffer.from(CSV) });
  await page.locator('[data-testid="json-mapping-modal"]').getByTestId('json-mapping-target-nom').selectOption('id');
  await page.getByTestId('json-mapping-import').click();
  await expect(page.getByTestId('referential-row')).toHaveCount(1);
  const beta = await row(page, 'Beta');

  // Beta copied into A, then into B; B opened again: a copy just made is checked once, not signalled
  await open(page, urlA);
  await copyRows(page, ['Beta']);
  await open(page, urlB);
  await copyRows(page, ['Beta']);
  const dossierB = await dossierOf(page);
  expect(await entries(page, dossierB)).toEqual({ [beta.id]: 0 });
  await open(page, urlB);
  await expect.poll(() => entries(page, dossierB)).toEqual({ [beta.id]: beta.rev });
  await expect(signal(page)).toHaveCount(0);

  // Corrected from A, its copy there following: label and town
  await open(page, urlA);
  await page.evaluate(async ({ refId, id, LOADED }) => {
    const loaded = eval(LOADED) as (f: string) => string;
    const h = (await import(/* @vite-ignore */ loaded('/src/services/dataLakeEditHistory.ts'))) as typeof import('../src/services/dataLakeEditHistory');
    await h.saveElementEdit(`ref:${refId}`, id, new Map<string, unknown>([['label', 'Beta SA'], ['properties.ville', 'Lille']]), true);
  }, { refId: beta.ref, id: beta.id, LOADED });
  expect(await graph(page)).toEqual([{ label: 'Beta SA', ville: 'Lille' }]);
  const corrected = await row(page, 'Beta');

  // B opened: one copy signalled; its list shows each field, the copy's value then the row's, and A
  await open(page, urlB);
  await expect(signal(page)).toHaveCount(1);
  await expect(signal(page)).toContainText('1');
  await signal(page).getByTestId('toast-action').click();
  const modal = page.getByTestId('referential-align-modal');
  await expect(modal.getByTestId('referential-align-row')).toHaveCount(1);
  const fields = modal.getByTestId('referential-align-field');
  await expect(fields).toHaveCount(2);
  await expect(fields.nth(0)).toContainText('Beta');
  await expect(fields.nth(0)).toContainText('Beta SA');
  await expect(fields.nth(0)).toContainText('Enquête A');
  await expect(fields.nth(1)).toContainText('Lyon');
  await expect(fields.nth(1)).toContainText('Lille');
  expect(await graph(page)).toEqual([{ label: 'Beta', ville: 'Lyon' }]);

  // Nothing ticked at first: a copy changed by hand would be overwritten
  await expect(page.getByTestId('referential-align-go')).toBeDisabled();
  await expect(page.getByTestId('referential-align-ignore')).toBeDisabled();
  // Realigned: the row's values, the copy aligned on the row as read
  await page.getByTestId('referential-align-all').check();
  await page.getByTestId('referential-align-go').click();
  await expect(modal).toHaveCount(0);
  await expect.poll(() => graph(page)).toEqual([{ label: 'Beta SA', ville: 'Lille' }]);
  expect(await entries(page, dossierB)).toEqual({ [beta.id]: corrected.rev });

  // Undone in one step: the copy's values and its alignment of before
  await page.evaluate(async (LOADED) => {
    const loaded = eval(LOADED) as (f: string) => string;
    const { useHistoryStore } = (await import(/* @vite-ignore */ loaded('/src/stores/historyStore.ts'))) as typeof import('../src/stores/historyStore');
    await useHistoryStore.getState().undo();
  }, LOADED);
  await expect.poll(() => graph(page)).toEqual([{ label: 'Beta', ville: 'Lyon' }]);
  expect(await entries(page, dossierB)).toEqual({ [beta.id]: beta.rev });
  await page.evaluate(async (LOADED) => {
    const loaded = eval(LOADED) as (f: string) => string;
    const { useHistoryStore } = (await import(/* @vite-ignore */ loaded('/src/stores/historyStore.ts'))) as typeof import('../src/stores/historyStore');
    await useHistoryStore.getState().redo();
  }, LOADED);
  await expect.poll(() => graph(page)).toEqual([{ label: 'Beta SA', ville: 'Lille' }]);

  // Opened again: nothing signalled
  await open(page, urlB);
  await expect.poll(() => entries(page, dossierB)).toEqual({ [beta.id]: corrected.rev });
  expect(await drifts(page)).toBe(0);
  await expect(signal(page)).toHaveCount(0);

  // A dossier holding copies it has no entry for (as one imported from a ZIP): Alpha as its row (the file
  // imported is its source), Gamma not
  await goToHomePage(page);
  await page.locator('[data-testid="view-dossiers-link"]').click();
  await createTestDossier(page, 'Enquête C');
  const urlC = page.url();
  const [alpha, gamma] = [await row(page, 'Alpha'), await row(page, 'Gamma')];
  await page.evaluate(async ({ alpha, gamma, refId, LOADED }) => {
    const loaded = eval(LOADED) as (f: string) => string;
    const { useDossierStore } = (await import(/* @vite-ignore */ loaded('/src/stores/dossierStore.ts'))) as typeof import('../src/stores/dossierStore');
    const origin = (id: string) => [{ key: 'DataLake', value: id, type: 'text' as const }, { key: 'DataLakeRef', value: refId, type: 'text' as const }];
    const s = useDossierStore.getState();
    await s.createElement('Alpha', { x: 0, y: 0 }, { source: 'societes.csv', properties: [...origin(alpha), { key: 'ville', value: 'Paris', type: 'text' }] });
    await s.createElement('Gamma', { x: 200, y: 0 }, { source: 'societes.csv', properties: [...origin(gamma), { key: 'ville', value: 'Brest', type: 'text' }] });
  }, { alpha: alpha.id, gamma: gamma.id, refId: beta.ref, LOADED });
  const dossierC = await dossierOf(page);
  expect(await entries(page, dossierC)).toEqual({});
  await open(page, urlC);
  await expect(signal(page)).toHaveCount(1);
  await signal(page).getByTestId('toast-action').click();
  await expect(modal.getByTestId('referential-align-row')).toHaveCount(1);
  await expect(modal.getByTestId('referential-align-row')).toContainText('Gamma');
  await expect(modal.getByTestId('referential-align-field')).toContainText('Brest');
  await expect(modal.getByTestId('referential-align-field')).toContainText('Nantes');
  expect((await entries(page, dossierC))[alpha.id]).toBe(alpha.rev);

  // Ignored: the copy left as it is, not signalled again
  await modal.getByTestId('referential-align-row').getByRole('checkbox').check();
  await page.getByTestId('referential-align-ignore').click();
  await expect(modal).toHaveCount(0);
  expect(await graph(page)).toEqual([{ label: 'Alpha', ville: 'Paris' }, { label: 'Gamma', ville: 'Brest' }]);
  expect(await entries(page, dossierC)).toEqual({ [alpha.id]: alpha.rev, [gamma.id]: gamma.rev });
  await open(page, urlC);
  expect(await drifts(page)).toBe(0);
  await expect(signal(page)).toHaveCount(0);
});
