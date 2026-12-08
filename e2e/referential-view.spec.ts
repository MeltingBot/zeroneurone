import { test, expect } from '@playwright/test';
import { setupCleanEnvironment, createTestDossier, goToHomePage } from './fixtures/test-utils';

/** The referential's record of the dossier's copies and attachment (docs/datalake-commun-v1.md §3.2). */
const registry = (page: import('@playwright/test').Page) =>
  page.evaluate(async () => {
    const loaded = (file: string) => performance.getEntriesByType('resource').map((e) => e.name).find((n) => new URL(n).pathname === file) ?? file;
    const [{ storageDb }, s] = (await Promise.all([
      import(/* @vite-ignore */ loaded('/src/db/storageDatabase.ts')),
      import(/* @vite-ignore */ loaded('/src/db/storageSelect.ts')),
    ])) as [typeof import('../src/db/storageDatabase'), typeof import('../src/db/storageSelect')];
    const [ref] = await s.listReferentials();
    const copies = await storageDb.referentialCopies.toArray();
    return { dossiers: ref.dossiers, copies: copies.map((c) => c.rowId), aligned: copies.every((c) => c.alignedAt > 0) };
  });

/** The graph's elements: label, and the DataLake and referential they were copied from. */
const graph = (page: import('@playwright/test').Page) =>
  page.evaluate(async () => {
    const loaded = (file: string) => performance.getEntriesByType('resource').map((e) => e.name).find((n) => new URL(n).pathname === file) ?? file;
    const { useDossierStore } = (await import(/* @vite-ignore */ loaded('/src/stores/dossierStore.ts'))) as typeof import('../src/stores/dossierStore');
    return useDossierStore.getState().elements.map((e) => ({
      id: e.id as string,
      label: e.label,
      row: e.properties.find((p) => p.key === 'DataLake')?.value ?? null,
      ref: e.properties.find((p) => p.key === 'DataLakeRef')?.value ?? null,
    }));
  });

/**
 * A dossier shows a referential by the DataLake button of its tab bar (D3 of docs/datalake-commun-v1.md):
 * a menu with the referentials, the matrix then reads the referential's rows. A row checked is copied into
 * the graph, naming the referential (§3.3); the copy attaches the dossier (D2). Its rows are corrected
 * from a dossier, not deleted. The copy undone, the next opening detaches the dossier (§3.2).
 */
