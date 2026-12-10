import { test, expect } from '@playwright/test';
import { setupCleanEnvironment, createTestDossier } from './fixtures/test-utils';

/**
 * The table of a DataLake's page: more rows than one page (cursor paging, nothing read whole), the search
 * narrows them, a tag bar limits them (a second click lifts it), the profile and the facts of the base.
 */
const COMMUNES = ['Glénay', 'Bressuire', 'Faye', 'Thouars', 'Parthenay'];
const KINDS = [['Antenne', 150], ['Mairie', 60], ['Ecole', 40]] as const;

test('the table pages, searches and filters by tag; the side shows tags, profile and facts', async ({ page }) => {
  await setupCleanEnvironment(page);
  await createTestDossier(page, 'Enquête');
  const id = await page.evaluate(async ({ communes, kinds }) => {
    const s = await import('/src/db/storageSelect.ts');
    const d = await import('/src/db/importedData.ts');
    const { writeRows } = await import('/src/services/dataLakeWrite.ts');
    const ref = await s.createReferential('Annuaire');
    const elements: Array<Record<string, unknown>> = [];
    let n = 0;
    for (const [kind, count] of kinds) {
      for (let i = 0; i < count; i++, n++) {
        const commune = communes[n % communes.length];
        elements.push({
          id: `e${n}`,
          label: `${kind} ${commune} ${n}`,
          kind,
          properties: { insee: String(79000 + (n % 40)), commune, ...(n % 4 === 0 ? { exploitant: 'Orange' } : {}) },
        });
      }
    }
    await s.withReferentialBase(ref, async (base) => {
      await base.ensureCollection(d.IMPORTED_ELEMENTS);
      // As the import does for a pivot: an index on the property, the only fields the page counts
      for (const path of ['properties.insee', 'properties.exploitant']) await base.ensureIndex(d.IMPORTED_ELEMENTS, path);
      await writeRows(base as never, { elements: [elements as never], links: [[]] }, { searchable: { elements: ['properties.commune'] } });
      await s.setReferentialCounts(ref, { elements: elements.length, links: 0 });
    });
    return ref;
  }, { communes: COMMUNES, kinds: KINDS });

  await page.goto(`/datalake/${id}`);
  const rows = page.getByTestId('datalake-row');
  const range = page.getByTestId('datalake-range');

  // Paging: 250 rows, a page of 100
  await expect(rows).toHaveCount(100);
  await expect(range).toHaveText(/1–100 \/ 250/);
  await expect(page.getByTestId('datalake-prev')).toBeDisabled();
  await page.getByTestId('datalake-next').click();
  await expect(range).toHaveText(/101–200/);
  await page.getByTestId('datalake-next').click();
  await expect(range).toHaveText(/201–250/);
  await expect(rows).toHaveCount(50);
  await expect(page.getByTestId('datalake-next')).toBeDisabled();
  await page.getByTestId('datalake-prev').click();
  await expect(range).toHaveText(/101–200/);
  // All the property columns
  const heads = page.locator('[data-testid="datalake-rows"] thead th');
  await expect(heads).toContainText(['Label', 'Tag']);
  await expect(heads.filter({ hasText: 'exploitant' })).toHaveCount(1);

  // Tag bars
  const bars = page.getByTestId('datalake-tag-bar');
  await expect(bars).toHaveText([/Antenne\s*150/, /Mairie\s*60/, /Ecole\s*40/]);
  await bars.filter({ hasText: 'Mairie' }).click();
  await expect(page.getByTestId('datalake-tag-chip')).toContainText('Mairie');
  await expect(rows).toHaveCount(60);
  await expect(rows.locator('td:nth-child(2)')).toHaveText(Array(60).fill('Mairie'));
  // A second click lifts the filter
  await bars.filter({ hasText: 'Mairie' }).click();
  await expect(page.getByTestId('datalake-tag-chip')).toHaveCount(0);
  await expect(rows).toHaveCount(100);

  // Search: narrows the rows (a fifth of them are in Faye)
  await page.getByTestId('datalake-search').fill('Faye');
  await expect(rows).toHaveCount(50);
  await expect(rows.first()).toContainText('Faye');
  // Search and tag together
  await bars.filter({ hasText: 'Ecole' }).click();
  await expect(rows).toHaveCount(8);
  await page.getByTestId('datalake-tag-chip-clear').click();
  await page.getByTestId('datalake-search-clear').click();
  await expect(rows).toHaveCount(100);

  // Profile: figures over the whole lake for every property (computed as the page opened: written by writeRows, no import), the searched field marked
  const field = (name: string) => page.locator(`[data-testid="datalake-profile-field"][data-field="${name}"]`);
  await expect(field('exploitant').getByTestId('datalake-profile-filled')).toHaveText('25%');
  await expect(field('insee').getByTestId('datalake-profile-distinct')).toHaveText('40');
  await expect(field('insee').getByTestId('datalake-profile-filled')).toHaveText('100%');
  await expect(field('commune').getByTestId('datalake-profile-distinct')).toHaveText('5');
  await expect(field('commune').getByTestId('datalake-profile-filled')).toHaveText('100%');
  await expect(field('commune').getByTestId('datalake-profile-searched')).toHaveCount(1);
  await expect(field('insee').getByTestId('datalake-profile-searched')).toHaveCount(0);

  // Facts of the base
  await expect(page.getByTestId('datalake-info-created')).toBeVisible();
  await expect(page.getByTestId('datalake-info-encrypted')).toBeVisible();
  await expect(page.getByTestId('referential-elements-count')).toHaveText('250');

  if (process.env.ZN_SHOTS) {
    await page.setViewportSize({ width: 1440, height: 800 });
    await page.screenshot({ path: `${process.env.ZN_SHOTS}/datalake-page-light.png` });
    await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'dark'));
    await page.screenshot({ path: `${process.env.ZN_SHOTS}/datalake-page-dark.png` });
  }
});
