import { test, expect } from '@playwright/test';
import { setupCleanEnvironment, createTestDossier } from './fixtures/test-utils';

/**
 * api.datalake contract 7: a referential is read by a plugin once the dossier is attached to it (a row
 * of it copied into its graph), or while its DataLake view shows it, as the dossier's own DataLake is;
 * another is refused, and the referentials are listed with their size. The same row id in the dossier's DataLake
 * and in the referential names two rows.
 */
test('a plugin reads the referentials the dossier is attached to or shows, and those only', async ({ page }) => {
  await setupCleanEnvironment(page);
  await createTestDossier(page, 'Référentiels API');
  const dossierId = page.url().split('/dossier/')[1]?.split(/[?#/]/)[0] ?? '';

  const out = await page.evaluate(async (dossierId) => {
    const s = await import('/src/db/storageSelect.ts');
    const d = await import('/src/db/importedData.ts');
    const { writeRows } = await import('/src/services/dataLakeWrite.ts');
    const { recordCopies } = await import('/src/services/referentialCopies.ts');
    const { pluginAPI } = await import('/src/plugins/pluginAPI.ts');
    const dl = pluginAPI.datalake;
    const fill = async (base: Parameters<Parameters<typeof s.withReferentialBase>[1]>[0], rows: Array<Record<string, unknown>>) => {
      await base.ensureCollection(d.IMPORTED_ELEMENTS);
      await base.ensurePointIndex(d.IMPORTED_ELEMENTS, d.GEO_INDEX, d.GEO_FIELDS);
      await base.ensureTextIndex(d.IMPORTED_ELEMENTS, d.IMPORTED_TEXT, ['label']);
      await writeRows(base as never, {
        elements: [rows as never],
        links: [[{ id: 'l1', fromId: '1', toId: '2', at: Date.UTC(2024, 2, 1), type: 'voisin' }] as never],
      });
      // The geographic index NEAR is served by (the query panel builds it when the analyst runs one)
      await base.ensureGeoIndex(d.IMPORTED_ELEMENTS, 'geo');
    };
    const anfr = await s.createReferential('ANFR');
    const other = await s.createReferential('Autre');
    await s.withReferentialBase(anfr, (base) => fill(base, [
      { id: '1', label: 'Antenne Glénay', kind: 'Antenne Relais', geo: { lat: 46.86, lng: -0.24 } },
      { id: '2', label: 'Antenne Bressuire', kind: 'Antenne Relais', geo: { lat: 46.84, lng: -0.49 } },
    ]));
    await s.withReferentialBase(other, (base) => fill(base, [{ id: '1', label: 'Autre un' }, { id: '2', label: 'Autre deux' }]));
    // The dossier's own DataLake holds a row "1" too
    await s.withDossierBase(dossierId as never, (base) => fill(base, [{ id: '1', label: 'Téléphone A' }, { id: '2', label: 'Téléphone B' }]));

    const before = await dl.referentials(dossierId);
    // Attached by a copy of a row of ANFR, not of Autre
    await recordCopies(dossierId as never, anfr, ['1']);
    const listed = await dl.referentials(dossierId);
    const ref = dl.referential(dossierId, anfr);
    const refused = await dl.referential(dossierId, other).search('Autre').then(() => 'read', (e: Error) => e.name);
    return {
      before,
      listed,
      search: (await ref.search('Glénay')).hits.map((h) => h.label),
      own: (await dl.get(dossierId, ['1'])).map((r) => r?.label ?? null),
      get: (await ref.get(['1'])).map((r) => r?.label ?? null),
      contacts: (await ref.contacts('1', { limit: 5 })).contacts.map((c) => c.label),
      area: (await ref.inArea({ minLat: 46.7, maxLat: 47, minLng: -0.4, maxLng: -0.1 }, { limit: 10 })).docs.map((r) => r.label),
      count: await ref.count(),
      query: await ref.query('geo NEAR 46.84,-0.49 2km').then((r) => r.status === 'done' ? r.rows.map((x) => x.label) : r.status),
      refused,
      // A referential's key passed as a dossier: refused, never read without the attachment check
      forged: await dl.search(`ref:${other}`, 'Autre').then(() => 'read', (e: Error) => e.name),
      // Shown in its DataLake's views: the view switched to the referential, the row ringed
      shownOther: await dl.show(dossierId, { element: '1', referential: other }),
      shownMissing: await dl.show(dossierId, { element: 'nope', referential: anfr }),
      shown: await dl.show(dossierId, { element: '2', referential: anfr }),
      view: await (async () => {
        const { useTabStore } = await import('/src/stores/tabStore.ts');
        const { useImportedFocus } = await import('/src/services/importedFocus.ts');
        return { lake: useTabStore.getState().dataLake, current: useImportedFocus.getState().current };
      })(),
      // Autre, not attached, shown in the dossier's DataLake view: read, listed; no longer once the view leaves it
      opened: await (async () => {
        const { useTabStore } = await import('/src/stores/tabStore.ts');
        useTabStore.getState().setDataLake({ kind: 'referential', id: other });
        const names = (await dl.referentials(dossierId)).map((r) => r.name);
        const read = (await dl.referential(dossierId, other).search('Autre')).hits.map((h) => h.label).sort();
        useTabStore.getState().setDataLake({ kind: 'dossier' });
        const left = await dl.referential(dossierId, other).search('Autre').then(() => 'read', (e: Error) => e.name);
        return { names, read, left, listedAfter: (await dl.referentials(dossierId)).map((r) => r.name) };
      })(),
    };
  }, dossierId);

  expect(out.before).toEqual([]);
  expect(out.listed).toEqual([{ id: expect.any(String), name: 'ANFR', elements: 2, links: 1 }]);
  expect(out.search).toEqual(['Antenne Glénay']);
  // Row "1": two rows, one in each DataLake
  expect(out.own).toEqual(['Téléphone A']);
  expect(out.get).toEqual(['Antenne Glénay']);
  expect(out.contacts).toEqual(['Antenne Bressuire']);
  expect(out.area).toEqual(['Antenne Glénay']);
  expect(out.count).toEqual({ elements: 2, links: 1 });
  expect(out.query).toEqual(['Antenne Bressuire']);
  expect(out.refused).toBe('DataLakeReferentialError');
  expect(out.forged).toBe('TypeError');
  expect(out.shownOther).toBe(false);
  expect(out.shownMissing).toBe(false);
  expect(out.shown).toBe(true);
  expect(out.view.lake).toEqual({ kind: 'referential', id: expect.any(String) });
  expect(out.view.current).toBe('2');
  expect(out.opened).toEqual({ names: ['ANFR', 'Autre'], read: ['Autre deux', 'Autre un'], left: 'DataLakeReferentialError', listedAfter: ['ANFR'] });
});
