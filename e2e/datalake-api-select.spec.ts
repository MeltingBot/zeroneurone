import { test, expect } from '@playwright/test';
import { setupCleanEnvironment, createTestDossier } from './fixtures/test-utils';

/**
 * api.datalake contract 10: rows a plugin selects in a DataLake on the analyst's click (select) — ids and a
 * query's answer become the DataLake's selection, the view switched to it; past 500 rows, the query opens
 * in the query panel, aimed at that DataLake; a referential the dossier is not attached to is refused.
 */
test('a plugin selects rows in the DataLake, or opens its query in the query panel past 500', async ({ page }) => {
  await setupCleanEnvironment(page);
  await createTestDossier(page, 'Sélection API');
  const dossierId = page.url().split('/dossier/')[1]?.split(/[?#/]/)[0] ?? '';

  const out = await page.evaluate(async (dossierId) => {
    const s = await import('/src/db/storageSelect.ts');
    const d = await import('/src/db/importedData.ts');
    const { writeRows } = await import('/src/services/dataLakeWrite.ts');
    const { pluginAPI } = await import('/src/plugins/pluginAPI.ts');
    const { useTabStore } = await import('/src/stores/tabStore.ts');
    const { useDataLakePick } = await import('/src/services/dataLakePick.ts');
    const { useQueryStore } = await import('/src/stores/queryStore.ts');
    const { useUIStore } = await import('/src/stores/uiStore.ts');
    const dl = pluginAPI.datalake;
    // 600 antennas: 3 of FREE in « 79 », the rest of ORANGE
    const rows = Array.from({ length: 600 }, (_, i) => ({
      id: `a${i}`, label: `Antenne ${i}`, kind: 'antenne',
      properties: { operateur: i < 3 ? 'FREE MOBILE' : 'ORANGE', departement: i < 2 ? '79' : '971' },
    }));
    await s.withDossierBase(dossierId as never, async (base) => {
      await base.ensureCollection(d.IMPORTED_ELEMENTS);
      await writeRows(base as never, { elements: [rows as never] });
    });
    const { dossierMassChanged } = await import('/src/hooks/useDossierMass.ts');
    dossierMassChanged(dossierId);
    await new Promise((r) => setTimeout(r, 200));
    const other = await s.createReferential('Autre');

    const picked = await dl.select(dossierId, { ids: ['a10', 'nope'], query: 'operateur = "FREE MOBILE" AND NOT departement IN ("971")' });
    const pick = useDataLakePick.getState();
    const after = { lake: useTabStore.getState().dataLake, ids: pick.points.map((p) => p.id).sort(), key: pick.dossierId, tab: useUIStore.getState().sidePanelTab };
    const tooMany = await dl.select(dossierId, { query: 'operateur = "ORANGE"' });
    const q = useQueryStore.getState();
    return {
      picked, after,
      tooMany, panel: { text: q.currentText, target: q.massTarget, tab: useUIStore.getState().sidePanelTab },
      invalid: (await dl.select(dossierId, { query: 'operateur = ' })).status,
      refused: (await dl.select(dossierId, { referential: other, ids: ['a1'] })).status,
      none: (await dl.select(dossierId, { ids: ['nope'] })).status,
    };
  }, dossierId);

  expect(out.picked).toEqual({ status: 'picked', count: 3 });
  expect(out.after).toEqual({ lake: { kind: 'dossier' }, ids: ['a0', 'a1', 'a10'], key: dossierId, tab: 'imported' });
  expect(out.tooMany).toEqual({ status: 'query', total: 597 });
  expect(out.panel).toEqual({ text: 'operateur = "ORANGE"', target: { kind: 'dossier' }, tab: 'query' });
  expect(out.invalid).toBe('invalid');
  expect(out.refused).toBe('refused');
  expect(out.none).toBe('refused');
});
