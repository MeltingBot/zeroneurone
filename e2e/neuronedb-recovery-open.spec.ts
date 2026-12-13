import { test, expect, type Page } from '@playwright/test';
import { runMassQuery } from './fixtures/test-utils';
import { N, openDamagedLake, showDamagedLake, damagedLake, bases, graphElements } from './fixtures/damaged-lake';

/**
 * A dossier whose base opens but a data block of its DataLake is damaged: the dossier opens, its DataLake
 * refuses its reads (CORRUPT). The DataLake panel says so in place of its list and offers the recovery:
 * the dossier closed, its base recovered, the report shown; kept or given up, the dossier opens again.
 */

test('a DataLake block damaged in an open dossier: recovery from its panel, kept, the dossier open again', async ({ page }) => {
  test.setTimeout(180_000);
  // Every text the progress line shows, recorded as it changes (the recovery of 2 000 rows is quick)
  const { dossierId, escaped } = await damagedLake(page, () =>
    page.evaluate(() => {
      const seen: string[] = [];
      (window as unknown as { progressSeen: string[] }).progressSeen = seen;
      new MutationObserver(() => {
        const text = document.querySelector('[data-testid="recovery-running-count"]')?.textContent;
        if (text && seen.at(-1) !== text) seen.push(text);
      }).observe(document.body, { subtree: true, childList: true, characterData: true });
    }),
  );
  // Closed, recovered at once: the report, the rows of the damaged block counted as unreadable
  const report = page.getByTestId('recovery-report');
  await expect(report).toBeVisible({ timeout: 60_000 });
  await expect(report).toContainText(/Unreadable rows|Lignes illisibles/);
  const recovered = Number((await report.textContent())?.match(/(\d+) (?:of|sur) 2[\s,.\u202f]?000/)?.[1] ?? NaN);
  expect(recovered).toBeGreaterThan(0);
  expect(recovered).toBeLessThan(N);
  // The rows dealt with, counted out of those to read, up to all of them
  const progress = await page.evaluate(() => (window as unknown as { progressSeen: string[] }).progressSeen);
  const counts = progress
    .map((p) => p.match(/([\d\s,.\u202f]+) \/ ([\d\s,.\u202f]+)/))
    .filter((m): m is RegExpMatchArray => m !== null)
    .map((m) => [Number(m[1].replace(/\D/g, '')), Number(m[2].replace(/\D/g, ''))]);
  expect(counts.length).toBeGreaterThan(0);
  const [done, total] = counts.at(-1)!;
  expect(total).toBeGreaterThanOrEqual(N);
  expect(done).toBe(total);
  if (process.env.ZN_SHOTS) await page.screenshot({ path: `${process.env.ZN_SHOTS}/recovery-open-report.png` });

  await page.getByTestId('recovery-keep').click();
  await page.locator('.react-flow__pane').waitFor({ state: 'visible', timeout: 30_000 });
  await expect.poll(() => graphElements(page), { timeout: 15_000 }).toBe(1);
  const lake = await page.evaluate(async (id) => {
    const [{ withExistingDossierBase }, d] = await Promise.all([import('/src/db/storageSelect.ts'), import('/src/db/importedData.ts')]);
    return withExistingDossierBase(id as never, async (base) => (await base.stats()).collections[d.IMPORTED_ELEMENTS]?.docs ?? 0);
  }, dossierId);
  expect(lake).toBe(recovered);
  expect(await bases(page)).toEqual([`zn-${dossierId}-b`, `zn-${dossierId}-cassee`]);
  // Its DataLake reads again: the panel lists it
  if (!(await page.getByTestId('imported-panel').isVisible())) await page.getByTestId('tab-datalake').click();
  await expect(page.getByTestId('imported-panel')).toBeVisible({ timeout: 15_000 });
  await expect(page.getByTestId('imported-corrupt')).toHaveCount(0);
  expect(escaped).toEqual([]);
});