test('a dossier copies a referential\'s rows into its graph, and is attached while it holds copies', async ({ page }) => {
  await setupCleanEnvironment(page);
  await createTestDossier(page, 'Enquête');
  const dossierUrl = page.url();
  await goToHomePage(page);
  await page.locator('[data-testid="view-dossiers-link"]').click();
  await page.getByTestId('referentials-button').click();
  await page.getByTestId('referential-name').fill('Sociétés');
  const chooser = page.waitForEvent('filechooser');
  await page.getByTestId('referential-file').click();
  await (await chooser).setFiles({ name: 'societes.csv', mimeType: 'text/csv', buffer: Buffer.from('nom,ville\nAlpha,Paris\nBeta,Lyon\nGamma,Nantes\n') });
  await page.getByTestId('json-mapping-import').click();
  await expect(page.getByTestId('referential-row')).toHaveCount(1);

  // The dossier has no DataLake of its own: the button is there for the referential, its menu lists it
  await page.goto(dossierUrl);
  await page.getByTestId('tab-datalake').click();
  await expect(page.getByTestId('datalake-menu-dossier')).toHaveCount(0);
  await page.getByTestId('datalake-menu-referential').click();
  await expect(page.getByTestId('tab-datalake')).toContainText('Sociétés');
  // No tab of the dossier yet: « All » beside it, back to the graph
  await page.getByTestId('tab-all').click();
  await expect(page.getByTestId('tab-datalake')).not.toContainText('Sociétés');
  await page.getByTestId('tab-datalake').click();
  await page.getByTestId('datalake-menu-referential').click();
  await expect(page.getByTestId('tab-datalake')).toContainText('Sociétés');

  // The matrix: the referential's rows, one checked and added to the graph
  await page.evaluate(async () => {
    const loaded = (file: string) => performance.getEntriesByType('resource').map((e) => e.name).find((n) => new URL(n).pathname === file) ?? file;
    const { useViewStore } = (await import(/* @vite-ignore */ loaded('/src/stores/viewStore.ts'))) as typeof import('../src/stores/viewStore');
    useViewStore.getState().setDisplayMode('matrix');
  });
  const table = page.getByTestId('datalake-matrix');
  await expect(table.getByTestId('datalake-row')).toHaveCount(3);
  expect(await registry(page)).toEqual({ dossiers: 0, copies: [], aligned: true });
  const beta = table.getByTestId('datalake-row').filter({ hasText: 'Beta' });
  await beta.getByTestId('datalake-check').check();
  await page.getByTestId('datalake-add').click();
  await expect(beta.getByTestId('datalake-carried')).toHaveCount(1);
  const [copied] = await graph(page);
  expect(copied).toMatchObject({ label: 'Beta' });
  expect(copied.ref).not.toBeNull();
  // Its entry to be checked once (aligned at 0, §7)
  await expect.poll(() => registry(page)).toEqual({ dossiers: 1, copies: [copied.row], aligned: false });
  // Opened again: the reconciliation keeps the copy's entry and the attachment; the check finds it as its row
  await page.reload();
  await page.waitForLoadState('networkidle');
  await expect.poll(async () => (await graph(page)).length).toBe(1);
  await expect.poll(() => registry(page)).toEqual({ dossiers: 1, copies: [copied.row], aligned: true });

  // On the canvas, out of the DataLake: the copy located in its referential, its row shown there
  const shown = () => page.evaluate(async () => {
    const loaded = (file: string) => performance.getEntriesByType('resource').map((e) => e.name).find((n) => new URL(n).pathname === file) ?? file;
    const { useTabStore } = (await import(/* @vite-ignore */ loaded('/src/stores/tabStore.ts'))) as typeof import('../src/stores/tabStore');
    return { lake: useTabStore.getState().dataLake };
  });
  await page.evaluate(async () => {
    const loaded = (file: string) => performance.getEntriesByType('resource').map((e) => e.name).find((n) => new URL(n).pathname === file) ?? file;
    const [{ useTabStore }, { useViewStore }] = (await Promise.all([
      import(/* @vite-ignore */ loaded('/src/stores/tabStore.ts')),
      import(/* @vite-ignore */ loaded('/src/stores/viewStore.ts')),
    ])) as [typeof import('../src/stores/tabStore'), typeof import('../src/stores/viewStore')];
    useTabStore.getState().setDataLake(null);
    useViewStore.getState().setDisplayMode('canvas');
  });
  await page.locator(`.react-flow__node[data-id="${copied.id}"]`).click({ button: 'right' });
  await page.getByRole('menuitem', { name: /Localiser dans le DataLake|Locate in the DataLake/ }).click();
  await expect.poll(async () => (await shown()).lake).toEqual({ kind: 'referential', id: copied.ref });
  // The panel shows the referential's row, said in the graph (its copy is the referential's)
  await expect(page.getByTestId('imported-back')).toBeVisible();
  await expect(page.getByTestId('imported-add')).toHaveAttribute('title', /dans le graphe|in the graph/i);
  // Another row added from the panel (promoteImported): recorded too
  await page.evaluate(async () => {
    const loaded = (file: string) => performance.getEntriesByType('resource').map((e) => e.name).find((n) => new URL(n).pathname === file) ?? file;
    const [s, d, { useImportedFocus }] = (await Promise.all([
      import(/* @vite-ignore */ loaded('/src/db/storageSelect.ts')),
      import(/* @vite-ignore */ loaded('/src/db/importedData.ts')),
      import(/* @vite-ignore */ loaded('/src/services/importedFocus.ts')),
    ])) as [typeof import('../src/db/storageSelect'), typeof import('../src/db/importedData'), typeof import('../src/services/importedFocus')];
    const [ref] = await s.listReferentials();
    const page = await s.withReferentialBase(ref.id, (base) => base.scan(d.IMPORTED_ELEMENTS, { limit: 10 }));
    const alpha = page.docs.find((x) => x.label === 'Alpha')!;
    useImportedFocus.getState().open({ id: String(alpha.id), label: 'Alpha', kind: null });
  });
  await expect(page.getByTestId('imported-panel')).toContainText('Alpha');
  await page.getByTestId('imported-add').click();
  await expect.poll(async () => (await registry(page)).copies.length).toBe(2);
  expect((await graph(page)).map((e) => [e.label, e.ref === copied.ref]).sort()).toEqual([['Alpha', true], ['Beta', true]]);
  // Both copies checked as at an opening (§7): each as its row, by either way of copying; aligned
  const differ = await page.evaluate(async () => {
    const loaded = (file: string) => performance.getEntriesByType('resource').map((e) => e.name).find((n) => new URL(n).pathname === file) ?? file;
    const [{ useDossierStore }, a] = (await Promise.all([
      import(/* @vite-ignore */ loaded('/src/stores/dossierStore.ts')),
      import(/* @vite-ignore */ loaded('/src/services/referentialAlign.ts')),
    ])) as [typeof import('../src/stores/dossierStore'), typeof import('../src/services/referentialAlign')];
    const s = useDossierStore.getState();
    return (await a.findDrifts(s.currentDossier!.id, s.elements)).drifts.length;
  });
  expect(differ).toBe(0);
  expect(await registry(page)).toMatchObject({ copies: expect.any(Array), aligned: true });

  // A query aimed at the DataLake shown: the referential's rows found, listed without their actions
  await page.evaluate(async () => {
    const loaded = (file: string) => performance.getEntriesByType('resource').map((e) => e.name).find((n) => new URL(n).pathname === file) ?? file;
    const [{ useUIStore }, { useQueryStore }] = (await Promise.all([import(/* @vite-ignore */ loaded('/src/stores/uiStore.ts')), import(/* @vite-ignore */ loaded('/src/stores/queryStore.ts'))])) as [typeof import('../src/stores/uiStore'), typeof import('../src/stores/queryStore')];
    useUIStore.getState().setSidePanelTab('query');
    useQueryStore.getState().setEditorMode('text');
  });
  await page.locator('textarea').first().fill('ville = "Lyon"');
  await expect(page.getByTestId('query-target-mass')).toHaveAttribute('aria-pressed', 'true');
  const scan = page.getByTestId('query-mass-scan');
  if (await scan.isVisible().catch(() => false)) await scan.click();
  await expect.poll(async () => (await page.getByTestId('query-mass-count').textContent())?.replace(/\D/g, ''), { timeout: 30_000 }).toBe('1');
  // Its rows corrected from a dossier (step 4), not deleted: other dossiers' copies would lose them
  await expect(page.getByTestId('query-mass-edit')).toHaveCount(1);
  await expect(page.getByTestId('query-mass-delete')).toHaveCount(0);

  // The copies gone (one undone, one deleted): their entries and the attachment stay until the dossier opens again, then go
  await page.evaluate(async () => {
    const loaded = (file: string) => performance.getEntriesByType('resource').map((e) => e.name).find((n) => new URL(n).pathname === file) ?? file;
    const [{ useHistoryStore }, { useDossierStore }] = (await Promise.all([
      import(/* @vite-ignore */ loaded('/src/stores/historyStore.ts')),
      import(/* @vite-ignore */ loaded('/src/stores/dossierStore.ts')),
    ])) as [typeof import('../src/stores/historyStore'), typeof import('../src/stores/dossierStore')];
    // Alpha's copy undone; Beta's, made before the reload, deleted
    await useHistoryStore.getState().undo();
    await useDossierStore.getState().deleteElements(useDossierStore.getState().elements.map((e) => e.id));
  });
  await expect.poll(() => graph(page)).toEqual([]);
  await page.reload();
  await page.waitForLoadState('networkidle');
  await expect.poll(() => registry(page)).toEqual({ dossiers: 0, copies: [], aligned: true });
});

