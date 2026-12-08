import { test, expect, type Page } from '@playwright/test';
import { setupCleanEnvironment, createTestDossier } from './fixtures/test-utils';

/**
 * The graph predicates of ZNQuery on the working graph (docs/znquery-graphe-v1.md), through the query
 * panel: WITHIN along the links, every shortest PATH of a pair, SHARES CONTACT, and the message of a
 * PATH with more than 1 000 pairs.
 */

/** The labels the query panel found, sorted (elements), and the number of links. */
async function found(page: Page, text: string): Promise<{ labels: string[]; links: number }> {
  await page.evaluate(async (text) => {
    const { useQueryStore } = await import('/src/stores/queryStore.ts');
    // The previous answer cleared: the one read next is this query's (it is computed asynchronously)
    useQueryStore.setState({ results: null });
    useQueryStore.getState().setText(text);
    useQueryStore.getState().execute();
  }, text);
  let out: { labels: string[]; links: number } | null = null;
  await expect.poll(async () => {
    out = await page.evaluate(async (text) => {
      const [{ useQueryStore }, { useDossierStore }] = await Promise.all([import('/src/stores/queryStore.ts'), import('/src/stores/dossierStore.ts')]);
      const q = useQueryStore.getState();
      if (q.currentText !== text || !q.results) return null;
      const byId = new Map(useDossierStore.getState().elements.map((e) => [e.id, e.label]));
      return { labels: [...q.results.elementIds].map((id) => byId.get(id) ?? id).sort(), links: q.results.linkIds.size };
    }, text);
    return out !== null;
  }, { timeout: 20_000 }).toBe(true);
  return out!;
}

test('WITHIN FROM, PATH and SHARES CONTACT on the working graph', async ({ page }) => {
  await setupCleanEnvironment(page);
  await createTestDossier(page, 'Graphe');
  // A → B → D and A → C → D (two shortest paths), D → E; A and F called X within the hour
  await page.evaluate(async () => {
    const { useDossierStore } = await import('/src/stores/dossierStore.ts');
    const d = useDossierStore.getState();
    const el: Record<string, string> = {};
    for (const [i, name] of ['A', 'B', 'C', 'D', 'E', 'F', 'X'].entries()) el[name] = (await d.createElement(name, { x: i * 200, y: 0 })).id;
    const at = (h: number, m = 0) => new Date(2024, 2, 12, h, m);
    for (const [from, to, date] of [['A', 'B'], ['B', 'D'], ['A', 'C'], ['C', 'D'], ['D', 'E'], ['A', 'X', at(10)], ['F', 'X', at(10, 30)]] as [string, string, Date?][]) {
      await useDossierStore.getState().createLink(el[from]!, el[to]!, { direction: 'forward', directed: true, ...(date ? { date } : {}) });
    }
  });

  expect(await found(page, 'WITHIN 1 HOPS FROM label = "D"')).toMatchObject({ labels: ['D', 'E'] });
  expect(await found(page, 'WITHIN 1 HOPS TO label = "D"')).toMatchObject({ labels: ['B', 'C', 'D'] });
  // Both intermediates of the two shortest paths, and their four links
  expect(await found(page, 'PATH FROM label = "A" TO label = "D"')).toEqual({ labels: ['A', 'B', 'C', 'D'], links: 4 });
  expect(await found(page, 'PATH FROM label = "D" TO label = "A"')).toEqual({ labels: [], links: 0 });
  // F called X half an hour after A: F found, with the two calls; neither A nor X
  expect(await found(page, 'SHARES CONTACT FROM label = "A" WITHIN 1h')).toEqual({ labels: ['F'], links: 2 });
  // Why, in the results table: the contact in common, the two dates, their gap
  await page.evaluate(async () => {
    const [{ useUIStore }, { useQueryStore }] = await Promise.all([import('/src/stores/uiStore.ts'), import('/src/stores/queryStore.ts')]);
    useUIStore.getState().setSidePanelTab('query');
    useQueryStore.getState().setOutputMode('table');
  });
  await expect(page.getByTestId('query-table-match')).toContainText(/via X.*A.*F.*30 min/);
  await expect(page.getByTestId('query-graph-refused')).toHaveCount(0);

  // More than 1 000 pairs: nothing found, and said
  await page.evaluate(async () => {
    const { useDossierStore } = await import('/src/stores/dossierStore.ts');
    for (let i = 0; i < 33; i++) await useDossierStore.getState().createElement(`N${i}`, { x: i * 50, y: 400 });
  });
  await page.evaluate(async () => (await import('/src/stores/uiStore.ts')).useUIStore.getState().setSidePanelTab('query'));
  expect(await found(page, 'PATH BETWEEN label STARTS "N" AND label STARTS "N"')).toEqual({ labels: [], links: 0 });
  await expect(page.getByTestId('query-graph-refused')).toBeVisible();
  await expect(page.getByTestId('query-graph-refused')).toContainText(/1.?056/);
});