test('a DataLake block damaged in an open dossier: recovery given up, the dossier open again on its base', async ({ page }) => {
  test.setTimeout(180_000);
  const { dossierId, escaped } = await damagedLake(page);
  await expect(page.getByTestId('recovery-report')).toBeVisible({ timeout: 60_000 });
  await page.getByTestId('recovery-cancel').click();
  // Not left on the "unreadable" screen: the dossier opens, on its own base
  await page.locator('.react-flow__pane').waitFor({ state: 'visible', timeout: 30_000 });
  await expect.poll(() => graphElements(page), { timeout: 15_000 }).toBe(1);
  expect(await bases(page)).toEqual([`zn-${dossierId}`, `zn-${dossierId}-cassee`]);
  expect(escaped).toEqual([]);
});

test('a DataLake block damaged in an open dossier: recovery failed, said, the dossier open again on its base', async ({ page }) => {
  test.setTimeout(180_000);
  // The base the recovery writes taken, as by another tab: refused (BUSY)
  const { dossierId, escaped } = await damagedLake(page, (id) =>
    page.evaluate((name) => {
      void navigator.locks.request(name, () => new Promise<void>(() => {}));
    }, `neuronedb:zn-${id}-b`),
  );
  await expect(page.getByText(/open in another tab|ouvert dans un autre onglet/i).first()).toBeVisible({ timeout: 60_000 });
  // Not left on the "unreadable" screen: the dossier opens, on its own base
  await page.locator('.react-flow__pane').waitFor({ state: 'visible', timeout: 30_000 });
  await expect.poll(() => graphElements(page), { timeout: 15_000 }).toBe(1);
  const names = await bases(page);
  expect(names).toContain(`zn-${dossierId}`);
  expect(names).not.toContain(`zn-${dossierId}-b`);
  expect(escaped).toEqual([]);
});

test('a DataLake block of ids damaged in an open dossier: every row kept, those of the block under a new id', async ({ page }) => {
  test.setTimeout(180_000);
  const { escaped } = await damagedLake(page, undefined, 'docBytes');
  const report = page.getByTestId('recovery-report');
  await expect(report).toBeVisible({ timeout: 60_000 });
  // Their bodies read: none lost, those whose id is gone kept under a new one, and said
  await expect(report).toContainText(/2[\s,.\u202f]?000 (of|sur) 2[\s,.\u202f]?000/);
  await expect(report).not.toContainText(/Unreadable rows|Lignes illisibles/);
  await expect(page.getByTestId('recovery-renamed')).toBeVisible();
  if (process.env.ZN_SHOTS) await page.screenshot({ path: `${process.env.ZN_SHOTS}/recovery-renamed.png` });
  await page.getByTestId('recovery-keep').click();
  await page.locator('.react-flow__pane').waitFor({ state: 'visible', timeout: 30_000 });
  await expect.poll(() => graphElements(page), { timeout: 15_000 }).toBe(1);
  expect(escaped).toEqual([]);
});

test('a DataLake block damaged in an open dossier: the failed query offers the recovery', async ({ page }) => {
  test.setTimeout(180_000);
  const { dossierId, escaped } = await openDamagedLake(page);
  await showDamagedLake(page);
  // Asked of the DataLake, from the query panel: refused, said, the recovery offered under the failure
  await queryPanel(page);
  await page.locator('textarea').first().fill('label CONTAINS "Site"');
  await runMassQuery(page);
  const failed = page.getByTestId('query-mass-failed');
  await expect(failed).toContainText(/cannot be read on this device|illisibles sur cet appareil/, { timeout: 60_000 });
  await failed.locator('xpath=..').getByTestId('lake-recover').click();
  await expect(page.getByTestId('recovery-report')).toBeVisible({ timeout: 60_000 });
  await page.getByTestId('recovery-cancel').click();
  await page.locator('.react-flow__pane').waitFor({ state: 'visible', timeout: 30_000 });
  await expect.poll(() => graphElements(page), { timeout: 15_000 }).toBe(1);
  expect(await bases(page)).toEqual([`zn-${dossierId}`, `zn-${dossierId}-cassee`]);
  expect(escaped).toEqual([]);
});