/**
 * A dossier with a DataLake of its own and a referential: the menu offers both, the views go from one to
 * the other and back. What was set on one (a tag filtered, an element shown in the panel) goes with it;
 * the rows carried to the graph from the dossier's are not said carried in the referential, and the
 * other way round, though their ids are the same (§3.3); a correction of the dossier's DataLake carried
 * to its copies leaves the referential's copy as it is.
 */
test('the DataLake menu goes from the dossier\'s DataLake to a referential and back', async ({ page }) => {
  test.setTimeout(240_000);
  await setupCleanEnvironment(page);
  // Past the mass import's threshold (MASS_SUGGEST): the dossier's own DataLake
  const records = Array.from({ length: 21_000 }, (_, i) => ({ nom: `Abonné ${i}`, ville: ['Lyon', 'Lille', 'Brest'][i % 3] }));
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
  const dossierUrl = page.url();

  await goToHomePage(page);
  await page.locator('[data-testid="view-dossiers-link"]').click();
  await page.getByTestId('referentials-button').click();
  await page.getByTestId('referential-name').fill('Sociétés');
  const chooser = page.waitForEvent('filechooser');
  await page.getByTestId('referential-file').click();
  await (await chooser).setFiles({ name: 'societes.csv', mimeType: 'text/csv', buffer: Buffer.from('nom,ville\nAlpha,Paris\nBeta,Lyon\nGamma,Nantes\n') });
  await page.getByTestId('json-mapping-import').click();
  await expect(page.getByTestId('referential-row')).toHaveCount(1);

  await page.goto(dossierUrl);
  const lake = page.getByTestId('tab-datalake');
  await lake.click();
  await expect(page.getByTestId('datalake-menu-dossier')).toHaveCount(1);
  await expect(page.getByTestId('datalake-menu-referential')).toHaveCount(1);
  await page.getByTestId('datalake-menu-dossier').click();
  await page.evaluate(async () => {
    const loaded = (file: string) => performance.getEntriesByType('resource').map((e) => e.name).find((n) => new URL(n).pathname === file) ?? file;
    const { useViewStore } = (await import(/* @vite-ignore */ loaded('/src/stores/viewStore.ts'))) as typeof import('../src/stores/viewStore');
    useViewStore.getState().setDisplayMode('matrix');
  });
  const table = page.getByTestId('datalake-matrix');
  await expect(page.getByTestId('datalake-count')).toContainText(/21.?000/, { timeout: 30_000 });

  // A row of the dossier's DataLake carried to the graph
  await table.getByTestId('datalake-check').first().check();
  await page.getByTestId('datalake-add').click();
  await expect(table.getByTestId('datalake-carried')).toHaveCount(1);
  // The same id in the referential (ids made from a value are the same from one import to another)
  const carriedId = await table.locator('[data-carried="true"]').getAttribute('data-id');
  await page.evaluate(async (id) => {
    const loaded = (file: string) => performance.getEntriesByType('resource').map((e) => e.name).find((n) => new URL(n).pathname === file) ?? file;
    const s = (await import(/* @vite-ignore */ loaded('/src/db/storageSelect.ts'))) as typeof import('../src/db/storageSelect');
    const d = (await import(/* @vite-ignore */ loaded('/src/db/importedData.ts'))) as typeof import('../src/db/importedData');
    const [ref] = await s.listReferentials();
    await s.withReferentialBase(ref.id, (base) => base.putMany(d.IMPORTED_ELEMENTS, [{ id, label: 'Delta', properties: {} } as never]));
  }, carriedId);

  // Something set on the dossier's DataLake: a tag filtered, an element shown in the panel
  const state = () =>
    page.evaluate(async () => {
      const loaded = (file: string) => performance.getEntriesByType('resource').map((e) => e.name).find((n) => new URL(n).pathname === file) ?? file;
      const [{ useDataLakeTagFilter }, { useImportedFocus }] = (await Promise.all([
        import(/* @vite-ignore */ loaded('/src/services/dataLakeTagFilter.ts')),
        import(/* @vite-ignore */ loaded('/src/services/importedFocus.ts')),
      ])) as [typeof import('../src/services/dataLakeTagFilter'), typeof import('../src/services/importedFocus')];
      return { tag: useDataLakeTagFilter.getState().tag, flyTo: useImportedFocus.getState().flyTo, link: useImportedFocus.getState().currentLink?.id ?? null };
    });
  await page.evaluate(async () => {
    const loaded = (file: string) => performance.getEntriesByType('resource').map((e) => e.name).find((n) => new URL(n).pathname === file) ?? file;
    const [{ useDataLakeTagFilter }, { useImportedFocus }] = (await Promise.all([
      import(/* @vite-ignore */ loaded('/src/services/dataLakeTagFilter.ts')),
      import(/* @vite-ignore */ loaded('/src/services/importedFocus.ts')),
    ])) as [typeof import('../src/services/dataLakeTagFilter'), typeof import('../src/services/importedFocus')];
    useDataLakeTagFilter.getState().setTag('abonnes');
    useImportedFocus.setState({ flyTo: 'x', currentLink: { id: 'l', fromId: 'a', toId: 'b', at: null, label: null, place: null, area: null, gapMs: null, fixes: [] } });
  });
  expect(await state()).toEqual({ tag: 'abonnes', flyTo: 'x', link: 'l' });

  // The referential: its own rows, none carried; what was set on the dossier's gone
  await lake.click();
  await page.getByTestId('datalake-menu-referential').click();
  await expect(lake).toContainText('Sociétés');
  await expect(table.getByTestId('datalake-row')).toHaveCount(4);
  await expect(table.locator(`[data-id="${carriedId}"]`)).toHaveCount(1);
  await expect(table.getByTestId('datalake-carried')).toHaveCount(0);
  expect(await state()).toEqual({ tag: null, flyTo: null, link: null });

  // The referential's row of the same id carried too: a second element, said carried here only
  const delta = table.locator(`[data-id="${carriedId}"]`);
  await delta.getByTestId('datalake-check').check();
  await page.getByTestId('datalake-add').click();
  await expect(table.getByTestId('datalake-carried')).toHaveCount(1);
  await expect(delta.getByTestId('datalake-carried')).toHaveCount(1);
  await expect.poll(async () => (await graph(page)).map((e) => [e.row, e.ref !== null]).sort()).toEqual([[carriedId, false], [carriedId, true]]);

  // Back to the dossier's: its rows, the one carried still said so
  await lake.click();
  await page.getByTestId('datalake-menu-dossier').click();
  await expect(lake).not.toContainText('Sociétés');
  await expect(page.getByTestId('datalake-count')).toContainText(/21.?000/, { timeout: 30_000 });
  await expect(table.getByTestId('datalake-carried')).toHaveCount(1);
  // A correction of the dossier's row, carried to its copies: the referential's copy of the same id untouched
  await page.evaluate(async (id) => {
    const loaded = (file: string) => performance.getEntriesByType('resource').map((e) => e.name).find((n) => new URL(n).pathname === file) ?? file;
    const [h, { useDossierStore }] = (await Promise.all([
      import(/* @vite-ignore */ loaded('/src/services/dataLakeEditHistory.ts')),
      import(/* @vite-ignore */ loaded('/src/stores/dossierStore.ts')),
    ])) as [typeof import('../src/services/dataLakeEditHistory'), typeof import('../src/stores/dossierStore')];
    await h.saveElementEdit(useDossierStore.getState().currentDossier!.id, id!, new Map([['label', 'Corrigé']]), true);
  }, carriedId);
  await expect.poll(async () => (await graph(page)).map((e) => [e.label, e.ref !== null]).sort()).toEqual([['Corrigé', false], ['Delta', true]]);
  // A query saved on the referential, applied from the dossier's DataLake: the view follows it; one saved on a
  // referential that is no longer here leaves the view where it is
  const apply = (referentialId: string | null) =>
    page.evaluate(async (wanted) => {
      const loaded = (file: string) => performance.getEntriesByType('resource').map((e) => e.name).find((n) => new URL(n).pathname === file) ?? file;
      const [s, { useQueryStore }, { parseQuery }] = (await Promise.all([
        import(/* @vite-ignore */ loaded('/src/db/storageSelect.ts')),
        import(/* @vite-ignore */ loaded('/src/stores/queryStore.ts')),
        import(/* @vite-ignore */ loaded('/src/services/query/parser.ts')),
      ])) as [typeof import('../src/db/storageSelect'), typeof import('../src/stores/queryStore'), typeof import('../src/services/query/parser')];
      const [ref] = await s.listReferentials();
      const text = 'ville = "Lyon"';
      useQueryStore.getState().applySavedQuery({
        id: 'q1', dossierId: 'd', name: 'Lyon', description: '', ast: parseQuery(text).ast, queryText: text,
        defaultOutput: 'table', tableColumns: null, target: { kind: 'referential', id: wanted ?? ref.id },
        createdAt: new Date(), updatedAt: new Date(),
      } as never);
    }, referentialId);
  await apply('absent');
  await expect.poll(() => page.evaluate(async () => {
    const loaded = (file: string) => performance.getEntriesByType('resource').map((e) => e.name).find((n) => new URL(n).pathname === file) ?? file;
    const { useQueryStore } = (await import(/* @vite-ignore */ loaded('/src/stores/queryStore.ts'))) as typeof import('../src/stores/queryStore');
    const q = useQueryStore.getState();
    return { text: q.currentText, target: q.massTarget?.kind ?? null };
  })).toEqual({ text: 'ville = "Lyon"', target: 'dossier' });
  await expect(lake).not.toContainText('Sociétés');
  await apply(null);
  await expect(lake).toContainText('Sociétés');
  await expect(table.getByTestId('datalake-row')).toHaveCount(4);
});
