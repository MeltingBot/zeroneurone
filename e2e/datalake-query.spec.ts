import { test, expect, type Page } from '@playwright/test';
import { setupCleanEnvironment, runMassQuery } from './fixtures/test-utils';

/**
 * ZNQuery on the imported mass: 30 000 subscribers imported in mass, the
 * DataLake open, the query panel aims at the mass by default (a toggle takes
 * it back to the graph). A query the indexes present do not serve waits for a
 * click to build them; then it is answered, counted exactly, listed page by
 * page, and the rows checked go to the graph in one undo step. A condition
 * without meaning on the mass is refused; one only a scan reads is scanned
 * step by step, on clicks. Leaving the DataLake gives the query back to the graph.
 */

const N = 30_000;

async function numberIn(page: Page, testId: string): Promise<number> {
  const text = (await page.getByTestId(testId).textContent()) ?? '';
  return Number(text.replace(/[^\d]/g, ''));
}

const elementCount = (page: Page) => page.evaluate(async () => (await import('/src/stores/dossierStore.ts')).useDossierStore.getState().elements.length);

async function ask(page: Page, text: string) {
  const area = page.locator('textarea').first();
  await area.fill('');
  await area.fill(text);
  await runMassQuery(page);
}

test('a query on the imported mass: indexes built by themselves, counted, listed, added; refused; scanned step by step', async ({ page }) => {
  test.setTimeout(240_000);
  await setupCleanEnvironment(page);
  const records = Array.from({ length: N }, (_, i) => ({ nom: `Abonné ${i}`, telephone: `+3360${String(i).padStart(7, '0')}`, ville: ['Lyon', 'Lille', 'Brest'][i % 3] }));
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
  await expect.poll(() => page.evaluate(async () => (await import('/src/stores/tabStore.ts')).useTabStore.getState().dataLake?.kind)).toBe('dossier');

  // The query panel, in text: aimed at the mass
  await page.evaluate(async () => {
    const [{ useUIStore }, { useQueryStore }] = await Promise.all([import('/src/stores/uiStore.ts'), import('/src/stores/queryStore.ts')]);
    useUIStore.getState().setSidePanelTab('query');
    useQueryStore.getState().setEditorMode('text');
  });
  await expect(page.getByTestId('query-target-mass')).toHaveAttribute('aria-pressed', 'true');

  // No index on the field: nothing run before the click
  await ask(page, 'ville = "Lyon"');
  await expect(page.getByTestId('query-mass-count')).toHaveCount(0);
  await expect.poll(() => numberIn(page, 'query-mass-count'), { timeout: 60_000 }).toBe(N / 3);
  // The graph's results and views untouched
  expect(await page.evaluate(async () => (await import('/src/stores/queryStore.ts')).useQueryStore.getState().results)).toBeNull();
  // The DataLake's canvas: the elements found put forward, the rest faded
  await expect(page.getByTestId('canvas-mass-layer')).toHaveAttribute('data-mass-active', String(N / 3), { timeout: 30_000 });

  // Listed page by page, checked, added in one undo step
  const listed = page.getByTestId('query-mass-row');
  await expect(listed).toHaveCount(200);
  await expect(listed.first()).toContainText('Abonné');
  await page.getByTestId('query-mass-more').click();
  await expect(listed).toHaveCount(400);
  // « Select all »: the first 500 found (the pages not shown yet read first), the most added at once
  await page.getByTestId('query-mass-all').click();
  await expect(page.getByTestId('query-mass-add')).toContainText('500');
  await expect(listed).toHaveCount(600);
  await page.getByTestId('query-mass-add').click();
  await expect(page.getByTestId('query-mass-note')).toBeVisible();
  expect(await elementCount(page)).toBe(500);
  const carried = await page.evaluate(async () => {
    const els = (await import('/src/stores/dossierStore.ts')).useDossierStore.getState().elements;
    return els.every((el) => el.properties.some((p) => p.key === 'DataLake') && el.properties.some((p) => p.key === 'ville' && p.value === 'Lyon'));
  });
  expect(carried).toBe(true);
  // Added to the graph: the mass's answer is not run again
  await expect(listed).toHaveCount(600);
  await page.evaluate(async () => (await import('/src/stores/historyStore.ts')).useHistoryStore.getState().undo());
  await expect.poll(() => elementCount(page)).toBe(0);

  // Asked again: the index stays, the query is answered at once
  await ask(page, 'ville = "Brest"');
  await expect.poll(() => numberIn(page, 'query-mass-count'), { timeout: 30_000 }).toBe(N / 3);
  await expect(page.getByTestId('query-mass-indexing')).toHaveCount(0);

  // A substring: its trigram index built, one subscriber found, opened in the imported data panel
  await ask(page, 'telephone CONTAINS "0012345"');
  await expect.poll(() => numberIn(page, 'query-mass-count'), { timeout: 60_000 }).toBe(1);
  await expect(listed).toHaveCount(1);
  await listed.first().getByRole('button', { name: 'Abonné 12345' }).click();
  await expect(page.getByTestId('imported-panel')).toBeVisible();
  await page.evaluate(async () => (await import('/src/stores/uiStore.ts')).useUIStore.getState().setSidePanelTab('query'));

  // A field of the graph only: refused, nothing read
  await ask(page, 'confidence > 50');
  await expect(page.getByTestId('query-mass-refused')).toContainText('confidence');
  await expect(listed).toHaveCount(0);
  await expect(page.getByTestId('query-mass-scan')).toHaveCount(0);

  // A key no element holds: read only by a scan, step by step on clicks
  await page.evaluate(async () => (await import('/src/services/massQuery.ts')).useMassQuery.setState({ scanBudget: 10_000 }));
  await ask(page, 'inconnue = "x"');
  await expect(page.getByTestId('query-mass-scanonly')).toContainText('inconnue');
  // Read step after step to the end, by itself
  await page.getByTestId('query-mass-scan').click();
  await expect(page.getByTestId('query-mass-scan-progress')).toContainText(/30.?000 \/ 30.?000/);
  await expect(page.getByTestId('query-mass-continue')).toHaveCount(0);
  await expect(page.getByTestId('query-mass-stop')).toHaveCount(0);
  // Stopped, then gone on from there
  await page.evaluate(async () => (await import('/src/services/massQuery.ts')).useMassQuery.setState({ scanBudget: 200 }));
  await ask(page, 'autre = "y"');
  await page.getByTestId('query-mass-scan').click();
  await page.getByTestId('query-mass-stop').click();
  await expect(page.getByTestId('query-mass-continue')).toBeVisible();
  const stoppedAt = await numberIn(page, 'query-mass-scan-progress');
  expect(stoppedAt).toBeLessThan(30_000 * 100_000); // « read / total »: the read part below the total
  await page.getByTestId('query-mass-continue').click();
  await expect(page.getByTestId('query-mass-scan-progress')).toContainText(/30.?000 \/ 30.?000/, { timeout: 60_000 });
  await expect(page.getByTestId('query-mass-continue')).toHaveCount(0);
  await expect(page.getByTestId('query-mass-empty')).toBeVisible();
  expect(await numberIn(page, 'query-mass-count')).toBe(0);

  // WITHIN on the DataLake's links: subscriber 7 calls 8, 9 calls 7, 8 calls 20 (two hops away)
  const dossierId = page.url().split('/dossier/')[1]?.split(/[?#/]/)[0] ?? '';
  await page.evaluate(async (dossierId) => {
    const [{ withDossierBase }, { IMPORTED_ELEMENTS, IMPORTED_LINKS, IMPORTED_EDGES }, { onAnyPluginEvent }] = await Promise.all([
      import('/src/db/storageSelect.ts'), import('/src/db/importedData.ts'), import('/src/plugins/pluginEventBus.ts'),
    ]);
    const w = window as unknown as { __queries: unknown[] };
    w.__queries = [];
    onAnyPluginEvent((e) => {
      if (e.type === 'query:executed') w.__queries.push(e.meta);
    });
    await withDossierBase(dossierId as never, async (base) => {
      const idOf = new Map<string, string>();
      for (let after: string | null = null; ; ) {
        const page: { docs: { id: string; label?: unknown }[]; next: string | null } = await base.scan(IMPORTED_ELEMENTS, { limit: 10_000, after });
        for (const d of page.docs) idOf.set(String(d.label), d.id);
        if ((after = page.next) === null) break;
      }
      const id = (n: number) => idOf.get(`Abonné ${n}`)!;
      await base.ensureCollection(IMPORTED_LINKS, { edges: IMPORTED_EDGES });
      await base.putMany(IMPORTED_LINKS, [
        { id: 'call-1', fromId: id(7), toId: id(8), at: 1 },
        { id: 'call-2', fromId: id(9), toId: id(7), at: 2 },
        { id: 'call-3', fromId: id(8), toId: id(20), at: 3 },
      ] as never);
    });
  }, dossierId);
  await ask(page, 'WITHIN 1 HOPS OF (nom = "Abonné 7")');
  await expect.poll(() => numberIn(page, 'query-mass-count'), { timeout: 60_000 }).toBe(3);
  await expect(listed).toHaveCount(3);
  await ask(page, 'WITHIN 2 HOPS OF (nom = "Abonné 7") AND ville = "Brest"');
  // 7, 8, 9, 20: Brest are 8 and 20 (i % 3 === 2)
  await expect.poll(() => numberIn(page, 'query-mass-count'), { timeout: 30_000 }).toBe(2);
  // Told to the plugins: the text, the elements found, on the DataLake, complete
  await expect.poll(() => page.evaluate(() => (window as unknown as { __queries: { text: string }[] }).__queries.at(-1)), { timeout: 10_000 })
    .toEqual({ text: 'WITHIN 2 HOPS OF (nom = "Abonné 7") AND ville = "Brest"', elements: 2, links: 0, target: 'datalake', complete: true });

  // WITHIN along the calls, against them, at exactly 2 hops (docs/znquery-graphe-v1.md)
  await ask(page, 'WITHIN 1 HOPS FROM (nom = "Abonné 7")');
  await expect.poll(() => numberIn(page, 'query-mass-count'), { timeout: 30_000 }).toBe(2); // 7, and 8 it called
  await ask(page, 'WITHIN 1 HOPS TO (nom = "Abonné 7")');
  await expect.poll(() => numberIn(page, 'query-mass-count'), { timeout: 30_000 }).toBe(2); // 7, and 9 who called it
  await ask(page, 'WITHIN 2..2 HOPS OF (nom = "Abonné 7")');
  await expect.poll(() => numberIn(page, 'query-mass-count'), { timeout: 30_000 }).toBe(1); // 20
  // VIA on something else than dates: refused on the DataLake
  await ask(page, 'WITHIN 1 HOPS OF (nom = "Abonné 7") VIA (label = "sms")');
  await expect(page.getByTestId('query-mass-refused-via')).toBeVisible({ timeout: 30_000 });
  // PATH along the calls: 9 → 7 → 8 → 20; none back
  await ask(page, 'PATH FROM (nom = "Abonné 9") TO (nom = "Abonné 20")');
  await expect.poll(() => numberIn(page, 'query-mass-count'), { timeout: 30_000 }).toBe(4);
  await ask(page, 'PATH BETWEEN (nom = "Abonné 20") AND (nom = "Abonné 9")');
  await expect.poll(() => numberIn(page, 'query-mass-count'), { timeout: 30_000 }).toBe(4);
  await ask(page, 'PATH FROM (nom = "Abonné 20") TO (nom = "Abonné 9")');
  await expect(page.getByTestId('query-mass-empty')).toBeVisible({ timeout: 30_000 });
  // SHARES CONTACT: 30 calls 8 at the same time as 7 did
  await page.evaluate(async (dossierId) => {
    const [{ withDossierBase }, { IMPORTED_ELEMENTS, IMPORTED_LINKS }] = await Promise.all([import('/src/db/storageSelect.ts'), import('/src/db/importedData.ts')]);
    await withDossierBase(dossierId as never, async (base) => {
      const ids = new Map<string, string>();
      for (let after: string | null = null; ; ) {
        const page: { docs: { id: string; label?: unknown }[]; next: string | null } = await base.scan(IMPORTED_ELEMENTS, { limit: 10_000, after });
        for (const d of page.docs) ids.set(String(d.label), d.id);
        if ((after = page.next) === null) break;
      }
      await base.putMany(IMPORTED_LINKS, [{ id: 'call-4', fromId: ids.get('Abonné 30')!, toId: ids.get('Abonné 8')!, at: 1 }] as never);
    });
  }, dossierId);
  await ask(page, 'SHARES CONTACT FROM (nom = "Abonné 7") WITHIN 1min');
  await expect.poll(() => numberIn(page, 'query-mass-count'), { timeout: 30_000 }).toBe(1); // 30
  // Why, under the row: the contact in common (8), the other number (7), the two dates, their gap
  await expect(listed.first()).toContainText(/via Abonné 8.*Abonné 7.*Abonné 30.*0 min/);
  // A result opened in the DataLake panel; back at the start of its path: the query and its results again
  await listed.first().getByRole('button').first().click();
  await expect(page.getByTestId('imported-panel')).toBeVisible();
  await page.getByTestId('imported-back').click();
  await expect(page.locator('textarea').first()).toHaveValue('SHARES CONTACT FROM (nom = "Abonné 7") WITHIN 1min');
  await expect.poll(() => numberIn(page, 'query-mass-count'), { timeout: 30_000 }).toBe(1);
  await ask(page, 'SHARES CONTACT TO (nom = "Abonné 7") WITHIN 1min');
  await expect(page.getByTestId('query-mass-empty')).toBeVisible({ timeout: 30_000 });

  // Aimed back at the graph, in the DataLake: the graph's answer
  await ask(page, 'ville = "Lyon"');
  await expect.poll(() => numberIn(page, 'query-mass-count'), { timeout: 30_000 }).toBe(N / 3);
  await page.getByTestId('query-target-graph').click();
  await expect(page.getByTestId('query-mass')).toHaveCount(0);
  await expect.poll(() => page.evaluate(async () => (await import('/src/stores/queryStore.ts')).useQueryStore.getState().results?.elementIds.size ?? null)).toBe(0);
  await page.getByTestId('query-target-mass').click();
  // Aimed at the DataLake again: run on demand
  await runMassQuery(page);
  await expect.poll(() => numberIn(page, 'query-mass-count'), { timeout: 30_000 }).toBe(N / 3);

  // The elements found deleted from the DataLake, once confirmed, with the links touching them
  await ask(page, 'ville = "Brest"');
  await expect.poll(() => numberIn(page, 'query-mass-count'), { timeout: 30_000 }).toBe(N / 3);
  await page.getByTestId('query-mass-delete').click();
  await expect(page.getByTestId('datalake-delete-modal')).toContainText(/10.?000/);
  await page.getByTestId('datalake-delete-confirm').click();
  await expect.poll(() => numberIn(page, 'query-mass-count'), { timeout: 60_000 }).toBe(0);
  const after = await page.evaluate(async (dossierId) => {
    const [{ withDossierBase }, d] = await Promise.all([import('/src/db/storageSelect.ts'), import('/src/db/importedData.ts')]);
    return withDossierBase(dossierId as never, async (base) => ({
      elements: (await base.stats()).collections[d.IMPORTED_ELEMENTS]?.docs,
      links: (await base.scan(d.IMPORTED_LINKS, { limit: 10 })).docs.map((x) => x.id),
    }));
  }, dossierId);
  // 8 and 20 lived in Brest: the calls 7-8 and 8-20 went with them, 9-7 stays
  expect(after).toEqual({ elements: N - N / 3, links: ['call-2'] });

  // Out of the DataLake: the query on the graph, the toggle still there to aim at the DataLake
  await page.evaluate(async () => (await import('/src/stores/tabStore.ts')).useTabStore.getState().setDataLake(null));
  await page.evaluate(async () => (await import('/src/stores/uiStore.ts')).useUIStore.getState().setSidePanelTab('query'));
  await expect(page.getByTestId('query-mass')).toHaveCount(0);
  await expect(page.getByTestId('query-target-graph')).toHaveAttribute('aria-pressed', 'true');
  await expect.poll(() => page.evaluate(async () => (await import('/src/stores/queryStore.ts')).useQueryStore.getState().results?.elementIds.size ?? null)).toBe(0);
  await ask(page, 'ville = "Lyon"');
  await page.getByTestId('query-target-mass').click();
  // Aimed at the DataLake again: run on demand
  await runMassQuery(page);
  await expect.poll(() => numberIn(page, 'query-mass-count'), { timeout: 30_000 }).toBe(N / 3);
  await page.getByTestId('query-target-graph').click();
  await expect(page.getByTestId('query-mass')).toHaveCount(0);

  // A query that finds every element left: the DataLake emptied at once, it closes
  await page.evaluate(async () => (await import('/src/stores/tabStore.ts')).useTabStore.getState().setDataLake({ kind: 'dossier' }));
  await page.evaluate(async () => (await import('/src/stores/uiStore.ts')).useUIStore.getState().setSidePanelTab('query'));
  await ask(page, 'ville = "Lyon" OR ville = "Lille"');
  await expect.poll(() => numberIn(page, 'query-mass-count'), { timeout: 30_000 }).toBe(N - N / 3);
  await page.getByTestId('query-mass-delete').click();
  await page.getByTestId('datalake-delete-confirm').click();
  await expect(page.getByTestId('tab-datalake')).toHaveCount(0, { timeout: 30_000 });
  const gone = await page.evaluate(async (dossierId) => {
    const [{ withDossierBase }, d] = await Promise.all([import('/src/db/storageSelect.ts'), import('/src/db/importedData.ts')]);
    return withDossierBase(dossierId as never, async (base) => (await base.collections()).some((c) => c.name === d.IMPORTED_ELEMENTS));
  }, dossierId);
  expect(gone).toBe(false);
});