/** The query panel shown, on the DataLake, in text */
async function queryPanel(page: Page) {
  await page.evaluate(async () => {
    const [{ useUIStore }, { useQueryStore }] = await Promise.all([import('/src/stores/uiStore.ts'), import('/src/stores/queryStore.ts')]);
    useUIStore.getState().setSidePanelTab('query');
    useQueryStore.getState().setEditorMode('text');
  });
  await expect(page.getByTestId('query-target-mass')).toHaveAttribute('aria-pressed', 'true');
}

test('a DataLake block damaged in an open dossier: the failed grouping offers the recovery', async ({ page }) => {
  test.setTimeout(180_000);
  // The first row (m0 in the order of the ids), its label indexed while the DataLake is whole; a block in
  // the middle damaged: the rows a query samples first, and that one, still read
  const one = 'label = "Site 0"';
  const { dossierId, escaped } = await openDamagedLake(page, {
    at: 'middle',
    prepare: async () => {
      // Reloaded: the DataLake's size read again, its tab shown
      await page.reload();
      await page.locator('.react-flow__pane').waitFor({ state: 'visible', timeout: 30_000 });
      await page.getByTestId('tab-datalake').click({ timeout: 30_000 });
      await queryPanel(page);
      await page.locator('textarea').first().fill(one);
      await runMassQuery(page);
      await expect(page.getByTestId('query-mass-count')).toContainText('1', { timeout: 60_000 });
    },
  });
  // The DataLake tab, the query panel kept from before
  await page.getByTestId('tab-datalake').click({ timeout: 30_000 });
  await queryPanel(page);
  await page.locator('textarea').first().fill(one);
  await runMassQuery(page);
  await expect(page.getByTestId('query-mass-count')).toContainText('1', { timeout: 60_000 });
  // Grouped by a field never indexed: its index reads every row, refused; said, the recovery offered
  await page.getByTestId('query-mass-group-toggle').click();
  await page.getByTestId('query-mass-group-field').selectOption('kind');
  const groups = page.getByTestId('query-mass-groups');
  await expect(groups).toContainText(/cannot be read on this device|illisibles sur cet appareil/, { timeout: 60_000 });
  await expect(groups.getByTestId('lake-recover')).toBeVisible();
  await groups.getByTestId('lake-recover').click();
  await expect(page.getByTestId('recovery-report')).toBeVisible({ timeout: 60_000 });
  await page.getByTestId('recovery-cancel').click();
  await page.locator('.react-flow__pane').waitFor({ state: 'visible', timeout: 30_000 });
  expect(await bases(page)).toEqual([`zn-${dossierId}`, `zn-${dossierId}-cassee`]);
  expect(escaped).toEqual([]);
});

test('a DataLake block damaged in an open dossier: its first block refused, a query its indexes serve still answers', async ({ page }) => {
  test.setTimeout(180_000);
  // The last row in the order of the ids (m999), its label indexed while the DataLake is whole; the first
  // block, the one the keys of the mass are sampled from, damaged
  const last = 'label = "Site 999"';
  const ask = async () => {
    await queryPanel(page);
    await page.locator('textarea').first().fill(last);
    await runMassQuery(page);
    await expect(page.getByTestId('query-mass-count')).toContainText('1', { timeout: 60_000 });
  };
  const { escaped } = await openDamagedLake(page, {
    prepare: async () => {
      await page.reload();
      await page.locator('.react-flow__pane').waitFor({ state: 'visible', timeout: 30_000 });
      await page.getByTestId('tab-datalake').click({ timeout: 30_000 });
      await ask();
    },
  });
  await page.getByTestId('tab-datalake').click({ timeout: 30_000 });
  await ask();
  await expect(page.getByTestId('query-mass-failed')).toHaveCount(0);
  expect(escaped).toEqual([]);
});

