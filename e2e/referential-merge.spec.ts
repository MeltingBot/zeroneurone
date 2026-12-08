import { test, expect, type Page } from '@playwright/test';
import { setupCleanEnvironment, createTestDossier, goToHomePage } from './fixtures/test-utils';

/**
 * A referential merged into another (referentialMerge.ts): its rows and links copied there, a row of the
 * same id kept and completed with what it lacks, its links attached to it. Used by no dossier, it may be
 * deleted after; used by one, the dossiers are named and it stays.
 */

/** Two referentials, « Source » and « Cible », with a row of the same id; « Source » attached to `dossierId` when given. */
const seed = (page: Page, dossierId: string | null) =>
  page.evaluate(async (dossierId) => {
    const s = await import('/src/db/storageSelect.ts');
    const d = await import('/src/db/importedData.ts');
    const { writeRows } = await import('/src/services/dataLakeWrite.ts');
    const { recordCopies } = await import('/src/services/referentialCopies.ts');
    const fill = async (id: string, elements: Array<Record<string, unknown>>, links: Array<Record<string, unknown>>) => {
      await s.withReferentialBase(id, async (base) => {
        await base.ensureCollection(d.IMPORTED_ELEMENTS);
        await base.ensureTextIndex(d.IMPORTED_ELEMENTS, d.IMPORTED_TEXT, ['label']);
        await writeRows(base as never, { elements: [elements as never], links: [links as never] });
        await s.setReferentialCounts(id, { elements: elements.length, links: links.length });
      });
    };
    const source = await s.createReferential('Source');
    const target = await s.createReferential('Cible');
    await fill(source, [
      { id: '1', label: 'Antenne Glénay', kind: 'Antenne', properties: { insee: '79134', exploitant: 'Orange' } },
      { id: '2', label: 'Antenne Bressuire', kind: 'Antenne' },
    ], [{ id: 'l1', fromId: '1', toId: '2', type: 'voisin' }]);
    await fill(target, [{ id: '1', label: 'Glénay', properties: { insee: '79999' } }, { id: '3', label: 'Antenne Faye' }], []);
    if (dossierId) await recordCopies(dossierId as never, source, ['1']);
    return { source, target };
  }, dossierId);

/** The rows of a referential, by id, and its counts kept for the list. */
const rowsOf = (page: Page, id: string) =>
  page.evaluate(async (id) => {
    const s = await import('/src/db/storageSelect.ts');
    const d = await import('/src/db/importedData.ts');
    return s.withReferentialBase(id, async (base) => ({
      elements: Object.fromEntries((await base.scan(d.IMPORTED_ELEMENTS, { limit: 100 })).docs.map((x) => [x.id, { label: x.label, kind: x.kind, properties: x.properties }])),
      links: (await base.scan(d.IMPORTED_LINKS, { limit: 100 })).docs.map((x) => `${x.fromId}-${x.toId}`),
      found: (await base.search(d.IMPORTED_ELEMENTS, d.IMPORTED_TEXT, 'Bressuire', { limit: 5 })).docs.map((x) => x.id),
    }));
  }, id);

const names = (page: Page) => page.evaluate(async () => (await (await import('/src/db/storageSelect.ts')).listReferentials()).map((r) => `${r.name}:${r.elements}/${r.links}`).sort());

async function openReferentials(page: Page) {
  await goToHomePage(page);
  await page.locator('[data-testid="view-dossiers-link"]').click();
  await page.getByTestId('referentials-button').click();
  await expect(page.getByTestId('referentials-modal')).toBeVisible();
}

const row = (page: Page, name: string) => page.getByTestId('referential-row').filter({ hasText: name });

test('a referential used by no dossier merged into another, then deleted', async ({ page }) => {
  await setupCleanEnvironment(page);
  // A dossier, not attached: the dossiers list (where the referentials open) is shown
  await createTestDossier(page, 'Autre enquête');
  const { source, target } = await seed(page, null);
  await openReferentials(page);

  await row(page, 'Source').getByTestId('referential-merge').click();
  await expect(page.getByTestId('referential-merge-modal')).toBeVisible();
  await expect(page.getByTestId('referential-merge-into')).toHaveValue(target);
  await expect(page.getByTestId('referential-merge-uses')).toHaveCount(0);
  // Row « 1 » in both
  await expect(page.getByTestId('referential-merge-shared')).toHaveText(/: 1$/);
  await page.getByTestId('referential-merge-drop').check();
  await page.getByTestId('referential-merge-go').click();

  await expect(page.getByTestId('referential-row')).toHaveCount(1);
  await expect(row(page, 'Cible')).toContainText('3');
  expect(await names(page)).toEqual(['Cible:3/1']);
  const out = await rowsOf(page, target);
  // The row there kept, completed with what it lacked; the others copied; the link attached
  expect(out.elements['1']).toEqual({ label: 'Glénay', kind: 'Antenne', properties: { insee: '79999', exploitant: 'Orange' } });
  expect(out.elements['2']?.label).toBe('Antenne Bressuire');
  expect(out.elements['3']?.label).toBe('Antenne Faye');
  expect(out.links).toEqual(['1-2']);
  expect(out.found).toEqual(['2']);
  expect(await page.evaluate(async (id) => (await import('/src/db/storageSelect.ts')).referentialExists(id), source)).toBe(false);
});