test('a DataLake block damaged in an open dossier: the failed lookup of an element offers the recovery', async ({ page }) => {
  test.setTimeout(180_000);
  // The text index an import makes, built while the DataLake is whole
  const { dossierId, escaped } = await openDamagedLake(page, {
    prepare: () =>
      page.evaluate(async () => {
        const [{ useDossierStore }, { withDossierBase }, { ensureMassText }] = await Promise.all([import('/src/stores/dossierStore.ts'), import('/src/db/storageSelect.ts'), import('/src/services/massImport.ts')]);
        await withDossierBase(useDossierStore.getState().currentDossier!.id as never, async (base) => {
          await ensureMassText(base as never, []);
          await base.flush();
        });
      }),
  });
  // The element of the graph named as rows of the DataLake, its DataLake searched from its detail
  await page.evaluate(async () => {
    const [{ useDossierStore }, { useSelectionStore }, { useUIStore }] = await Promise.all([import('/src/stores/dossierStore.ts'), import('/src/stores/selectionStore.ts'), import('/src/stores/uiStore.ts')]);
    const el = useDossierStore.getState().elements[0]!;
    await useDossierStore.getState().updateElement(el.id, { label: 'Site 1' });
    useSelectionStore.getState().selectElement(el.id);
    useUIStore.getState().setSidePanelTab('detail');
  });
  await page.getByTestId('element-datalake-lookup').click();
  const lookup = page.getByTestId('datalake-lookup');
  // Refused for the damaged block (not for another reason), said, the recovery offered
  await expect(lookup).toContainText(/Bloc refusé/, { timeout: 60_000 });
  await expect(lookup.getByTestId('lake-recover')).toBeVisible();
  await lookup.getByTestId('lake-recover').click();
  await expect(page.getByTestId('recovery-report')).toBeVisible({ timeout: 60_000 });
  await page.getByTestId('recovery-cancel').click();
  await page.locator('.react-flow__pane').waitFor({ state: 'visible', timeout: 30_000 });
  expect(await bases(page)).toEqual([`zn-${dossierId}`, `zn-${dossierId}-cassee`]);
  expect(escaped).toEqual([]);
});

test('a DataLake block damaged in an open dossier: rows found in it, their read refused once, not asked again', async ({ page }) => {
  test.setTimeout(180_000);
  // The reads of documents sent to the base's Worker, counted
  await page.addInitScript(() => {
    const w = window as unknown as { getManyCalls: number };
    w.getManyCalls = 0;
    const post = Worker.prototype.postMessage;
    Worker.prototype.postMessage = function (this: Worker, msg: unknown, ...rest: unknown[]) {
      if ((msg as { req?: { op?: string } } | null)?.req?.op === 'getMany') w.getManyCalls++;
      return (post as (...a: unknown[]) => void).call(this, msg, ...rest);
    } as typeof Worker.prototype.postMessage;
  });
  // A row in the middle of the order of the ids (m1899), in the damaged block of the middle; its label
  // indexed while the DataLake is whole: found by the index, its document refused
  const one = 'label = "Site 1899"';
  const { escaped } = await openDamagedLake(page, {
    at: 'middle',
    prepare: async () => {
      await page.reload();
      await page.locator('.react-flow__pane').waitFor({ state: 'visible', timeout: 30_000 });
      await page.getByTestId('tab-datalake').click({ timeout: 30_000 });
      await queryPanel(page);
      await page.locator('textarea').first().fill(one);
      await runMassQuery(page);
      await expect(page.getByTestId('query-mass-count')).toContainText('1', { timeout: 60_000 });
    },
  });
  await page.getByTestId('tab-datalake').click({ timeout: 30_000 });
  await queryPanel(page);
  await page.locator('textarea').first().fill(one);
  await runMassQuery(page);
  await expect(page.getByTestId('imported-failed')).toContainText(/Bloc refusé/, { timeout: 60_000 });
  const reads = () => page.evaluate(() => (window as unknown as { getManyCalls: number }).getManyCalls);
  const before = await reads();
  await page.waitForTimeout(2000);
  expect(await reads()).toBe(before);
  expect(escaped).toEqual([]);
});