test('a referential used by a dossier is merged and kept, the dossier named', async ({ page }) => {
  await setupCleanEnvironment(page);
  await createTestDossier(page, 'Enquête antennes');
  const dossierId = page.url().split('/dossier/')[1]?.split(/[?#/]/)[0] ?? '';
  const { source, target } = await seed(page, dossierId);
  await openReferentials(page);

  await row(page, 'Source').getByTestId('referential-merge').click();
  await expect(page.getByTestId('referential-merge-uses')).toContainText('Enquête antennes');
  await expect(page.getByTestId('referential-merge-drop')).toHaveCount(0);
  await page.getByTestId('referential-merge-go').click();

  await expect.poll(() => names(page)).toEqual(['Cible:3/1', 'Source:2/1']);
  await expect(page.getByTestId('referential-row')).toHaveCount(2);
  expect((await rowsOf(page, source)).elements['1']?.label).toBe('Antenne Glénay');
  expect((await rowsOf(page, target)).elements['1']?.properties).toEqual({ insee: '79999', exploitant: 'Orange' });
});

test('rows told apart by a property: matched across ids, ambiguous values and taken ids copied apart', async ({ page }) => {
  await setupCleanEnvironment(page);
  await createTestDossier(page, 'Autre enquête');
  const { target } = await page.evaluate(async () => {
    const s = await import('/src/db/storageSelect.ts');
    const d = await import('/src/db/importedData.ts');
    const { writeRows } = await import('/src/services/dataLakeWrite.ts');
    const fill = async (id: string, elements: Array<Record<string, unknown>>, links: Array<Record<string, unknown>>) => {
      await s.withReferentialBase(id, async (base) => {
        await base.ensureCollection(d.IMPORTED_ELEMENTS);
        await writeRows(base as never, { elements: [elements as never], links: [links as never] });
        await s.setReferentialCounts(id, { elements: elements.length, links: links.length });
      });
    };
    const source = await s.createReferential('Source');
    const target = await s.createReferential('Cible');
    await fill(source, [
      // insee read as a number by this import, as text by the other one
      { id: '1', label: 'Antenne Glénay', kind: 'Antenne', properties: { insee: 79134, exploitant: 'Orange' } },
      { id: '2', label: 'Antenne Bressuire', properties: { insee: '79049' } },
      { id: '3', label: 'Antenne Moncoutant', properties: { insee: '79179' } },
      { id: '4', label: 'Faye', properties: { insee: '79500' } },
    ], [
      { id: 'l1', fromId: '1', toId: '2' },
      { id: 'l2', fromId: '3', toId: '1' },
      // The link the target has (same ends once matched, type and date), and another of another date
      { id: 'l3', fromId: '1', toId: '4', type: 'voisin', at: Date.UTC(2024, 0, 1), properties: { distance: 12 } },
      { id: 'l4', fromId: '1', toId: '4', type: 'voisin', at: Date.UTC(2025, 0, 1) },
    ]);
    await fill(target, [
      { id: 'b1', label: 'Glénay', properties: { insee: '79134' } },
      { id: '3', label: 'Antenne Faye', properties: { insee: '79500' } },
      { id: 'b4', label: 'Bressuire nord', properties: { insee: '79049' } },
      { id: 'b5', label: 'Bressuire sud', properties: { insee: '79049' } },
    ], [{ id: 'bl', fromId: 'b1', toId: '3', type: 'voisin', at: Date.UTC(2024, 0, 1) }]);
    return { source, target };
  });
  await openReferentials(page);

  await row(page, 'Source').getByTestId('referential-merge').click();
  // By id: row « 3 » of each, unrelated, would be one
  await expect(page.getByTestId('referential-merge-shared')).toHaveText(/: 1$/);
  await page.getByTestId('referential-merge-key').selectOption('p:insee');
  await expect(page.getByTestId('referential-merge-ambiguous')).toBeVisible();
  await expect(page.getByTestId('referential-merge-shared')).toHaveText(/: 2$/);
  await expect(page.getByTestId('referential-merge-links')).toHaveText(/: 1$/);
  await expect(page.getByTestId('referential-merge-ambiguous')).toHaveText(/: 1$/);
  await page.getByTestId('referential-merge-go').click();

  await expect.poll(() => names(page)).toEqual(['Cible:6/4', 'Source:4/4']);
  const out = await rowsOf(page, target);
  expect(out.elements.b1).toEqual({ label: 'Glénay', kind: 'Antenne', properties: { insee: '79134', exploitant: 'Orange' } });
  // Its id taken by another row: copied under a new one
  expect(out.elements['3']?.label).toBe('Antenne Faye');
  const moncoutant = Object.entries(out.elements).find(([, e]) => e.label === 'Antenne Moncoutant')?.[0];
  expect(moncoutant).toBeDefined();
  expect(moncoutant).not.toBe('3');
  expect(out.elements['2']?.label).toBe('Antenne Bressuire');
  // The links follow the rows they were attached to
  expect(out.links.sort()).toEqual([`${moncoutant}-b1`, 'b1-2', 'b1-3', 'b1-3'].sort());
  // The link there completed, not doubled
  expect(await page.evaluate(async (id) => {
    const s = await import('/src/db/storageSelect.ts');
    const d = await import('/src/db/importedData.ts');
    return s.withReferentialBase(id, async (base) => (await base.getMany(d.IMPORTED_LINKS, ['bl']))[0]?.properties);
  }, target)).toEqual({ distance: 12 });
});
